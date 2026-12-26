"""V5 Series Continuous Automation, Optimistic Continuity Ledger, Multi-Series Queue & Production Temporal Ops APIs."""
from __future__ import annotations

import os
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.asset_vault import migrate_local_vault_objects
from adapters.cluster_ops import load_hardware_affinity_config, match_worker_affinity_profile, worker_tier_score
from adapters.orchestrator_bridge import probe_orchestrator_health
from adapters.playbook_loader import repo_root
from adapters.series_continuity import (
    ContinuityVersionConflictError,
    compute_project_impact_scope,
    query_effective_continuity_entries,
    upsert_continuity_entry_cas,
)
from adapters.studio_config import load_studio_settings, update_studio_settings
from adapters.temporal_activities import load_automation_strategies, resolve_strategy_inputs
from adapters.temporal_facade import (
    audit_startup_production_consistency,
    get_series_automation_projection,
    signal_temporal_workflow,
    start_series_temporal_workflow,
    start_studio_queue_temporal_workflow,
)
from narralume_controller.config import _norm_path_key, settings
from narralume_controller.db import get_db
from narralume_controller.helpers import emit_event
from narralume_controller.models import ProjectModel, SeriesContinuityEntryModel, SeriesModel, StudioProductionQueueModel, WorkerModel

router = APIRouter(prefix="/api/v1", tags=["v5-series-automation"])


@router.get("/automation/strategies")
def get_automation_strategies_catalog():
    return load_automation_strategies()


def _disk_stats(path: Path) -> dict[str, Any]:
    try:
        target = path if path.exists() else path.parent
        u = shutil.disk_usage(str(target))
        return {"total_gb": round(u.total / (1024**3), 1), "free_gb": round(u.free / (1024**3), 1), "used_pct": round((u.used / max(1, u.total)) * 100.0, 1)}
    except Exception:
        return {"total_gb": None, "free_gb": None, "used_pct": None}


@router.get("/system/storage-routing")
def get_storage_and_hardware_routing(db: Session = Depends(get_db)):
    st_all = load_studio_settings()
    st_cfg = dict(st_all.get("storage") or {})
    aff_cfg = load_hardware_affinity_config()
    data_dir = settings.resolved_data_dir()
    local_vault = data_dir / "vault"
    vault_error: str | None = None
    try:
        vault_dir = settings.resolved_vault_dir()
        thumbs_dir = settings.resolved_thumbs_dir()
    except RuntimeError as exc:
        vault_error = str(exc)
        raw_cfg_v = (os.getenv("NARRALUME_VAULT_DIR") or str(st_cfg.get("vault_dir") or "")).strip()
        vault_dir = Path(raw_cfg_v) if raw_cfg_v else local_vault
        thumbs_dir = data_dir / "vault_thumbs_local"
    db_file = data_dir / "narralume.db"
    is_external_vault = _norm_path_key(vault_dir) != _norm_path_key(local_vault)
    env_override = bool((os.getenv("NARRALUME_VAULT_DIR") or "").strip())
    local_obj_dir = local_vault / "objects"
    local_existing_objects_count = sum(1 for p in local_obj_dir.rglob("*") if p.is_file()) if local_obj_dir.is_dir() else 0
    local_migration_warning = (
        f"本地默认素材库仍存有 {local_existing_objects_count} 个历史素材对象；切换独立文件服务器路径不会自动搬迁旧文件，请按需手动同步 objects/ 目录。"
        if (is_external_vault and local_existing_objects_count > 0)
        else None
    )
    workers = db.scalars(select(WorkerModel).order_by(WorkerModel.last_seen.desc())).all()
    matched_workers = []
    for w in workers:
        prof = match_worker_affinity_profile(w, aff_cfg)
        matched_workers.append({
            "id": w.id, "gpu_name": w.gpu_name, "pool": w.pool, "health": w.health,
            "tier_weight": worker_tier_score(w),
            "last_model_id": (w.metrics or {}).get("last_model_id"),
            "profile_id": prof.get("id") if prof else None,
            "profile_label": prof.get("label") if prof else "默认池规则",
        })
    return {
        "storage": {
            "db_path": str(db_file),
            "db_locked_local": True,
            "data_dir": str(data_dir),
            "data_disk": _disk_stats(data_dir),
            "vault_dir": str(vault_dir),
            "configured_vault_dir": str(st_cfg.get("vault_dir") or ""),
            "env_override": env_override,
            "vault_available": vault_error is None,
            "vault_error": vault_error,
            "is_external_vault": is_external_vault,
            "local_existing_objects_count": local_existing_objects_count,
            "local_migration_warning": local_migration_warning,
            "vault_disk": _disk_stats(vault_dir),
            "thumbs_dir": str(thumbs_dir),
            "keep_thumbs_local": bool(st_cfg.get("keep_thumbs_local", True)),
            "file_server_note": str(st_cfg.get("file_server_note") or ""),
        },
        "hardware_affinity": aff_cfg,
        "matched_workers": matched_workers,
    }


class StorageRoutingPatchReq(BaseModel):
    vault_dir: str | None = None
    keep_thumbs_local: bool | None = None
    affinity_enabled: bool | None = None
    peer_yield_enabled: bool | None = None
    model_affinity_bonus: int | None = None


@router.patch("/system/storage-routing")
def update_storage_and_hardware_routing(req: StorageRoutingPatchReq, db: Session = Depends(get_db)):
    patch: dict[str, Any] = {}
    if req.vault_dir is not None or req.keep_thumbs_local is not None:
        st_patch: dict[str, Any] = {}
        if req.vault_dir is not None:
            raw_v = req.vault_dir.strip()
            if raw_v:
                p = Path(raw_v)
                try:
                    if not p.is_dir():
                        p.mkdir(parents=True, exist_ok=True)
                    probe = p / f".narralume_probe_{uuid.uuid4().hex[:8]}"
                    probe.write_text("ok", encoding="utf-8")
                    probe.unlink(missing_ok=True)
                except Exception as exc:
                    raise HTTPException(status_code=400, detail={"code": "vault_unwritable", "message": f"素材库路径不可写或无法访问：{raw_v} ({exc})"}) from exc
            st_patch["vault_dir"] = raw_v
        if req.keep_thumbs_local is not None:
            st_patch["keep_thumbs_local"] = bool(req.keep_thumbs_local)
        patch["storage"] = st_patch
    if req.affinity_enabled is not None or req.peer_yield_enabled is not None or req.model_affinity_bonus is not None:
        aff_patch: dict[str, Any] = {}
        if req.affinity_enabled is not None:
            aff_patch["enabled"] = bool(req.affinity_enabled)
        if req.peer_yield_enabled is not None:
            aff_patch["peer_yield_enabled"] = bool(req.peer_yield_enabled)
        if req.model_affinity_bonus is not None:
            aff_patch["model_affinity_bonus"] = max(0, min(200, int(req.model_affinity_bonus)))
        patch["hardware_affinity"] = aff_patch
    if patch:
        update_studio_settings(patch)
    return get_storage_and_hardware_routing(db)


class VaultMigrateReq(BaseModel):
    prune_local: bool = False


@router.post("/system/storage-routing/migrate-local-vault")
def migrate_local_vault_to_configured_target(req: VaultMigrateReq | None = None, db: Session = Depends(get_db)):
    local_vault = settings.resolved_data_dir() / "vault"
    try:
        target_vault = settings.resolved_vault_dir()
    except RuntimeError as exc:
        raise HTTPException(status_code=503, detail={"code": "vault_unavailable", "message": str(exc)}) from exc
    prune = bool(req.prune_local) if req is not None else False
    res = migrate_local_vault_objects(local_vault, target_vault, prune_local=prune)
    emit_event(db, "storage.vault.migrated", {"copied": res["copied"], "skipped": res["skipped"], "verified": res["verified"], "error_count": len(res["errors"])})
    db.commit()
    return {"ok": len(res["errors"]) == 0, "local_vault_dir": str(local_vault), "target_vault_dir": str(target_vault), **res}


@router.get("/system/temporal-ops")
async def get_temporal_ops_status(db: Session = Depends(get_db)):
    health = await probe_orchestrator_health()
    orch_cfg = dict(load_studio_settings().get("orchestrator") or {})
    consistency = audit_startup_production_consistency(db)
    bak_dir = Path.home() / ".narralume" / "backups" / "temporal_pg"
    bak_files = [p for pat in ("*.tar.gz", "*.sql.gz") for p in bak_dir.glob(pat)] if bak_dir.is_dir() else []
    backups = sorted([{"name": p.name, "size": p.stat().st_size} for p in bak_files], key=lambda x: x["name"], reverse=True)[:10]
    return {
        "health": health,
        "config": orch_cfg,
        "consistency_audit": consistency,
        "backups": backups,
        "setup_script": str(repo_root() / "scripts" / "setup_master_temporal_wsl.ps1"),
        "compose_file": str(repo_root() / "deploy" / "temporal" / "docker-compose.temporal.yml"),
    }


class TemporalOpsActionReq(BaseModel):
    action: str = Field(..., pattern="^(health_check|backup_now|restart_stack|backup_business_sqlite|bootstrap_install|restore_backup)$")
    backup_file: str | None = None


@router.post("/system/temporal-ops/action")
def run_temporal_ops_action(req: TemporalOpsActionReq):
    if req.action == "backup_business_sqlite":
        import sqlite3
        from datetime import datetime, timezone

        src_db = settings.resolved_data_dir() / "narralume.db"
        if not src_db.is_file():
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "未找到业务数据库 narralume.db"})
        bak_dir = settings.resolved_data_dir() / "backups"
        bak_dir.mkdir(parents=True, exist_ok=True)
        dst = bak_dir / f"narralume_backup_{datetime.now(timezone.utc).strftime('%Y%m%d_%H%M%S')}.db"
        with sqlite3.connect(str(src_db)) as s_conn, sqlite3.connect(str(dst)) as d_conn:
            s_conn.backup(d_conn)
        return {"ok": True, "action": req.action, "backup_path": str(dst), "size": dst.stat().st_size}

    script = repo_root() / "scripts" / "setup_master_temporal_wsl.ps1"
    if not script.is_file():
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "缺少主控 Temporal 运维脚本"})
    ps_exe = shutil.which("pwsh") or shutil.which("pwsh.exe") or shutil.which("powershell.exe") or "powershell.exe"
    extra_args: list[str] = []
    timeout_s = 60
    if req.action == "bootstrap_install":
        timeout_s = 600
    elif req.action == "restore_backup":
        raw_name = (req.backup_file or "").strip()
        safe_name = Path(raw_name).name
        if not raw_name or safe_name != raw_name or "/" in raw_name or "\\" in raw_name or ".." in raw_name or safe_name in {".", ".."}:
            raise HTTPException(status_code=400, detail={"code": "invalid_backup_file", "message": "备份文件名非法，禁止路径穿越"})
        bak_root = (Path.home() / ".narralume" / "backups" / "temporal_pg").resolve()
        target_bak = (bak_root / safe_name).resolve()
        if target_bak.parent != bak_root or not target_bak.is_file():
            raise HTTPException(status_code=404, detail={"code": "backup_not_found", "message": f"未找到合法备份文件：{safe_name}"})
        extra_args = ["-RestoreBackup", str(target_bak)]
        timeout_s = 300
    else:
        flag_map = {"health_check": "-HealthCheck", "backup_now": "-BackupNow", "restart_stack": "-RestartStack"}
        extra_args = [flag_map[req.action]]
        timeout_s = 180 if req.action == "backup_now" else (120 if req.action == "restart_stack" else 60)
    r = subprocess.run([ps_exe, "-NoProfile", "-WindowStyle", "Hidden", "-ExecutionPolicy", "Bypass", "-File", str(script), *extra_args], capture_output=True, text=True, timeout=timeout_s, check=False)
    return {"ok": r.returncode == 0, "action": req.action, "exit_code": r.returncode, "ps_exe": ps_exe, "stdout": (r.stdout or "")[-800:], "stderr": (r.stderr or "")[-800:]}


class ContinuityEntryUpsertReq(BaseModel):
    entry_id: str | None = None
    expected_version: int | None = None
    entity_type: str = "character_state"
    entity_id: str
    state_kind: str = "attribute"
    effective_from_ep: int = 1
    effective_to_ep: int | None = None
    effective_from_scene_id: str | None = None
    effective_from_shot_id: str | None = None
    effective_order_index: int | None = None
    draft_state: str | None = None
    status: str | None = None
    locked: bool = False
    source_origin: str | None = None
    asset_version_ref: str | None = None
    payload: dict[str, Any] | None = None
    force_unlock: bool = False


@router.get("/series/{series_id}/continuity")
def list_series_continuity(series_id: str, episode_number: int | None = None, scene_id: str | None = None, shot_id: str | None = None, order_index: int | None = None, include_drafts: bool = True, db: Session = Depends(get_db)):
    if not db.get(SeriesModel, series_id):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "系列不存在"})
    if episode_number is not None:
        rows = query_effective_continuity_entries(db, series_id, episode_number, scene_id=scene_id, shot_id=shot_id, order_index=order_index, include_drafts=include_drafts)
    else:
        q = select(SeriesContinuityEntryModel).where(SeriesContinuityEntryModel.series_id == series_id, SeriesContinuityEntryModel.status == "active")
        if not include_drafts:
            q = q.where(SeriesContinuityEntryModel.draft_state == "approved")
        rows = db.scalars(q.order_by(SeriesContinuityEntryModel.effective_from_ep.asc(), SeriesContinuityEntryModel.created_at.asc())).all()
    return {
        "series_id": series_id,
        "items": [
            {
                "id": r.id, "entity_type": r.entity_type, "entity_id": r.entity_id, "state_kind": r.state_kind,
                "effective_from_ep": r.effective_from_ep, "effective_to_ep": r.effective_to_ep,
                "effective_from_scene_id": r.effective_from_scene_id, "effective_from_shot_id": r.effective_from_shot_id,
                "effective_order_index": r.effective_order_index, "draft_state": r.draft_state, "status": r.status,
                "locked": r.locked, "version": r.version, "previous_version_id": r.previous_version_id,
                "source_origin": r.source_origin, "asset_version_ref": r.asset_version_ref, "payload": r.payload,
                "updated_at": r.updated_at.isoformat() if r.updated_at else None,
            }
            for r in rows
        ],
    }


@router.post("/series/{series_id}/continuity")
def upsert_series_continuity(series_id: str, req: ContinuityEntryUpsertReq, db: Session = Depends(get_db)):
    if not db.get(SeriesModel, series_id):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "系列不存在"})
    try:
        row = upsert_continuity_entry_cas(db, series_id, **req.model_dump())
        emit_event(db, "series.continuity.updated", {"series_id": series_id, "entry_id": row.id, "version": row.version, "entity_id": row.entity_id})
        db.commit()
        return {"id": row.id, "version": row.version, "previous_version_id": row.previous_version_id, "locked": row.locked, "status": row.status}
    except ContinuityVersionConflictError as exc:
        db.rollback()
        raise HTTPException(status_code=409, detail={"code": "version_conflict", "message": str(exc), "expected_version": exc.expected_version, "actual_version": exc.actual_version}) from exc
    except PermissionError as exc:
        db.rollback()
        raise HTTPException(status_code=423, detail={"code": "entity_locked", "message": str(exc)}) from exc
    except KeyError as exc:
        db.rollback()
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": str(exc)}) from exc


class ImpactPreviewReq(BaseModel):
    project_id: str
    changed_inputs: list[str] = Field(default_factory=list)


@router.post("/series/{series_id}/impact-scope")
def preview_series_impact_scope(series_id: str, req: ImpactPreviewReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, req.project_id)
    if not proj or (proj.series_id and proj.series_id != series_id):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "剧集项目不存在"})
    return compute_project_impact_scope(db, proj, req.changed_inputs)


@router.post("/series/{series_id}/ingest-script")
async def ingest_series_script_document(
    series_id: str,
    raw_text: str = Form(default=""),
    target_episodes: int | None = Form(default=None),
    create_episode_projects: bool = Form(default=True),
    preserve_original_verbatim: bool = Form(default=True),
    file: UploadFile | None = File(default=None),
    db: Session = Depends(get_db),
):
    from adapters.script_ingest_planner import extract_document_payload, parse_multi_episode_document

    ser = db.get(SeriesModel, series_id)
    if not ser:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "系列不存在"})
    extracted_meta: dict[str, Any] = {"source": "raw_text"}
    text_body = raw_text
    if file is not None:
        raw_bytes = await file.read()
        try:
            ext_res = extract_document_payload(file.filename or "script.txt", raw_bytes)
        except Exception as exc:
            raise HTTPException(status_code=422, detail={"code": "invalid_document", "message": f"文档解析失败，请检查文件格式是否完整：{exc}"}) from exc
        text_body = str(ext_res.get("text") or "")
        extracted_meta = {k: v for k, v in ext_res.items() if k != "text"}
        if ext_res.get("scanned_pdf_ocr_required") and not text_body.strip():
            raise HTTPException(status_code=422, detail={"code": "ocr_required", "message": "检测到扫描版 PDF 未含可提取文本层，请先通过 OCR 识别后再导入，绝不生成虚构剧本", "meta": extracted_meta})
    if not text_body.strip():
        raise HTTPException(status_code=400, detail={"code": "empty_script", "message": "导入文本为空"})
    try:
        parsed = parse_multi_episode_document(text_body, default_title=ser.title, target_episodes=target_episodes, preserve_original_verbatim=preserve_original_verbatim)
    except Exception as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_document", "message": f"剧本文档结构解析失败：{exc}"}) from exc
    created_projects: list[dict[str, Any]] = []
    if create_episode_projects:
        existing_by_ep = {int(p.episode_number): p for p in db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id)).all()}
        for ep in parsed.get("episodes") or []:
            ep_no = int(ep.get("episode_number") or 1)
            if ep_no in existing_by_ep:
                p = existing_by_ep[ep_no]
                if not ((p.settings or {}).get("locks") or {}).get("script"):
                    p.script_data = {**(p.script_data or {}), "episodes_source": "ingested_verbatim" if preserve_original_verbatim else "ingested", "scenes": ep.get("scenes") or [], "raw_text": ep.get("raw_text", ""), "characters": ep.get("characters") or []}
                created_projects.append({"project_id": p.id, "episode_number": ep_no, "title": p.title, "updated": True})
            else:
                p = ProjectModel(series_id=series_id, episode_number=ep_no, title=str(ep.get("title") or f"{ser.title} 第{ep_no}集"), prompt=str(ep.get("summary") or ep.get("raw_text", "")[:240]), active_mode="auto", settings={"confirm_storyboard_before_generate": False}, script_data={"episodes_source": "ingested_verbatim" if preserve_original_verbatim else "ingested", "scenes": ep.get("scenes") or [], "raw_text": ep.get("raw_text", ""), "characters": ep.get("characters") or []})
                db.add(p)
                db.flush()
                existing_by_ep[ep_no] = p
                created_projects.append({"project_id": p.id, "episode_number": ep_no, "title": p.title, "created": True})
        db.commit()
    return {"series_id": series_id, "extract_meta": extracted_meta, "episode_count": len(parsed.get("episodes") or []), "characters": parsed.get("characters") or [], "episodes_created_or_updated": created_projects, "parsed_preview": parsed}


class ProgressiveStageReq(BaseModel):
    stage: str = Field(..., pattern="^(concepts|series_bible|series_outline|episode_script|continuity_audit|format_adapt)$")
    market: str = "CN"
    source_text: str = ""
    target_episodes: int = 10
    user_feedback: str = ""


@router.post("/series/{series_id}/progressive-plan")
def run_series_progressive_plan(series_id: str, req: ProgressiveStageReq, db: Session = Depends(get_db)):
    from adapters.cognition_router import ScopedAccountRateLimitedError
    from adapters.script_ingest_planner import run_progressive_series_stage

    ser = db.get(SeriesModel, series_id)
    if not ser:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "系列不存在"})
    try:
        res = run_progressive_series_stage(db, ser, req.stage, market=req.market, source_text=req.source_text, target_episodes=req.target_episodes, user_feedback=req.user_feedback)
    except ScopedAccountRateLimitedError as exc:
        db.rollback()
        raise HTTPException(
            status_code=429,
            detail={
                "code": "ai_account_rate_limited",
                "message": f"当前 AI 账号触发限流冷却，请等待 {exc.retry_after_seconds} 秒后重试或切换其他账号",
                "retry_after_seconds": exc.retry_after_seconds,
                "scope_key": exc.scope_key,
                "vendor": exc.vendor,
                "account_id": exc.account_id,
            },
        ) from exc
    db.commit()
    return res


class SeriesAutomationStartReq(BaseModel):
    episode_project_ids: list[str] | None = None
    episode_from: int | None = None
    episode_to: int | None = None
    strategy: dict[str, Any] = Field(default_factory=dict)
    budget_cap: dict[str, Any] = Field(default_factory=dict)
    authorization_receipt: str = "studio_owner_approved"
    priority: int = 100


@router.post("/series/{series_id}/automation/start")
def start_series_automation_temporal(series_id: str, req: SeriesAutomationStartReq, db: Session = Depends(get_db)):
    ser = db.get(SeriesModel, series_id)
    if not ser:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "系列不存在"})
    all_eps = db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(ProjectModel.episode_number.asc(), ProjectModel.created_at.asc())).all()
    if req.episode_project_ids:
        target_ids = [p.id for p in all_eps if p.id in set(req.episode_project_ids)]
    else:
        target_ids = [p.id for p in all_eps if (req.episode_from is None or p.episode_number >= req.episode_from) and (req.episode_to is None or p.episode_number <= req.episode_to)]
    if not target_ids:
        raise HTTPException(status_code=400, detail={"code": "no_episodes", "message": "该系列下尚无符合范围的剧集项目，请先导入剧本或创建分集"})
    resolved = resolve_strategy_inputs(req.strategy)
    ep_numbers = {p.id: int(p.episode_number or 1) for p in all_eps if p.id in set(target_ids)}
    q_row = StudioProductionQueueModel(target_type="series", target_id=series_id, title=ser.title, priority=req.priority, authorization_receipt=req.authorization_receipt, strategy=resolved, budget_cap=req.budget_cap, state="QUEUED")
    db.add(q_row)
    db.flush()
    try:
        started = start_series_temporal_workflow(series_id, target_ids, resolved, req.budget_cap, queue_item_id=q_row.id, episode_numbers=ep_numbers)
    except RuntimeError as exc:
        db.rollback()
        raise HTTPException(status_code=503, detail={"code": "temporal_unavailable", "message": f"Temporal 编排引擎启动失败，请确认 Temporal 服务已启动：{exc}"}) from exc
    q_row.temporal_workflow_id = started["temporal_workflow_id"]
    q_row.state = "RUNNING"
    emit_event(db, "series.automation.started", {"series_id": series_id, "queue_item_id": q_row.id, **started})
    db.commit()
    return {"queue_item_id": q_row.id, "series_id": series_id, "target_project_ids": target_ids, **started}


@router.get("/series/{series_id}/automation/status")
def get_series_automation_status_v5(series_id: str, db: Session = Depends(get_db)):
    res = get_series_automation_projection(db, series_id)
    if res.get("error"):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "系列不存在"})
    return res


class SeriesControlReq(BaseModel):
    action: str = Field(..., pattern="^(pause|resume|cancel|approve_pilot)$")


@router.post("/series/{series_id}/automation/control")
def control_series_automation(series_id: str, req: SeriesControlReq, db: Session = Depends(get_db)):
    q_row = db.scalar(select(StudioProductionQueueModel).where(StudioProductionQueueModel.target_type == "series", StudioProductionQueueModel.target_id == series_id).order_by(desc(StudioProductionQueueModel.updated_at)))
    if not q_row or not q_row.temporal_workflow_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "未找到该系列正在运行的 Temporal 工作流"})
    sig_map = {"pause": "pause_series", "resume": "resume_series", "cancel": "cancel_series", "approve_pilot": "approve_pilot"}
    ok = signal_temporal_workflow(q_row.temporal_workflow_id, sig_map[req.action])
    return {"ok": ok, "series_id": series_id, "temporal_workflow_id": q_row.temporal_workflow_id, "signal": sig_map[req.action]}


class QueueEnqueueReq(BaseModel):
    target_type: str = Field(default="series", pattern="^(series|project|viral_batch)$")
    target_id: str
    title: str = ""
    priority: int = 100
    authorization_receipt: str = "studio_owner_approved"
    strategy: dict[str, Any] = Field(default_factory=dict)
    budget_cap: dict[str, Any] = Field(default_factory=dict)
    launch_relay_now: bool = False


@router.get("/studio/production-queue")
def list_studio_production_queue(db: Session = Depends(get_db)):
    rows = db.scalars(select(StudioProductionQueueModel).order_by(StudioProductionQueueModel.priority.asc(), StudioProductionQueueModel.created_at.asc())).all()
    return {"items": [{"id": r.id, "target_type": r.target_type, "target_id": r.target_id, "title": r.title, "priority": r.priority, "authorization_receipt": r.authorization_receipt, "strategy": r.strategy, "budget_cap": r.budget_cap, "temporal_workflow_id": r.temporal_workflow_id, "state": r.state, "last_error": r.last_error, "created_at": r.created_at.isoformat() if r.created_at else None} for r in rows]}


@router.post("/studio/production-queue")
def enqueue_studio_production_item(req: QueueEnqueueReq, db: Session = Depends(get_db)):
    row = StudioProductionQueueModel(target_type=req.target_type, target_id=req.target_id, title=req.title or req.target_id, priority=req.priority, authorization_receipt=req.authorization_receipt, strategy=resolve_strategy_inputs(req.strategy), budget_cap=req.budget_cap, state="QUEUED")
    db.add(row)
    db.flush()
    try:
        relay = start_studio_queue_temporal_workflow("default") if req.launch_relay_now else None
    except RuntimeError as exc:
        db.rollback()
        raise HTTPException(status_code=503, detail={"code": "temporal_unavailable", "message": f"Temporal 排产接力引擎启动失败，请确认 Temporal 服务已启动：{exc}"}) from exc
    db.commit()
    return {"id": row.id, "state": row.state, "relay_started": relay}


@router.delete("/studio/production-queue/{item_id}")
def cancel_studio_production_item(item_id: str, db: Session = Depends(get_db)):
    row = db.get(StudioProductionQueueModel, item_id)
    if not row:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "排产项不存在"})
    if row.temporal_workflow_id:
        if row.target_type == "project":
            signal_temporal_workflow(row.temporal_workflow_id, "cancel_episode")
        elif row.target_type == "series":
            signal_temporal_workflow(row.temporal_workflow_id, "cancel_series")
        else:
            signal_temporal_workflow(row.temporal_workflow_id, "cancel_queue_item", row.id)
    signal_temporal_workflow("studio-queue-default", "cancel_queue_item", row.id)
    row.state = "CANCELLED"
    db.commit()
    return {"id": row.id, "state": row.state}
