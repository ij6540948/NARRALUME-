"""整理素材库：改名、贴标签、收藏、放进回收站、彻底删掉。片子里还在用的，删不掉也不会坏。"""
from __future__ import annotations

import json
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import production
from ..db import get_db
from ..models import AssetModel, CastModel, CharacterBibleModel, JobModel, ProjectModel, ReferenceModel, ShotModel, TakeModel, UploadSessionModel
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


def _places(db: Session) -> list[tuple[str, str]]:
    """哪些地方会用到素材：片子本身、镜头、每一版画面、造型。"""

    def text(row: Any, *fields: str) -> str:
        return json.dumps([getattr(row, f) for f in fields], ensure_ascii=False, default=str)

    titles = {p.id: f"《{p.title}》" for p in db.scalars(select(ProjectModel))}
    shots = {s.id: s for s in db.scalars(select(ShotModel))}
    return [
        *((titles[p.id], json.dumps([{k: v for k, v in (p.settings or {}).items() if k != "linked_assets"}, p.script_data, p.timeline_data], ensure_ascii=False)) for p in db.scalars(select(ProjectModel))),
        *((titles.get(s.project_id, "片子"), text(s, "ref_asset_ids", "camera")) for s in shots.values()),
        *((titles.get(shots[t.shot_id].project_id, "片子"), text(t, "output_asset_ids")) for t in db.scalars(select(TakeModel)) if t.shot_id in shots),
        *(("造型室", text(c, *(f.key for f in c.__mapper__.column_attrs))) for model in (CastModel, CharacterBibleModel) for c in db.scalars(select(model))),
        *(("爆款拆解", r.source_asset_id or "") for r in db.scalars(select(ReferenceModel))),
        *(("进行中任务", text(j, "input_assets", "outputs")) for j in db.scalars(select(JobModel).where(JobModel.state.in_(production.ACTIVE_JOB_STATES)))),
    ]


@router.post("/purge")
def purge_assets(req: PickReq, db: Session = Depends(get_db)):
    """彻底删掉回收站里的素材。还有地方在用的留着，并说清楚在哪里用。"""
    rows, places = _assets(db, req.asset_ids), _places(db)
    if any(not (a.source or {}).get("trashed") for a in rows):
        raise HTTPException(status_code=409, detail={"code": "not_in_trash", "message": "要先放进回收站，才能彻底删掉"})
    kept, files = [], []
    for a in rows:
        used = next((where for where, text in places if a.id in text), None)
        if used:
            kept.append({"name": a.original_name, "used_in": used})
        else:
            files.append(a.sha256)
            db.delete(a)
    db.commit()
    if files:
        still_used = set(db.scalars(select(AssetModel.sha256).where(AssetModel.sha256.in_(files))))
        uploading = set(db.scalars(select(UploadSessionModel.sha256).where(UploadSessionModel.committed.is_(False), UploadSessionModel.sha256.in_(files))))
        for sha in set(files) - still_used - uploading:  # 同样内容可能存过两次，还有人用或正在上传就不动文件
            _vault().object_path(sha).unlink(missing_ok=True)
    return {"deleted": len(files), "kept": kept}
