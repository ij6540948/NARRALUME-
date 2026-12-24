"""镜头照着哪几段视频拍：从素材里选一段时间，由 FFmpeg 截好，出片时交给模型学动作和运镜。"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import part, production
from ..db import get_db
from ..helpers import record_revision
from ..models import AssetModel, ProjectModel, ShotModel
from .assist import _get
from .touchup import may_use

router = APIRouter(prefix="/api/v1/projects/{project_id}/shots/{shot_id}/clips", tags=["clips"])


def _shot(db: Session, project_id: str, shot_id: str) -> ShotModel:
    shot = _get(db, ShotModel, shot_id, "镜头")
    if shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    if shot.locked:
        raise HTTPException(status_code=409, detail={"code": "locked", "message": "这个镜头锁着，解锁后才能改"})
    return shot


def _keep(db: Session, project_id: str, shot: ShotModel, clips: list[dict[str, Any]], what: str) -> dict[str, Any]:
    shot.camera = {**shot.camera, "clips": clips}
    record_revision(db, _get(db, ProjectModel, project_id, "项目"), what, {"shot_id": shot.id})
    db.commit()
    return {"clips": clips}


class ClipReq(BaseModel):
    asset_id: str
    start: float = Field(ge=0)
    end: float = Field(gt=0)


@router.post("")
def add_clip(project_id: str, shot_id: str, req: ClipReq, db: Session = Depends(get_db)):
    shot, film, rule = _shot(db, project_id, shot_id), _get(db, AssetModel, req.asset_id, "素材"), production.clip_rule()
    if not film.mime.startswith("video/"):
        raise HTTPException(status_code=422, detail={"code": "not_video", "message": "要选一段视频"})
    may_use(db, [film])
    now = shot.camera.get("clips", [])
    if len(now) >= rule["max"]:
        raise HTTPException(status_code=409, detail={"code": "too_many_clips", "message": f"一个镜头最多照着 {rule['max']} 段拍，先去掉一段"})
    start, end = part.check(film, (req.start, req.end), rule)
    piece = part.cut_out(production.vault(), db, film, start, end, rule["fps"])
    return _keep(db, project_id, shot, [*now, {"asset": piece.id, "source": film.id, "name": film.original_name, "from": start, "to": end}], "add_clip")


@router.delete("/{asset_id}")
def drop_clip(project_id: str, shot_id: str, asset_id: str, db: Session = Depends(get_db)):
    """只是这个镜头不照着它拍了，截好的那段还在素材里。"""
    shot = _shot(db, project_id, shot_id)
    return _keep(db, project_id, shot, [c for c in shot.camera.get("clips", []) if c["asset"] != asset_id], "drop_clip")
