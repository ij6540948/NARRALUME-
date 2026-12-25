"""Thin Temporal workflow client facade (start/signal/query) + read-only series status projection & startup audit."""
from __future__ import annotations

import asyncio
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.orchestrator_bridge import TASK_QUEUE_CPU, _TEMPORAL_RUNTIME
from adapters.temporal_activities import load_automation_strategies, resolve_strategy_inputs
from adapters.temporal_workflows import (
    DagWorkflowInput,
    EpisodeWorkflowInput,
    NarralumeDagWorkflow,
    NarralumeEpisodeWorkflow,
    NarralumeSeriesWorkflow,
    NarralumeStudioQueueWorkflow,
    SeriesWorkflowInput,
    StudioQueueWorkflowInput,
)
from narralume_controller.config import settings
from narralume_controller.models import AssetModel, JobModel, ProjectModel, SeriesContinuityEntryModel, SeriesModel, StudioProductionQueueModel, WorkerModel, WorkflowRunModel


def _submit_coro(coro: Any, timeout_s: float = 15.0) -> Any:
    loop, _, _, _ = _TEMPORAL_RUNTIME.ensure_started()
    return asyncio.run_coroutine_threadsafe(coro, loop).result(timeout=timeout_s)


def start_series_temporal_workflow(series_id: str, project_ids: list[str], strategy: dict[str, Any] | None = None, budget_cap: dict[str, Any] | None = None, queue_item_id: str | None = None, episode_numbers: dict[str, int] | None = None) -> dict[str, Any]:
    loop, client, mode, endpoint = _TEMPORAL_RUNTIME.ensure_started()
    wf_id = f"narralume-series-{series_id[:16]}-{uuid.uuid4().hex[:6]}"
    run_nonce = uuid.uuid4().hex[:6]
    resolved = resolve_strategy_inputs(strategy)
    ep_nums: dict[str, int] = {str(k): int(v) for k, v in (episode_numbers or {}).items()}
    if not ep_nums and project_ids:
        try:
            from narralume_controller.db import SessionLocal

            with SessionLocal() as db:
                rows = db.scalars(select(ProjectModel).where(ProjectModel.id.in_(list(project_ids)))).all()
                ep_nums = {r.id: int(r.episode_number or 1) for r in rows}
        except Exception:
            ep_nums = {}

    async def _start() -> str:
        h = await client.start_workflow(NarralumeSeriesWorkflow.run, SeriesWorkflowInput(series_id=series_id, project_ids=list(project_ids), episode_numbers=ep_nums, strategy=resolved, budget_cap=dict(budget_cap or {}), queue_item_id=queue_item_id, run_nonce=run_nonce), id=wf_id, task_queue=TASK_QUEUE_CPU)
        return str(h.first_execution_run_id or "")

    run_id = asyncio.run_coroutine_threadsafe(_start(), loop).result(timeout=20.0)
    return {"temporal_workflow_id": wf_id, "temporal_run_id": run_id, "mode": mode, "endpoint": endpoint, "strategy": resolved, "project_count": len(project_ids)}


def start_episode_temporal_workflow(series_id: str | None, project_id: str, episode_number: int = 1, strategy: dict[str, Any] | None = None, workflow_run_id: str | None = None, require_gate: bool = False) -> dict[str, Any]:
    loop, client, mode, endpoint = _TEMPORAL_RUNTIME.ensure_started()
    wf_id = f"narralume-ep-{(series_id or 'solo')[:10]}-{project_id[:12]}-{uuid.uuid4().hex[:6]}"
    resolved = resolve_strategy_inputs(strategy)

    async def _start() -> str:
        h = await client.start_workflow(NarralumeEpisodeWorkflow.run, EpisodeWorkflowInput(series_id=series_id, project_id=project_id, episode_number=episode_number, strategy=resolved, workflow_run_id=workflow_run_id, require_verification_gate=require_gate), id=wf_id, task_queue=TASK_QUEUE_CPU)
        return str(h.first_execution_run_id or "")

    run_id = asyncio.run_coroutine_threadsafe(_start(), loop).result(timeout=20.0)
    return {"temporal_workflow_id": wf_id, "temporal_run_id": run_id, "mode": mode, "endpoint": endpoint}


def start_studio_queue_temporal_workflow(queue_scope: str = "default") -> dict[str, Any]:
    from temporalio.exceptions import WorkflowAlreadyStartedError

    loop, client, mode, endpoint = _TEMPORAL_RUNTIME.ensure_started()
    wf_id = "narralume-studio-queue-relay" if queue_scope in {"", "default"} else f"narralume-studio-queue-relay-{queue_scope}"

    async def _start() -> tuple[str, bool]:
        try:
            h = await client.start_workflow(NarralumeStudioQueueWorkflow.run, StudioQueueWorkflowInput(queue_scope=queue_scope), id=wf_id, task_queue=TASK_QUEUE_CPU)
            return str(h.first_execution_run_id or ""), False
        except WorkflowAlreadyStartedError as exc:
            return str(getattr(exc, "run_id", "") or ""), True

    run_id, already_running = asyncio.run_coroutine_threadsafe(_start(), loop).result(timeout=20.0)
    return {"temporal_workflow_id": wf_id, "temporal_run_id": run_id, "already_running": already_running, "mode": mode, "endpoint": endpoint}


def start_dag_temporal_workflow(workflow_run_id: str, workflow_id: str, project_id: str) -> dict[str, Any]:
    loop, client, mode, endpoint = _TEMPORAL_RUNTIME.ensure_started()
    wf_id = f"narralume-dag-{workflow_run_id[:20]}"

    async def _start() -> str:
        h = await client.start_workflow(NarralumeDagWorkflow.run, DagWorkflowInput(workflow_run_id=workflow_run_id, workflow_id=workflow_id, project_id=project_id), id=wf_id, task_queue=TASK_QUEUE_CPU)
        return str(h.first_execution_run_id or "")

    run_id = asyncio.run_coroutine_threadsafe(_start(), loop).result(timeout=20.0)
    return {"temporal_workflow_id": wf_id, "temporal_run_id": run_id, "mode": mode, "endpoint": endpoint}


def signal_temporal_workflow(workflow_id: str, signal_name: str, arg: Any = None) -> bool:
    """Deliver an instant event-driven Signal to a live Temporal workflow (non-blocking fail-safe)."""
    try:
        loop, client, _, _ = _TEMPORAL_RUNTIME.ensure_started()

        async def _sig() -> None:
            handle = client.get_workflow_handle(workflow_id)
            if arg is None:
                await handle.signal(signal_name)
            else:
                await handle.signal(signal_name, arg)

        asyncio.run_coroutine_threadsafe(_sig(), loop).result(timeout=6.0)
        return True
    except Exception:
        return False


def query_temporal_workflow(workflow_id: str, query_name: str) -> dict[str, Any] | None:
    try:
        loop, client, _, _ = _TEMPORAL_RUNTIME.ensure_started()

        async def _q() -> Any:
            return await client.get_workflow_handle(workflow_id).query(query_name)

        res = asyncio.run_coroutine_threadsafe(_q(), loop).result(timeout=6.0)
        return dict(res) if isinstance(res, dict) else {"value": res}
    except Exception:
        return None


def notify_temporal_on_run_update(run: WorkflowRunModel) -> None:
    """Signal active Temporal Episode or DAG workflows whenever a run or child job updates (no tight polling)."""
    meta = run.orchestrator_meta or {}
    outs = run.outputs or {}
    if (dag_wf := meta.get("dag_temporal_workflow_id") or outs.get("dag_temporal_workflow_id")):
        signal_temporal_workflow(str(dag_wf), "job_event", {"run_id": run.id, "state": run.state})
    if run.state in {"SUCCEEDED", "FAILED", "CANCELLED", "CANCELED", "PARTIAL_COMPLETED", "DEGRADED_PREVIEW", "NEEDS_REVIEW"}:
        if (ep_wf := meta.get("episode_temporal_workflow_id")):
            signal_temporal_workflow(str(ep_wf), "episode_terminal", {"run_id": run.id, "state": run.state})
        elif (ser_id := (outs.get("series_id") or meta.get("series_id"))):
            signal_temporal_workflow(f"narralume-ep-{str(ser_id)[:10]}-{run.project_id[:12]}", "episode_terminal", {"run_id": run.id, "state": run.state})


def get_series_automation_projection(db: Session, series_id: str) -> dict[str, Any]:
    """Read-only business cockpit projection across Series -> Episodes -> Active GPUs -> Temporal progress."""
    ser = db.get(SeriesModel, series_id)
    if not ser:
        return {"error": "series_not_found"}
    eps = db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(ProjectModel.episode_number.asc(), ProjectModel.created_at.asc())).all()
    q_row = db.scalar(select(StudioProductionQueueModel).where(StudioProductionQueueModel.target_type == "series", StudioProductionQueueModel.target_id == series_id).order_by(desc(StudioProductionQueueModel.updated_at)))
    live_temporal = query_temporal_workflow(q_row.temporal_workflow_id, "progress") if (q_row and q_row.temporal_workflow_id) else None
    ep_rows: list[dict[str, Any]] = []
    counts = {"total": len(eps), "succeeded": 0, "running": 0, "waiting": 0, "failed": 0, "draft": 0}
    for ep in eps:
        latest_run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == ep.id).order_by(desc(WorkflowRunModel.created_at)))
        st = latest_run.state if latest_run else "DRAFT"
        if st in {"SUCCEEDED", "NEEDS_REVIEW"}:
            counts["succeeded"] += 1
        elif st in {"RUNNING", "DISPATCHING"}:
            counts["running"] += 1
        elif st.startswith("WAITING") or st == "PAUSED":
            counts["waiting"] += 1
        elif st in {"FAILED", "PARTIAL_FAILED"}:
            counts["failed"] += 1
        else:
            counts["draft"] += 1
        active_jobs = db.scalars(select(JobModel).where(JobModel.project_id == ep.id, JobModel.state.in_(["queued", "leased", "running"]))).all()
        ep_rows.append({
            "project_id": ep.id, "episode_number": ep.episode_number, "title": ep.title, "state": st,
            "run_id": latest_run.id if latest_run else None,
            "master_asset_id": (latest_run.outputs or {}).get("master_asset_id") if latest_run else None,
            "download_url": (latest_run.outputs or {}).get("download_url") if latest_run else None,
            "active_jobs": [{"job_id": j.id, "kind": j.kind, "state": j.state, "worker_id": j.worker_id, "progress": j.progress} for j in active_jobs[:8]],
            "locked": bool(((ep.settings or {}).get("locks") or {}).get("episode", False)),
        })
    cont_count = len(db.scalars(select(SeriesContinuityEntryModel.id).where(SeriesContinuityEntryModel.series_id == series_id, SeriesContinuityEntryModel.status == "active")).all())
    workers = db.scalars(select(WorkerModel).where(WorkerModel.health == "online")).all()
    return {
        "series_id": series_id, "title": ser.title, "queue_item_id": q_row.id if q_row else None,
        "temporal_workflow_id": q_row.temporal_workflow_id if q_row else None,
        "state": (live_temporal or {}).get("phase") or (q_row.state if q_row else "IDLE"),
        "temporal_live_progress": live_temporal, "counts": counts, "continuity_entries_count": cont_count,
        "online_workers": [{"id": w.id, "pool": w.pool, "gpu_name": w.gpu_name, "active_attempt": w.active_attempt} for w in workers],
        "episodes": ep_rows, "strategies_catalog_version": load_automation_strategies().get("schema_version"),
    }


def audit_startup_production_consistency(db: Session, *, reconcile_missed: bool = False) -> dict[str, Any]:
    """Read-only consistency audit + optional missed-terminal-signal reconciliation (migrated from studio_queue_reconciler)."""
    from narralume_controller.models import ProductionRunModel

    vault: AssetVault | None = None
    vault_error: str | None = None
    try:
        vault = AssetVault(settings.resolved_data_dir() / "vault")
    except RuntimeError as exc:
        vault_error = str(exc)
    active_runs = db.scalars(select(WorkflowRunModel).where(WorkflowRunModel.state.in_(["RUNNING", "WAITING_DEVICE", "WAITING_GATE", "WAITING_AI_QUOTA"]))).all()
    missing_artifacts: list[dict[str, Any]] = []
    stale_running_jobs: list[str] = []
    reconciled_wf = reconciled_pr = 0
    if vault is not None:
        for j in db.scalars(select(JobModel).where(JobModel.state == "succeeded")).all():
            for aid in j.outputs or []:
                if (a := db.get(AssetModel, aid)) and not vault.object_path(a.sha256).is_file():
                    missing_artifacts.append({"job_id": j.id, "asset_id": aid, "sha256": a.sha256})
    for j in db.scalars(select(JobModel).where(JobModel.state.in_(["leased", "running"]))).all():
        w = db.get(WorkerModel, j.worker_id) if j.worker_id else None
        if not w or w.health != "online":
            stale_running_jobs.append(j.id)
    if reconcile_missed:
        from adapters.run_progression import advance_runs_on_job_complete

        for run in active_runs:
            sup = set((run.outputs or {}).get("superseded_job_ids") or [])
            jobs = [j for jid in ((run.outputs or {}).get("dispatched_job_ids") or []) if jid not in sup and (j := db.get(JobModel, jid)) is not None]
            if jobs and all(j.state in {"succeeded", "failed", "cancelled"} for j in jobs):
                advance_runs_on_job_complete(db, jobs[-1])
                notify_temporal_on_run_update(run)
                reconciled_wf += 1
        for prun in db.scalars(select(ProductionRunModel).where(ProductionRunModel.state.in_(["RUNNING", "WAITING_DEVICE"])).limit(50)).all():
            pjobs = [j for jid in (prun.job_ids or []) if (j := db.get(JobModel, jid)) is not None]
            if pjobs and all(j.state in {"succeeded", "failed", "cancelled"} for j in pjobs):
                advance_runs_on_job_complete(db, pjobs[-1])
                reconciled_pr += 1
    return {"checked_at": datetime.now(timezone.utc).isoformat(), "active_workflow_runs": len(active_runs), "missing_artifact_records": missing_artifacts[:50], "orphaned_leased_jobs": stale_running_jobs[:50], "reconciled_workflow_runs": reconciled_wf, "reconciled_production_runs": reconciled_pr, **({"vault_error": vault_error} if vault_error else {})}
