"""Disk quota gate, I/O backpressure, thermal hysteresis throttle, rebuildable cache reclaim & safe GC."""
from __future__ import annotations

import json
import os
import re
import shutil
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psutil
from adapters.asset_vault import AssetVault
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import settings
from .helpers import emit_event, load_config
from .models import (
    AssetModel,
    CastModel,
    CharacterBibleModel,
    JobModel,
    ProductionRunModel,
    ProjectModel,
    ReferenceModel,
    RevisionModel,
    ShotModel,
    TakeModel,
    ToolboxItemModel,
    UploadSessionModel,
)

_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)
_SHA_RE = re.compile(r"\b[0-9a-f]{64}\b", re.IGNORECASE)


def configured_vault(storage_cfg: dict[str, Any] | None = None) -> AssetVault:
    cfg = storage_cfg if storage_cfg is not None else load_config("storage.json")
    return AssetVault.from_storage_config(settings.resolved_data_dir() / "vault", cfg)


def check_disk_quota(path: Path | str | None = None, *, storage_cfg: dict[str, Any] | None = None) -> tuple[bool, dict[str, Any]]:
    """Verify partition free space against config/storage.json quota thresholds (A26-05)."""
    cfg = storage_cfg if storage_cfg is not None else load_config("storage.json")
    quota = cfg.get("quota") or {}
    min_free_gb = float(quota.get("min_free_gb", 20))
    warn_free_gb = float(quota.get("warn_free_gb", 50))
    target = Path(path) if path else configured_vault(cfg).primary_root
    probe = target if target.exists() else target.parent
    usage = psutil.disk_usage(str(probe))
    free_gb = round(usage.free / (1024**3), 2)
    ok = free_gb >= min_free_gb
    status = "ok" if free_gb >= warn_free_gb else ("warn" if ok else "WAITING_DISK_QUOTA")
    detail = {
        "path": str(target),
        "free_gb": free_gb,
        "total_gb": round(usage.total / (1024**3), 2),
        "min_free_gb": min_free_gb,
        "warn_free_gb": warn_free_gb,
        "status": status,
        "message": "" if ok else f"磁盘剩余空间 {free_gb} GB 低于预留门禁 {min_free_gb} GB，已暂停新任务派发",
    }
    return ok, detail


def storage_backpressure_penalty(worker: Any, *, storage_cfg: dict[str, Any] | None = None) -> int:
    """Thin delegation to single-source scheduling._io_backpressure_penalty (no duplicate implementation)."""
    from .scheduling import _io_backpressure_penalty

    return _io_backpressure_penalty(worker, storage_cfg=storage_cfg)


def thermal_throttle_reason(worker: Any, *, pool_cfg: dict[str, Any] | None = None) -> str | None:
    """Thin delegation to single-source scheduling.throttle_reason (no duplicate implementation)."""
    from .scheduling import throttle_reason

    return throttle_reason(worker, pool_cfg=pool_cfg)


def release_waiting_disk_quota_jobs(db: Session, *, path: Path | str | None = None, storage_cfg: dict[str, Any] | None = None) -> dict[str, Any]:
    """Re-queue WAITING_DISK_QUOTA jobs automatically once free space recovers above min_free_gb (A26-05)."""
    from . import production

    cfg = storage_cfg if storage_cfg is not None else load_config("storage.json")
    ok, detail = check_disk_quota(path, storage_cfg=cfg)
    if not ok:
        return {"ok": False, "quota": detail, "released_job_ids": [], "released_jobs": []}
    waiting = list(db.scalars(select(JobModel).where(JobModel.state == "WAITING_DISK_QUOTA").order_by(JobModel.created_at)))
    released_ids: list[str] = []
    for job in waiting:
        production.queue_job(db, job, "磁盘空间已恢复，重新入队")
        released_ids.append(job.id)
    if released_ids:
        db.flush()
        emit_event(db, "storage.quota.recovered", {"released_job_ids": released_ids, "quota": detail})
    return {"ok": True, "quota": detail, "released_job_ids": released_ids, "released_jobs": waiting}


def run_periodic_disk_check(db: Session, *, path: Path | str | None = None, storage_cfg: dict[str, Any] | None = None, vault: AssetVault | None = None) -> dict[str, Any]:
    """Periodic disk quota check: reclaim rebuildable cache below warn_free_gb and auto-release WAITING_DISK_QUOTA jobs once recovered."""
    cfg = storage_cfg if storage_cfg is not None else load_config("storage.json")
    ok, detail = check_disk_quota(path, storage_cfg=cfg)
    reclaimed: dict[str, Any] | None = None
    dirty = False
    if detail["free_gb"] < detail["warn_free_gb"] or not ok:
        reclaimed = reclaim_rebuildable_cache(db, vault=vault or configured_vault(cfg))
        emit_event(db, "storage.gc.auto_reclaim", {"quota": detail, "reclaimed": reclaimed})
        dirty = True
        ok, detail = check_disk_quota(path, storage_cfg=cfg)
    released_ids: list[str] = []
    if ok:
        rel = release_waiting_disk_quota_jobs(db, path=path, storage_cfg=cfg)
        released_ids = list(rel["released_job_ids"])
        if released_ids:
            dirty = True
    if dirty:
        db.commit()
    return {"ok": ok, "quota": detail, "reclaimed": reclaimed, "released_job_ids": released_ids}


def _extract_refs(blob: Any, ids: set[str], shas: set[str]) -> None:
    text = json.dumps(blob, ensure_ascii=False, default=str)
    ids.update(m.group(0) for m in _UUID_RE.finditer(text))
    shas.update(m.group(0).lower() for m in _SHA_RE.finditer(text))


def collect_referenced_assets(db: Session, *, retention_days: int | None = None) -> dict[str, Any]:
    """Exact cross-table reference collector replacing substring scans (A26-06)."""
    from .production import ACTIVE_JOB_STATES

    days = int(retention_days if retention_days is not None else (load_config("storage.json").get("gc") or {}).get("retention_days", 14))
    cutoff = datetime.now(UTC) - timedelta(days=max(0, days))
    places: dict[str, str] = {}
    ids, shas = set(), set()

    def _mark(label: str, blob: Any) -> None:
        local_ids, local_shas = set(), set()
        _extract_refs(blob, local_ids, local_shas)
        ids.update(local_ids)
        shas.update(local_shas)
        for aid in local_ids:
            places.setdefault(aid, label)

    titles = {p.id: f"《{p.title}》" for p in db.scalars(select(ProjectModel))}
    for p in db.scalars(select(ProjectModel)):
        # Protect project-bound linked_assets for active (non-trashed) projects to prevent GC/purge data loss.
        p_settings = p.settings or {}
        settings_blob = p_settings if not p_settings.get("trashed_at") else {k: v for k, v in p_settings.items() if k != "linked_assets"}
        _mark(titles[p.id], [settings_blob, p.script_data, p.timeline_data, p.cover_url])
    shots = {s.id: s for s in db.scalars(select(ShotModel))}
    for s in shots.values():
        _mark(titles.get(s.project_id, "片子"), [s.ref_asset_ids, s.camera, s.preview_url])
    for t in db.scalars(select(TakeModel)):
        if t.shot_id in shots:
            _mark(titles.get(shots[t.shot_id].project_id, "片子"), t.output_asset_ids)
    for model in (CastModel, CharacterBibleModel):
        for row in db.scalars(select(model)):
            _mark("造型室", [getattr(row, c.key) for c in row.__mapper__.column_attrs])
    for ref in db.scalars(select(ReferenceModel)):
        _mark("爆款拆解", [ref.source_asset_id, ref.immutable_source_hash])
    for job in db.scalars(select(JobModel)):
        if job.state in ACTIVE_JOB_STATES or job.kind == "publish.video":
            _mark("活跃或发布任务", [job.input_assets, job.outputs, (job.params or {}).get("asset_sha256")])
    for run in db.scalars(select(ProductionRunModel)):
        _mark("生产批次", [run.artifacts, run.feedback_records])
    for item in db.scalars(select(ToolboxItemModel)):
        _mark(f"工具箱 {item.name}", item.versions)
    for rev in db.scalars(select(RevisionModel)):
        created = rev.created_at if rev.created_at and rev.created_at.tzinfo else (rev.created_at.replace(tzinfo=UTC) if rev.created_at else datetime.now(UTC))
        if created >= cutoff:
            _mark(f"{titles.get(rev.project_id or '', '版本历史')}（保留窗）", rev.snapshot)
    for up in db.scalars(select(UploadSessionModel).where(UploadSessionModel.committed.is_(False))):
        shas.add((up.sha256 or "").lower())
    return {"asset_ids": ids, "sha256s": shas, "places": places, "retention_days": days}


def _backup_verified_at() -> datetime | None:
    log_file = settings.resolved_data_dir() / "backup-verify-log.json"
    if not log_file.is_file():
        return None
    try:
        data = json.loads(log_file.read_text(encoding="utf-8"))
        if data.get("ok") and data.get("verified_at"):
            return datetime.fromisoformat(str(data["verified_at"]))
    except (OSError, ValueError):
        return None
    return None


def gc_scan(db: Session, *, retention_days: int | None = None, backup_cutoff: datetime | None = None, vault: AssetVault | None = None) -> dict[str, Any]:
    """Dry-run GC listing unreferenced objects while protecting retention window & unbacked originals (A26-06)."""
    v = vault or configured_vault()
    gc_cfg = load_config("storage.json").get("gc") or {}
    require_backup = bool(gc_cfg.get("require_backup_for_originals", True))
    refs = collect_referenced_assets(db, retention_days=retention_days)
    cutoff_backup = backup_cutoff if backup_cutoff is not None else _backup_verified_at()
    retention_cut = datetime.now(UTC) - timedelta(days=refs["retention_days"])
    candidates, protected = [], {"referenced": 0, "within_retention": 0, "unbacked_original": 0}
    reclaimable_bytes = 0
    for asset in db.scalars(select(AssetModel)):
        sha = (asset.sha256 or "").lower()
        if asset.id in refs["asset_ids"] or sha in refs["sha256s"]:
            protected["referenced"] += 1
            continue
        created = asset.created_at if asset.created_at and asset.created_at.tzinfo else (asset.created_at.replace(tzinfo=UTC) if asset.created_at else datetime.now(UTC))
        if created >= retention_cut:
            protected["within_retention"] += 1
            continue
        backed_up = cutoff_backup is not None and created <= cutoff_backup
        if require_backup and not backed_up:
            protected["unbacked_original"] += 1
            continue
        obj = v.primary_object_path(sha)
        size = obj.stat().st_size if obj.is_file() else int(asset.size or 0)
        reclaimable_bytes += size
        candidates.append({"asset_id": asset.id, "sha256": sha, "name": asset.original_name, "size": size, "backed_up": backed_up, "on_disk": obj.is_file()})
    return {"dry_run": True, "retention_days": refs["retention_days"], "candidates": candidates, "protected": protected, "reclaimable_bytes": reclaimable_bytes}


def gc_sweep(db: Session, *, batch_id: str | None = None, retention_days: int | None = None, backup_cutoff: datetime | None = None, vault: AssetVault | None = None) -> dict[str, Any]:
    """Move GC-eligible objects into recoverable quarantine/<batch_id>/ with manifest (A26-06)."""
    v = vault or configured_vault()
    plan = gc_scan(db, retention_days=retention_days, backup_cutoff=backup_cutoff, vault=v)
    bid = batch_id or f"gc-{uuid.uuid4().hex[:10]}"
    q_dir = v.quarantine_dir / bid
    moved: list[dict[str, Any]] = []
    if plan["candidates"]:
        q_dir.mkdir(parents=True, exist_ok=True)
    for item in plan["candidates"]:
        sha = item["sha256"]
        src = v.primary_object_path(sha)
        if src.is_file():
            dst = q_dir / sha
            if not dst.exists():
                shutil.move(str(src), str(dst))
            moved.append(item)
    if moved:
        (q_dir / "manifest.json").write_text(json.dumps({"batch_id": bid, "created_at": datetime.now(UTC).isoformat(), "items": moved}, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"batch_id": bid, "quarantined_count": len(moved), "reclaimed_bytes": sum(i["size"] for i in moved), "quarantine_dir": str(q_dir), "protected": plan["protected"]}


def gc_restore(batch_id: str, *, vault: AssetVault | None = None) -> dict[str, Any]:
    """Restore objects previously moved into quarantine/<batch_id>/ back to vault/objects/ (A26-06)."""
    v = vault or configured_vault()
    q_dir = v.quarantine_dir / batch_id
    manifest_file = q_dir / "manifest.json"
    if not manifest_file.is_file():
        raise FileNotFoundError(f"隔离批次 {batch_id} 不存在或已清空")
    manifest = json.loads(manifest_file.read_text(encoding="utf-8"))
    restored = 0
    for item in manifest.get("items") or []:
        sha = str(item["sha256"]).lower()
        src = q_dir / sha
        if src.is_file():
            dst = v.primary_object_path(sha)
            dst.parent.mkdir(parents=True, exist_ok=True)
            os.replace(src, dst)
            restored += 1
    shutil.rmtree(q_dir, ignore_errors=True)
    return {"batch_id": batch_id, "restored_count": restored}


def reclaim_rebuildable_cache(db: Session, *, vault: AssetVault | None = None, max_upload_age_hours: int = 24) -> dict[str, Any]:
    """Reclaim ONLY rebuildable proxies, expired uploads & synced hot cache; never delete originals (A26-05)."""
    v = vault or configured_vault()
    refs = collect_referenced_assets(db)
    reclaimed = {"uploads": 0, "proxies": 0, "hot_cache_evicted": 0, "bytes": 0}
    cutoff = datetime.now(UTC) - timedelta(hours=max_upload_age_hours)
    active_uploads = set(db.scalars(select(UploadSessionModel.id).where(UploadSessionModel.committed.is_(False), UploadSessionModel.created_at >= cutoff)))
    if v.uploads_dir.is_dir():
        for child in list(v.uploads_dir.iterdir()):
            if child.name not in active_uploads:
                sz = sum(p.stat().st_size for p in child.rglob("*") if p.is_file()) if child.is_dir() else child.stat().st_size
                shutil.rmtree(child, ignore_errors=True) if child.is_dir() else child.unlink(missing_ok=True)
                reclaimed["uploads"] += 1
                reclaimed["bytes"] += sz
    if v.proxies_dir.is_dir():
        for pf in list(v.proxies_dir.rglob("*")):
            if pf.is_file() and pf.stem not in refs["asset_ids"] and pf.stem.lower() not in refs["sha256s"]:
                reclaimed["bytes"] += pf.stat().st_size
                pf.unlink(missing_ok=True)
                reclaimed["proxies"] += 1
    reclaimed["hot_cache_evicted"] = v.evict_hot_cache(protected_shas=refs["sha256s"])
    return reclaimed


def plan_input_prefetch(
    db: Session,
    worker: Any,
    limit: int = 2,
    *,
    exclude_asset_ids: set[str] | None = None,
    storage_cfg: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Select upcoming queued job input assets compatible with worker for non-blocking LAN warm-cache prefetch (X01-03)."""
    from . import scheduling

    cfg = (storage_cfg if storage_cfg is not None else load_config("storage.json")).get("prefetch") or {}
    concurrency = max(1, int(cfg.get("concurrency") or 2))
    max_mbps = float(cfg.get("max_mbps") or 200)
    cap = max(0, int(limit))
    empty = {"asset_ids": [], "download_refs": [], "concurrency": concurrency, "max_mbps": max_mbps, "limit": cap}
    if cap == 0 or worker is None or scheduling.throttle_reason(worker) is not None:
        return empty
    abilities = scheduling._abilities(db)
    queued = list(db.scalars(select(JobModel).where(JobModel.state.in_(scheduling.WAITING)).order_by(JobModel.created_at)))
    ordered = scheduling.sort_jobs_by_priority(db, queued)
    excluded = set(exclude_asset_ids or ())
    chosen: list[str] = []
    seen: set[str] = set()
    for job in ordered:
        if len(chosen) >= cap:
            break
        only = (job.params or {}).get("worker_id")
        if only not in (None, worker.id):
            continue
        if not scheduling.able(worker, job, abilities, db=db):
            continue
        for aid in job.input_assets or []:
            if not aid or aid in excluded or aid in seen:
                continue
            if db.get(AssetModel, aid) is None:
                continue
            seen.add(aid)
            chosen.append(str(aid))
            if len(chosen) >= cap:
                break
    return {
        "asset_ids": chosen,
        "download_refs": [f"/api/v1/assets/{aid}/content" for aid in chosen],
        "concurrency": concurrency,
        "max_mbps": max_mbps,
        "limit": cap,
    }
