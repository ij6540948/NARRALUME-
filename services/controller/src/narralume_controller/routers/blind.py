"""模型盲比：同一个镜头、同一句描述、同一个随机数，两个模型各拍一版；看的时候不说是谁拍的，选完再揭晓。
选得够多次以后，没有另外指定模型的镜头就用你更喜欢的那个。"""
from __future__ import annotations

import random
import uuid
from collections import defaultdict
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import production, toolbox
from ..db import get_db
from ..helpers import load_config
from ..models import ProjectModel, ShotModel, TakeModel

router = APIRouter(prefix="/api/v1", tags=["blind"])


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
    return sorted(({"model": m, "name": toolbox.made_with(m), **n} for m, n in seen.items()), key=lambda r: (-r["won"] / r["seen"], -r["seen"]))


def favourite(db: Session, way: str) -> str | None:
    """比够了次数、赢得最多的那个；没比够就不改默认。"""
    enough = load_config("platform.json")["blind"]["trust_after"]
    best = next((r for r in score(db, way) if r["seen"] >= enough), None)
    return best["model"] if best and best["won"] * 2 > best["seen"] else None


@router.get("/projects/{project_id}/shots/{shot_id}/blind")
def current(project_id: str, shot_id: str, db: Session = Depends(get_db)):
    """只给画面和进度，不给模型名。"""
    shot = _shot(db, project_id, shot_id)
    way = production.shot_way(shot)
    sides = []
    for t in _open(db, shot_id):
        job = production.job_of(db, t)
        sides.append({"side": t.params["blind"]["side"], "state": job.state if job else "failed", "asset_id": t.output_asset_ids[0] if t.output_asset_ids else None, "preview_url": f"/api/v1/assets/{t.output_asset_ids[0]}/content" if t.output_asset_ids else None})
    return {"sides": sides, "models": [{"id": m, "name": toolbox.made_with(m)} for m in load_config("platform.json")["blind"]["models"][way]], "score": score(db, way), "favourite": favourite(db, way)}


class BlindReq(BaseModel):
    models: list[str]


@router.post("/projects/{project_id}/shots/{shot_id}/blind")
async def begin(project_id: str, shot_id: str, req: BlindReq, db: Session = Depends(get_db)):
    shot, project = _shot(db, project_id, shot_id), db.get(ProjectModel, project_id)
    way = production.shot_way(shot)
    if len(set(req.models)) != 2 or not set(req.models) <= set(load_config("platform.json")["blind"]["models"][way]):
        raise HTTPException(status_code=422, detail={"code": "pick_two", "message": "挑两个不同的模型来比"})
    if shot.locked or _open(db, shot_id):
        raise HTTPException(status_code=409, detail={"code": "busy", "message": "这个镜头锁着，或者上一组还没选完"})
    spec, group, jobs = production.shot_job(project, shot), str(uuid.uuid4()), []
    for side, model in zip(("left", "right"), random.sample(req.models, 2)):
        job = production.add_job(db, project_id, "video.generate", spec["params"], asset_ids=spec["asset_ids"], model_ids=[model], as_is=True)
        db.add(TakeModel(shot_id=shot_id, job_id=job.id, input_digest=job.input_digest, params={"blind": {"group": group, "side": side, "model": model, "way": way}}, model_lock_ids=job.model_ids))
        jobs.append(job)
    db.commit()
    for job in jobs:
        await production.launch_job(db, job)
    return current(project_id, shot_id, db)


class VoteReq(BaseModel):
    vote: Literal["left", "right", "same", "drop"]


@router.post("/projects/{project_id}/shots/{shot_id}/blind/vote")
async def vote(project_id: str, shot_id: str, req: VoteReq, db: Session = Depends(get_db)):
    """选中的那版直接用上；drop 是不比了，不计入成绩。"""
    shot, takes = _shot(db, project_id, shot_id), _open(db, shot_id)
    if not takes:
        raise HTTPException(status_code=409, detail={"code": "nothing_open", "message": "没有正在比的"})
    if req.vote != "drop" and not all(t.output_asset_ids for t in takes):
        raise HTTPException(status_code=409, detail={"code": "not_ready", "message": "两版都出来了才能选"})
    for t in takes:
        blind = t.params["blind"]
        t.params = {**t.params, "blind": {**blind, "vote": req.vote}} if req.vote != "drop" else {k: v for k, v in t.params.items() if k != "blind"}
        if req.vote == "drop" and (job := production.job_of(db, t)):
            await production.cancel_job(db, job, "不比了")
        if req.vote == blind["side"]:
            shot.selected_take_id, t.approved = t.id, True
            production.show_on_shot(db, shot, t.output_asset_ids[0])
    db.commit()
    return {"names": {t.params["blind"]["side"]: toolbox.made_with(t.params["blind"]["model"]) for t in takes if "blind" in t.params}, "score": score(db, production.shot_way(shot))}
