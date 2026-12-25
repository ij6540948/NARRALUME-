"""Hypit non-destructive authority, SVML inspection, OpenReel CoW fork & reference-compare router."""
from __future__ import annotations

from typing import Annotated, Any, Literal

from fastapi import APIRouter, Body, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from .. import hypit_authority, rights
from ..db import get_db
from ..helpers import emit_event, record_revision
from ..models import AssetModel, ProjectModel, ReferenceModel, ShotModel, TakeModel

router = APIRouter(prefix="/api/v1", tags=["hypit-ops"])
DbSession = Annotated[Session, Depends(get_db)]

_PIXEL_VIEW_SCOPES = frozenset({"play", "remake", "pixel_reuse"})


def _must_project(db: Session, project_id: str) -> ProjectModel:
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return proj


@router.get("/projects/{project_id}/hypit-authority")
def get_project_hypit_authority(project_id: str, db: DbSession):
    return hypit_authority.get_authority_status(db, _must_project(db, project_id))


class HypitMaterializeReq(BaseModel):
    plan_id: str | None = None
    variant_id: str | None = None
    read_only: bool = True


@router.post("/projects/{project_id}/hypit/materialize")
def post_hypit_materialize(project_id: str, req: HypitMaterializeReq = Body(default_factory=HypitMaterializeReq), db: DbSession = ...):
    proj = _must_project(db, project_id)
    res = hypit_authority.materialize_hypit_preview(db, proj, plan_id=req.plan_id, variant_id=req.variant_id, read_only=req.read_only)
    db.commit()
    return res


class HypitForkOpenReelReq(BaseModel):
    title: str | None = Field(default=None, max_length=200)
    shot_ids: list[str] | None = None


@router.post("/projects/{project_id}/hypit/fork-openreel")
def post_hypit_fork_openreel(project_id: str, req: HypitForkOpenReelReq = Body(default_factory=HypitForkOpenReelReq), db: DbSession = ...):
    proj = _must_project(db, project_id)
    res = hypit_authority.fork_to_openreel(db, proj, title=req.title, shot_ids=req.shot_ids)
    db.commit()
    return res


@router.get("/projects/{project_id}/hypit/svml")
def get_project_hypit_svml(project_id: str, db: DbSession):
    proj = _must_project(db, project_id)
    svml_dir = hypit_authority.resolve_svml_folder(db, proj)
    authority = hypit_authority.resolve_editing_authority(db, proj, svml_dir)
    hcfg = (proj.settings or {}).get("hypit") or {}
    derived_from = hcfg.get("derived_from_project_id") or (proj.settings or {}).get("derived_from_project_id")
    file_list = [{"name": f.name, "content": f.read_text(encoding="utf-8", errors="replace"), "size": f.stat().st_size} for f in hypit_authority.list_svml_files(svml_dir)]
    return {"project_id": proj.id, "editing_authority": authority, "authority": hypit_authority.authority_alias(authority, derived_from), "folder": svml_dir.as_posix() if svml_dir else None, "files": {item["name"]: item["content"] for item in file_list}, "file_list": file_list, "read_only": True}


def _resolve_linked_reference(db: Session, proj: ProjectModel) -> ReferenceModel | None:
    s = proj.settings or {}
    candidates = [*(str(x) for x in (s.get("reference_ids") or []) if x), *([str(s["reference_id"])] if s.get("reference_id") else [])]
    for rid in candidates:
        if (ref := db.get(ReferenceModel, rid)) is not None:
            return ref
    return db.scalar(select(ReferenceModel).where(ReferenceModel.project_id == proj.id).order_by(desc(ReferenceModel.created_at)).limit(1))


def _ref_time_range(shot: ShotModel, ref: ReferenceModel | None) -> list[float] | None:
    raw = (shot.camera or {}).get("reference_time_range")
    if isinstance(raw, (list, tuple)) and len(raw) == 2:
        try:
            return [round(float(raw[0]), 3), round(float(raw[1]), 3)]
        except (TypeError, ValueError):
            pass
    analysis = ((ref.analysis_data or {}).get("analysis") or {}) if ref else {}
    ref_shots = analysis.get("shots") or []
    idx = int(shot.order_index or 1) - 1
    if not (0 <= idx < len(ref_shots)):
        return None
    rs = ref_shots[idx]
    if "start_tick" not in rs or "end_tick" not in rs:
        return None
    tb = analysis.get("timebase")
    div = 1000.0 if str(tb).lower() == "ms" else (float(tb) if isinstance(tb, (int, float)) and float(tb) > 0 else 1.0)
    return [round(float(rs["start_tick"]) / div, 3), round(float(rs["end_tick"]) / div, 3)]


def _shot_generated_asset_id(db: Session, shot: ShotModel) -> str | None:
    if shot.selected_take_id and (take := db.get(TakeModel, shot.selected_take_id)) and take.output_asset_ids:
        return str(take.output_asset_ids[0])
    if shot.preview_url and "/assets/" in shot.preview_url:
        return shot.preview_url.split("/assets/", 1)[1].split("/", 1)[0]
    return None


@router.get("/projects/{project_id}/reference-compare")
def get_project_reference_compare(project_id: str, db: DbSession):
    proj = _must_project(db, project_id)
    ref = _resolve_linked_reference(db, proj)
    can_display, ref_asset_id, ref_perm, ref_title, scopes, revoked, notice = False, None, None, None, [], False, None
    if ref is not None:
        ref_perm = ref.permission
        ref_title = str((ref.analysis_data or {}).get("title") or ref.id)
        rec = rights.reference_rights_record(ref)
        scopes = list(rec.get("rights_scope") or [])
        src_asset = db.get(AssetModel, ref.source_asset_id) if ref.source_asset_id else None
        asset_revoked = bool((src_asset.source or {}).get("rights_revoked")) if src_asset is not None else False
        linked_refs = rights._linked_references(db, src_asset) if src_asset is not None else []
        sibling_revoked = any(bool(rights.reference_rights_record(sr).get("revoked") or sr.permission == "revoked") for sr in linked_refs)
        revoked = bool(rec.get("revoked") or ref.permission == "revoked" or asset_revoked or sibling_revoked)
        expired = rights.is_record_expired(rec)
        has_scope = bool(set(scopes) & _PIXEL_VIEW_SCOPES)
        has_media = bool(ref.source_asset_id and src_asset is not None)
        can_display = not revoked and not expired and has_scope and has_media
        if can_display:
            ref_asset_id = ref.source_asset_id
        elif revoked:
            notice = "参考素材授权已撤回，已按权属规则隐藏原片画面"
        elif expired:
            notice = "参考素材授权已过期，已按权属规则隐藏原片画面"
        elif not has_scope:
            notice = "当前参考素材未包含 play/remake/pixel_reuse 权限，仅保留抽象对照，不展示原片像素"
        else:
            notice = "参考原片尚未入库或已按沙盒策略清理，仅保留抽象对照，不展示原片像素"

    gen_film_id = ((proj.settings or {}).get("film") or {}).get("asset_id")
    shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)))
    shot_rows: list[dict[str, Any]] = []
    for s in shots:
        raw_act = str((s.camera or {}).get("element_action") or "").strip()
        action = raw_act if raw_act in {"keep", "swap", "lock"} else ("lock" if s.locked else "keep")
        tr = _ref_time_range(s, ref)
        gen_aid = _shot_generated_asset_id(db, s)
        order_num = int(s.order_index or 1)
        shot_rows.append({"shot_id": s.id, "order": order_num, "order_index": order_num, "title": s.title, "locked": bool(s.locked), "element_action": action, "preview_url": s.preview_url or (f"/api/v1/assets/{gen_aid}/content" if gen_aid else None), "generated_asset_id": gen_aid, "reference_start_s": tr[0] if tr else None, "reference_end_s": tr[1] if tr else None, "reference_time_range": tr})
    return {
        "project_id": proj.id,
        "project_title": proj.title,
        "reference_id": ref.id if ref else None,
        "reference_title": ref_title,
        "reference_asset_id": ref_asset_id,
        "reference_video_url": f"/api/v1/assets/{ref_asset_id}/content" if can_display and ref_asset_id else None,
        "reference_permission": ref_perm,
        "permission": ref_perm,
        "rights_scope": scopes,
        "revoked": revoked,
        "can_display_original_pixels": can_display,
        "rights_notice": notice,
        "generated_film_asset_id": gen_film_id,
        "generated_asset_id": gen_film_id,
        "generated_video_url": f"/api/v1/assets/{gen_film_id}/content" if gen_film_id else None,
        "shots": shot_rows,
    }


class ShotElementActionReq(BaseModel):
    action: Literal["keep", "swap", "lock"]
    force_unlock: bool = False


@router.patch("/projects/{project_id}/shots/{shot_id}/element-action")
def patch_shot_element_action(project_id: str, shot_id: str, req: ShotElementActionReq, db: DbSession):
    proj = _must_project(db, project_id)
    shot = db.get(ShotModel, shot_id)
    if shot is None or shot.project_id != proj.id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    if shot.locked and req.action != "lock" and not req.force_unlock:
        raise HTTPException(status_code=409, detail={"code": "shot_locked", "message": f"镜头 {shot.order_index} 已锁定，需传 force_unlock=true 后才能切换元素动作"})
    shot.camera = {**(shot.camera or {}), "element_action": req.action}
    if req.action == "lock":
        shot.locked = True
    elif shot.locked and req.force_unlock:
        shot.locked = False
    record_revision(db, proj, "shot.element_action", {"shot_id": shot.id, "action": req.action, "locked": shot.locked})
    emit_event(db, "shot.element_action.updated", {"shot_id": shot.id, "action": req.action, "locked": shot.locked}, project_id=proj.id)
    db.commit()
    return {"project_id": proj.id, "shot_id": shot.id, "order_index": int(shot.order_index or 1), "locked": bool(shot.locked), "element_action": req.action}
