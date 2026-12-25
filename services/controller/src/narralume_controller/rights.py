"""Fine-grained asset & reference rights enforcement, proof validation, and tiered revocation (S1 Module 1)."""
from __future__ import annotations

import shutil
from datetime import UTC, datetime
from typing import Any

import networkx as nx
from fastapi import HTTPException
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from . import lineage, storage_gc
from .helpers import emit_event
from .models import AssetModel, JobModel, ProjectModel, ReferenceModel

VALID_RIGHTS_SCOPES: tuple[str, ...] = ("analyze", "play", "remake", "voice_clone", "pixel_reuse", "commercial_publish")
VALID_RIGHTS_SCOPE_SET = frozenset(VALID_RIGHTS_SCOPES)
VALID_PERMISSIONS: tuple[str, ...] = ("owned", "licensed", "authorized_analysis_only", "public_reference_abstract_only")


def default_scopes_for_permission(permission: str) -> list[str]:
    if permission == "owned":
        return list(VALID_RIGHTS_SCOPES)
    if permission == "licensed":
        return ["analyze", "play", "remake", "pixel_reuse", "commercial_publish"]
    if permission in {"authorized_analysis_only", "unverified_local"}:
        return ["analyze", "play"]
    return []


def normalize_scopes(scopes: list[str] | None, *, fallback_permission: str) -> list[str]:
    if scopes is None:
        return default_scopes_for_permission(fallback_permission)
    cleaned: list[str] = []
    invalid = [str(r or "").strip() for r in scopes if str(r or "").strip() not in VALID_RIGHTS_SCOPE_SET]
    if invalid:
        raise HTTPException(status_code=422, detail={"code": "invalid_rights_scope", "message": f"包含未登记的权限项：{', '.join(invalid)}", "valid_scopes": list(VALID_RIGHTS_SCOPES)})
    for raw in scopes:
        tok = str(raw or "").strip()
        if tok not in cleaned:
            cleaned.append(tok)
    return cleaned


def _parse_iso(ts: str | None) -> datetime | None:
    if not ts or not str(ts).strip():
        return None
    try:
        dt = datetime.fromisoformat(str(ts).strip().replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=UTC)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_expires_at", "message": f"授权过期时间格式无效：{ts}"}) from exc


def build_rights_record(
    db: Session,
    *,
    permission: str,
    rights_scope: list[str] | None = None,
    proof_asset_id: str | None = None,
    proof_hash: str | None = None,
    expires_at: str | None = None,
    note: str = "",
) -> dict[str, Any]:
    resolved_hash = (proof_hash or "").strip().lower() or None
    resolved_proof_id = (proof_asset_id or "").strip() or None
    if resolved_proof_id:
        proof_asset = db.get(AssetModel, resolved_proof_id)
        if proof_asset is None:
            raise HTTPException(status_code=422, detail={"code": "proof_asset_missing", "message": f"授权凭证素材不存在：{resolved_proof_id}"})
        resolved_hash = resolved_hash or (proof_asset.sha256 or "").lower()
    exp_dt = _parse_iso(expires_at)
    scopes = normalize_scopes(rights_scope, fallback_permission=permission)
    if permission == "authorized_analysis_only":
        scopes = [s for s in scopes if s in {"analyze", "play"}] or ["analyze", "play"]
    elif permission == "public_reference_abstract_only":
        scopes = [s for s in scopes if s == "play"] if rights_scope is not None else []
    rec: dict[str, Any] = {
        "permission": permission, "rights_basis": permission, "rights_scope": scopes,
        "proof_asset_id": resolved_proof_id, "proof_hash": resolved_hash,
        "expires_at": exp_dt.isoformat() if exp_dt else None,
        "revoked": False, "revoke_scope": None, "note": note.strip()[:500] if note else "",
        "updated_at": datetime.now(UTC).isoformat(),
    }
    if permission == "authorized_analysis_only":
        rec["sandbox_cleanup_policy"] = "purge_media_after_analysis_retain_abstract_only"
    return rec


def reference_rights_record(ref: ReferenceModel) -> dict[str, Any]:
    rec = (ref.analysis_data or {}).get("rights_record")
    if isinstance(rec, dict):
        return rec
    perm = ref.permission or "public_reference_abstract_only"
    return {
        "permission": perm, "rights_basis": perm, "rights_scope": default_scopes_for_permission(perm),
        "proof_asset_id": None, "proof_hash": None, "expires_at": None,
        "revoked": perm == "revoked", "revoke_scope": None,
        "sandbox_cleanup_policy": "purge_media_after_analysis_retain_abstract_only" if perm == "authorized_analysis_only" else None,
    }


def is_record_expired(rec: dict[str, Any]) -> bool:
    exp = rec.get("expires_at")
    if not exp:
        return False
    try:
        dt = datetime.fromisoformat(str(exp).replace("Z", "+00:00"))
        return (dt if dt.tzinfo else dt.replace(tzinfo=UTC)) <= datetime.now(UTC)
    except ValueError:
        return False


def assert_reference_can_analyze(ref: ReferenceModel) -> dict[str, Any]:
    rec = reference_rights_record(ref)
    if rec.get("revoked") or ref.permission == "revoked":
        raise HTTPException(status_code=403, detail={"code": "rights_revoked", "message": "该参考素材授权已撤回，禁止继续下载或拆解"})
    if is_record_expired(rec):
        raise HTTPException(status_code=403, detail={"code": "rights_expired", "message": "该参考素材授权已过期，禁止继续拆解"})
    scopes = set(rec.get("rights_scope") or [])
    if ref.source_asset_id is None and (ref.permission == "public_reference_abstract_only" or "analyze" not in scopes):
        raise HTTPException(
            status_code=403,
            detail={
                "code": "media_ingest_unauthorized",
                "message": "公开链接未登记媒体获取授权，禁止下载原片；请走公开元数据/文本深拆路线（study），或先登记 authorized_analysis_only / licensed / owned 授权",
                "allowed_route": "public_metadata_or_text_study",
                "missing_scopes": ["analyze"],
            },
        )
    return rec


def _linked_references(db: Session, asset: AssetModel) -> list[ReferenceModel]:
    conds = [ReferenceModel.source_asset_id == asset.id]
    if asset.sha256:
        conds.append(ReferenceModel.immutable_source_hash == asset.sha256)
    return list(db.scalars(select(ReferenceModel).where(or_(*conds))))


def _upstream_revoked(db: Session, asset: AssetModel) -> tuple[bool, str]:
    if (asset.source or {}).get("rights_revoked"):
        return True, "该素材由已撤权参考原片派生，禁止继续使用或发布"
    graph = lineage._dependency_graph(db)
    if asset.id not in graph:
        return False, ""
    for uid in nx.ancestors(graph, asset.id):
        up = db.get(AssetModel, uid)
        if up is None:
            continue
        if (up.source or {}).get("rights_revoked") or any(reference_rights_record(r).get("revoked") or r.permission == "revoked" for r in _linked_references(db, up)):
            return True, f"上游参考素材「{up.original_name or up.id}」授权已撤回，禁止复用或发布派生介质"
    return False, ""


def _check_record_scopes(rec: dict[str, Any], req_set: set[str], asset_id: str, name: str, action_label: str, *, local_hint: bool = False) -> None:
    if rec.get("revoked"):
        raise HTTPException(status_code=403, detail={"code": "rights_revoked", "message": f"「{name}」授权已撤回，禁止{action_label}", "asset_id": asset_id})
    if is_record_expired(rec):
        raise HTTPException(status_code=403, detail={"code": "rights_expired", "message": f"「{name}」授权已过期，禁止{action_label}", "asset_id": asset_id})
    granted = set(rec.get("rights_scope") or [])
    if missing := sorted(req_set - granted):
        prefix = f"「{name}」未声明商业权属，仅允许 {', '.join(sorted(granted)) or '无'}，" if local_hint else f"「{name}」"
        raise HTTPException(
            status_code=403,
            detail={"code": "no_rights", "message": f"{prefix}缺少权限（{', '.join(missing)}），禁止{action_label}", "asset_id": asset_id, "missing_scopes": missing, "granted_scopes": sorted(granted)},
        )


def assert_assets_allowed(
    db: Session,
    assets: list[AssetModel],
    *,
    required_scopes: list[str] | tuple[str, ...] = ("pixel_reuse",),
    action_label: str = "直接改画面或复用原片",
) -> None:
    req_set = set(required_scopes)
    for asset in assets:
        name = asset.original_name or asset.id
        revoked_up, rev_msg = _upstream_revoked(db, asset)
        if revoked_up:
            raise HTTPException(status_code=403, detail={"code": "rights_revoked", "message": rev_msg, "asset_id": asset.id})
        if refs := _linked_references(db, asset):
            for ref in refs:
                _check_record_scopes(reference_rights_record(ref), req_set, asset.id, name, action_label)
            continue
        if isinstance(rec := (asset.source or {}).get("rights_record"), dict):
            _check_record_scopes(rec, req_set, asset.id, name, action_label, local_hint=True)


def assert_publish_allowed(db: Session, film: AssetModel, project: ProjectModel | None = None) -> None:
    assert_assets_allowed(db, [film], required_scopes=("commercial_publish",), action_label="对外商业发布")
    if project is not None:
        tl_ids = {c.get("asset_id") for t in ((project.timeline_data or {}).get("tracks") or []) for c in (t.get("clips") or []) if c.get("asset_id")}
        direct_refs = [a for aid in tl_ids if (a := db.get(AssetModel, aid)) is not None and _linked_references(db, a)]
        if direct_refs:
            assert_assets_allowed(db, direct_refs, required_scopes=("pixel_reuse", "commercial_publish"), action_label="将无权参考原片直接发布")


def revoke_reference_rights(db: Session, ref: ReferenceModel, *, scope: str, reason: str = "", revoked_by: str = "rights_holder") -> dict[str, Any]:
    from . import production

    now_iso = datetime.now(UTC).isoformat()
    new_rec = {
        **reference_rights_record(ref),
        "permission": "revoked", "rights_scope": [], "revoked": True, "revoked_at": now_iso,
        "revoke_scope": scope, "revoke_reason": reason.strip()[:500], "revoked_by": revoked_by.strip()[:120] or "rights_holder",
    }
    ref.permission = "revoked"
    ref.analysis_data = {**(ref.analysis_data or {}), "rights_record": new_rec}
    cancelled_jobs: list[str] = []
    for job in db.scalars(select(JobModel).where(JobModel.state.in_(production.ACTIVE_JOB_STATES))).all():
        if (job.params or {}).get("reference_id") == ref.id or (ref.source_asset_id and ref.source_asset_id in (job.input_assets or [])):
            job.fence, job.state, job.wait_reason = (job.fence or 0) + 1, "cancelled", f"权属撤回({scope})：{reason or '已停止后续任务'}"
            cancelled_jobs.append(job.id)
    cleared_proxies, invalidated_ids, vault = [], [], storage_gc.configured_vault()
    if ref.source_asset_id and (src := db.get(AssetModel, ref.source_asset_id)) is not None:
        src.source = {**(src.source or {}), "rights_record": new_rec, "rights_revoked": True}
        for pid in list(src.proxy_ids or []):
            if (pa := db.get(AssetModel, pid)) is not None:
                vault.object_path(pa.sha256).unlink(missing_ok=True)
                cleared_proxies.append(pid)
        thumb = vault.proxies_dir / f"{src.sha256}_thumb.jpg"
        if thumb.is_file():
            thumb.unlink(missing_ok=True)
            cleared_proxies.append(thumb.name)
        src.proxy_ids = []
        if scope == "invalidate_derived":
            for sid in lineage.mark_downstream_stale(db, src.id, None, reason=f"上游参考素材撤权({scope})：{reason or '已失效'}", project_id=ref.project_id):
                if (da := db.get(AssetModel, sid)) is not None:
                    da.source = {**(da.source or {}), "rights_revoked": True, "revoke_scope": scope, "revoked_reference_id": ref.id}
                    invalidated_ids.append(sid)
            shutil.rmtree(vault.proxies_dir / f"ref_{ref.id}", ignore_errors=True)
    ev = emit_event(
        db, "rights.revoked",
        {"reference_id": ref.id, "source_asset_id": ref.source_asset_id, "scope": scope, "reason": reason, "revoked_by": revoked_by, "cancelled_job_ids": cancelled_jobs, "invalidated_derived_asset_ids": invalidated_ids, "cleared_proxies": cleared_proxies, "preserved_original_policy": "original_abstract_creations_preserved"},
        project_id=ref.project_id,
    )
    return {
        "reference_id": ref.id, "permission": ref.permission, "scope": scope, "revoked_at": now_iso,
        "cancelled_job_ids": cancelled_jobs, "invalidated_derived_asset_ids": invalidated_ids, "cleared_proxies": cleared_proxies,
        "preserved_original_policy": "original_abstract_creations_preserved", "audit_event_id": ev.id,
    }
