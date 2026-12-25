"""Ops, durability, tiered storage, GC, diagnostics, bundles, plugins & model-dir API router."""
from __future__ import annotations

import os
import signal
import threading
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from .. import backup, diagnostics, plugins, release_bundle, storage_gc
from .. import db as dbm
from ..config import settings
from ..db import get_db
from ..helpers import emit_event, load_config, save_preference, stop_mdns_advertiser
from ..models import WorkerModel
from ..worker_auth import local_only

router = APIRouter(prefix="/api/v1", tags=["ops"])


@router.get("/health/services")
def health_services(db: Session = Depends(get_db)):
    return diagnostics.check_services_health(db)


@router.post("/platform/shutdown", dependencies=[Depends(local_only)])
def platform_shutdown(delay_ms: int = Query(default=150, ge=0, le=5000)):
    """Trigger graceful controller shutdown (stops mDNS advertiser & signals SIGTERM)."""
    stop_mdns_advertiser()
    if os.getenv("NARRALUME_TEST_NO_EXIT") != "1":
        threading.Timer(delay_ms / 1000.0, lambda: os.kill(os.getpid(), signal.SIGTERM)).start()
    return {"shutting_down": True, "pid": os.getpid()}


@router.get("/platform/version")
def platform_version():
    cur_rev: str | None = None
    head_rev: str | None = None
    try:
        cur_rev = dbm.current_revision()
        head_rev = dbm.head_revision()
    except (SQLAlchemyError, RuntimeError, OSError):
        cur_rev, head_rev = None, None
    return {
        "app_version": "1.3.0",
        "schema_version": settings.schema_version,
        "alembic_revision": cur_rev,
        "head_revision": head_rev,
        "offline_mode": settings.is_offline_mode(),
        "bundles": release_bundle.list_bundles(),
    }


@router.get("/platform/storage")
def get_platform_storage():
    cfg = load_config("storage.json")
    vault = storage_gc.configured_vault(cfg)
    ok, quota = storage_gc.check_disk_quota(vault.primary_root, storage_cfg=cfg)
    return {"config": cfg, "vault": vault.storage_info(), "quota": {"ok": ok, **quota}}


class StorageConfigReq(BaseModel):
    primary_vault_root: str | None = None
    hot_cache: dict[str, Any] | None = None
    prefetch: dict[str, Any] | None = None
    quota: dict[str, Any] | None = None
    gc: dict[str, Any] | None = None
    storage_host_backpressure: dict[str, Any] | None = None


@router.put("/platform/storage", dependencies=[Depends(local_only)])
def update_platform_storage(req: StorageConfigReq):
    patch = {k: v for k, v in req.model_dump(exclude_none=True).items()}
    if "primary_vault_root" in patch and patch["primary_vault_root"].strip():
        target = Path(patch["primary_vault_root"].strip())
        if not target.is_absolute():
            raise HTTPException(status_code=422, detail={"code": "invalid_path", "message": "主存储路径必须为绝对路径"})
        try:
            target.mkdir(parents=True, exist_ok=True)
        except OSError as exc:
            raise HTTPException(status_code=422, detail={"code": "unreachable_storage", "message": f"无法访问存储路径：{exc}"}) from exc
    save_preference("storage.json", patch)
    return get_platform_storage()


@router.get("/platform/storage/gc/dry-run")
def storage_gc_dry_run(retention_days: int | None = Query(default=None, ge=0, le=3650), db: Session = Depends(get_db)):
    return storage_gc.gc_scan(db, retention_days=retention_days)


class GcRunReq(BaseModel):
    batch_id: str | None = None
    retention_days: int | None = Field(default=None, ge=0, le=3650)
    quarantine_days: int | None = Field(default=None, ge=0, le=3650)


@router.post("/platform/storage/gc/run", dependencies=[Depends(local_only)])
def storage_gc_run(req: GcRunReq, db: Session = Depends(get_db)):
    res = storage_gc.run_safe_gc(db, batch_id=req.batch_id, retention_days=req.retention_days, quarantine_days=req.quarantine_days)
    db.commit()
    return res


@router.post("/platform/storage/gc/restore/{batch_id}", dependencies=[Depends(local_only)])
def storage_gc_restore(batch_id: str):
    try:
        return storage_gc.gc_restore(batch_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": str(exc)}) from exc


@router.post("/platform/storage/reclaim-cache", dependencies=[Depends(local_only)])
def storage_reclaim_cache(db: Session = Depends(get_db)):
    return storage_gc.reclaim_rebuildable_cache(db)


@router.get("/platform/diagnostics")
def get_diagnostics(db: Session = Depends(get_db)):
    return diagnostics.run_diagnostics(db)


class RepairReq(BaseModel):
    dry_run: bool = True


@router.post("/platform/diagnostics/repair", dependencies=[Depends(local_only)])
def post_diagnostics_repair(req: RepairReq):
    return diagnostics.repair_diagnostics(dry_run=req.dry_run)


class BundleSnapReq(BaseModel):
    label: str = ""
    app_version: str = "1.3.0"


@router.post("/platform/bundles/snapshot", dependencies=[Depends(local_only)])
def create_bundle_snapshot(req: BundleSnapReq, db: Session = Depends(get_db)):
    return release_bundle.snapshot_bundle(db, label=req.label, app_version=req.app_version)


@router.get("/platform/bundles")
def get_bundles():
    return {"bundles": release_bundle.list_bundles()}


@router.post("/platform/bundles/{bundle_id}/rollback", dependencies=[Depends(local_only)])
def post_bundle_rollback(bundle_id: str, db: Session = Depends(get_db)):
    try:
        return release_bundle.rollback_bundle(db, bundle_id)
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": str(exc)}) from exc


class WorkflowRegressionReq(BaseModel):
    workflows: list[dict[str, Any]]
    object_info: dict[str, Any]


@router.post("/workflows/regression-check")
def workflow_regression_check(req: WorkflowRegressionReq):
    return release_bundle.check_workflows_regression(req.workflows, req.object_info)


class PluginManifestReq(BaseModel):
    manifest: dict[str, Any]


@router.post("/plugins/validate")
def post_plugins_validate(req: PluginManifestReq):
    return plugins.validate_plugin_manifest(req.manifest)


@router.get("/plugins")
def get_plugins():
    return plugins.list_plugins()


@router.post("/plugins/register", dependencies=[Depends(local_only)])
def post_plugins_register(req: PluginManifestReq):
    try:
        return plugins.register_plugin(req.manifest)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_plugin_manifest", "message": str(exc)}) from exc


@router.delete("/plugins/{plugin_id}", dependencies=[Depends(local_only)])
def delete_plugin(plugin_id: str):
    try:
        return plugins.unregister_plugin(plugin_id)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": str(exc)}) from exc


class PluginTestHookReq(BaseModel):
    hook: str = "on_event"
    payload: dict[str, Any] = Field(default_factory=dict)


@router.post("/plugins/{plugin_id}/test-hook", dependencies=[Depends(local_only)])
def post_plugin_test_hook(plugin_id: str, req: PluginTestHookReq):
    """Execute a real Pluggy hook (`on_event`, `validate_asset`, `transform_params`) and return receipts."""
    try:
        return plugins.test_plugin_hook(plugin_id, req.hook, req.payload)
    except KeyError as exc:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": str(exc)}) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_hook", "message": str(exc)}) from exc


class ModelDirsReq(BaseModel):
    model_dirs: list[str] = Field(min_length=1, max_length=16)


@router.put("/workers/{worker_id}/model-dirs", dependencies=[Depends(local_only)])
def update_worker_model_dirs(worker_id: str, req: ModelDirsReq, db: Session = Depends(get_db)):
    """Relocate/add worker model directories & emit ComfyUI extra_model_paths.yaml without redownload (A19-12)."""
    worker = db.get(WorkerModel, worker_id)
    if worker is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"节点 {worker_id} 不存在"})
    for d in req.model_dirs:
        if not Path(d).is_absolute():
            raise HTTPException(status_code=422, detail={"code": "invalid_path", "message": f"模型目录必须为绝对路径：{d}"})
    yaml_path = settings.resolved_data_dir() / "workers" / worker_id / "extra_model_paths.yaml"
    diagnostics.sync_extra_model_paths(req.model_dirs, yaml_path)
    worker.capability_manifest = {**(worker.capability_manifest or {}), "model_dirs": req.model_dirs, "extra_model_paths_yaml": str(yaml_path)}
    emit_event(db, "worker.model_dirs.updated", {"worker_id": worker_id, "model_dirs": req.model_dirs})
    db.commit()
    return {"worker_id": worker_id, "model_dirs": req.model_dirs, "extra_model_paths_yaml": str(yaml_path), "redownload_required": False}


class ConfirmRestoreReq(BaseModel):
    decision: str
    confirmation_token: str


@router.post("/jobs/{job_id}/confirm-after-restore", dependencies=[Depends(local_only)], include_in_schema=False)
def post_confirm_after_restore(job_id: str, req: ConfirmRestoreReq, db: Session = Depends(get_db)):
    """Compatibility alias delegating to canonical POST /api/v1/platform/backup/confirm-job/{job_id}."""
    return backup.confirm_after_restore(db, job_id, req.decision, req.confirmation_token)


@router.post("/workflows/portable/export", dependencies=[Depends(local_only)], include_in_schema=False)
def workflows_portable_export(req: dict[str, Any], db: Session = Depends(get_db)):
    """Compatibility alias delegating to canonical POST /api/v1/flows/portable/export."""
    from .flows import PortableExportReq, export_portable_workflow

    return export_portable_workflow(PortableExportReq(**req), db)


@router.post("/workflows/portable/import", dependencies=[Depends(local_only)], include_in_schema=False)
def workflows_portable_import(bundle: dict[str, Any], dry_run: bool = Query(default=True), db: Session = Depends(get_db)):
    """Compatibility alias delegating to canonical POST /api/v1/flows/portable/import."""
    from .flows import import_portable_workflow

    return import_portable_workflow(bundle, db, dry_run=dry_run)
