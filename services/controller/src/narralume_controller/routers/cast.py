"""造型室接口：角色、场景、道具的设计、出图、挑选、配声音，以及请进片子。"""
from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from .. import casting, production
from ..db import get_db
from ..helpers import load_config, record_revision
from ..models import CastModel, JobModel, ProjectModel
from .core_v1 import _serialize_job

router = APIRouter(prefix="/api/v1", tags=["cast"])


def _item(db: Session, cast_id: str) -> CastModel:
    item = db.get(CastModel, cast_id)
    if item is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "造型室里没有这一个"})
    return item


def _project(db: Session, project_id: str) -> ProjectModel:
    project = db.get(ProjectModel, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return project


def _brief(item: CastModel) -> dict[str, Any]:
    pictures = item.pictures or {}
    anchor = pictures.get(casting.kind_of(item)["anchor"], {})
    first = next(iter(anchor.get("all", [])), None) or next(iter(item.request["photo_ids"]), None)
    return {"id": item.id, "kind": item.kind, "name": item.name, "tags": item.tags, "cover": anchor.get("current") or first, "ready": bool(anchor.get("current")), "designed": bool(item.design), "voice_id": (item.voice or {}).get("current"), "updated_at": item.updated_at.isoformat()}


def _full(db: Session, item: CastModel) -> dict[str, Any]:
    empty = {"current": None, "all": []}
    plan = [{k: v[k] for k in ("view", "label", "ratio", "anchor", "auto", "stale")} | empty | (item.pictures or {}).get(v["view"], {}) for v in casting.views(item)]
    jobs = db.scalars(select(JobModel).where(JobModel.project_id == item.id).order_by(desc(JobModel.created_at)).limit(1000)).all()
    waiting = [j for j in jobs if j.state in production.ACTIVE_JOB_STATES or j.state == "failed"]
    return {**_brief(item), "request": item.request, "facts": casting.facts(item), "views": plan, "voice": item.voice or {}, "jobs": [_serialize_job(j) for j in waiting]}


async def _launch(db: Session, item: CastModel, jobs: list[JobModel]) -> dict[str, Any]:
    db.commit()
    for job in jobs:
        await production.launch_job(db, job)
    return _full(db, item)


@router.get("/cast/options")
def cast_options():
    cfg = load_config("cast.json")
    return {"kinds": [{k: x[k] for k in ("id", "name", "hint")} for x in cfg["kinds"]], "looks": [{"id": x["id"], "name": x["name"]} for x in casting.looks()], "default_look": cfg["default_look"], "candidates": cfg["candidates"], "voice_line": cfg["voice_line"]}


@router.get("/cast")
def list_cast(kind: str = "", db: Session = Depends(get_db)):
    rows = select(CastModel).order_by(desc(CastModel.updated_at))
    return {"items": [_brief(i) for i in db.scalars(rows.where(CastModel.kind == kind) if kind else rows)]}


class CastReq(BaseModel):
    kind: Literal["character", "scene", "prop"]
    name: str = Field(default="", max_length=128)
    description: str = Field(default="", max_length=100_000)
    photo_ids: list[str] = Field(default_factory=list, max_length=500)
    look: str = ""
    age: int = Field(default=28, ge=1, le=110)
    gender: Literal["female", "male"] = "female"


@router.post("/cast")
def create_cast(req: CastReq, db: Session = Depends(get_db)):
    if not req.description.strip() and not (req.kind == "character" and req.photo_ids):
        raise HTTPException(status_code=422, detail={"code": "nothing_given", "message": "写一句它是什么样的" + ("，或者放一张照片" if req.kind == "character" else "")})
    look = req.look or load_config("cast.json")["default_look"]
    if look not in {x["id"] for x in casting.looks()}:
        raise HTTPException(status_code=422, detail={"code": "unknown_look", "message": f"没有这种画风：{look}"})
    item = CastModel(kind=req.kind, name=req.name.strip(), request={**req.model_dump(exclude={"kind", "name"}), "description": req.description.strip(), "look": look}, voice={}, pictures={}, design={}, tags=[])
    db.add(item)
    db.commit()
    return _full(db, item)


@router.get("/cast/{cast_id}")
def get_cast(cast_id: str, db: Session = Depends(get_db)):
    return _full(db, _item(db, cast_id))


class DesignReq(BaseModel):
    description: str | None = None
    look: str | None = None
    handoff: bool = False
    answer: str = ""


@router.post("/cast/{cast_id}/design")
def design_cast(cast_id: str, req: DesignReq, db: Session = Depends(get_db)):
    """设计它的样子。写的过程边写边推给界面；没装 AI 时把要问的内容交给用户自己拿去问。"""
    item = _item(db, cast_id)
    change = {k: v for k, v in (("description", req.description), ("look", req.look)) if v is not None}
    item.request = {**item.request, **change}
    context = {"look": casting.look_of(item)["name"], "current": casting.facts(item)}
    db.commit()
    if req.handoff:
        return {"prompt": casting.question(item, context)[1]}
    casting.design(item, req.answer, context)
    db.commit()
    return _full(db, item)


class DrawReq(BaseModel):
    view: str
    count: int | None = Field(default=None, ge=1, le=500)
    say: str = Field(default="", max_length=100_000)
    based_on: str = ""
    model: str = ""


@router.post("/cast/{cast_id}/draw")
async def draw_cast(cast_id: str, req: DrawReq, db: Session = Depends(get_db)):
    item = _item(db, cast_id)
    anchor = req.view == casting.kind_of(item)["anchor"]
    count = req.count or (load_config("cast.json")["candidates"] if anchor and not req.say else 1)
    return await _launch(db, item, casting.draw(db, item, req.view, count=count, say=req.say.strip(), based_on=req.based_on, model=req.model))


class PickReq(BaseModel):
    view: str
    asset_id: str


@router.post("/cast/{cast_id}/pick")
async def pick_cast(cast_id: str, req: PickReq, db: Session = Depends(get_db)):
    item = _item(db, cast_id)
    anchor = req.view == casting.kind_of(item)["anchor"]
    for job in db.scalars(select(JobModel).where(JobModel.project_id == item.id, JobModel.state.in_(production.ACTIVE_JOB_STATES))).all():
        view = job.params["cast"]["view"]
        if view == req.view or anchor and view != casting.VOICE:  # 已经挑定，旧的候选和照旧样子画的角度不用再占显卡
            await production.cancel_job(db, job, "已经挑定了别的")
    return await _launch(db, item, casting.pick(db, item, req.view, req.asset_id))


class SpeakReq(BaseModel):
    line: str = Field(default="", max_length=100_000)
    say: str = Field(max_length=100_000)


@router.post("/cast/{cast_id}/speak")
async def speak_cast(cast_id: str, req: SpeakReq, db: Session = Depends(get_db)):
    item = _item(db, cast_id)
    if item.kind != "character" or not item.design:
        raise HTTPException(status_code=409, detail={"code": "not_ready", "message": "先把角色设计好，再配声音"})
    return await _launch(db, item, [casting.speak(db, item, req.line.strip(), req.say.strip())])


class CastEdit(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=128)
    tags: list[str] | None = None


@router.put("/cast/{cast_id}")
def edit_cast(cast_id: str, req: CastEdit, db: Session = Depends(get_db)):
    item = _item(db, cast_id)
    for key, value in req.model_dump(exclude_none=True).items():
        setattr(item, key, value)
    db.commit()
    return _full(db, item)


@router.delete("/cast/{cast_id}")
async def delete_cast(cast_id: str, db: Session = Depends(get_db)):
    """从造型室拿掉。已经请进片子里的照旧能用，图片还在素材库里。"""
    item = _item(db, cast_id)
    for job in db.scalars(select(JobModel).where(JobModel.project_id == item.id)):
        await production.cancel_job(db, job, "造型已删除")
    db.delete(item)
    db.commit()
    return {"deleted": cast_id}


class JoinReq(BaseModel):
    cast_id: str
    name: str = Field(default="", max_length=128)


@router.post("/projects/{project_id}/cast")
def join_project(project_id: str, req: JoinReq, db: Session = Depends(get_db)):
    """请进一部片。name 写片子里的名字，就顶替那个角色。"""
    item, project = _item(db, req.cast_id), _project(db, project_id)
    name = req.name.strip() or item.name
    casting.join(db, item, project, name)
    record_revision(db, project, "cast.join", {"cast_id": item.id, "name": name})
    db.commit()
    return {"name": name, "sheets": project.script_data["sheets"]}
