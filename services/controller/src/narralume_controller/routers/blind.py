"""模型盲比：同一个镜头、同一句描述、同一个随机数，两个模型各拍一版；看的时候不说是谁拍的，选完再揭晓。
选得够多次以后，没有另外指定模型的镜头就用你更喜欢的那个。"""
from __future__ import annotations

import random
import uuid
from collections import defaultdict
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import model_library, production, toolbox
from ..db import get_db
from ..helpers import load_config
from ..models import ProjectModel, ShotModel, TakeModel, ToolboxItemModel

router = APIRouter(prefix="/api/v1", tags=["blind"])
DbSession = Annotated[Session, Depends(get_db)]


def _is_enabled(db: Session, model_id: str) -> bool:
    off = set(load_config("generation_workflows.json").get("off") or [])
    if model_id in off or model_id.partition("@")[0] in off:
        return False
    if model_id.startswith(model_library.WORKFLOW_MODEL_PREFIX):
        item = db.get(ToolboxItemModel, model_id.removeprefix(model_library.WORKFLOW_MODEL_PREFIX))
        if item is None or item.kind != "workflow":
            return False
        v = toolbox.now(item)
        return bool(v.get("slots")) and len(v.get("missing") or []) == 0
    return True


def _candidates(db: Session, way: str, capability: str = "video.generate") -> list[dict[str, Any]]:
    """Build dynamic enabled blind-comparison pool (preferred defaults + built-ins + dynamic library models)."""
    cfg = load_config("generation_workflows.json")
    off = set(cfg.get("off") or [])
    preferred = list((load_config("platform.json").get("blind") or {}).get("models", {}).get(way) or [])
    ordered_ids: list[str] = [m for m in preferred if _is_enabled(db, m)]
    seen = set(ordered_ids)
    for entry in cfg["capabilities"].get(capability, []):
        if entry["model"] in off:
            continue
        inputs = entry.get("inputs") or {}
        if inputs.get("video") or inputs.get("audio"):
            continue
        fits = bool(inputs.get("image")) if way == "with_references" else (not inputs)
        if not fits:
            continue
        cid = f"{entry['model']}@{entry.get('engine', 'comfyui')}"
        if cid not in seen:
            ordered_ids.append(cid)
            seen.add(cid)
    out = [{"id": m, "name": toolbox.made_with(m, db), "dynamic": False} for m in ordered_ids]
    for dyn in model_library.dynamic_models(db, capability):
        if dyn["on"] and dyn["ready"] and dyn["id"] not in seen:
            out.append({"id": dyn["id"], "name": dyn["name"], "dynamic": True})
            seen.add(dyn["id"])
    return out


def _explicit_override(db: Session, project_id: str, capability: str = "video.generate") -> dict[str, Any]:
    picked = toolbox.choice(db, project_id, capability)
    explicit = {k: picked[k] for k in ("workflow", "model", "engine") if picked.get(k)}
    return {"overridden_by_explicit": bool(explicit), "explicit_choice": explicit or None}


def _shot(db: Session, project_id: str, shot_id: str) -> ShotModel:
    shot = db.get(ShotModel, shot_id)
    if shot is None or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    return shot


def _open(db: Session, shot_id: str) -> list[TakeModel]:
    """还没选的那一组，左边在前。"""
    takes = [t for t in db.scalars(select(TakeModel).where(TakeModel.shot_id == shot_id)) if (b := (t.params or {}).get("blind")) and "vote" not in b]
    return sorted(takes, key=lambda t: t.params["blind"]["side"])


def score(db: Session, way: str) -> list[dict[str, Any]]:
    """每个模型被选中几次、比过几次。"""
    seen: dict[str, dict[str, int]] = defaultdict(lambda: {"won": 0, "same": 0, "seen": 0})
    for t in db.scalars(select(TakeModel).where(TakeModel.params["blind"]["way"].as_string() == way)):
        b = t.params["blind"]
        if "vote" in b:
            seen[b["model"]]["seen"] += 1
            seen[b["model"]]["won"] += b["vote"] == b["side"]
            seen[b["model"]]["same"] += b["vote"] == "same"
    return sorted(({"model": m, "name": toolbox.made_with(m, db), "enabled": _is_enabled(db, m), **n} for m, n in seen.items()), key=lambda r: (-r["won"] / r["seen"], -r["seen"]))


def favourite(db: Session, way: str) -> str | None:
    """比够了次数、赢得最多且当前仍在启用的模型；已停用或已删的动态模型自动退出默认。"""
    enough = load_config("platform.json")["blind"]["trust_after"]
    best = next((r for r in score(db, way) if r["seen"] >= enough and r["enabled"]), None)
    return best["model"] if best and best["won"] * 2 > best["seen"] else None


@router.get("/projects/{project_id}/shots/{shot_id}/blind")
def current(project_id: str, shot_id: str, db: DbSession):
    """只给画面和进度，严格不露模型名；若项目已显式指定模型/引擎则返回 overridden_by_explicit。"""
    shot = _shot(db, project_id, shot_id)
    way = production.shot_way(shot)
    sides = []
    for t in _open(db, shot_id):
        job = production.job_of(db, t)
        sides.append({"side": t.params["blind"]["side"], "state": job.state if job else "failed", "asset_id": t.output_asset_ids[0] if t.output_asset_ids else None, "preview_url": f"/api/v1/assets/{t.output_asset_ids[0]}/content" if t.output_asset_ids else None})
    return {
        "sides": sides,
        "models": _candidates(db, way),
        "score": score(db, way),
        "favourite": favourite(db, way),
        **_explicit_override(db, project_id),
    }


class BlindReq(BaseModel):
    models: list[str]
    quant_formats: dict[str, str] | None = None
    seed: int | None = None


@router.post("/projects/{project_id}/shots/{shot_id}/blind")
async def begin(project_id: str, shot_id: str, req: BlindReq, db: DbSession):
    shot, project = _shot(db, project_id, shot_id), db.get(ProjectModel, project_id)
    way = production.shot_way(shot)
    allowed = {m["id"] for m in _candidates(db, way)}
    if len(set(req.models)) != 2 or not set(req.models) <= allowed:
        raise HTTPException(status_code=422, detail={"code": "pick_two", "message": "挑两个不同的可用模型来比"})
    if shot.locked or _open(db, shot_id):
        raise HTTPException(status_code=409, detail={"code": "busy", "message": "这个镜头锁着，或者上一组还没选完"})
    spec, group, jobs = production.shot_job(project, shot), str(uuid.uuid4()), []
    shared_seed = req.seed if req.seed is not None else spec["params"].get("seed")
    for side, model in zip(("left", "right"), random.sample(req.models, 2)):
        params = dict(spec["params"])
        if shared_seed is not None:
            params["seed"] = shared_seed
        quant_fmt = (req.quant_formats or {}).get(model, "")
        if quant_fmt:
            params["quant_format"] = quant_fmt
        if model.startswith(model_library.WORKFLOW_MODEL_PREFIX):
            flow = db.get(ToolboxItemModel, model.removeprefix(model_library.WORKFLOW_MODEL_PREFIX))
            params["workflow"] = {"id": flow.id, "version": flow.current}
        job = production.add_job(db, project_id, "video.generate", params, asset_ids=spec["asset_ids"], model_ids=[model], as_is=True)
        blind_meta = {
            "group": group,
            "side": side,
            "model": model,
            "way": way,
            "seed": shared_seed,
            "width": params.get("width"),
            "height": params.get("height"),
            **({"quant_format": quant_fmt} if quant_fmt else {}),
        }
        db.add(TakeModel(shot_id=shot_id, job_id=job.id, input_digest=job.input_digest, params={"blind": blind_meta}, model_lock_ids=job.model_ids))
        jobs.append(job)
    db.commit()
    for job in jobs:
        await production.launch_job(db, job)
    return current(project_id, shot_id, db)


class VoteReq(BaseModel):
    vote: Literal["left", "right", "same", "drop"]


@router.post("/projects/{project_id}/shots/{shot_id}/blind/vote")
async def vote(project_id: str, shot_id: str, req: VoteReq, db: DbSession):
    """选中的那版直接用上；揭晓模型名并附带已有的 VBench 客观指标分数；drop 不计入成绩。"""
    shot, takes = _shot(db, project_id, shot_id), _open(db, shot_id)
    if not takes:
        raise HTTPException(status_code=409, detail={"code": "nothing_open", "message": "没有正在比的"})
    if req.vote != "drop" and not all(t.output_asset_ids for t in takes):
        raise HTTPException(status_code=409, detail={"code": "not_ready", "message": "两版都出来了才能选"})
    vbench: dict[str, list[dict[str, Any]]] = {}
    for t in takes:
        blind = t.params["blind"]
        vbench[blind["side"]] = [s for s in (t.scores or []) if "value" in s]
        t.params = {**t.params, "blind": {**blind, "vote": req.vote}} if req.vote != "drop" else {k: v for k, v in t.params.items() if k != "blind"}
        if req.vote == "drop" and (job := production.job_of(db, t)):
            await production.cancel_job(db, job, "不比了")
        if req.vote == blind["side"]:
            shot.selected_take_id, t.approved = t.id, True
            production.show_on_shot(db, shot, t.output_asset_ids[0])
    db.commit()
    first_blind = next((t.params["blind"] for t in takes if "blind" in t.params), {})
    return {
        "names": {t.params["blind"]["side"]: toolbox.made_with(t.params["blind"]["model"], db) for t in takes if "blind" in t.params},
        "vbench": vbench,
        "comparison_meta": {
            "group": first_blind.get("group"),
            "seed": first_blind.get("seed"),
            "width": first_blind.get("width"),
            "height": first_blind.get("height"),
            "quant_formats": {t.params["blind"]["side"]: t.params["blind"].get("quant_format", "") for t in takes if "blind" in t.params},
        },
        "score": score(db, production.shot_way(shot)),
        **_explicit_override(db, project_id),
    }
