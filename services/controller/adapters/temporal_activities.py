"""Synchronous DB, resource-admission, projection & DAG activities invoked strictly by native Temporal Workflows."""
from __future__ import annotations

import asyncio
import json
import shutil
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import desc, select
from sqlalchemy.orm import Session
from temporalio import activity

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import dispatch_auto_generation_jobs, execute_auto_preproduction
from adapters.auto_quality_post import apply_brand_overlay_to_timeline, apply_openreel_auto_assembly, run_auto_consistency_audit
from adapters.dag_graph import validate_and_toposort_dag
from adapters.playbook_loader import repo_root
from adapters.run_progression import control_run_child_jobs
from adapters.series_continuity import append_episode_continuity_ledger
from narralume_controller.config import settings
from narralume_controller.db import SessionLocal
from narralume_controller.helpers import emit_event
from narralume_controller.models import JobModel, ProjectModel, SeriesModel, StudioProductionQueueModel, WorkerModel, WorkflowDefModel, WorkflowRunModel

_TERMINAL_RUN_STATES = {"SUCCEEDED", "FAILED", "CANCELLED", "CANCELED", "PARTIAL_COMPLETED", "DEGRADED_PREVIEW", "NEEDS_REVIEW"}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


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
            merged.update({
                "scope": rec.get("default_scope"),
                "source": rec.get("default_source"),
                "script_strategy": rec.get("default_script_strategy"),
                "generation_mode": rec.get("default_generation_mode"),
                "verification_gate": rec.get("default_verification_gate"),
                "quality_tier": rec.get("default_quality_tier"),
                "delivery_mode": rec.get("default_delivery_mode"),
                "breakdown_profile": rec.get("default_breakdown_profile"),
            })
    merged.update({k: v for k, v in raw.items() if v is not None})
    q_tier = next((q for q in (cfg.get("quality_tiers") or []) if q.get("id") == merged.get("quality_tier")), None)
    if q_tier:
        merged.setdefault("generation_resolution_mode", q_tier.get("resolution_mode"))
        merged.setdefault("auto_upscale_after_qc", bool(q_tier.get("auto_upscale_after_qc", True)))
        merged.setdefault("candidates_per_shot", int(q_tier.get("candidates_per_shot", 1)))
        merged.setdefault("max_retries_per_shot", int(q_tier.get("max_retries_per_shot", 2)))
    merged.setdefault("auto_approve", merged.get("verification_gate") in {None, "", "none_unattended", "first_episode_pilot", "three_episode_pilot"})
    return merged


def episode_prepare_and_dispatch_sync(series_id: str | None, project_id: str, episode_number: int, strategy: dict[str, Any], workflow_run_id: str | None = None) -> dict[str, Any]:
    resolved = resolve_strategy_inputs(strategy)
    with SessionLocal() as db:
        proj = db.get(ProjectModel, project_id)
        if not proj:
            return {"project_id": project_id, "run_id": workflow_run_id, "state": "FAILED", "error": "剧集项目不存在"}
        run = db.get(WorkflowRunModel, workflow_run_id) if workflow_run_id else None
        if run is None:
            run = WorkflowRunModel(
                workflow_id="auto-film-v1", project_id=proj.id, version="1.0.0", state="RUNNING",
                inputs={**resolved, "series_id": series_id, "episode_number": episode_number, "auto_approve": True},
                budget={"retries": int(resolved.get("max_retries_per_shot") or 2)},
                steps=[], logs=[{"ts": _now_iso(), "level": "info", "message": f"Temporal 原生单集工作流启动（第 {episode_number} 集）"}],
                outputs={"series_id": series_id, "episode_number": episode_number, "strategy": resolved},
                orchestrator_meta={"engine": "temporal_native", "workflow": "NarralumeEpisodeWorkflow", "series_id": series_id},
            )
            db.add(run)
            db.flush()
        try:
            steps = execute_auto_preproduction(db, proj, run)
            run.steps = steps
            if run.state == "WAITING_AI_HANDOFF":
                db.commit()
                return {"project_id": proj.id, "run_id": run.id, "state": "WAITING_AI_HANDOFF"}
            disp = dispatch_auto_generation_jobs(db, proj, run)
            db.commit()
            return {"project_id": proj.id, "run_id": run.id, "state": disp.get("state", run.state), "job_ids": disp.get("job_ids", [])}
        except Exception as exc:
            if hasattr(exc, "retry_after_seconds"):
                db.rollback()
                return {"project_id": proj.id, "run_id": run.id, "state": "WAITING_AI_QUOTA", "retry_after_seconds": int(getattr(exc, "retry_after_seconds", 60)), "scope_key": str(getattr(exc, "scope_key", ""))}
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
    """Dynamic GPU/disk/temp/strategy-aware admission (supports 3 configurable 6-GPU strategies, ZERO hardcoded caps)."""
    pending = list(payload.get("pending_project_ids") or [])
    inflight = list(payload.get("inflight_project_ids") or [])
    strategy = dict(payload.get("strategy") or {})
    pilot_limit = int(payload.get("pilot_limit") or 0)
    completed_count = int(payload.get("completed_count") or 0)
    cfg = load_automation_strategies().get("dynamic_admission") or {}
    min_disk_gb = float(cfg.get("min_free_disk_gb", 15.0))
    temp_cap = float(cfg.get("default_gpu_temperature_cap_c", 83.0))
    sched_id = str(strategy.get("scheduling_strategy") or cfg.get("default_scheduling_strategy") or "current_ep_model_affinity")
    try:
        free_gb = shutil.disk_usage(settings.resolved_data_dir()).free / float(1024**3)
    except Exception:
        free_gb = 999.0
    if free_gb < min_disk_gb:
        return {"admitted_project_ids": [], "wait_seconds": 60, "wait_state": "WAITING_DISK_HEADROOM", "free_disk_gb": round(free_gb, 2)}

    with SessionLocal() as db:
        v_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
        if v_workers:
            max_temp = max((float((w.metrics or {}).get("gpu_temp_c") or (w.metrics or {}).get("temp_c") or 0.0) for w in v_workers), default=0.0)
            if max_temp >= temp_cap:
                return {"admitted_project_ids": [], "wait_seconds": 45, "wait_state": "WAITING_THERMAL_COOLDOWN", "max_gpu_temp_c": max_temp}
        online_gpus = max(1, len(v_workers))
        active_jobs_cnt = len(db.scalars(select(JobModel.id).where(JobModel.kind.in_(["video.generate", "enhance.video"]), JobModel.state.in_(["queued", "leased", "running"]))).all())
        if sched_id == "current_ep_model_affinity":
            target_parallel = 1 if active_jobs_cnt >= online_gpus else 2
        elif sched_id == "cross_ep_model_affinity":
            target_parallel = max(2, min(online_gpus, (online_gpus + 1) // 2 + 1))
        else:
            target_parallel = max(1, online_gpus)
        if pilot_limit > 0:
            allowed_total = max(0, pilot_limit - completed_count - len(inflight))
            slots = min(allowed_total, max(0, target_parallel - len(inflight)))
        else:
            slots = max(0, target_parallel - len(inflight))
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
        rows = db.scalars(select(StudioProductionQueueModel).where(StudioProductionQueueModel.state.in_(["QUEUED", "RUNNING"])).order_by(StudioProductionQueueModel.priority.asc(), StudioProductionQueueModel.created_at.asc())).all()
        for row in rows:
            if row.id in skip:
                continue
            eps = db.scalars(select(ProjectModel).where(ProjectModel.series_id == row.target_id).order_by(ProjectModel.episode_number.asc(), ProjectModel.created_at.asc())).all() if row.target_type == "series" else ([p] if (p := db.get(ProjectModel, row.target_id)) else [])
            if not eps:
                continue
            return {"item": {"id": row.id, "target_type": row.target_type, "target_id": row.target_id, "project_ids": [e.id for e in eps], "strategy": row.strategy or {}, "budget_cap": row.budget_cap or {}}}
        return {"item": None}


def dag_eval_frontier_sync(payload: dict[str, Any]) -> dict[str, Any]:
    from adapters.dag_engine import _sync_run_steps_from_dag
    run_id, approved = str(payload["workflow_run_id"]), set(payload.get("approved_nodes") or [])
    with SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        wf_def = db.get(WorkflowDefModel, run.workflow_id) if run else None
        if not run or not wf_def:
            return {"ready_node_ids": [], "terminal": True, "state": "FAILED"}
        order, deps = validate_and_toposort_dag(wf_def.schema_data or {})
        outs = dict(run.outputs or {})
        n_states, n_outs, n_jobs = dict(outs.get("node_states") or {}), dict(outs.get("node_outputs") or {}), dict(outs.get("node_job_ids") or {})
        sup = set(outs.get("superseded_job_ids") or [])
        for nid, jids in list(n_jobs.items()):
            if n_states.get(nid) not in {"RUNNING", "WAITING_DEVICE"}:
                continue
            active_j = [j for jid in jids if jid not in sup and (j := db.get(JobModel, jid)) is not None]
            if active_j and all(j.state in {"succeeded", "failed", "cancelled"} for j in active_j):
                n_states[nid] = "FAILED" if any(j.state == "failed" for j in active_j) else ("CANCELLED" if all(j.state == "cancelled" for j in active_j) else "SUCCEEDED")
                n_outs[nid] = {**(n_outs.get(nid) or {}), "output_asset_ids": [a for j in active_j for a in (j.outputs or [])]}
        for nid in approved:
            if n_states.get(nid) == "WAITING_APPROVAL":
                n_states[nid] = "SUCCEEDED"
        ready = [n["id"] for n in order if n_states.get(n["id"], "QUEUED") == "QUEUED" and all(n_states.get(d) == "SUCCEEDED" for d in deps.get(n["id"], []))]
        terminal = not ready and all(n_states.get(n["id"], "QUEUED") in {"SUCCEEDED", "FAILED", "CANCELLED", "SKIPPED"} for n in order)
        final_state = "FAILED" if any(v == "FAILED" for v in n_states.values()) else ("CANCELLED" if any(v == "CANCELLED" for v in n_states.values()) else ("SUCCEEDED" if terminal else ("WAITING_APPROVAL" if any(v == "WAITING_APPROVAL" for v in n_states.values()) else "RUNNING")))
        outs.update({"node_states": n_states, "node_outputs": n_outs, "node_job_ids": n_jobs, "orchestrator": "temporal_native_dag"})
        run.outputs, run.state = outs, final_state
        _sync_run_steps_from_dag(run, order, n_states, n_outs)
        db.commit()
        return {"ready_node_ids": ready, "terminal": terminal, "state": final_state}


def dag_exec_node_sync(payload: dict[str, Any]) -> dict[str, Any]:
    from adapters.dag_engine import _run_node_action
    run_id, nid = str(payload["workflow_run_id"]), str(payload["node_id"])
    with SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        wf_def = db.get(WorkflowDefModel, run.workflow_id) if run else None
        proj = db.get(ProjectModel, run.project_id) if run else None
        if not run or not wf_def or not proj:
            raise RuntimeError(f"DAG run `{run_id}` missing")
        node = next((n for n in ((wf_def.schema_data or {}).get("nodes") or []) if str(n.get("id")) == nid), None)
        if not node:
            raise RuntimeError(f"DAG node `{nid}` missing")
        outs = dict(run.outputs or {})
        n_states, n_outs, n_jobs = dict(outs.get("node_states") or {}), dict(outs.get("node_outputs") or {}), dict(outs.get("node_job_ids") or {})
        ctx = {"inputs": run.inputs or {}, "nodes": n_outs, "project": {"id": proj.id, "title": proj.title, "settings": proj.settings or {}}}
        st, out = _run_node_action(db, proj, wf_def, run, AssetVault(settings.resolved_data_dir() / "vault"), node, ctx, n_outs, n_jobs, 1)
        n_states[nid], n_outs[nid] = st, out
        outs.update({"node_states": n_states, "node_outputs": n_outs, "node_job_ids": n_jobs})
        run.outputs = outs
        db.commit()
        return {"node_id": nid, "state": st, "output": out}


@activity.defn(name="narralume_episode_prepare_dispatch")
async def episode_prepare_dispatch_act(inp: Any) -> dict[str, Any]:
    s_id = inp.get("series_id") if isinstance(inp, dict) else getattr(inp, "series_id", None)
    p_id = inp["project_id"] if isinstance(inp, dict) else inp.project_id
    ep_n = inp.get("episode_number", 1) if isinstance(inp, dict) else getattr(inp, "episode_number", 1)
    strat = inp.get("strategy", {}) if isinstance(inp, dict) else getattr(inp, "strategy", {})
    w_id = inp.get("workflow_run_id") if isinstance(inp, dict) else getattr(inp, "workflow_run_id", None)
    return await asyncio.to_thread(episode_prepare_and_dispatch_sync, s_id, str(p_id), int(ep_n), dict(strat or {}), w_id)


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


@activity.defn(name="narralume_dag_eval_frontier")
async def dag_eval_frontier_act(payload: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(dag_eval_frontier_sync, payload)


@activity.defn(name="narralume_dag_exec_node")
async def dag_exec_node_act(payload: dict[str, Any]) -> dict[str, Any]:
    return await asyncio.to_thread(dag_exec_node_sync, payload)


ALL_ACTIVITIES = [episode_prepare_dispatch_act, episode_check_status_act, episode_cancel_run_act, episode_finalize_act, series_admit_wave_act, queue_project_status_act, queue_fetch_next_act, dag_eval_frontier_act, dag_exec_node_act]
