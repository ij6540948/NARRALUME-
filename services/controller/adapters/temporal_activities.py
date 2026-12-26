"""Synchronous DB, resource-admission, projection & DAG activities invoked strictly by native Temporal Workflows."""
from __future__ import annotations

import asyncio, contextlib, inspect, json, shutil, threading
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import desc, select
from temporalio import activity

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import dispatch_auto_generation_jobs, execute_auto_preproduction
from adapters.auto_quality_post import apply_brand_overlay_to_timeline, apply_openreel_auto_assembly, run_auto_consistency_audit
from adapters.playbook_loader import repo_root
from adapters.run_progression import control_run_child_jobs
from adapters.series_continuity import append_episode_continuity_ledger
from adapters.temporal_dag_helpers import dag_eval_frontier_sync, dag_exec_node_sync, viral_batch_dispatch_or_check_sync
from narralume_controller.config import settings
from narralume_controller.db import SessionLocal
from narralume_controller.helpers import emit_event
from narralume_controller.models import JobModel, ProductionPlanModel, ProductionRunModel, ProjectModel, SeriesModel, ShotModel, StudioProductionQueueModel, WorkerModel, WorkflowRunModel

_TERMINAL_RUN_STATES = {"SUCCEEDED", "FAILED", "CANCELLED", "CANCELED", "PARTIAL_COMPLETED", "DEGRADED_PREVIEW", "NEEDS_REVIEW"}
_GPU_JOB_KINDS = ("video.generate", "video.extend", "video.retake", "video.condition", "enhance.video", "image.keyframe", "image.generate", "lora.train")
_RL_TLS, _RL_LOCK, _RL_DONE = threading.local(), threading.Lock(), False


@contextlib.contextmanager
def _scoped_rate_limit_ctx():
    global _RL_DONE
    from adapters import agent_registry as ar, agent_runner as rn, cognition_router as cr
    with _RL_LOCK:
        if not _RL_DONE:
            o_run, o_inv = rn.run_specialist_agent, cr.invoke_cognition_json
            if ar.run_specialist_agent is o_run and "raise_on_scoped_rate_limit" in inspect.signature(o_run).parameters:
                ar.run_specialist_agent = lambda *a, **kw: o_run(*a, **{**({"raise_on_scoped_rate_limit": True} if getattr(_RL_TLS, "on", False) else {}), **kw})
            if ar.invoke_cognition_json is o_inv:
                ar.invoke_cognition_json = lambda *a, **kw: o_inv(*a, **{**({"raise_on_scoped_rate_limit": True} if getattr(_RL_TLS, "on", False) else {}), **kw})
            _RL_DONE = True
    prev, _RL_TLS.on = getattr(_RL_TLS, "on", False), True
    try:
        yield
    finally:
        _RL_TLS.on = prev


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    return dt if dt.tzinfo is not None else dt.replace(tzinfo=timezone.utc)


def load_automation_strategies() -> dict[str, Any]:
    fp = repo_root() / "config" / "automation_strategies.json"
    if fp.is_file():
        return json.loads(fp.read_text(encoding="utf-8"))
    return {"commercial_recipes": [], "scheduling_strategies": [], "dynamic_admission": {}}


def resolve_strategy_inputs(strategy: dict[str, Any] | None) -> dict[str, Any]:
    """Merge selected commercial recipe defaults with explicit user overrides (recipes are UX entry points, not caps)."""
    raw = dict(strategy or {})
    cfg = load_automation_strategies()
    merged: dict[str, Any] = {}
    if (rid := str(raw.get("recipe_id") or "").strip()):
        rec = next((r for r in (cfg.get("commercial_recipes") or []) if r.get("id") == rid), None)
        if rec:
            merged.update({k: rec.get(f"default_{k}") for k in ("scope", "source", "script_strategy", "generation_mode", "verification_gate", "quality_tier", "delivery_mode", "breakdown_profile")})
    merged.update({k: v for k, v in raw.items() if v is not None})
    if (q_tier := next((q for q in (cfg.get("quality_tiers") or []) if q.get("id") == merged.get("quality_tier")), None)):
        merged.setdefault("generation_resolution_mode", q_tier.get("resolution_mode"))
        merged.setdefault("auto_upscale_after_qc", bool(q_tier.get("auto_upscale_after_qc", True)))
        merged.setdefault("candidates_per_shot", int(q_tier.get("candidates_per_shot", 1)))
        merged.setdefault("max_retries_per_shot", int(q_tier.get("max_retries_per_shot", 2)))
    merged.setdefault("auto_approve", merged.get("verification_gate") in {None, "", "none_unattended", "first_episode_pilot", "three_episode_pilot"})
    merged.setdefault("max_quota_wait_cycles", int((cfg.get("ai_pool_routing") or {}).get("max_quota_wait_cycles") or 48))
    return merged


def episode_prepare_and_dispatch_sync(series_id: str | None, project_id: str, episode_number: int, strategy: dict[str, Any], workflow_run_id: str | None = None, episode_temporal_workflow_id: str | None = None, gate_approved: bool = False) -> dict[str, Any]:
    resolved = resolve_strategy_inputs(strategy)
    v_gate = str(resolved.get("verification_gate") or "none_unattended")
    confirm_before = ((v_gate in {"outline_and_cast", "key_hook_shots"}) or (not bool(resolved.get("auto_approve", True)))) and (not gate_approved)
    auto_approve = not confirm_before
    with SessionLocal() as db:
        proj = db.get(ProjectModel, project_id)
        if not proj:
            return {"project_id": project_id, "run_id": workflow_run_id, "state": "FAILED", "error": "剧集项目不存在"}
        run = db.get(WorkflowRunModel, workflow_run_id) if workflow_run_id else None
        if run is None:
            meta = {"engine": "temporal_native", "workflow": "NarralumeEpisodeWorkflow", "series_id": series_id, **({"episode_temporal_workflow_id": episode_temporal_workflow_id} if episode_temporal_workflow_id else {})}
            run = WorkflowRunModel(
                workflow_id="auto-film-v1", project_id=proj.id, version="1.0.0", state="RUNNING",
                inputs={**resolved, "series_id": series_id, "episode_number": episode_number, "auto_approve": auto_approve, "confirm_before": confirm_before, "raise_on_scoped_rate_limit": True},
                budget={"retries": int(resolved.get("max_retries_per_shot") or 2)}, steps=[],
                logs=[{"ts": _now_iso(), "level": "info", "message": f"Temporal 原生单集工作流启动（第 {episode_number} 集）"}],
                outputs={"series_id": series_id, "episode_number": episode_number, "strategy": resolved}, orchestrator_meta=meta,
            )
            db.add(run)
            db.flush()
        else:
            if episode_temporal_workflow_id:
                run.orchestrator_meta = {**(run.orchestrator_meta or {}), "episode_temporal_workflow_id": episode_temporal_workflow_id}
            run.inputs = {**(run.inputs or {}), "auto_approve": auto_approve, "confirm_before": confirm_before, "raise_on_scoped_rate_limit": True}
        try:
            with _scoped_rate_limit_ctx():
                if not (gate_approved and run.state == "WAITING_APPROVAL" and bool(db.scalars(select(ShotModel.id).where(ShotModel.project_id == proj.id)).all())):
                    run.steps = execute_auto_preproduction(db, proj, run)
                if run.state == "WAITING_AI_HANDOFF":
                    db.commit()
                    return {"project_id": proj.id, "run_id": run.id, "state": "WAITING_AI_HANDOFF"}
                if confirm_before:
                    run.state = "WAITING_APPROVAL"
                    run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "info", "message": f"已按核验卡点 ({v_gate}) 完成前期产出，等待创作者确认后继续派发 GPU 任务"}]
                    db.commit()
                    return {"project_id": proj.id, "run_id": run.id, "state": "WAITING_APPROVAL", "verification_gate": v_gate}
                disp = dispatch_auto_generation_jobs(db, proj, run)
            db.commit()
            return {"project_id": proj.id, "run_id": run.id, "state": disp.get("state", run.state), "job_ids": disp.get("job_ids", [])}
        except Exception as exc:
            if hasattr(exc, "retry_after_seconds"):
                retry_s, scope_k = int(getattr(exc, "retry_after_seconds", 60)), str(getattr(exc, "scope_key", ""))
                run.state = "WAITING_AI_QUOTA"
                run.outputs = {**(run.outputs or {}), "quota_cooldown_scope": scope_k, "retry_after_seconds": retry_s}
                run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "warning", "message": f"AI 配额冷却中（{retry_s}s，{scope_k}）"}]
                db.commit()
                return {"project_id": proj.id, "run_id": run.id, "state": "WAITING_AI_QUOTA", "retry_after_seconds": retry_s, "scope_key": scope_k, "max_quota_wait_cycles": int(resolved.get("max_quota_wait_cycles") or 48)}
            run.state = "FAILED"
            run.logs = [*(run.logs or []), {"ts": _now_iso(), "level": "error", "message": f"单集派发异常：{str(exc)[:240]}"}]
            db.commit()
            return {"project_id": proj.id, "run_id": run.id, "state": "FAILED", "error": str(exc)[:240]}


def check_episode_run_status_sync(run_or_project_ref: str) -> dict[str, Any]:
    with SessionLocal() as db:
        if run_or_project_ref.startswith("project:"):
            pid = run_or_project_ref.split(":", 1)[1]
            run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == pid).order_by(desc(WorkflowRunModel.created_at)))
        else:
            run = db.get(WorkflowRunModel, run_or_project_ref)
        if not run:
            return {"terminal": True, "state": "FAILED", "run_id": None}
        return {"terminal": run.state in _TERMINAL_RUN_STATES, "state": run.state, "run_id": run.id, "master_asset_id": (run.outputs or {}).get("master_asset_id")}


def cancel_episode_run_sync(run_id: str) -> dict[str, Any]:
    with SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        if not run:
            return {"cancelled": False}
        jids = list((run.outputs or {}).get("dispatched_job_ids") or [])
        touched = control_run_child_jobs(db, jids, "cancel")
        run.state = "CANCELLED"
        db.commit()
        return {"cancelled": True, "jobs_cancelled": touched}


def episode_finalize_and_ledger_sync(payload: dict[str, Any]) -> dict[str, Any]:
    series_id, project_id, run_id, state = payload.get("series_id"), str(payload["project_id"]), payload.get("run_id"), str(payload.get("state") or "SUCCEEDED")
    with SessionLocal() as db:
        proj = db.get(ProjectModel, project_id)
        run = db.get(WorkflowRunModel, run_id) if run_id else None
        vault = AssetVault(settings.resolved_data_dir() / "vault")
        extras: dict[str, Any] = {}
        if proj and run and state in {"SUCCEEDED", "NEEDS_REVIEW"}:
            extras["brand_overlay_applied"] = apply_brand_overlay_to_timeline(db, proj, vault)
            extras["openreel_assembly"] = apply_openreel_auto_assembly(proj, run)
            extras["consistency_findings"] = run_auto_consistency_audit(db, proj)
        if proj and series_id and (ser := db.get(SeriesModel, str(series_id))) and state in {"SUCCEEDED", "NEEDS_REVIEW"}:
            extras["continuity_ledger"] = append_episode_continuity_ledger(db, ser, proj, run_id=run_id)
        db.commit()
        return {"project_id": project_id, "run_id": run_id, "state": state, **extras}


def admit_series_wave_sync(payload: dict[str, Any]) -> dict[str, Any]:
    """Dynamic GPU/disk/temp/budget/strategy-aware admission (supports 3 configurable 6-GPU strategies, ZERO hardcoded caps)."""
    pending, inflight = list(payload.get("pending_project_ids") or []), list(payload.get("inflight_project_ids") or [])
    strategy, bcap = dict(payload.get("strategy") or {}), dict(payload.get("budget_cap") or {})
    pilot_limit, completed_count = int(payload.get("pilot_limit") or 0), int(payload.get("completed_count") or 0)
    max_eps = int(bcap.get("max_episodes") or 0)
    max_gpu_s = float(bcap.get("max_gpu_seconds") or 0.0) or (float(bcap.get("max_gpu_minutes") or 0.0) * 60.0)
    max_usd = float(bcap.get("max_usd") or 0.0)
    if max_eps > 0 and completed_count + len(inflight) >= max_eps:
        return {"admitted_project_ids": [], "budget_cap_reached": True, "wait_state": "WAITING_BUDGET_APPROVAL", "budget_reason": "max_episodes"}
    cfg = load_automation_strategies().get("dynamic_admission") or {}
    min_disk_gb, temp_cap = float(cfg.get("min_free_disk_gb", 15.0)), float(cfg.get("default_gpu_temperature_cap_c", 83.0))
    sched_id = str(strategy.get("scheduling_strategy") or cfg.get("default_scheduling_strategy") or "current_ep_model_affinity")
    try:
        vault_dir = settings.resolved_vault_dir()
    except RuntimeError as exc:
        return {"admitted_project_ids": [], "wait_seconds": 60, "wait_state": "WAITING_VAULT_UNAVAILABLE", "error": str(exc)}
    for chk_dir in (settings.resolved_data_dir(), vault_dir):
        try:
            free_gb = shutil.disk_usage(chk_dir).free / float(1024**3)
        except Exception:
            free_gb = 999.0
        if free_gb < min_disk_gb:
            return {"admitted_project_ids": [], "wait_seconds": 60, "wait_state": "WAITING_DISK_HEADROOM", "free_disk_gb": round(free_gb, 2), "path": str(chk_dir)}

    with SessionLocal() as db:
        if max_gpu_s > 0.0 or max_usd > 0.0:
            now_u = datetime.now(timezone.utc)
            ep_ids = list({*(db.scalars(select(ProjectModel.id).where(ProjectModel.series_id == str(payload["series_id"]))).all() if payload.get("series_id") else []), *pending, *inflight})
            runs = db.scalars(select(WorkflowRunModel).where(WorkflowRunModel.project_id.in_(ep_ids))).all() if ep_ids else []
            run_gpu = sum(float((r.outputs or {}).get("gpu_seconds") or (r.budget or {}).get("spent_gpu_seconds") or 0.0) for r in runs)
            spent_usd = float(payload.get("spent_usd") or 0.0) + sum(float((r.outputs or {}).get("cost_usd") or (r.budget or {}).get("spent_usd") or 0.0) for r in runs)
            job_gpu = 0.0
            if max_gpu_s > 0.0 and ep_ids:
                gjobs = db.scalars(select(JobModel).where(JobModel.project_id.in_(ep_ids), JobModel.kind.in_(_GPU_JOB_KINDS), JobModel.state.in_(["succeeded", "running", "leased"]))).all()
                for j in gjobs:
                    c_at, u_at = _as_utc(j.created_at), _as_utc(j.updated_at)
                    if c_at is None:
                        continue
                    end_t = u_at if (j.state == "succeeded" and u_at is not None) else max(now_u, u_at or now_u)
                    job_gpu += max(0.0, (end_t - c_at).total_seconds())
            spent_gpu = float(payload.get("spent_gpu_seconds") or 0.0) + max(run_gpu, job_gpu)
            if (max_gpu_s > 0.0 and spent_gpu >= max_gpu_s) or (max_usd > 0.0 and spent_usd >= max_usd):
                return {"admitted_project_ids": [], "budget_cap_reached": True, "wait_state": "WAITING_BUDGET_APPROVAL", "budget_reason": "max_gpu_seconds" if (max_gpu_s > 0.0 and spent_gpu >= max_gpu_s) else "max_usd", "spent_gpu_seconds": round(spent_gpu, 2), "spent_usd": round(spent_usd, 4)}
        v_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
        if v_workers:
            max_temp = max((float((w.metrics or {}).get("gpu_temp_c") or (w.metrics or {}).get("temp_c") or (w.metrics or {}).get("temp_celsius") or 0.0) for w in v_workers), default=0.0)
            if max_temp >= temp_cap:
                return {"admitted_project_ids": [], "wait_seconds": 45, "wait_state": "WAITING_THERMAL_COOLDOWN", "max_gpu_temp_c": max_temp}
        online_gpus = max(1, len(v_workers))
        active_jobs_cnt = len(db.scalars(select(JobModel.id).where(JobModel.kind.in_(["video.generate", "enhance.video"]), JobModel.state.in_(["queued", "leased", "running"]))).all())
        target_parallel = (1 if active_jobs_cnt >= online_gpus else 2) if sched_id == "current_ep_model_affinity" else (max(2, min(online_gpus, (online_gpus + 1) // 2 + 1)) if sched_id == "cross_ep_model_affinity" else max(1, online_gpus))
        slots = max(0, target_parallel - len(inflight))
        if pilot_limit > 0:
            slots = min(slots, max(0, pilot_limit - completed_count - len(inflight)))
        if max_eps > 0:
            slots = min(slots, max(0, max_eps - completed_count - len(inflight)))
        return {"admitted_project_ids": pending[:slots], "scheduling_strategy": sched_id, "online_gpus": online_gpus, "active_video_jobs": active_jobs_cnt}


def project_queue_status_sync(payload: dict[str, Any]) -> dict[str, Any]:
    with SessionLocal() as db:
        row = db.get(StudioProductionQueueModel, str(payload["queue_item_id"]))
        if not row:
            return {"updated": False}
        row.state = str(payload.get("state") or row.state)
        if payload.get("temporal_workflow_id"):
            row.temporal_workflow_id = str(payload["temporal_workflow_id"])
        if "last_error" in payload:
            row.last_error = payload["last_error"]
        emit_event(db, "studio.queue.projected", {"queue_item_id": row.id, "state": row.state, "temporal_workflow_id": row.temporal_workflow_id})
        db.commit()
        return {"updated": True, "state": row.state}


def query_studio_queue_next_sync(processed_ids: list[str]) -> dict[str, Any]:
    skip = set(processed_ids or [])
    with SessionLocal() as db:
        rows = db.scalars(select(StudioProductionQueueModel).where(StudioProductionQueueModel.state == "QUEUED", StudioProductionQueueModel.temporal_workflow_id.is_(None)).order_by(StudioProductionQueueModel.priority.asc(), StudioProductionQueueModel.created_at.asc())).all()
        for row in rows:
            if row.id in skip:
                continue
            if row.target_type == "viral_batch":
                prun = db.get(ProductionRunModel, row.target_id)
                plan = db.get(ProductionPlanModel, prun.plan_id if prun else row.target_id)
                if not prun and not plan:
                    continue
                return {"item": {"id": row.id, "target_type": "viral_batch", "target_id": row.target_id, "project_id": (prun.project_id if prun else plan.project_id), "plan_id": (prun.plan_id if prun else plan.id), "production_run_id": prun.id if prun else None, "authorization_receipt": row.authorization_receipt, "strategy": row.strategy or {}, "budget_cap": row.budget_cap or {}}}
            eps = db.scalars(select(ProjectModel).where(ProjectModel.series_id == row.target_id).order_by(ProjectModel.episode_number.asc(), ProjectModel.created_at.asc())).all() if row.target_type == "series" else ([p] if (p := db.get(ProjectModel, row.target_id)) else [])
            if not eps:
                continue
            return {"item": {"id": row.id, "target_type": row.target_type, "target_id": row.target_id, "project_ids": [e.id for e in eps], "episode_numbers": {e.id: int(e.episode_number or 1) for e in eps}, "strategy": row.strategy or {}, "budget_cap": row.budget_cap or {}}}
        return {"item": None}


@activity.defn(name="narralume_episode_prepare_dispatch")
async def episode_prepare_dispatch_act(inp: Any) -> dict[str, Any]:
    g = (lambda k, d=None: inp.get(k, d)) if isinstance(inp, dict) else (lambda k, d=None: getattr(inp, k, d))
    try:
        ep_wf_id = getattr(activity.info(), "workflow_id", None)
    except Exception:
        ep_wf_id = None
    return await asyncio.to_thread(episode_prepare_and_dispatch_sync, g("series_id"), str(g("project_id")), int(g("episode_number", 1)), dict(g("strategy", {}) or {}), g("workflow_run_id"), ep_wf_id, bool(g("gate_approved", False)))


@activity.defn(name="narralume_episode_check_status")
async def episode_check_status_act(run_id: str) -> dict[str, Any]:
    return await asyncio.to_thread(check_episode_run_status_sync, run_id)


@activity.defn(name="narralume_episode_cancel_run")
async def episode_cancel_run_act(run_id: str) -> dict[str, Any]:
    return await asyncio.to_thread(cancel_episode_run_sync, run_id)


@activity.defn(name="narralume_episode_finalize")
async def episode_finalize_act(payload: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(episode_finalize_and_ledger_sync, payload)


@activity.defn(name="narralume_series_admit_wave")
async def series_admit_wave_act(payload: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(admit_series_wave_sync, payload)


@activity.defn(name="narralume_queue_project_status")
async def queue_project_status_act(payload: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(project_queue_status_sync, payload)


@activity.defn(name="narralume_queue_fetch_next")
async def queue_fetch_next_act(processed_ids: list[str]) -> dict[str, Any]:
    return await asyncio.to_thread(query_studio_queue_next_sync, processed_ids)


@activity.defn(name="narralume_viral_batch_dispatch_or_check")
async def viral_batch_dispatch_or_check_act(payload: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(viral_batch_dispatch_or_check_sync, payload)


@activity.defn(name="narralume_dag_eval_frontier")
async def dag_eval_frontier_act(payload: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(dag_eval_frontier_sync, payload)


@activity.defn(name="narralume_dag_exec_node")
async def dag_exec_node_act(payload: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(dag_exec_node_sync, payload)


ALL_ACTIVITIES = [episode_prepare_dispatch_act, episode_check_status_act, episode_cancel_run_act, episode_finalize_act, series_admit_wave_act, queue_project_status_act, queue_fetch_next_act, viral_batch_dispatch_or_check_act, dag_eval_frontier_act, dag_exec_node_act]
