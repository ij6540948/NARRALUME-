"""Wave 1 Workbench, Asset Library, ReferencePacks, Project Instructions, Storage Quota/GC & Agent Audit APIs.

Closes A01-07, A02-04/07/10, A03-04/05/06/08/09..16, A09-02/04/07..10, A14-04/09/12/13/24, A26-02/05/06, A28-01/02.
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.vector_index import SemanticVectorIndex
from adapters.workbench_library import (
    auto_organize_project_assets,
    auto_tag_asset_media,
    resolve_mentions_in_prompt,
    serialize_reference_pack,
)

from ..config import settings
from ..db import get_db
from ..helpers import assert_expected_revision, emit_event, record_revision, resolve_active_cognition_provider
from ..models import (
    AgentSessionModel,
    AssetModel,
    CharacterBibleModel,
    EventLogModel,
    ProjectModel,
    ReferencePackModel,
)

router = APIRouter(prefix="/api/v1", tags=["v3-workbench"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _vector_index() -> SemanticVectorIndex:
    return SemanticVectorIndex(settings.resolved_data_dir() / "vector_index" / "index.json")


def _serialize_asset(a: AssetModel) -> dict[str, Any]:
    src = a.source or {}
    mi = a.media_info or {}
    vault = _vault()
    has_blob = False
    has_thumb = False
    try:
        has_blob = vault.object_path(a.sha256).is_file()
        has_thumb = vault.thumb_path(a.sha256).is_file()
    except Exception:
        pass
    resolved_thumb = (
        f"/api/v1/assets/{a.id}/thumbnail"
        if (has_thumb or (has_blob and a.mime.startswith(("image/", "video/"))))
        else None
    )
    resolved_content = f"/api/v1/assets/{a.id}/content" if has_blob else None
    return {
        "id": a.id,
        "project_id": a.project_id,
        "sha256": a.sha256,
        "size": a.size,
        "mime": a.mime,
        "media_info": mi,
        "source": src,
        "immutable": a.immutable,
        "proxy_ids": a.proxy_ids,
        "original_name": a.original_name,
        "thumb_url": resolved_thumb,
        "content_url": resolved_content,
        "tags": list(src.get("tags") or []),
        "collection": src.get("collection") or "未分类素材",
        "favorite": bool(src.get("favorite", False)),
        "notes": str(src.get("notes") or ""),
        "deduplicated": bool(src.get("deduplicated", False)),
        "created_at": a.created_at.isoformat() if a.created_at else None,
    }


# 1. Real Auto-Thumbnail Endpoint (A03-04)
@router.get("/assets/{asset_id}/thumbnail")
def get_asset_thumbnail(asset_id: str, db: Session = Depends(get_db)):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    vault = _vault()
    thumb = vault.generate_thumbnail(asset.sha256, asset.mime)
    if thumb and thumb.is_file():
        return FileResponse(thumb, media_type="image/jpeg", headers={"Cache-Control": "public, max-age=86400"})
    orig = vault.object_path(asset.sha256)
    if orig.is_file() and asset.mime.startswith("image/"):
        return FileResponse(orig, media_type=asset.mime)
    raise HTTPException(status_code=404, detail={"code": "no_thumbnail", "message": "该素材不支持缩略图或文件未落盘"})


# 2. Asset Rename, Tags, Collection, Favorite & Manual Override (A03-05, A03-06)
class AssetPatchReq(BaseModel):
    original_name: str | None = None
    tags: list[str] | None = None
    collection: str | None = None
    favorite: bool | None = None
    notes: str | None = None


@router.patch("/assets/{asset_id}")
def patch_asset_metadata(asset_id: str, req: AssetPatchReq, db: Session = Depends(get_db)):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    if req.original_name is not None and req.original_name.strip():
        asset.original_name = req.original_name.strip()
    src = dict(asset.source or {})
    if req.tags is not None:
        src["tags"] = list(dict.fromkeys(str(t).strip() for t in req.tags if str(t).strip()))
    if req.collection is not None:
        src["collection"] = req.collection.strip() or "未分类素材"
    if req.favorite is not None:
        src["favorite"] = bool(req.favorite)
    if req.notes is not None:
        src["notes"] = req.notes
    asset.source = src
    _vector_index().upsert(
        f"asset:{asset.id}",
        "asset",
        f"{asset.original_name} {asset.mime} {' '.join(src.get('tags') or [])} {src.get('collection', '')}",
        {"asset_id": asset.id, "project_id": asset.project_id},
    )
    db.commit()
    return _serialize_asset(asset)


@router.delete("/assets/{asset_id}")
def delete_asset(asset_id: str, db: Session = Depends(get_db)):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    pid = asset.project_id
    db.delete(asset)
    _vector_index().delete(asset_id)
    emit_event(db, "asset.deleted", {"asset_id": asset_id}, project_id=pid)
    db.commit()
    return {"deleted": True, "id": asset_id}


# 3. Asset Multi-Select Batch Operations & Cross-Project Reuse (A01-07, A02-07)
class AssetBatchReq(BaseModel):
    asset_ids: list[str] = Field(min_length=1)
    action: str  # tag | move_collection | favorite | copy_to_project | delete
    tags: list[str] = Field(default_factory=list)
    collection: str | None = None
    favorite: bool = True
    target_project_id: str | None = None


@router.post("/assets/batch")
def batch_operate_assets(req: AssetBatchReq, db: Session = Depends(get_db)):
    rows = db.scalars(select(AssetModel).where(AssetModel.id.in_(req.asset_ids))).all()
    if not rows:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "未找到匹配的素材"})

    affected: list[str] = []
    created_copies: list[dict[str, Any]] = []

    if req.action == "tag":
        clean_tags = [str(t).strip() for t in req.tags if str(t).strip()]
        for a in rows:
            src = dict(a.source or {})
            src["tags"] = list(dict.fromkeys([*(src.get("tags") or []), *clean_tags]))
            a.source = src
            affected.append(a.id)
    elif req.action == "move_collection":
        col = (req.collection or "").strip() or "未分类素材"
        for a in rows:
            src = dict(a.source or {})
            src["collection"] = col
            a.source = src
            affected.append(a.id)
    elif req.action == "favorite":
        for a in rows:
            src = dict(a.source or {})
            src["favorite"] = bool(req.favorite)
            a.source = src
            affected.append(a.id)
    elif req.action == "copy_to_project":
        if not req.target_project_id or not db.get(ProjectModel, req.target_project_id):
            raise HTTPException(status_code=404, detail={"code": "target_not_found", "message": "目标项目不存在"})
        for a in rows:
            # Reuse the immutable SHA-256 blob with zero duplicate disk storage (A02-07)
            existing = db.scalar(
                select(AssetModel).where(AssetModel.project_id == req.target_project_id, AssetModel.sha256 == a.sha256)
            )
            if existing:
                created_copies.append({**_serialize_asset(existing), "reused_existing": True})
                affected.append(existing.id)
                continue
            src = dict(a.source or {})
            src["reused_from_project_id"] = a.project_id
            src["reused_from_asset_id"] = a.id
            copy_asset = AssetModel(
                project_id=req.target_project_id,
                sha256=a.sha256,
                size=a.size,
                mime=a.mime,
                media_info=dict(a.media_info or {}),
                source=src,
                immutable=True,
                proxy_ids=list(a.proxy_ids or []),
                original_name=a.original_name,
            )
            db.add(copy_asset)
            db.flush()
            created_copies.append(_serialize_asset(copy_asset))
            affected.append(copy_asset.id)
    elif req.action == "delete":
        vi = _vector_index()
        for a in rows:
            affected.append(a.id)
            vi.delete(a.id, defer_save=True)
            db.delete(a)
        vi.save()
    else:
        raise HTTPException(status_code=422, detail={"code": "invalid_action", "message": f"不支持的批量操作: {req.action}"})

    emit_event(db, f"assets.batch_{req.action}", {"count": len(affected), "asset_ids": affected})
    db.commit()
    return {"action": req.action, "affected_count": len(affected), "affected_ids": affected, "created_copies": created_copies}


# 4. Asset Real Automated Visual Tagging & Classification (A03-15)
@router.post("/assets/{asset_id}/auto-tag")
def auto_tag_asset(asset_id: str, db: Session = Depends(get_db)):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    vault = _vault()
    file_path = vault.object_path(asset.sha256)
    result = auto_tag_asset_media(
        file_path,
        asset.mime,
        asset.original_name,
        asset.media_info,
        active_provider=resolve_active_cognition_provider(db, role="asset_librarian"),
    )
    src = dict(asset.source or {})
    src["tags"] = list(dict.fromkeys([*(src.get("tags") or []), *result["tags"]]))
    if not src.get("collection") or src.get("collection") == "未分类素材":
        src["collection"] = result["collection"]
    src["auto_classification"] = result
    asset.source = src
    _vector_index().upsert(
        f"asset:{asset.id}",
        "asset",
        f"{asset.original_name} {asset.mime} {' '.join(src['tags'])} {src['collection']}",
        {"asset_id": asset.id, "project_id": asset.project_id},
    )
    db.commit()
    return {"asset": _serialize_asset(asset), "classification": result}


# 5. Asset Deduplication Report (A03-16)
@router.get("/assets/duplicates")
def list_duplicate_assets(project_id: str | None = None, db: Session = Depends(get_db)):
    q = select(AssetModel)
    if project_id:
        q = q.where(AssetModel.project_id == project_id)
    rows = db.scalars(q).all()
    by_sha: dict[str, list[dict[str, Any]]] = {}
    for a in rows:
        by_sha.setdefault(a.sha256, []).append(_serialize_asset(a))
    groups = [{"sha256": sha, "count": len(items), "items": items} for sha, items in by_sha.items() if len(items) > 1]
    return {"duplicate_groups": groups, "total_groups": len(groups)}


# 6. @asset & @pack Autocomplete Mentions Resolver (A03-08, A14-04)
@router.get("/assets/mentions")
def search_asset_mentions(project_id: str | None = None, q: str = "", db: Session = Depends(get_db)):
    ql = q.strip().lower()
    aq = select(AssetModel).order_by(desc(AssetModel.created_at))
    pq = select(ReferencePackModel).order_by(desc(ReferencePackModel.updated_at))
    if project_id:
        aq = aq.where((AssetModel.project_id == project_id) | (AssetModel.project_id.is_(None)))
        pq = pq.where((ReferencePackModel.project_id == project_id) | (ReferencePackModel.project_id.is_(None)))
    items: list[dict[str, Any]] = []
    for p in db.scalars(pq).all():
        if ql and ql not in p.name.lower() and ql not in p.pack_type.lower():
            continue
        items.append({
            "kind": "reference_pack",
            "pack_type": p.pack_type,
            "id": p.id,
            "label": p.name,
            "token": f"@[{p.name}]({p.id})",
            "ref_count": len(p.ref_asset_ids or []),
        })
    vault = _vault()
    for a in db.scalars(aq).all():
        if ql and ql not in (a.original_name or "").lower() and not any(ql in str(t).lower() for t in ((a.source or {}).get("tags") or [])):
            continue
        has_file = bool(a.sha256 and vault.object_path(a.sha256).is_file())
        items.append({
            "kind": "asset",
            "mime": a.mime,
            "id": a.id,
            "label": a.original_name or a.id[:8],
            "token": f"@[{a.original_name or a.id[:8]}]({a.id})",
            "thumb_url": f"/api/v1/assets/{a.id}/thumbnail" if (has_file and a.mime.startswith(("image/", "video/"))) else None,
        })
    return {"items": items[:30], "total": len(items)}


# 7. ReferencePack Unified Library CRUD (A03-09..14, A09-02/04/07..10, A28-01/02)
class ReferencePackCreateReq(BaseModel):
    project_id: str | None = None
    pack_type: str = "character"  # character | product | scene | style
    name: str
    description: str = ""
    ref_asset_ids: list[str] = Field(default_factory=list)
    ref_weights: dict[str, float] = Field(default_factory=dict)
    attributes: dict[str, Any] = Field(default_factory=dict)
    shot_states: list[dict[str, Any]] = Field(default_factory=list)


class ReferencePackPatchReq(BaseModel):
    name: str | None = None
    description: str | None = None
    ref_asset_ids: list[str] | None = None
    ref_weights: dict[str, float] | None = None
    attributes: dict[str, Any] | None = None
    shot_states: list[dict[str, Any]] | None = None


@router.get("/reference-packs")
def list_reference_packs(project_id: str | None = None, pack_type: str | None = None, db: Session = Depends(get_db)):
    q = select(ReferencePackModel).order_by(desc(ReferencePackModel.updated_at))
    if project_id:
        q = q.where((ReferencePackModel.project_id == project_id) | (ReferencePackModel.project_id.is_(None)))
    if pack_type:
        q = q.where(ReferencePackModel.pack_type == pack_type)
    rows = db.scalars(q).all()
    return {"items": [serialize_reference_pack(r) for r in rows], "total": len(rows)}


@router.post("/reference-packs")
def create_reference_pack(req: ReferencePackCreateReq, db: Session = Depends(get_db)):
    if req.pack_type not in {"character", "product", "scene", "style"}:
        raise HTTPException(status_code=422, detail={"code": "invalid_pack_type", "message": "pack_type 必须为 character/product/scene/style"})
    weights = {aid: float(req.ref_weights.get(aid, 1.0)) for aid in req.ref_asset_ids}
    pack = ReferencePackModel(
        project_id=req.project_id,
        pack_type=req.pack_type,
        name=req.name.strip() or "未命名参考包",
        description=req.description,
        ref_asset_ids=list(req.ref_asset_ids),
        ref_weights=weights,
        attributes=dict(req.attributes),
        shot_states=list(req.shot_states),
    )
    db.add(pack)
    db.flush()
    # Sync character ReferencePack into CharacterBibleModel so consistency & LoRA read the same refs!
    if req.pack_type == "character" and req.project_id:
        vp_raw = req.attributes.get("voice_profile")
        norm_vp = dict(vp_raw) if isinstance(vp_raw, dict) else ({"speaker": str(vp_raw)} if vp_raw else {})
        existing_char = db.scalar(
            select(CharacterBibleModel).where(
                CharacterBibleModel.project_id == req.project_id,
                CharacterBibleModel.name == pack.name,
            )
        )
        if existing_char:
            existing_char.ref_asset_ids = list(dict.fromkeys([*(existing_char.ref_asset_ids or []), *req.ref_asset_ids]))
            if req.attributes.get("appearance") or req.description:
                existing_char.appearance = str(req.attributes.get("appearance") or req.description)
            if "costume" in req.attributes:
                existing_char.costume = str(req.attributes.get("costume") or "")
            if norm_vp:
                existing_char.voice_profile = {**(existing_char.voice_profile or {}), **norm_vp}
        else:
            db.add(
                CharacterBibleModel(
                    project_id=req.project_id,
                    name=pack.name,
                    role=str(req.attributes.get("role") or "主角"),
                    appearance=str(req.attributes.get("appearance") or req.description),
                    costume=str(req.attributes.get("costume") or ""),
                    voice_profile=norm_vp,
                    ref_asset_ids=list(req.ref_asset_ids),
                )
            )
    emit_event(db, "reference_pack.created", {"pack_id": pack.id, "pack_type": pack.pack_type, "name": pack.name}, project_id=req.project_id)
    db.commit()
    return serialize_reference_pack(pack)


@router.patch("/reference-packs/{pack_id}")
def update_reference_pack(pack_id: str, req: ReferencePackPatchReq, db: Session = Depends(get_db)):
    pack = db.get(ReferencePackModel, pack_id)
    if not pack:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考包不存在"})
    old_name = pack.name
    if req.name is not None and req.name.strip():
        pack.name = req.name.strip()
    if req.description is not None:
        pack.description = req.description
    if req.ref_asset_ids is not None:
        pack.ref_asset_ids = list(dict.fromkeys(req.ref_asset_ids))
    if req.ref_weights is not None:
        pack.ref_weights = {k: max(0.0, min(2.0, float(v))) for k, v in req.ref_weights.items()}
    if req.attributes is not None:
        pack.attributes = {**(pack.attributes or {}), **req.attributes}
    if req.shot_states is not None:
        pack.shot_states = list(req.shot_states)
    if pack.pack_type == "character" and pack.project_id:
        matching_char = db.scalar(
            select(CharacterBibleModel).where(
                CharacterBibleModel.project_id == pack.project_id,
                CharacterBibleModel.name.in_([old_name, pack.name]),
            )
        )
        if matching_char:
            matching_char.name = pack.name
            if req.ref_asset_ids is not None:
                matching_char.ref_asset_ids = list(pack.ref_asset_ids or [])
            attrs = dict(pack.attributes or {})
            if req.attributes is not None or req.description is not None:
                if "appearance" in attrs or req.description is not None:
                    matching_char.appearance = str(attrs.get("appearance") or pack.description or matching_char.appearance or "")
                if "costume" in attrs:
                    matching_char.costume = str(attrs.get("costume") or "")
                if "role" in attrs and attrs.get("role"):
                    matching_char.role = str(attrs["role"])
                if "voice_profile" in attrs:
                    vp_raw = attrs.get("voice_profile")
                    norm_vp = dict(vp_raw) if isinstance(vp_raw, dict) else ({"speaker": str(vp_raw)} if vp_raw else {})
                    matching_char.voice_profile = norm_vp
    db.commit()
    return serialize_reference_pack(pack)


@router.delete("/reference-packs/{pack_id}")
def delete_reference_pack(pack_id: str, db: Session = Depends(get_db)):
    pack = db.get(ReferencePackModel, pack_id)
    if not pack:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考包不存在"})
    db.delete(pack)
    db.commit()
    return {"deleted": True, "id": pack_id}


# 8. Project-Level Persistent Creative Instructions & Cover + Optimistic Lock (A02-04, A02-10, A14-12, A26-02)
class ProjectInstructionsReq(BaseModel):
    creative_instructions: str
    style_bible_notes: str | None = None
    expected_revision: str | None = None


@router.patch("/projects/{project_id}/instructions")
def update_project_instructions(project_id: str, req: ProjectInstructionsReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if req.expected_revision:
        assert_expected_revision(proj, req.expected_revision)
    s = dict(proj.settings or {})
    s["creative_instructions"] = req.creative_instructions
    if req.style_bible_notes is not None:
        s["style_bible_notes"] = req.style_bible_notes
    proj.settings = s
    rev = record_revision(db, proj, "project.update_instructions", {"chars": len(req.creative_instructions)})
    db.commit()
    return {
        "project_id": proj.id,
        "current_revision": proj.current_revision,
        "revision_id": rev.id,
        "creative_instructions": s["creative_instructions"],
        "style_bible_notes": s.get("style_bible_notes", ""),
    }


class ProjectCoverReq(BaseModel):
    asset_id: str | None = None
    cover_url: str | None = None


@router.patch("/projects/{project_id}/cover")
def set_project_cover(project_id: str, req: ProjectCoverReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if req.asset_id:
        asset = db.get(AssetModel, req.asset_id)
        if not asset:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "封面素材不存在"})
        proj.cover_url = f"/api/v1/assets/{asset.id}/thumbnail" if asset.mime.startswith("video/") else f"/api/v1/assets/{asset.id}/content"
    elif req.cover_url:
        proj.cover_url = req.cover_url
    rev = record_revision(db, proj, "project.set_cover", {"cover_url": proj.cover_url})
    db.commit()
    return {"project_id": proj.id, "cover_url": proj.cover_url, "revision_id": rev.id}


# 9. Storage Disk Quota & Safe Reference-Counted GC (A26-05, A26-06)
@router.get("/storage/quota")
def get_storage_quota(quota_gb: float = 200.0, db: Session = Depends(get_db)):
    shas = {a.sha256.lower() for a in db.scalars(select(AssetModel)).all() if a.sha256}
    return _vault().compute_storage_quota(shas, quota_gb=quota_gb)


class StorageGcReq(BaseModel):
    dry_run: bool = True
    stale_upload_hours: float = 24.0


@router.post("/storage/gc")
def run_storage_gc(req: StorageGcReq, db: Session = Depends(get_db)):
    shas = {a.sha256.lower() for a in db.scalars(select(AssetModel)).all() if a.sha256}
    report = _vault().run_safe_gc(shas, dry_run=req.dry_run, stale_upload_hours=req.stale_upload_hours)
    emit_event(db, "storage.gc", report)
    db.commit()
    return report


# 10. AI Director Multi-Session Delete, Auto-Organize Assets & Agent Audit Log (A14-09, A14-13, A14-24)
@router.delete("/agent/sessions/{session_id}")
def delete_agent_session(session_id: str, db: Session = Depends(get_db)):
    sess = db.get(AgentSessionModel, session_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "会话不存在"})
    pid = sess.project_id
    db.delete(sess)
    emit_event(db, "agent.session_deleted", {"session_id": session_id}, project_id=pid)
    db.commit()
    return {"deleted": True, "session_id": session_id}


@router.post("/projects/{project_id}/agent/auto-organize")
def agent_auto_organize(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    res = auto_organize_project_assets(db, project_id, _vault(), active_provider=resolve_active_cognition_provider(db, role="asset_librarian"))
    emit_event(db, "agent.auto_organize", {"organized_count": res["organized_count"], "collections": res["collections"]}, project_id=project_id)
    db.commit()
    return res


@router.get("/projects/{project_id}/agent/audit-log")
def get_agent_audit_log(project_id: str, limit: int = 80, db: Session = Depends(get_db)):
    rows = db.scalars(
        select(EventLogModel)
        .where((EventLogModel.project_id == project_id) | (EventLogModel.project_id.is_(None)))
        .order_by(desc(EventLogModel.id))
        .limit(max(1, min(200, limit)))
    ).all()
    filtered = [
        {
            "id": r.id,
            "event_type": r.event_type,
            "project_id": r.project_id,
            "payload": r.payload,
            "created_at": r.created_at.isoformat() if r.created_at else None,
        }
        for r in rows
        if r.project_id == project_id or r.event_type.startswith(("agent.", "director.", "shots.", "reference_pack.", "storage."))
    ]
    return {"project_id": project_id, "items": filtered, "total": len(filtered)}
