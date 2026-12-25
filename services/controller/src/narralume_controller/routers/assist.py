"""跟导演对话：多个会话、点名素材、改动先看差别，逐条采用、拒绝、撤销。

AI 只写想怎么改，改动由这里按固定的几种做；每条都记着动手之前的样子，能单独退回去。
"""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import delete, desc, select
from sqlalchemy.orm import Session

from adapters.ai_director import DirectorError

from .. import production
from ..db import get_db
from ..helpers import _rows, assert_expected_revision, drop_shot, emit_event, record_revision, sync_timeline
from ..models import AgentPlanModel, AgentSessionModel, AssetModel, CastModel, JobModel, ProjectModel, ShotModel, TakeModel
from .cast import _brief as cast_brief
from .core_v1 import TakeCreateReq, _serialize_shot, create_shot_take

router = APIRouter(prefix="/api/v1/agent", tags=["assist"])


def _get(db: Session, model: Any, key: str, name: str) -> Any:
    row = db.get(model, key)
    if row is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"{name}不存在"})
    return row


def _shots(db: Session, project_id: str) -> list[ShotModel]:
    return list(db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)))


def _talk(db: Session, sess: AgentSessionModel) -> dict[str, Any]:
    """方案和改动现在的状态以计划里记的为准，换个窗口打开也看得到采用了哪些。"""
    plans = {p.id: p.proposals for p in db.scalars(select(AgentPlanModel).where(AgentPlanModel.session_id == sess.id))}
    messages = [{**m, "proposals": [i for i in plans.get(m.get("plan_id"), []) if i["pick"]], "changes": [i for i in plans.get(m.get("plan_id"), []) if not i["pick"]]} for m in sess.messages or []]
    first = next((m["text"] for m in messages if m["role"] == "user"), "")
    return {"id": sess.id, "project_id": sess.project_id, "mode": sess.mode, "title": first.splitlines()[0][:24] if first else "新的对话", "messages": messages, "created_at": sess.created_at.isoformat()}


# 37. POST /api/v1/agent/sessions
class AgentSessionCreateReq(BaseModel):
    project_id: str
    mode: str = "assisted"
    fresh: bool = False  # 另开一个对话；不然接着最近那个聊
    idempotency_key: str | None = None


@router.post("/sessions")
def create_agent_session(req: AgentSessionCreateReq, db: Session = Depends(get_db)):
    _get(db, ProjectModel, req.project_id, "项目")
    sess = db.scalar(select(AgentSessionModel).where(AgentSessionModel.project_id == req.project_id, AgentSessionModel.mode == req.mode).order_by(desc(AgentSessionModel.created_at)).limit(1))
    if sess is None or (req.fresh and sess.messages):
        sess = AgentSessionModel(project_id=req.project_id, mode=req.mode, messages=[])
        db.add(sess)
        db.commit()
    return _talk(db, sess)


@router.get("/sessions")
def list_agent_sessions(project_id: str, db: Session = Depends(get_db)):
    rows = db.scalars(select(AgentSessionModel).where(AgentSessionModel.project_id == project_id).order_by(desc(AgentSessionModel.created_at)))
    return {"items": [{k: v for k, v in _talk(db, s).items() if k != "messages"} for s in rows]}


@router.get("/sessions/{session_id}")
def get_agent_session(session_id: str, db: Session = Depends(get_db)):
    return _talk(db, _get(db, AgentSessionModel, session_id, "对话"))


@router.delete("/sessions/{session_id}")
def delete_agent_session(session_id: str, db: Session = Depends(get_db)):
    """只删对话，已经采用的改动、镜头和素材都留着。"""
    db.delete(_get(db, AgentSessionModel, session_id, "对话"))
    db.execute(delete(AgentPlanModel).where(AgentPlanModel.session_id == session_id))
    db.commit()
    return {"deleted": session_id}


class Mention(BaseModel):
    kind: Literal["shot", "sheet", "cast", "asset"]
    id: str
    name: str


def _resolve(db: Session, project: ProjectModel, m: Mention) -> dict[str, Any]:
    """点名的东西落到具体哪个文件、哪一版，之后换了版本也知道当时说的是哪个。"""
    asset_id: str | None = m.id
    extra: dict[str, Any] = {}
    if m.kind == "shot":
        shot = _get(db, ShotModel, m.id, m.name)
        extra = {"shot": shot.order_index, "take": shot.selected_take_id}
        asset_id = shot.preview_url.split("/")[-2] if shot.preview_url else None
    elif m.kind == "sheet":
        sheet = (project.script_data or {}).get("sheets", {}).get(m.id)
        if sheet is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"项目里没有“{m.name}”"})
        extra, asset_id = {"prompt": sheet["prompt"]}, sheet.get("asset_id")
    elif m.kind == "cast":
        cast = _get(db, CastModel, m.id, m.name)
        extra, asset_id = {"description": cast.request.get("description", "")}, cast_brief(cast)["cover"]
    asset = db.get(AssetModel, asset_id) if asset_id else None
    if m.kind == "asset" and asset is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"素材“{m.name}”不存在"})
    return {**m.model_dump(), **extra, "asset": asset.id if asset else None, "version": asset.sha256 if asset else None, "type": asset.mime if asset else None}


# 38. POST /api/v1/agent/sessions/{session_id}/messages
class AgentMessageReq(BaseModel):
    text: str = Field(min_length=1, max_length=100_000)
    after_shot_id: str | None = None
    mentions: list[Mention] = Field(default_factory=list, max_length=500)
    idempotency_key: str | None = None


SHOT_FIELDS = ("title", "description", "prompt", "references", "seconds")


def _plan_items(db: Session, project: ProjectModel, answer: dict[str, Any], mentioned: list[dict[str, Any]], after: ShotModel | None) -> list[dict[str, Any]]:
    """把 AI 说的“第几个镜头”换成镜头本身，并记下现在的样子好对照。"""
    shots, fps = _shots(db, project.id), production.project_fps(project)
    sheets, named = (project.script_data or {}).get("sheets", {}), {m["name"]: m["asset"] for m in mentioned if m["asset"]}
    wanted = [{**p, "do": "add", "why": p["camera_plan"], "pick": True, "after": after.order_index if after else len(shots)} for p in answer["proposals"]] + [{**c, "pick": False} for c in answer["changes"]]
    items = []
    for n, w in enumerate(wanted, 1):
        item = {k: w[k] for k in ("do", "why", "pick", "title", "description", "prompt", "seconds", "camera_plan") if k in w} | {"option_id": f"opt-{n}", "state": "pending"}
        if "references" in w:
            item["references"] = [r if r in sheets else named[r] for r in w["references"] if r in sheets or r in named]
        if "seconds" in w:
            item["duration_frames"] = round(w["seconds"] * fps)
        if w["do"] == "rename":
            asset = db.get(AssetModel, w["asset"])
            if asset is None:
                continue
            item |= {"asset_id": asset.id, "was": {"title": asset.original_name}}
        if "shot" in w and w["do"] != "rename":
            if w["shot"] > len(shots):
                continue
            shot = shots[w["shot"] - 1]
            now = {"title": shot.title, "description": shot.camera.get("summary", ""), "prompt": shot.prompt, "references": shot.camera.get("references", []), "seconds": float(shot.duration_frames / fps)}
            item |= {"shot_id": shot.id, "number": w["shot"], "shot_title": shot.title, "was": {k: v for k, v in now.items() if k in item}}
        if "after" in w:
            before = shots[: w["after"]]
            item |= {"after_shot_id": before[-1].id if before else None, "after_number": len(before), "after_title": before[-1].title if before else ""}
        items.append(item)
    return items


@router.post("/sessions/{session_id}/messages")
async def send_agent_message(session_id: str, req: AgentMessageReq, db: Session = Depends(get_db)):
    sess = _get(db, AgentSessionModel, session_id, "对话")
    proj = _get(db, ProjectModel, sess.project_id, "项目")
    mentioned = [_resolve(db, proj, m) for m in req.mentions]
    base = production.director_context(db, proj)
    after = db.get(ShotModel, req.after_shot_id) if req.after_shot_id else None
    assets = db.scalars(select(AssetModel).where(AssetModel.project_id == proj.id).order_by(desc(AssetModel.created_at)).limit(80))
    context = {
        **base,
        "assets": [{"asset": a.id, "name": a.original_name, "type": a.mime} for a in assets],
        "mentioned": mentioned,
        "after_shot": after.order_index if after else len(base["shots"]),
        "conversation": [{"role": m["role"], "text": m["text"]} for m in (sess.messages or [])[-12:]],
    }
    d = production.director(proj.id)
    ok_egress, egress_reason = production.egress_allowed(proj, d.cfg["active"])
    if not ok_egress:
        emit_event(db, "egress.blocked", {"entry": "assist", "provider_id": d.cfg["active"], "reason": egress_reason}, project_id=proj.id)
        db.commit()
        raise HTTPException(
            status_code=403,
            detail={
                "code": "egress_blocked",
                "message": egress_reason,
                "route": "manual_handoff",
                "handoff_endpoint": f"/api/v1/projects/{proj.id}/director/handoff",
            },
        )
    try:
        answer = await asyncio.to_thread(d.consult, "assist", d.question("assist", context, req.text), production.director_dir(proj))
    except (DirectorError, ValueError) as exc:
        raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc
    db.expire_all()  # 导演想的时候用户可能已经改过
    items = _plan_items(db, proj, answer, mentioned, after)
    route = {"route_source": f"official_cli:{d.cfg['active']}", "skill_refs": [d.cfg["assist"]["skill"]]}
    plan = AgentPlanModel(session_id=sess.id, project_id=sess.project_id, proposals=items, diff_preview=route)
    db.add(plan)
    db.flush()
    stamp = datetime.now(timezone.utc).isoformat()
    sess.messages = [*(sess.messages or []), {"role": "user", "text": req.text, "mentions": mentioned, "ts": stamp}, {"role": "director", "text": answer["reply"], "plan_id": plan.id, **route, "ts": stamp}]
    db.commit()
    if (proj.settings or {}).get("assist_auto"):  # 用户选了“直接改”：改动马上做，每条仍能撤销
        for item in items:
            if not item["pick"]:
                try:
                    await _apply(db, proj, plan, item["option_id"])
                except HTTPException as exc:
                    db.rollback()
                    _mark(plan, item["option_id"], error=exc.detail["message"])
                    db.commit()
    return _talk(db, sess)


def _mark(plan: AgentPlanModel, item_id: str, **change: Any) -> dict[str, Any]:
    items = json.loads(json.dumps(plan.proposals))
    item = next((i for i in items if i["option_id"] == item_id), None)
    if item is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这一条"})
    item.update(change)
    plan.proposals = items
    plan.applied = any(i["state"] == "applied" for i in items)
    return item


def _settle(db: Session, project: ProjectModel, shots: list[ShotModel], command: str, delta: dict[str, Any]) -> str:
    for i, s in enumerate(shots, 1):
        s.order_index = i
    db.flush()
    sync_timeline(project, shots)
    return record_revision(db, project, command, delta).id


async def _apply(db: Session, project: ProjectModel, plan: AgentPlanModel, item_id: str) -> dict[str, Any]:
    item = _mark(plan, item_id)
    if item["state"] == "applied":
        raise HTTPException(status_code=409, detail={"code": "already_applied", "message": "这一条已经采用了"})
    do, delta = item["do"], {"plan_id": plan.id, "item": item_id}
    if do == "rename":
        asset = _get(db, AssetModel, item["asset_id"], "素材")
        before: dict[str, Any] = {"name": asset.original_name}
        asset.original_name = item["title"]
        _mark(plan, item_id, state="applied", before=before, error=None)
        db.commit()
        return item
    shots = _shots(db, project.id)
    shot = next((s for s in shots if s.id == item.get("shot_id")), None)
    if do != "add" and shot is None:
        raise HTTPException(status_code=409, detail={"code": "shot_gone", "message": "这个镜头已经不在了"})
    if shot and shot.locked and do not in ("lock", "unlock"):
        raise HTTPException(status_code=409, detail={"code": "locked", "message": f"“{shot.title}”锁着，先解锁再改"})
    if do == "make":
        made = await create_shot_take(project.id, shot.id, TakeCreateReq(), db)
        _mark(plan, item_id, state="applied", before={"job_id": made["job"]["id"]}, error=None)
        db.commit()
        return item
    before = {"at": shots.index(shot), "shot": _rows(db, select(ShotModel).where(ShotModel.id == shot.id)), "takes": _rows(db, select(TakeModel).where(TakeModel.shot_id == shot.id))} if shot else {}
    if do in ("add", "move"):
        rest = [s for s in shots if s is not shot]
        at = next((i for i, s in enumerate(rest, 1) if s.id == item["after_shot_id"]), 0 if item["after_shot_id"] is None else len(rest))
        near = rest[at - 1] if at else rest[0] if rest else None
        if do == "add":
            shot = ShotModel(
                project_id=project.id,
                title=item["title"],
                duration_frames=item["duration_frames"],
                prompt=item["prompt"],
                camera={"summary": item.get("description", ""), "plan": item.get("camera_plan", ""), "references": item.get("references", []), "place": near.camera.get("place", "") if near else ""},
                status="storyboard_ready",
            )
            db.add(shot)
        shot.scene_id = near.scene_id if near else "scene-01"
        rest.insert(at, shot)
        shots = rest
    elif do == "delete":
        shots.remove(shot)
        drop_shot(db, shot)
    elif do == "change":
        for field in ("title", "prompt", "duration_frames"):
            if field in item:
                setattr(shot, field, item[field])
        shot.camera = {**shot.camera, **({"summary": item["description"]} if "description" in item else {}), **({"references": item["references"]} if "references" in item else {})}
    else:
        shot.locked = do == "lock"
    db.flush()
    revision = _settle(db, project, shots, "agent.apply_plan", {**delta, "shot_title": item.get("title") or item.get("shot_title", "")})
    item = _mark(plan, item_id, state="applied", before=before, shot_id=shot.id, revision=revision, error=None)
    db.commit()
    return item


async def _undo(db: Session, project: ProjectModel, plan: AgentPlanModel, item_id: str) -> None:
    """只退这一条，后来做的别的改动不受影响。"""
    item = _mark(plan, item_id)
    if item["state"] != "applied":
        raise HTTPException(status_code=409, detail={"code": "not_applied", "message": "这一条还没有采用，不用撤销"})
    before = item["before"]
    if item["do"] == "rename":
        _get(db, AssetModel, item["asset_id"], "素材").original_name = before["name"]
    elif item["do"] == "make":
        await production.cancel_job(db, _get(db, JobModel, before["job_id"], "任务"), "撤销了导演的改动")
    else:
        shots = _shots(db, project.id)
        now = next((s for s in shots if s.id == item["shot_id"]), None)
        rest = [s for s in shots if s is not now]
        if before:
            back = db.merge(ShotModel(**before["shot"][0]))
            for take in before["takes"]:
                db.merge(TakeModel(**take))
            rest.insert(before["at"], back)
        elif now:
            drop_shot(db, now)
        db.flush()
        _settle(db, project, rest, "agent.undo", {"plan_id": plan.id, "item": item_id})
    _mark(plan, item_id, state="pending", before=None)
    db.commit()


# 39. POST /api/v1/agent/plans/{plan_id}/preview
class PlanPreviewReq(BaseModel):
    expected_revision: str | None = None
    option_id: str | None = None


@router.post("/plans/{plan_id}/preview")
def preview_agent_plan(plan_id: str, req: PlanPreviewReq, db: Session = Depends(get_db)):
    """动手之前看清楚：会动哪几处、原来是什么、要不要用显卡。"""
    plan = _get(db, AgentPlanModel, plan_id, "方案")
    assert_expected_revision(_get(db, ProjectModel, plan.project_id, "项目"), req.expected_revision)
    diff = [i for i in plan.proposals if req.option_id in (None, i["option_id"])]
    return {"plan_id": plan.id, "diff": diff, "estimates": {"renders": sum(i["do"] == "make" for i in diff), "requires_human_approval": True}}


# 40. POST /api/v1/agent/plans/{plan_id}/apply
class PlanApplyReq(BaseModel):
    expected_revision: str | None = None
    approval_id: str
    option_id: str
    idempotency_key: str | None = None


@router.post("/plans/{plan_id}/apply")
async def apply_agent_plan(plan_id: str, req: PlanApplyReq, db: Session = Depends(get_db)):
    plan = _get(db, AgentPlanModel, plan_id, "方案")
    proj = _get(db, ProjectModel, plan.project_id, "项目")
    assert_expected_revision(proj, req.expected_revision)
    item = await _apply(db, proj, plan, req.option_id)
    shot = db.get(ShotModel, item.get("shot_id") or "")
    return {"item": item, "revision": {"id": proj.current_revision}, "shot": _serialize_shot(shot) if shot else None}


@router.post("/plans/{plan_id}/items/{item_id}/{action}")
async def decide_agent_plan(plan_id: str, item_id: str, action: Literal["reject", "undo", "reopen"], db: Session = Depends(get_db)):
    plan = _get(db, AgentPlanModel, plan_id, "方案")
    if action == "undo":
        await _undo(db, _get(db, ProjectModel, plan.project_id, "项目"), plan, item_id)
    else:
        if _mark(plan, item_id)["state"] == "applied":
            raise HTTPException(status_code=409, detail={"code": "already_applied", "message": "这一条已经采用了，要退回请点撤销"})
        _mark(plan, item_id, state="rejected" if action == "reject" else "pending")
        db.commit()
    return {"items": plan.proposals}
