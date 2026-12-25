"""把成片发到用户自己的平台账号。扫码登录、上传、定时都由 social-auto-upload 在本机完成；每次发布都由用户在界面上点了才发，自动成片不会自己发。"""
from __future__ import annotations

import asyncio
import json
import socket
from datetime import datetime, timedelta
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from .. import production, quality, rights
from ..db import get_db
from ..helpers import check_idempotency, emit_event, load_config, save_idempotency
from ..models import (
    AssetModel,
    JobModel,
    ProjectModel,
    PublishAccountModel,
    QualificationModel,
    WorkerModel,
)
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
    lost = next((j for j in past if j.params["mode"] == "post" and _expired(j)), None)
    state = "new"
    if last:
        state = "ready" if last.state == "succeeded" else "expired" if last.state in {"failed", "cancelled"} else "waiting"
        if state == "ready" and lost and lost.created_at > last.created_at:
            state = "expired"
    code = next((e["picture"] for e in reversed(last.events or []) if e.get("picture")), None) if last and state == "waiting" else None
    return {"id": a.id, "platform": a.platform, "name": a.name, "state": state, "code": code, "doing": (last.events or [{}])[-1].get("log_delta") if last and state == "waiting" else None}


def _add(db: Session, account: PublishAccountModel, params: dict[str, Any], **extra: Any) -> JobModel:
    """有外部后果的事只做一遍，不自动重试，免得发重。"""
    return production.add_job(db, extra.pop("project_id", "desk"), KIND, {"platform": account.platform, "account": account.id, "worker_id": account.worker_id, **params}, budget={"retries": 1}, as_is=True, **extra)


def _expired(job: JobModel) -> bool:
    """发布工具自己说登录过期了，这一次一定没发出去。"""
    return job.state == "failed" and load_config("publish.json")["expired_says"] in (job.wait_reason or "")


def _sent(db: Session, account: PublishAccountModel, film: AssetModel) -> list[JobModel]:
    """这个账号发这条片子的全部记录；同一个文件传过两次或删了素材记录也认得。"""
    same = set(db.scalars(select(AssetModel.id).where(AssetModel.sha256 == film.sha256)))
    posts = db.scalars(select(JobModel).where(JobModel.kind == KIND, JobModel.params["account"].as_string() == account.id, JobModel.params["mode"].as_string() == "post"))
    return [j for j in posts if j.params.get("asset_sha256") == film.sha256 or (j.input_assets and j.input_assets[0] in same)]


async def _start(db: Session, account: PublishAccountModel, params: dict[str, Any], **extra: Any) -> JobModel:
    job = _add(db, account, params, **extra)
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
    now = datetime.now().astimezone()
    able = select(QualificationModel.device_uuid).where(
        QualificationModel.task_type == KIND,
        QualificationModel.enabled.is_(True),
        QualificationModel.expiry.is_(None) | (QualificationModel.expiry > now),
    )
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
    run_id: str | None = None
    variant_id: str | None = None
    locale: str = ""
    subtitle_language: str = ""
    platform_post_id: str | None = None


class PublishReq(BaseModel):
    asset_id: str
    project_id: str = ""
    cover_id: str = ""
    schedule: datetime | None = None  # 用户电脑上的本地时间
    posts: list[Post] = Field(min_length=1, max_length=30)
    again: bool = False  # 用户到平台看过了，还是要发
    seen: bool = False  # 没有检查记录的视频，用户说自己看过了
    run_id: str | None = None
    variant_id: str | None = None
    idempotency_key: str | None = None


@router.post("")
async def publish(req: PublishReq, db: Session = Depends(get_db)):
    """用户点了“发布”才走到这里。先全部核对完，再一个账号一个任务发出去。"""
    film = _film(db, req.asset_id)
    ids = {p.account_id for p in req.posts}
    if len(ids) < len(req.posts):
        raise HTTPException(status_code=422, detail={"code": "same_account", "message": "同一个账号选了两遍"})
    if req.project_id and db.get(ProjectModel, req.project_id) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if req.project_id and film.project_id not in (None, "desk", "library") and film.project_id != req.project_id:
        raise HTTPException(status_code=409, detail={"code": "project_mismatch", "message": "这条视频不属于所选项目"})
    picture = db.get(AssetModel, req.cover_id) if req.cover_id else None
    if req.cover_id and (picture is None or not picture.mime.startswith("image/")):
        raise HTTPException(status_code=422, detail={"code": "bad_cover", "message": "封面要用一张图片"})
    project = db.get(ProjectModel, film.project_id)
    rights.assert_publish_allowed(db, film, project or (db.get(ProjectModel, req.project_id) if req.project_id else None), cover_asset=picture)
    ready = quality.delivery(db, project) if project else None
    if ready and ready["asset_id"] == film.id and ready["state"] not in {"ok", "seen"}:
        raise HTTPException(status_code=409, detail={"code": "not_ready", "message": "这条成片还不能交付：" + ("；".join(ready["reasons"]) or "正在检查，等查完")})
    config, platforms = load_config("publish.json")["schedule"], _platforms()
    when = (req.schedule.astimezone().replace(tzinfo=None) if req.schedule.tzinfo else req.schedule) if req.schedule else None
    if when and not timedelta(hours=config["after_hours"]) <= when - datetime.now() <= timedelta(days=config["within_days"]):
        raise HTTPException(status_code=422, detail={"code": "bad_time", "message": f"定时要在 {config['after_hours']} 小时以后、{config['within_days']} 天以内"})
    todo, ask = [], []
    db.scalars(select(PublishAccountModel).where(PublishAccountModel.id.in_(ids)).order_by(PublishAccountModel.id).with_for_update()).all()  # 两下同时点，后一下等前一下记完再核对
    payload = req.model_dump(mode="json")
    if (cached := check_idempotency(db, "publish", req.idempotency_key, payload)) is not None:
        return {**cached, "idempotent_replay": True}
    if req.idempotency_key:
        prior_posts = db.scalars(select(JobModel).where(JobModel.kind == KIND, JobModel.params["mode"].as_string() == "post").order_by(JobModel.created_at)).all()
        keyed = [j for j in prior_posts if ((j.params or {}).get("attribution") or {}).get("client_idempotency_key") == req.idempotency_key]
        if keyed:
            want_sig = sorted((p.account_id, p.title.strip(), p.desc.strip()) for p in req.posts)
            got_sig = sorted((str((j.params or {}).get("account") or ""), str((j.params or {}).get("title") or "").strip(), str((j.params or {}).get("desc") or "").strip()) for j in keyed)
            want_sched = when.strftime("%Y-%m-%d %H:%M") if when else ""
            same_asset = all(film.id in (j.input_assets or []) or (j.params or {}).get("asset_sha256") == film.sha256 for j in keyed)
            same_sched = all(str((j.params or {}).get("schedule") or "") == want_sched for j in keyed)
            if same_asset and got_sig == want_sig and same_sched:
                return {"items": [_serialize_job(j) for j in keyed], "idempotent_replay": True}
            raise HTTPException(status_code=409, detail={"code": "idempotency_conflict", "message": "相同的 idempotency_key 已被用于不同的发布参数（素材/账号/文案/定时不一致）"})
    for post in req.posts:
        account = _account(db, post.account_id)
        p = platforms[account.platform]
        if _show(db, account)["state"] != "ready":
            raise HTTPException(status_code=409, detail={"code": "not_logged_in", "message": f"{p['name']}“{account.name}”还没登录"})
        if p["title"] is not None and len(post.title.strip()) > p["title"]:  # null 是配置里写明没有上限的平台
            raise HTTPException(status_code=422, detail={"code": "title_too_long", "message": f"{p['name']}的标题最多 {p['title']} 个字"})
        if when and not p["schedule"]:
            raise HTTPException(status_code=422, detail={"code": "no_schedule", "message": f"{p['name']}不能定时，去掉它或者改成现在发"})
        past = [] if req.again else _sent(db, account, film)
        if any(j.state not in {"failed", "cancelled"} for j in past):  # 循环完一起用 409 回给界面，带 agree
            ask.append(("already_sent", f"这条片子已经发过{p['name']}“{account.name}”了"))
        elif any(j.attempt_id and not _expired(j) for j in past):  # 有电脑领走做过，发没发成只有平台知道，问用户
            ask.append(("maybe_sent", f"上次发{p['name']}“{account.name}”没有做完，可能已经发出去了，先到平台里看一眼"))
        eff_run_id = post.run_id or req.run_id
        eff_variant_id = post.variant_id or req.variant_id
        attribution = {"run_id": eff_run_id, "variant_id": eff_variant_id, "client_idempotency_key": req.idempotency_key}
        todo.append((account, {"mode": "post", "asset_sha256": film.sha256, "title": post.title.strip(), "desc": post.desc.strip(), "tags": ",".join(t.replace(",", " ").strip().lstrip("#") for t in post.tags if t.strip()), "schedule": when.strftime("%Y-%m-%d %H:%M") if when else "", "run_id": eff_run_id, "variant_id": eff_variant_id, "attribution": attribution, "locale": post.locale, "subtitle_language": post.subtitle_language, "platform_post_id": post.platform_post_id}, [film.id, *([req.cover_id] if req.cover_id and p["cover"] else [])]))
    if ask:  # 几个账号一次说全，用户点一次头管的就是看到的这些
        raise HTTPException(status_code=409, detail={"code": ask[0][0], "agree": "again", "message": "；".join(why for _, why in ask)})
    if not (ready and ready["asset_id"] == film.id) and not req.seen:
        raise HTTPException(status_code=409, detail={"code": "not_checked", "agree": "seen", "message": "这条视频没有检查过。你从头到尾看过一遍再发"})
    jobs = [_add(db, account, params, project_id=req.project_id or "desk", asset_ids=files) for account, params, files in todo]
    emit_event(
        db,
        "publish.attribution.recorded",
        {
            "asset_id": film.id,
            "run_id": req.run_id,
            "variant_id": req.variant_id,
            "client_idempotency_key": req.idempotency_key,
            "job_ids": [j.id for j in jobs],
            "posts": [{"job_id": j.id, "platform": j.params["platform"], "run_id": j.params.get("run_id"), "variant_id": j.params.get("variant_id")} for j in jobs],
        },
        project_id=req.project_id or film.project_id,
    )
    resp = {"items": [_serialize_job(j) for j in jobs]}
    save_idempotency(db, "publish", req.idempotency_key, payload, resp)
    db.commit()
    said = await asyncio.gather(*[production.launch_job(db, j) for j in jobs], return_exceptions=True)  # 没交成的，它自己已经记下原因
    errs = [x for x in said if isinstance(x, Exception)]
    if len(errs) == len(jobs):
        raise errs[0]
    out: dict[str, Any] = {"items": [_serialize_job(j) for j in jobs], "idempotent_replay": False}
    if errs:
        out["partial_errors"] = [str(x) for x in errs]
    return out


class PublishReceiptReq(BaseModel):
    platform_post_id: str | None = None
    locale: str | None = None
    subtitle_language: str | None = None
    receipt_note: str = ""


@router.patch("/posts/{job_id}/receipt")
def update_publish_receipt(job_id: str, req: PublishReceiptReq, db: Session = Depends(get_db)):
    """回填平台返回的真实发布 ID（若平台未返回则明确保留 null 并说明需人工补录，供 F09 绑定）。"""
    job = db.get(JobModel, job_id)
    if job is None or job.kind != KIND or (job.params or {}).get("mode") != "post":
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "发布记录不存在"})
    updated = dict(job.params or {})
    updated["platform_post_id"] = req.platform_post_id.strip() if req.platform_post_id and req.platform_post_id.strip() else None
    if req.locale is not None:
        updated["locale"] = req.locale
    if req.subtitle_language is not None:
        updated["subtitle_language"] = req.subtitle_language
    if req.receipt_note:
        updated["receipt_note"] = req.receipt_note
    job.params = updated
    db.commit()
    return _serialize_job(job)
