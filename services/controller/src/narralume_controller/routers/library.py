"""整理素材库：改名、贴标签、收藏、放进回收站、彻底删掉（复用全表精确引用检查防误删）。"""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import storage_gc
from ..db import get_db
from ..models import AssetModel, UploadSessionModel
from .core_v1 import _vault

router = APIRouter(prefix="/api/v1/assets", tags=["library"])


class PickReq(BaseModel):
    asset_ids: list[str] = Field(min_length=1, max_length=500)


class ArrangeReq(PickReq):
    name: str | None = Field(default=None, min_length=1, max_length=200)
    add_tags: list[str] = Field(default_factory=list, max_length=20)
    remove_tags: list[str] = Field(default_factory=list, max_length=20)
    starred: bool | None = None
    trashed: bool | None = None


def _assets(db: Session, ids: list[str]) -> list[AssetModel]:
    rows = list(db.scalars(select(AssetModel).where(AssetModel.id.in_(ids))))
    if len(rows) != len(set(ids)):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "有素材已经不在了，刷新一下再试"})
    return rows


@router.post("/arrange")
def arrange_assets(req: ArrangeReq, db: Session = Depends(get_db)):
    changes = {k: v for k in ("starred", "trashed") if (v := getattr(req, k)) is not None}
    for a in _assets(db, req.asset_ids):
        a.original_name = req.name or a.original_name
        old = a.source or {}
        tags = [t for t in dict.fromkeys([*old.get("tags", []), *(t.strip()[:40] for t in req.add_tags)]) if t and t not in req.remove_tags]
        a.source = {**old, **changes, "tags": tags}
    db.commit()
    return {"asset_ids": req.asset_ids}


@router.post("/purge")
def purge_assets(req: PickReq, db: Session = Depends(get_db)):
    """彻底删掉回收站里的素材。全表精确核查引用（含保留窗版本/批次/任务/工具箱），仍在用的保留并说明。"""
    rows = _assets(db, req.asset_ids)
    if any(not (a.source or {}).get("trashed") for a in rows):
        raise HTTPException(status_code=409, detail={"code": "not_in_trash", "message": "要先放进回收站，才能彻底删掉"})
    refs = storage_gc.collect_referenced_assets(db)
    kept, files = [], []
    for a in rows:
        used_in = refs["places"].get(a.id)
        if not used_in and (a.sha256 or "").lower() in refs["sha256s"]:
            used_in = "活跃任务、版本保留窗或发布记录"
        if used_in:
            kept.append({"name": a.original_name, "used_in": used_in})
        else:
            files.append(a.sha256)
            db.delete(a)
    db.commit()
    if files:
        still_used = set(db.scalars(select(AssetModel.sha256).where(AssetModel.sha256.in_(files))))
        uploading = set(db.scalars(select(UploadSessionModel.sha256).where(UploadSessionModel.committed.is_(False), UploadSessionModel.sha256.in_(files))))
        for sha in set(files) - still_used - uploading - refs["sha256s"]:
            _vault().object_path(sha).unlink(missing_ok=True)
    return {"deleted": len(files), "kept": kept}
