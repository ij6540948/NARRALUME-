"""把成片发到用户自己的平台账号。扫码登录、上传、定时都由 social-auto-upload 在本机完成；每次发布都由用户在界面上点了才发，自动成片不会自己发。"""
from __future__ import annotations

import json
import socket
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from .. import production, quality
from ..db import get_db
from ..helpers import load_config
from ..models import AssetModel, JobModel, ProjectModel, PublishAccountModel, QualificationModel, WorkerModel
from .core_v1 import _serialize_job
from .touchup import ask_ai, take_frame

router = APIRouter(prefix="/api/v1/publish", tags=["publish"])
KIND = "publish.video"


def _platforms() -> dict[str, dict[str, Any]]:
    return {p["id"]: p for p in load_config("publish.json")["platforms"]}


def _jobs(db: Session, **having: str) -> list[JobModel]:
    q = select(JobModel).where(JobModel.kind == KIND, *(JobModel.params[k].as_string() == v for k, v in having.items()))
    return list(db.scalars(q.order_by(desc(JobModel.created_at)).limit(1000)))


def _show(db: Session, a: PublishAccountModel) -> dict[str, Any]:
    """登没登录看最近一次扫码的结果；发的时候被告知登录过期，也算没登录。"""
    past = _jobs(db, account=a.id)
    last = next((j for j in past if j.params["mode"] == "login"), None)
    lost = next((j for j in past if j.params["mode"] == "post" and j.state == "failed" and "missing or expired" in (j.wait_reason or "")), None)
    state = "new"
    if last:
        state = "ready" if last.state == "succeeded" else "expired" if last.state in {"failed", "cancelled"} else "waiting"
        if state == "ready" and lost and lost.created_at > last.created_at:
            state = "expired"
    code = next((e["picture"] for e in reversed(last.events or []) if e.get("picture")), None) if last and state == "waiting" else None
    return {"id": a.id, "platform": a.platform, "name": a.name, "state": state, "code": code, "doing": (last.events or [{}])[-1].get("log_delta") if last and state == "waiting" else None}


async def _start(db: Session, account: PublishAccountModel, params: dict[str, Any], **extra: Any) -> JobModel:
    """有外部后果的事只做一遍，不自动重试，免得发重。"""
    job = production.add_job(db, extra.pop("project_id", "desk"), KIND, {"platform": account.platform, "account": account.id, "worker_id": account.worker_id, **params}, budget={"retries": 1}, as_is=True, **extra)
    db.commit()
    await production.launch_job(db, job)
    db.commit()
    return job


@router.get("")
def overview(project_id: str = "", db: Session = Depends(get_db)):
    posts = [j for j in _jobs(db, mode="post") if not project_id or j.project_id == project_id]
    names = {a.id: a.name for a in db.scalars(select(PublishAccountModel))}
    return {
        "platforms": list(_platforms().values()),
        "schedule": load_config("publish.json")["schedule"],
        "accounts": [_show(db, a) for a in db.scalars(select(PublishAccountModel).order_by(PublishAccountModel.created_at))],
        "posts": [{**_serialize_job(j), "asset_id": j.input_assets[0], "platform": j.params["platform"], "account_name": names.get(j.params["account"], "已移除的账号"), "title": j.params["title"], "schedule": j.params.get("schedule")} for j in posts],
    }


class AccountReq(BaseModel):
    platform: str
    name: str = Field(min_length=1, max_length=40)


@router.post("/accounts")
async def add_account(req: AccountReq, db: Session = Depends(get_db)):
    platform = _platforms().get(req.platform)
    if platform is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_platform", "message": "还不能发到这个平台"})
    able = select(QualificationModel.device_uuid).where(QualificationModel.task_type == KIND, QualificationModel.enabled.is_(True))
    online = [w for w in db.scalars(select(WorkerModel).where(WorkerModel.gpu_uuid.in_(able))) if production.is_online(w)]
    if not online:
        raise HTTPException(status_code=409, detail={"code": "no_machine", "message": "负责发布的后台服务没有在运行"})
    here = min(online, key=lambda w: not (w.id == "local" or socket.gethostname() in w.id))  # 登录状态尽量留在主控这台电脑上
    if platform["login"] == "headed":  # 要弹出平台自己的登录窗口，只能在配置里指定的那台有桌面的电脑上
        here = next((w for w in online if w.id == load_config("publish.json")["window_worker_id"]), None)
        if here is None:
            raise HTTPException(status_code=409, detail={"code": "no_window", "message": f"{platform['name']}要在电脑上弹出窗口登录，还没有指定用哪台电脑，或者那台没有开着"})
    account = PublishAccountModel(platform=req.platform, name=req.name.strip(), worker_id=here.id)
    db.add(account)
    db.flush()
    await _start(db, account, {"mode": "login", "login": platform["login"]})
    return _show(db, account)


def _account(db: Session, account_id: str) -> PublishAccountModel:
    account = db.get(PublishAccountModel, account_id)
    if account is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "这个账号已经移除了"})
    return account


@router.post("/accounts/{account_id}/login")
async def login_again(account_id: str, db: Session = Depends(get_db)):
    account = _account(db, account_id)
    if _show(db, account)["state"] != "waiting":
        await _start(db, account, {"mode": "login", "login": _platforms()[account.platform]["login"]})
    return _show(db, account)


@router.delete("/accounts/{account_id}")
async def remove_account(account_id: str, db: Session = Depends(get_db)):
    """连同那台电脑上存的登录状态一起删。"""
    account = _account(db, account_id)
    for job in _jobs(db, account=account.id):
        await production.cancel_job(db, job, "账号移除了")
    await _start(db, account, {"mode": "forget"})
    db.delete(account)
    db.commit()
    return {"deleted": account_id}


class CopyReq(BaseModel):
    project_id: str
    account_ids: list[str] = Field(default_factory=list)
    want: str = Field(default="", max_length=100_000)


@router.post("/copy")
def write_copy(req: CopyReq, db: Session = Depends(get_db)):
    """照剧本写标题、正文和话题，用户改过再发。"""
    project = db.get(ProjectModel, req.project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    platforms = _platforms()
    chosen = [platforms[_account(db, a).platform] for a in req.account_ids]
    context = {"片名": project.title, "剧本": {k: v for k, v in (project.script_data or {}).items() if k != "sheets"}}
    answer = ask_ai("publish_copy", context, req.want, limit=json.dumps({p["name"]: p["title"] for p in chosen}, ensure_ascii=False))
    return {**answer, "tags": [t.lstrip("#").strip() for t in answer["tags"]]}


class CoverReq(BaseModel):
    asset_id: str
    at: float = Field(ge=0)


@router.post("/cover")
def cover(req: CoverReq, db: Session = Depends(get_db)):
    frame = take_frame(db, _film(db, req.asset_id), req.at)
    db.commit()
    return {"asset_id": frame.id}


def _film(db: Session, asset_id: str) -> AssetModel:
    asset = db.get(AssetModel, asset_id)
    if asset is None or not asset.mime.startswith("video/"):
        raise HTTPException(status_code=422, detail={"code": "not_a_film", "message": "先选一条视频"})
    return asset


class Post(BaseModel):
    account_id: str
    title: str = Field(min_length=1, max_length=200)
    desc: str = Field(default="", max_length=2000)
    tags: list[str] = Field(default_factory=list, max_length=20)


class PublishReq(BaseModel):
    asset_id: str
    project_id: str = ""
    cover_id: str = ""
    schedule: datetime | None = None  # 用户电脑上的本地时间
    posts: list[Post] = Field(min_length=1, max_length=30)
    again: bool = False


@router.post("")
async def publish(req: PublishReq, db: Session = Depends(get_db)):
    """用户点了“发布”才走到这里。先全部核对完，再一个账号一个任务发出去。"""
    film = _film(db, req.asset_id)
    project = db.get(ProjectModel, film.project_id)
    ready = quality.delivery(db, project) if project else None
    if ready and ready["asset_id"] == film.id and ready["state"] not in {"ok", "seen"}:
        raise HTTPException(status_code=409, detail={"code": "not_ready", "message": "这条成片还不能交付：" + ("；".join(ready["reasons"]) or "正在检查，等查完")})
    config, platforms = load_config("publish.json")["schedule"], _platforms()
    when = req.schedule.replace(tzinfo=None) if req.schedule else None
    if when and not timedelta(hours=config["after_hours"]) <= when - datetime.now() <= timedelta(days=config["within_days"]):
        raise HTTPException(status_code=422, detail={"code": "bad_time", "message": f"定时要在 {config['after_hours']} 小时以后、{config['within_days']} 天以内"})
    todo = []
    for post in req.posts:
        account = _account(db, post.account_id)
        p = platforms[account.platform]
        if _show(db, account)["state"] != "ready":
            raise HTTPException(status_code=409, detail={"code": "not_logged_in", "message": f"{p['name']}“{account.name}”还没登录"})
        if p["title"] is not None and len(post.title.strip()) > p["title"]:  # null 是配置里写明没有上限的平台
            raise HTTPException(status_code=422, detail={"code": "title_too_long", "message": f"{p['name']}的标题最多 {p['title']} 个字"})
        if when and not p["schedule"]:
            raise HTTPException(status_code=422, detail={"code": "no_schedule", "message": f"{p['name']}不能定时，去掉它或者改成现在发"})
        sent = [j for j in _jobs(db, account=account.id, mode="post") if j.input_assets[0] == film.id and j.state not in {"failed", "cancelled"}]
        if sent and not req.again:
            raise HTTPException(status_code=409, detail={"code": "already_sent", "message": f"这条片子已经发过{p['name']}“{account.name}”了"})
        todo.append((account, {"mode": "post", "title": post.title.strip(), "desc": post.desc.strip(), "tags": ",".join(t.replace(",", " ").strip().lstrip("#") for t in post.tags if t.strip()), "schedule": when.strftime("%Y-%m-%d %H:%M") if when else ""}, [film.id, *([req.cover_id] if req.cover_id and p["cover"] else [])]))
    return {"items": [_serialize_job(await _start(db, account, params, project_id=req.project_id or "desk", asset_ids=files)) for account, params, files in todo]}
