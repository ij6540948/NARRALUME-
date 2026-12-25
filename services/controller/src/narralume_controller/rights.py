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
VALID_RECORD_PERMISSIONS: tuple[str, ...] = (*VALID_PERMISSIONS, "unverified_local")
VALID_RECORD_PERMISSION_SET = frozenset(VALID_RECORD_PERMISSIONS)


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
    perm = str(permission or "").strip()
    if perm not in VALID_RECORD_PERMISSION_SET:
        raise HTTPException(
            status_code=422,
            detail={"code": "invalid_permission", "message": f"未登记的权属类型：{perm}", "valid_permissions": list(VALID_RECORD_PERMISSIONS)},
        )
    resolved_hash = (proof_hash or "").strip().lower() or None
    resolved_proof_id = (proof_asset_id or "").strip() or None
    if resolved_proof_id:
        proof_asset = db.get(AssetModel, resolved_proof_id)
        if proof_asset is None:
            raise HTTPException(status_code=422, detail={"code": "proof_asset_missing", "message": f"授权凭证素材不存在：{resolved_proof_id}"})
        resolved_hash = resolved_hash or (proof_asset.sha256 or "").lower()
    exp_dt = _parse_iso(expires_at)
    scopes = normalize_scopes(rights_scope, fallback_permission=perm)
    if perm == "unverified_local":
        if extra := [s for s in scopes if s not in {"analyze", "play"}]:
            raise HTTPException(
                status_code=422,
                detail={"code": "scope_exceeds_permission", "message": f"未声明商业权属的本地素材禁止申请高阶权限：{', '.join(extra)}", "allowed_scopes": ["analyze", "play"]},
            )
        scopes = [s for s in scopes if s in {"analyze", "play"}] or ["analyze", "play"]
    elif perm == "authorized_analysis_only":
        scopes = [s for s in scopes if s in {"analyze", "play"}] or ["analyze", "play"]
    elif perm == "public_reference_abstract_only":
        scopes = [s for s in scopes if s == "play"] if rights_scope is not None else []
    rec: dict[str, Any] = {
        "permission": perm, "rights_basis": perm, "rights_scope": scopes,
        "proof_asset_id": resolved_proof_id, "proof_hash": resolved_hash,
        "expires_at": exp_dt.isoformat() if exp_dt else None,
        "revoked": False, "revoke_scope": None, "note": note.strip()[:500] if note else "",
        "updated_at": datetime.now(UTC).isoformat(),
    }
    if perm == "authorized_analysis_only":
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
    if "analyze" not in scopes:
        raise HTTPException(
            status_code=403,
            detail={
                "code": "no_rights",
                "message": "该参考素材缺少 analyze 权限，禁止拆解分析",
                "missing_scopes": ["analyze"],
                "granted_scopes": sorted(scopes),
            },
        )
    return rec


def _linked_references(db: Session, asset: AssetModel) -> list[ReferenceModel]:
    conds = [ReferenceModel.source_asset_id == asset.id]
    if asset.sha256:
        conds.append(ReferenceModel.immutable_source_hash == asset.sha256)
    return list(db.scalars(select(ReferenceModel).where(or_(*conds))))


def _utc_dt(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo else dt.replace(tzinfo=UTC)


def _parse_optional_iso(ts: Any) -> datetime | None:
    if not ts or not str(ts).strip():
        return None
    try:
        dt = datetime.fromisoformat(str(ts).strip().replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=UTC)
    except ValueError:
        return None


def _upstream_revoked(db: Session, asset: AssetModel) -> tuple[bool, str]:
    if (asset.source or {}).get("rights_revoked"):
        return True, "该素材授权已撤回或由已失效参考原片派生，禁止继续使用或发布"
    graph = lineage._dependency_graph(db)
    if asset.id not in graph:
        return False, ""
    asset_ts = _utc_dt(asset.created_at)
    for uid in nx.ancestors(graph, asset.id):
        up = db.get(AssetModel, uid)
        if up is None:
            continue
        up_src = up.source or {}
        up_rec = up_src.get("rights_record") if isinstance(up_src.get("rights_record"), dict) else {}
        ref_recs = [reference_rights_record(r) for r in _linked_references(db, up)]
        revoked_records = [r for r in [up_rec, *ref_recs] if r.get("revoked") or r.get("permission") == "revoked"]
        is_rev = bool(up_src.get("rights_revoked")) or bool(revoked_records)
        if not is_rev:
            continue
        scopes = {str(r.get("revoke_scope") or "") for r in revoked_records if r.get("revoke_scope")}
        if up_src.get("revoke_scope"):
            scopes.add(str(up_src["revoke_scope"]))
        if not scopes or "invalidate_derived" in scopes or any(s != "stop_future_only" for s in scopes):
            return True, f"上游参考素材「{up.original_name or up.id}」授权已撤回并要求作废派生介质，禁止复用或发布"
        rev_times = [t for t in (_parse_optional_iso(up_src.get("revoked_at")), *(_parse_optional_iso(r.get("revoked_at")) for r in revoked_records)) if t is not None]
        if asset_ts is not None and rev_times and asset_ts > min(rev_times):
            return True, f"上游参考素材「{up.original_name or up.id}」已撤权，禁止在撤权后继续派生或发布"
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


def assert_publish_allowed(db: Session, film: AssetModel, project: ProjectModel | None = None, cover_asset: AssetModel | None = None) -> None:
    assert_assets_allowed(db, [film], required_scopes=("commercial_publish",), action_label="对外商业发布")
    if cover_asset is not None:
        assert_assets_allowed(db, [cover_asset], required_scopes=("pixel_reuse", "commercial_publish"), action_label="作为商业发布封面")
    if project is not None:
        tl_ids = {c.get("asset_id") for t in ((project.timeline_data or {}).get("tracks") or []) for c in (t.get("clips") or []) if c.get("asset_id")}
        tl_assets = [a for aid in tl_ids if (a := db.get(AssetModel, aid)) is not None]
        if tl_assets:
            assert_assets_allowed(db, tl_assets, required_scopes=("pixel_reuse", "commercial_publish"), action_label="将无权素材直接发布")


def cleanup_analysis_sandbox(db: Session, ref: ReferenceModel, *, force: bool = False) -> dict[str, Any]:
    """Purge temporary downloaded media & proxy files after analysis while retaining 100% of abstract analysis_data & video_md."""
    rec = reference_rights_record(ref)
    policy = rec.get("sandbox_cleanup_policy")
    if not force and policy != "purge_media_after_analysis_retain_abstract_only":
        return {"purged": False, "reference_id": ref.id, "reason": "policy_not_applicable"}
    now_iso = datetime.now(UTC).isoformat()
    vault = storage_gc.configured_vault()
    removed_files: list[str] = []
    old_src_id = ref.source_asset_id
    if old_src_id and (src := db.get(AssetModel, old_src_id)) is not None:
        shared_others = list(db.scalars(select(AssetModel.id).where(AssetModel.sha256 == src.sha256, AssetModel.id != src.id).limit(1)))
        if not shared_others and src.sha256:
            for p in {vault.object_path(src.sha256), vault.primary_object_path(src.sha256), vault.hot_object_path(src.sha256)}:
                if p.is_file():
                    p.unlink(missing_ok=True)
                    removed_files.append(p.name)
        for pid in list(src.proxy_ids or []):
            if (pa := db.get(AssetModel, pid)) is not None and pa.sha256:
                for pp in {vault.object_path(pa.sha256), vault.primary_object_path(pa.sha256), vault.hot_object_path(pa.sha256)}:
                    if pp.is_file():
                        pp.unlink(missing_ok=True)
                        removed_files.append(pp.name)
        thumb = vault.proxies_dir / f"{src.sha256}_thumb.jpg"
        if thumb.is_file():
            thumb.unlink(missing_ok=True)
            removed_files.append(thumb.name)
        src.proxy_ids = []
        src.source = {**(src.source or {}), "sandbox_purged_at": now_iso}
    ref_proxy_dir = vault.proxies_dir / f"ref_{ref.id}"
    if ref_proxy_dir.exists():
        shutil.rmtree(ref_proxy_dir, ignore_errors=True)
        removed_files.append(ref_proxy_dir.name)
    ref.source_asset_id = None
    ref.analysis_data = {**(ref.analysis_data or {}), "sandbox_purged_at": now_iso, "purged_source_asset_id": old_src_id}
    ev = emit_event(db, "rights.sandbox.purged", {"reference_id": ref.id, "purged_source_asset_id": old_src_id, "removed_files": removed_files, "sandbox_purged_at": now_iso}, project_id=ref.project_id)
    return {"purged": True, "reference_id": ref.id, "purged_source_asset_id": old_src_id, "removed_files": removed_files, "sandbox_purged_at": now_iso, "abstract_retained": True, "audit_event_id": ev.id}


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
        src.source = {**(src.source or {}), "rights_record": new_rec, "rights_revoked": True, "revoke_scope": scope, "revoked_at": now_iso}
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
                    da.source = {**(da.source or {}), "rights_revoked": True, "revoke_scope": scope, "revoked_reference_id": ref.id, "revoked_at": now_iso}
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
