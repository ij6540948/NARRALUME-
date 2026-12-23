"""素材墙：上万个素材也一页一页翻，按类型、来源、标签、集合、片子、人物、时间一起找；AI 看图建议标签，人点头才贴。"""
from __future__ import annotations

import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

import jsonschema
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import cast, delete, distinct, func, not_, or_, select, tuple_
from sqlalchemy.dialects.postgresql import JSONB, insert
from sqlalchemy.orm import Session

from adapters.ai_director import DirectorError

from .. import production
from ..db import get_db
from ..helpers import load_config
from ..models import AssetModel, CollectionItemModel, CollectionModel, ShotModel, TakeModel
from .core_v1 import asset_row, asset_thumbnail

router = APIRouter(prefix="/api/v1/library", tags=["library"])
SOURCE = cast(AssetModel.source, JSONB)
WHEN = (AssetModel.created_at, AssetModel.id)


def _each(column):
    """一列里存的名单，摊开成一行一个。"""
    return select(func.jsonb_array_elements_text(cast(column, JSONB))).where(func.jsonb_typeof(cast(column, JSONB)) == "array")


def _flag(name: str):
    return func.coalesce(SOURCE[name].as_boolean(), False)


@router.get("")
def wall(
    kind: str = "", origin: str = "", tag: str = "", collection_id: str = "", project_id: str = "", who: str = "", query: str = "",
    days: int = 0, starred: bool = False, trashed: bool = False, cursor: str = "", limit: int = 120, db: Session = Depends(get_db),
):
    cfg = load_config("library.json")
    mine = [
        or_(AssetModel.project_id.is_(None), not_(AssetModel.project_id.op("~")(cfg["hidden_projects"]))),
        AssetModel.mime.op("~")("^(video|image|audio)/"),
        func.coalesce(SOURCE["origin"].as_string(), "") != "edited",
        AssetModel.id.not_in(_each(AssetModel.proxy_ids)),  # 预览小片不当素材列出来
        _flag("trashed") == trashed,
    ]
    find = [*mine]
    if origin:
        names = next((o["origins"] for o in cfg["origins"] if o["id"] == origin), [origin])
        find.append(func.coalesce(SOURCE["origin"].as_string(), "").in_(names))
    if tag:
        find.append(SOURCE["tags"].contains([tag]))
    if starred:
        find.append(_flag("starred"))
    if collection_id:
        find.append(AssetModel.id.in_(select(CollectionItemModel.asset_id).where(CollectionItemModel.collection_id == collection_id)))
    if project_id:
        find.append(AssetModel.project_id == project_id)
    if who:
        find.append(AssetModel.id.in_(_each(TakeModel.output_asset_ids).join(ShotModel, ShotModel.id == TakeModel.shot_id).where(cast(ShotModel.camera, JSONB)["references"].contains([who]))))
    if days:
        find.append(AssetModel.created_at >= datetime.now(timezone.utc) - timedelta(days=days))
    for word in query.split():
        find.append(or_(AssetModel.original_name.icontains(word, autoescape=True), SOURCE["tags"].astext.icontains(word, autoescape=True)))
    group = func.split_part(AssetModel.mime, "/", 1)
    counts = dict(db.execute(select(group, func.count()).where(*find).group_by(group)).tuples().all())
    if kind:
        find.append(AssetModel.mime.startswith(f"{kind}/"))
    page = select(AssetModel).where(*find).order_by(*(c.desc() for c in WHEN)).limit(min(limit, cfg["page_max"]) + 1)
    if cursor:
        at, _, last = cursor.partition("|")
        page = page.where(tuple_(*WHEN) < tuple_(datetime.fromisoformat(at), last))
    rows = list(db.scalars(page))
    more, rows = len(rows) > min(limit, cfg["page_max"]), rows[: min(limit, cfg["page_max"])]
    return {
        "items": [asset_row(a) for a in rows],
        "next_cursor": f"{rows[-1].created_at.isoformat()}|{rows[-1].id}" if more else None,
        "counts": counts,
        "tags": sorted(db.scalars(select(distinct(func.jsonb_array_elements_text(SOURCE["tags"]))).where(*mine))),
        "people": sorted(set(db.scalars(select(func.jsonb_array_elements_text(cast(ShotModel.camera, JSONB)["references"])).where(ShotModel.id.in_(select(TakeModel.shot_id)), *([ShotModel.project_id == project_id] if project_id else [])))) - set(db.scalars(select(AssetModel.id)))),
        "origins": [{"id": o["id"], "name": o["name"]} for o in cfg["origins"]],
        "any": bool(db.scalar(select(AssetModel.id).where(*mine).limit(1))),
    }


class CollectionReq(BaseModel):
    title: str = Field(min_length=1, max_length=80)


class ItemsReq(BaseModel):
    asset_ids: list[str] = Field(min_length=1, max_length=500)


def _collection(db: Session, collection_id: str) -> CollectionModel:
    if not (row := db.get(CollectionModel, collection_id)):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "这个集合已经不在了"})
    return row


@router.get("/collections")
def collections(db: Session = Depends(get_db)):
    size = dict(db.execute(select(CollectionItemModel.collection_id, func.count()).group_by(CollectionItemModel.collection_id)).tuples().all())
    return {"items": [{"id": c.id, "title": c.title, "count": size.get(c.id, 0)} for c in db.scalars(select(CollectionModel).order_by(CollectionModel.title))]}


@router.post("/collections")
def add_collection(req: CollectionReq, db: Session = Depends(get_db)):
    row = CollectionModel(title=req.title.strip())
    db.add(row)
    db.commit()
    return {"id": row.id, "title": row.title, "count": 0}


@router.put("/collections/{collection_id}")
def rename_collection(collection_id: str, req: CollectionReq, db: Session = Depends(get_db)):
    _collection(db, collection_id).title = req.title.strip()
    db.commit()
    return {"id": collection_id}


@router.delete("/collections/{collection_id}")
def drop_collection(collection_id: str, db: Session = Depends(get_db)):
    """只拆掉集合，里面的素材都还在。"""
    db.delete(_collection(db, collection_id))
    db.commit()
    return {"id": collection_id}


@router.post("/collections/{collection_id}/items")
def put_in(collection_id: str, req: ItemsReq, db: Session = Depends(get_db)):
    _collection(db, collection_id)
    known = db.scalars(select(AssetModel.id).where(AssetModel.id.in_(req.asset_ids))).all()
    if known:
        db.execute(insert(CollectionItemModel).values([{"collection_id": collection_id, "asset_id": a} for a in known]).on_conflict_do_nothing())
    db.commit()
    return {"added": len(known)}


@router.post("/collections/{collection_id}/items/remove")
def take_out(collection_id: str, req: ItemsReq, db: Session = Depends(get_db)):
    db.execute(delete(CollectionItemModel).where(CollectionItemModel.collection_id == collection_id, CollectionItemModel.asset_id.in_(req.asset_ids)))
    db.commit()
    return {"id": collection_id}


@router.post("/suggest")
def suggest(req: ItemsReq, db: Session = Depends(get_db)):
    """AI 看画面建议标签，只给建议，贴不贴由人定。"""
    rows = [a for a in db.scalars(select(AssetModel).where(AssetModel.id.in_(req.asset_ids))) if a.mime.startswith(("video/", "image/"))]
    if not rows:
        raise HTTPException(status_code=422, detail={"code": "no_picture", "message": "选几张图片或视频，声音没有画面可看"})
    d, items = production.director("toolbox"), []
    have = sorted(db.scalars(select(distinct(func.jsonb_array_elements_text(SOURCE["tags"])))))
    size = d.cfg["label_assets"]["per_ask"]
    with tempfile.TemporaryDirectory() as tmp:
        for i in range(0, len(rows), size):
            part = rows[i : i + size]
            context = {"tags_in_use": have, "pictures": [{"number": n, "file_name": a.original_name} for n, a in enumerate(part, 1)]}
            try:
                said = d.consult("label_assets", d.question("label_assets", context, ""), Path(tmp), [Path(asset_thumbnail(a.id, db).path) for a in part])
            except (DirectorError, ValueError, jsonschema.ValidationError) as exc:
                raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": getattr(exc, "message", str(exc))}) from exc
            items += [{"asset_id": part[x["number"] - 1].id, "name": part[x["number"] - 1].original_name, "tags": x["tags"], "unsure": x["unsure"]} for x in said["pictures"] if 0 < x["number"] <= len(part)]
    return {"items": items}
