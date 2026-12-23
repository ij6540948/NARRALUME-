"""各环节工具箱的接口：看有什么、选哪个、新建、上传、改、恢复旧版、导出、删除。"""
from __future__ import annotations

import tempfile
from pathlib import Path
from typing import Any, Literal
from urllib.parse import quote

import jsonschema
from fastapi import APIRouter, Depends, HTTPException, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.ai_director import DirectorError
from adapters.route_admission import allowed_pools_for_task

from .. import loras, model_library, production, toolbox
from ..db import get_db
from ..helpers import load_config
from ..models import JobModel, ProjectModel, ShotModel, ToolboxItemModel

router = APIRouter(prefix="/api/v1/toolbox", tags=["toolbox"])


def _item(db: Session, item_id: str) -> ToolboxItemModel:
    item = db.get(ToolboxItemModel, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "已经没有这一份了"})
    return item


def _card(item: ToolboxItemModel) -> dict[str, Any]:
    v = toolbox.now(item)
    state = {"recognized": bool(v.get("slots")), "missing": v.get("missing") or [], "official": any(x.get("from") for x in item.versions), "files": len(v.get("models") or []) - len(v.get("missing") or [])} if item.kind == "workflow" else {}
    return {"id": item.id, "kind": item.kind, "name": item.name, "updated_at": item.updated_at.isoformat(), "versions": len(item.versions), "current": item.current, **state}


def _full(db: Session, item: ToolboxItemModel) -> dict[str, Any]:
    v = toolbox.now(item)
    out = {**_card(item), "stage": item.stage, "history": [{"version": i, "at": x["at"], "note": x["note"]} for i, x in enumerate(item.versions)]}
    if item.kind == "lora":
        return {**out, "lora": v["body"]}
    if item.kind != "workflow":
        return {**out, "body": v["body"]}
    job = db.get(JobModel, v["job_id"]) if v.get("job_id") else None
    checking = {"state": job.state, "detail": job.wait_reason or ""} if job and not v.get("slots") else None
    names = load_config("toolbox.json")["media"]
    return {**out, "slots": v.get("slots") or [], "fill": v.get("fill"), "fields": {k: f["name"] for k, f in toolbox.fields(item.stage).items()}, "media": {k: m["name"] for k, m in names.items()}, "checking": checking}


def _stage(db: Session, stage_id: str, project_id: str) -> dict[str, Any]:
    spec, engines = toolbox.stage(stage_id), load_config("generation_workflows.json")["engines"]
    picked, shared = toolbox.choice(db, project_id, stage_id), toolbox.choice(db, "", stage_id)
    cards = [_card(i) for i in [*(i for i in toolbox.items(db, stage_id) if i.kind != "lora"), *loras.items(db, stage_id)]]
    here = {c["id"] for c in cards}
    return {
        "id": spec["id"],
        "name": spec["name"],
        "writing": "path" in spec,
        "kinds": toolbox.kinds(spec),
        "models": toolbox.models(spec),
        "engines": [{"id": k, **{f: engines[k][f] for f in ("name", "upstream", "good_for")}} for k in toolbox.engines_of(toolbox.flows(stage_id))],
        "items": cards,
        "choice": {
            "model": toolbox.picked_model(spec, picked),
            "prompt": picked.get("prompt") if picked.get("prompt") in here else "",
            "workflow": picked.get("workflow") if picked.get("workflow") in here else "",
            "skills": [s for s in picked.get("skills", []) if s in here],
            "loras": [s for s in picked.get("loras", []) if s in here],
            "only_mine": bool(picked.get("only_mine")),
            "engine": picked.get("engine", ""),
        },
        "own": picked is not shared and bool(project_id) and picked != shared,
    }


@router.get("")
def list_stages(project_id: str = "", db: Session = Depends(get_db)):
    return {"groups": [{"id": g["id"], "name": g["name"], "stages": [_stage(db, s["id"], project_id) for s in g["stages"]]} for g in toolbox.groups()]}


@router.get("/stages/{stage_id}")
def get_stage(stage_id: str, project_id: str = "", db: Session = Depends(get_db)):
    spec, names = toolbox.stage(stage_id), load_config("generation_workflows.json")["model_names"]
    own = {"prompt": toolbox.default_prompt(spec), "skills": production.director().methods_of(spec["path"]) if "path" in spec else [], "workflows": [{"template": e["template"], "model": names.get(e["model"], e["model"])} for e in {e["template"]: e for e in toolbox.flows(stage_id) if "engine" not in e}.values()]}
    return {**_stage(db, stage_id, project_id), "builtin": own}


class ChoiceReq(BaseModel):
    project_id: str = ""
    follow: bool = False  # 这部片子不再单独设置，跟着大家用
    model: str = Field(default="", max_length=80, pattern=r"^[\w.:/\[\]-]*$")
    prompt: str = ""
    workflow: str = ""
    skills: list[str] = Field(default_factory=list, max_length=500)
    loras: list[str] = Field(default_factory=list, max_length=500)
    only_mine: bool = False
    engine: str = Field(default="", max_length=20)


@router.put("/stages/{stage_id}/choice")
def put_choice(stage_id: str, req: ChoiceReq, db: Session = Depends(get_db)):
    toolbox.choose(db, req.project_id, stage_id, None if req.follow else req.model_dump(exclude={"project_id", "follow"}))
    db.commit()
    return get_stage(stage_id, req.project_id, db)


async def _recognize(db: Session, item: ToolboxItemModel) -> None:
    """请一台能做这个环节的电脑认一遍：能往哪里填、还缺哪些模型。没有电脑在线就先存着，之后再认。"""
    if item.kind != "workflow" or toolbox.now(item).get("slots"):
        return
    machines = production.online_workers(db, allowed_pools_for_task(item.stage))
    if not machines:
        return
    job = production.add_job(db, "toolbox", "workflow.check", {"worker_id": machines[0].id, "item": item.id, "version": item.current, "template": toolbox.now(item).get("template", ""), "workflow": {"id": item.id, "version": item.current}})
    versions = [dict(v) for v in item.versions]
    versions[item.current]["job_id"] = job.id
    item.versions = versions
    db.commit()
    await production.launch_job(db, job)


class NewItemReq(BaseModel):
    kind: Literal["prompt", "skill", "workflow"]
    name: str = Field(min_length=1, max_length=80)
    body: str = ""
    template: str = ""  # 从自带的工作流复制一份


@router.post("/stages/{stage_id}/items")
async def new_item(stage_id: str, req: NewItemReq, db: Session = Depends(get_db)):
    known = {e["template"]: e for e in toolbox.flows(stage_id) if "engine" not in e}
    if req.kind == "workflow" and req.template not in known:
        raise HTTPException(status_code=422, detail={"code": "unknown_template", "message": "没有这份自带的工作流"})
    if req.kind == "workflow":
        e = known[req.template]
        item = toolbox.add(db, stage_id, "workflow", req.name, {"nodes": []}, "从自带的复制")
        item.versions = [{**item.versions[0], "template": req.template, "fill": {k: e[k] for k in ("slots", "inputs", "more_inputs", "set", "also", "drop_with", "min_inputs") if k in e}}]
    else:
        item = toolbox.add(db, stage_id, req.kind, req.name, req.body)
    db.commit()
    await _recognize(db, item)
    return _full(db, item)


class LibraryReq(BaseModel):
    template: str = Field(min_length=1, max_length=200)


@router.post("/stages/{stage_id}/library")
async def add_from_library(stage_id: str, req: LibraryReq, db: Session = Depends(get_db)):
    """从官方模型库加一个模型到这个环节，有显卡电脑在线就马上认一遍、看还缺什么。"""
    item = model_library.bring(db, stage_id, req.template)
    db.commit()
    await _recognize(db, item)
    return _full(db, item)


@router.post("/items/{item_id}/renew")
async def renew_item(item_id: str, db: Session = Depends(get_db)):
    item = _item(db, item_id)
    changed = model_library.renew(db, item)
    db.commit()
    await _recognize(db, item)
    return {**_full(db, item), "changed": changed}


@router.post("/stages/{stage_id}/upload")
async def upload_item(stage_id: str, file: UploadFile, kind: Literal["prompt", "skill", "workflow"] = "prompt", db: Session = Depends(get_db)):
    limit = load_config("toolbox.json")["max_upload_mb"]
    raw = await file.read(limit * 1024 * 1024 + 1)
    if len(raw) > limit * 1024 * 1024:
        raise HTTPException(status_code=413, detail={"code": "too_big", "message": f"文件不能超过 {limit} 兆"})
    item = toolbox.bring_in(db, stage_id, kind, file.filename or "", raw)
    db.commit()
    await _recognize(db, item)
    return _full(db, item)


@router.get("/items/{item_id}")
def get_item(item_id: str, db: Session = Depends(get_db)):
    return _full(db, _item(db, item_id))


class EditItemReq(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    body: str | None = None
    note: str = Field(default="改了内容", max_length=100_000)
    words: str | None = Field(default=None, max_length=100_000)
    strength: float | None = Field(default=None, ge=-100, le=100)
    slots: dict[str, str] | None = None
    inputs: dict[str, list[str]] = Field(default_factory=dict)


@router.put("/items/{item_id}")
def edit_item(item_id: str, req: EditItemReq, db: Session = Depends(get_db)):
    item = _item(db, item_id)
    if req.name is not None:
        item.name = req.name.strip()
    if req.body is not None and req.body != toolbox.now(item)["body"]:
        toolbox.save(item, req.body, req.note)
    if item.kind == "lora" and (tuned := {k: v for k in ("words", "strength") if (v := getattr(req, k)) is not None}):
        toolbox.save(item, {**toolbox.now(item)["body"], **tuned}, "改了用法")
    if req.slots is not None:
        toolbox.refill(item, req.slots, req.inputs)
    db.commit()
    return _full(db, item)


@router.get("/items/{item_id}/versions/{version}")
def get_version(item_id: str, version: int, db: Session = Depends(get_db)):
    item = _item(db, item_id)
    if not 0 <= version < len(item.versions) or item.kind == "workflow":
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这一版"})
    return {"body": item.versions[version]["body"]}


class RestoreReq(BaseModel):
    version: int


@router.post("/items/{item_id}/restore")
def restore_item(item_id: str, req: RestoreReq, db: Session = Depends(get_db)):
    item = _item(db, item_id)
    toolbox.restore(item, req.version)
    db.commit()
    return _full(db, item)


@router.post("/items/{item_id}/recognize")
async def recognize_item(item_id: str, db: Session = Depends(get_db)):
    item = _item(db, item_id)
    if not production.online_workers(db, allowed_pools_for_task(item.stage)):
        raise HTTPException(status_code=409, detail={"code": "no_machine", "message": "要有一台能做这个环节的显卡电脑在线，才能认工作流"})
    await _recognize(db, item)
    return _full(db, item)


@router.post("/items/{item_id}/download")
async def download_missing(item_id: str, db: Session = Depends(get_db)):
    """把这份工作流缺的模型下到认它的那台电脑上。"""
    v = toolbox.now(_item(db, item_id))
    files = [f for f in v.get("missing") or [] if f.get("url")]
    if not files:
        raise HTTPException(status_code=409, detail={"code": "nothing_to_download", "message": "没有能自动下载的缺失模型"})
    job = production.add_job(db, "system", "model.download", {"worker_id": v["worker_id"], "files": files}, budget={"gpu_seconds": 7 * 24 * 3600})
    db.commit()
    await production.launch_job(db, job)
    return {"job_id": job.id}


@router.get("/items/{item_id}/export")
def export_item(item_id: str, db: Session = Depends(get_db)):
    item = _item(db, item_id)
    return JSONResponse(toolbox.package(item), headers={"content-disposition": f"attachment; filename*=UTF-8''{quote(item.name)}.json"})


@router.delete("/items/{item_id}")
def delete_item(item_id: str, db: Session = Depends(get_db)):
    db.delete(_item(db, item_id))
    db.commit()
    return {"deleted": item_id}


class PolishReq(BaseModel):
    body: str = Field(min_length=1)
    want: str = Field(min_length=1, max_length=100_000)


class BetterReq(BaseModel):
    kind: Literal["video", "image", "edit"]
    text: str = Field(min_length=1)
    want: str = ""
    shot_id: str = ""


@router.post("/better")
def better(req: BetterReq, db: Session = Depends(get_db)):
    """随手写的一句，照专业方法写成能直接生成的描述。给用户看，用不用、换不换回来由用户定。"""
    shot = db.get(ShotModel, req.shot_id) if req.shot_id else None
    d, about = production.director(shot.project_id if shot else "toolbox"), {}
    if shot:
        near = db.scalars(select(ShotModel).where(ShotModel.project_id == shot.project_id, ShotModel.order_index.in_((shot.order_index - 1, shot.order_index + 1))).order_by(ShotModel.order_index))
        about = {"film": production.director_context(db, db.get(ProjectModel, shot.project_id)), "this_shot": {"title": shot.title, "references": (shot.camera or {}).get("references", [])}, "next_to_it": [{"title": s.title, "prompt": s.prompt} for s in near]}
    name = f"better_{req.kind}"
    with tempfile.TemporaryDirectory() as tmp:
        try:
            return d.consult(name, d.question(name, {"text": req.text, "about": about}, req.want), Path(tmp))
        except (DirectorError, ValueError, jsonschema.ValidationError) as exc:
            raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": getattr(exc, "message", str(exc))}) from exc


@router.post("/stages/{stage_id}/polish")
def polish(stage_id: str, req: PolishReq):
    """用户说想要什么效果，AI 把这段改好给用户看，用不用由用户定。"""
    d = production.director("toolbox")
    question = d.question("polish", {"stage": toolbox.stage(stage_id)["name"], "text": req.body}, req.want)
    with tempfile.TemporaryDirectory() as tmp:
        try:
            return d.consult("polish", question, Path(tmp))
        except (DirectorError, ValueError) as exc:
            raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc
