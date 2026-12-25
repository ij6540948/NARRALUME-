"""Temporal activities for SeriesProductionWorkflow, FlowBatchWorkflow & FlowScheduledRunWorkflow (Stage S1 Module 3)."""
from __future__ import annotations

import shutil
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

from adapters import ai_client
from adapters.series_workflows import deterministic_episode_workflow_id
from croniter import croniter
from sqlalchemy import asc, desc, select
from temporalio import activity

from . import db as dbm
from . import flow_ops, production, scheduling, series_ledger, storage_gc
from .helpers import emit_event, load_config
from .models import FlowBatchModel, FlowScheduleModel, JobModel, ProjectModel, SeriesModel, ShotModel, WorkerModel, WorkflowRunModel


def evaluate_supply_readiness(db: Any, series_id: str, policy: dict[str, Any] | None = None, active_episodes: int = 0) -> dict[str, Any]:
    """Four-dimensional dynamic supply backpressure + series budget cap check (no hard-coded 2-3 ep cap)."""
    pol = policy or {}
    online = [w for w in db.scalars(select(WorkerModel)) if production.is_online(w)]
    online_video = sum(1 for w in online if w.pool == "video")
    waiting_jobs = list(db.scalars(select(JobModel).where(JobModel.state.in_(scheduling.WAITING))))
    video_waiting = sum(1 for j in waiting_jobs if j.kind.startswith("video."))
    aux_waiting = sum(1 for j in waiting_jobs if not j.kind.startswith("video."))

    video_watermark = int(pol.get("video_queue_watermark") or max(4, online_video * 3))
    aux_limit = int(pol.get("aux_backlog_limit") or 24)
    max_active = int(pol.get("max_active_episodes") or 0)

    _disk_ok, disk_stat = storage_gc.check_disk_quota()
    warn_free_gb = float(pol.get("warn_free_gb") or disk_stat.get("min_free_gb") or 20.0)
    free_gb = float(disk_stat.get("free_gb") or 0.0)

    director_cfg = load_config("director.json")
    target_provider = str(pol.get("ai_provider") or director_cfg.get("active") or "claude")
    target_slot = str(pol.get("ai_account_slot") or "default")
    stickiness = str(pol.get("ai_stickiness") or "independent")
    target_cool = ai_client.cooldown_for(target_provider, target_slot)
    installed_clients = [cid for cid, c in (director_cfg.get("clients") or {}).items() if shutil.which(c["command"][0]) is not None]
    ai_blocked = False
    if target_cool is not None:
        if stickiness == "context_sticky":
            ai_blocked = True
        else:
            healthy_alts = [cid for cid in installed_clients if cid != target_provider and ai_client.cooldown_for(cid, "default") is None]
            ai_blocked = len(healthy_alts) == 0

    budget_blocked = False
    budget_msg = ""
    if pol.get("budget_cap") is not None:
        first_ep = db.scalar(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(asc(ProjectModel.episode_number)).limit(1))
        if first_ep is not None:
            ok_b, b_detail = scheduling.check_budget_cap(db, first_ep.id, {"budget_cap": pol.get("budget_cap")}, {})
            if not ok_b:
                budget_blocked, budget_msg = True, str(b_detail.get("message") or "超出剧集预算上限")

    metrics = {
        "video_waiting": video_waiting, "video_queue_watermark": video_watermark, "online_video_workers": online_video,
        "free_gb": round(free_gb, 2), "warn_free_gb": round(warn_free_gb, 2),
        "aux_waiting": aux_waiting, "aux_backlog_limit": aux_limit,
        "ai_provider": target_provider, "ai_blocked": ai_blocked, "ai_cooldowns": ai_client.quota_pool_snapshot(),
        "active_episodes": active_episodes, "max_active_episodes": max_active or None,
    }
    if max_active > 0 and active_episodes >= max_active:
        return {"ready": False, "reason": "WAITING_CONCURRENCY_CAP", "detail": f"活跃分集 {active_episodes} 已达并发上限 {max_active}", "metrics": metrics}
    if free_gb < warn_free_gb:
        return {"ready": False, "reason": "WAITING_DISK_QUOTA", "detail": f"磁盘剩余 {free_gb:.1f} GB 低于安全水位 {warn_free_gb:.1f} GB", "metrics": metrics}
    if video_waiting >= video_watermark:
        return {"ready": False, "reason": "WAITING_SUPPLY_VIDEO_QUEUE", "detail": f"主视频队列积压 {video_waiting} >= 水位 {video_watermark}", "metrics": metrics}
    if aux_waiting >= aux_limit:
        return {"ready": False, "reason": "WAITING_AUX_BACKLOG", "detail": f"辅助池积压 {aux_waiting} >= 上限 {aux_limit}", "metrics": metrics}
    if ai_blocked:
        return {"ready": False, "reason": "WAITING_AI_QUOTA", "detail": f"目标 AI 服务 {target_provider} 处于限流冷却", "metrics": metrics}
    if budget_blocked:
        return {"ready": False, "reason": "WAITING_BUDGET_CAP", "detail": budget_msg, "metrics": metrics}
    return {"ready": True, "reason": None, "detail": "", "metrics": metrics}


@activity.defn(name="check_supply_readiness")
def check_supply_readiness(series_id: str, policy: dict[str, Any], active_episodes: int = 0) -> dict[str, Any]:
    with dbm.SessionLocal() as db:
        return evaluate_supply_readiness(db, series_id, policy, active_episodes)


@activity.defn(name="prepare_episode_run")
def prepare_episode_run(series_id: str, project_id: str, policy: dict[str, Any], generation: int = 1) -> dict[str, Any]:
    """DB pre-check to skip already-completed/all-locked episodes; otherwise open a ProductionWorkflow run."""
    with dbm.SessionLocal() as db:
        proj = db.get(ProjectModel, project_id)
        if proj is None or proj.series_id != series_id:
            return {"skip": True, "already_completed": False, "reason": "project_not_found"}
        ep_num = int(proj.episode_number or 1)
        last_run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == project_id).order_by(desc(WorkflowRunModel.created_at)).limit(1))
        if last_run is not None and last_run.state == "SUCCEEDED" and not policy.get("force_rewrite"):
            return {"skip": True, "already_completed": True, "episode_number": ep_num, "run_id": last_run.id, "reason": "already_succeeded"}
        shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)))
        if shots and all(s.locked for s in shots) and (proj.settings or {}).get("film", {}).get("asset_id") and not policy.get("force_rewrite"):
            return {"skip": True, "already_completed": True, "episode_number": ep_num, "reason": "all_shots_locked"}
        gen = int(generation or 1)
        child_id = deterministic_episode_workflow_id(series_id, ep_num, gen)
        setup_keys = ("recipe_id", "strategy", "source", "scope", "reference_ids")
        prod_setup = {k: policy[k] for k in setup_keys if policy.get(k) not in (None, "", [])}
        if prod_setup:
            merged_refs = list(dict.fromkeys([*((proj.settings or {}).get("reference_ids") or []), *(prod_setup.get("reference_ids") or [])]))
            proj.settings = {
                **(proj.settings or {}),
                "production_setup": {**((proj.settings or {}).get("production_setup") or {}), **prod_setup},
                **({"recipe_id": prod_setup["recipe_id"]} if prod_setup.get("recipe_id") else {}),
                **({"reference_ids": merged_refs} if merged_refs else {}),
            }
        inputs = {
            "mode": str(policy.get("mode") or "auto"),
            "rewrite": bool(policy.get("force_rewrite", False)),
            "series_id": series_id,
            "episode_number": ep_num,
            **prod_setup,
        }
        budget = {"budget_cap": policy["budget_cap"]} if policy.get("budget_cap") is not None else {}
        run = production.open_run(db, proj, inputs, workflow_id="auto-produce", budget=budget)
        run.orchestrator_meta = {**(run.orchestrator_meta or {}), "engine": "temporal", "workflow_id": child_id, "series_id": series_id, "generation": gen}
        db.commit()
        return {"skip": False, "already_completed": False, "episode_number": ep_num, "run_id": run.id, "steps": run.steps, "workflow_id": child_id}


@activity.defn(name="update_series_waiting_state")
def update_series_waiting_state(series_id: str, state: str, waiting_reason: str | None = None) -> dict[str, Any]:
    """Persist live waiting/gate/pause state onto series.story_bible['production_run'] for SeriesLiveMonitor (P0-D.2)."""
    with dbm.SessionLocal() as db:
        series = db.get(SeriesModel, series_id)
        if series is None:
            return {"series_id": series_id, "updated": False}
        bible = series_ledger.normalize_story_bible(series.story_bible)
        run_meta = dict(bible.get("production_run") or {})
        run_meta["state"] = str(state or "RUNNING")
        run_meta["waiting_reason"] = str(waiting_reason) if waiting_reason else None
        run_meta["updated_at"] = datetime.now(UTC).isoformat()
        bible["production_run"] = run_meta
        series.story_bible = bible
        emit_event(db, "series.production.state", {"series_id": series_id, "state": run_meta["state"], "waiting_reason": run_meta["waiting_reason"]})
        db.commit()
        return {"series_id": series_id, "updated": True, "state": run_meta["state"], "waiting_reason": run_meta["waiting_reason"]}


@activity.defn(name="record_series_run_end")
def record_series_run_end(series_id: str, summary: dict[str, Any]) -> dict[str, Any]:
    with dbm.SessionLocal() as db:
        series = db.get(SeriesModel, series_id)
        if series is None:
            return {"recorded": False}
        bible = series_ledger.normalize_story_bible(series.story_bible)
        run_meta = dict(bible.get("production_run") or {})
        run_meta.update({**summary, "waiting_reason": None, "ended_at": datetime.now(UTC).isoformat()})
        bible["production_run"] = run_meta
        series.story_bible = bible
        emit_event(db, "series.production.ended", {"series_id": series_id, "state": summary.get("state"), "completed": len(summary.get("completed_ids") or []), "failed": len(summary.get("failed_ids") or []), "skipped": len(summary.get("skipped_ids") or [])})
        db.commit()
        return {"recorded": True, "state": summary.get("state")}


def _prepare_series_launch(
    db: Any,
    series_id: str,
    policy: dict[str, Any],
    *,
    episode_numbers: list[int] | None = None,
    project_ids: list[str] | None = None,
    queue_series_ids: list[str] | None = None,
) -> tuple[str, dict[str, Any]] | None:
    series = db.get(SeriesModel, series_id)
    if series is None:
        return None
    eps = list(db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(asc(ProjectModel.episode_number))))
    if project_ids:
        wanted = set(project_ids)
        eps = [e for e in eps if e.id in wanted]
    elif episode_numbers:
        wanted_nums = {int(n) for n in episode_numbers}
        eps = [e for e in eps if int(e.episode_number or 0) in wanted_nums]
    if not eps:
        return None
    bible = series_ledger.normalize_story_bible(series.story_bible)
    prev_run = dict(bible.get("production_run") or {})
    gen = int(prev_run.get("generation") or 0) + 1
    batch_id = f"series-run-{series_id}-g{gen}"
    rest_queue = [str(x) for x in (queue_series_ids or []) if str(x) and str(x) != series_id]
    state = {
        "series_id": series_id, "batch_id": batch_id, "episode_project_ids": [e.id for e in eps],
        "generation": gen, "completed_ids": [], "failed_ids": [], "skipped_ids": [],
        "paused": False, "approved_gates": [], "policy": dict(policy), "queue_series_ids": rest_queue,
        "continue_as_new_count": 0,
    }
    bible["production_policy"] = dict(policy)
    bible["production_run"] = {
        "workflow_id": batch_id, "batch_id": batch_id, "generation": gen, "state": "RUNNING",
        "episode_project_ids": [e.id for e in eps], "queued_series_ids": rest_queue,
        "started_at": datetime.now(UTC).isoformat(),
    }
    series.story_bible = bible
    return batch_id, state


@activity.defn(name="trigger_next_queued_series")
async def trigger_next_queued_series(series_id: str, queue_series_ids: list[str], policy: dict[str, Any] | None = None) -> dict[str, Any]:
    """Auto-chain the next authorized queued series after the current series completes SUCCEEDED."""
    candidates = [str(x) for x in (queue_series_ids or []) if str(x) and str(x) != series_id]
    launched_info: tuple[str, str, dict[str, Any]] | None = None
    with dbm.SessionLocal() as db:
        for idx, next_sid in enumerate(candidates):
            prepared = _prepare_series_launch(db, next_sid, dict(policy or {}), queue_series_ids=candidates[idx + 1 :])
            if prepared is not None:
                batch_id, state = prepared
                emit_event(db, "series.production.chained", {"previous_series_id": series_id, "next_series_id": next_sid, "workflow_id": batch_id, "generation": state["generation"], "remaining_queue": state["queue_series_ids"]})
                db.commit()
                launched_info = (next_sid, batch_id, state)
                break
    if launched_info is None:
        return {"triggered": False, "previous_series_id": series_id, "next_series_id": None}
    next_sid, batch_id, state = launched_info
    await production.orchestrator.start_series_production(batch_id, state)
    return {"triggered": True, "previous_series_id": series_id, "next_series_id": next_sid, "workflow_id": batch_id, "generation": state["generation"], "remaining_queue": state["queue_series_ids"]}


@activity.defn(name="prepare_flow_batch_item")
def prepare_flow_batch_item(batch_id: str, item_id: str) -> dict[str, Any]:
    """Create the real JobModel or WorkflowRunModel for a FlowBatch item before child-workflow execution."""
    with dbm.SessionLocal() as db:
        batch = db.get(FlowBatchModel, batch_id)
        if batch is None:
            return {"ok": False, "error": "batch_not_found"}
        target = next((it for it in (batch.items or []) if it.get("item_id") == item_id), None)
        if target is None:
            return {"ok": False, "error": "item_not_found"}
        payload = dict(target.get("payload") or {})
        try:
            pid = str(payload.get("project_id") or batch.project_id)
            if cap := payload.get("capability"):
                idem = f"batch:{batch.id}:{item_id}"
                job = db.scalar(select(JobModel).where(JobModel.idempotency_key == idem).limit(1))
                if job is None:
                    job = production.add_job(db, pid, str(cap), dict(payload.get("params") or {}), asset_ids=list(payload.get("asset_ids") or []), idempotency_key=idem)
                spec = production.job_spec(db, job)
                db.commit()
                return {"ok": True, "mode": "job", "job_id": job.id, "job_spec": spec}
            proj = db.get(ProjectModel, pid)
            if proj is not None and (payload.get("workflow_step") or payload.get("run_workflow") or payload.get("steps") is not None or batch.workflow_id == "auto-produce"):
                inputs = dict(payload.get("inputs") or {"mode": str(payload.get("mode") or "auto")})
                run = production.open_run(db, proj, inputs, workflow_id=str(payload.get("workflow_id") or batch.workflow_id))
                steps = list(payload["steps"]) if isinstance(payload.get("steps"), list) else run.steps
                wf_id = f"flow-batch-{batch.id}-{item_id}-{run.id[:8]}"
                run.orchestrator_meta = {**(run.orchestrator_meta or {}), "engine": "temporal", "workflow_id": wf_id, "batch_id": batch.id, "item_id": item_id}
                db.commit()
                return {"ok": True, "mode": "production", "run_id": run.id, "steps": steps, "workflow_id": wf_id}
            ev = emit_event(db, "flow.batch.item.dispatched", {"batch_id": batch.id, "item_id": item_id, "workflow_id": batch.workflow_id}, project_id=batch.project_id)
            db.commit()
            return {"ok": True, "mode": "event", "output": {"event_id": ev.id, "workflow_id": batch.workflow_id}}
        except Exception as exc:
            db.rollback()
            return {"ok": False, "error": str(exc)[:400]}


@activity.defn(name="finalize_flow_batch_item")
def finalize_flow_batch_item(batch_id: str, item_id: str, ok: bool, detail: dict[str, Any] | None = None) -> dict[str, Any]:
    """Persist the real child-workflow outcome onto FlowBatchModel (only succeeded if child truly succeeded)."""
    info = dict(detail or {})
    with dbm.SessionLocal() as db:
        effective_ok = bool(ok)
        if effective_ok and (jid := info.get("job_id")):
            job = db.get(JobModel, str(jid))
            if job is not None and job.state in {"failed", "cancelled"}:
                effective_ok = False
                info["error"] = job.wait_reason or f"job ended with state {job.state}"
        state = "succeeded" if effective_ok else "failed"
        err = None if effective_ok else str(info.get("error") or "child_workflow_failed")[:400]
        output = {**info, "finished_at": datetime.now(UTC).isoformat()}
        flow_ops.update_batch_item(db, batch_id, item_id, state=state, error=err, output=output)
        return {"batch_id": batch_id, "item_id": item_id, "state": state, "output": output, **({"error": err} if err else {})}


@activity.defn(name="execute_flow_schedule_tick")
async def execute_flow_schedule_tick(schedule_id: str) -> dict[str, Any]:
    """Dispatch the real configured target workflow/series/job when a Temporal Schedule fires."""
    now_utc = datetime.now(UTC)
    dispatch: dict[str, Any] = {}
    with dbm.SessionLocal() as db:
        row = db.get(FlowScheduleModel, schedule_id)
        if row is None or not row.enabled:
            return {"schedule_id": schedule_id, "triggered": False}
        tz = ZoneInfo(row.timezone or "UTC")
        next_dt = croniter(row.cron, now_utc.astimezone(tz)).get_next(datetime).astimezone(UTC)
        inputs = dict(row.inputs or {})
        if series_id := str(inputs.get("series_id") or "").strip():
            prepared = _prepare_series_launch(
                db, series_id, dict(inputs.get("policy") or {"mode": str(inputs.get("mode") or "auto")}),
                episode_numbers=inputs.get("episode_numbers"), project_ids=inputs.get("project_ids"),
                queue_series_ids=inputs.get("queue_series_ids"),
            )
            if prepared is None:
                raise ValueError(f"定时排程 {schedule_id} 指定的剧集不存在或无分集：{series_id}")
            wf_id, state = prepared
            row.last_run_at, row.next_run_at = now_utc, next_dt
            ev = emit_event(db, "flow.schedule.triggered", {"schedule_id": row.id, "dispatch_kind": "series", "series_id": series_id, "launched_workflow_id": wf_id}, project_id=row.project_id)
            db.commit()
            dispatch = {"kind": "series", "wf_id": wf_id, "state": state, "event_id": ev.id, "series_id": series_id, "next_run_at": next_dt.isoformat()}
        elif capability := str(inputs.get("capability") or "").strip():
            pid = str(inputs.get("project_id") or row.project_id)
            job = production.add_job(db, pid, capability, dict(inputs.get("params") or {}), asset_ids=list(inputs.get("asset_ids") or []), idempotency_key=f"sched:{row.id}:{int(now_utc.timestamp())}")
            row.last_run_at, row.next_run_at = now_utc, next_dt
            ev = emit_event(db, "flow.schedule.triggered", {"schedule_id": row.id, "dispatch_kind": "job", "job_id": job.id, "launched_workflow_id": job.id}, project_id=pid)
            db.commit()
            dispatch = {"kind": "job", "job_id": job.id, "wf_id": job.id, "event_id": ev.id, "next_run_at": next_dt.isoformat()}
        else:
            pid = str(inputs.get("project_id") or row.project_id)
            proj = db.get(ProjectModel, pid)
            if proj is None:
                raise ValueError(f"定时排程 {schedule_id} 目标项目不存在且未指定 series_id/capability：{pid}")
            run = production.open_run(db, proj, inputs, workflow_id=row.workflow_id or "auto-produce")
            wf_id = production.run_workflow_id(run)
            row.last_run_at, row.next_run_at = now_utc, next_dt
            ev = emit_event(db, "flow.schedule.triggered", {"schedule_id": row.id, "dispatch_kind": "production", "run_id": run.id, "launched_workflow_id": wf_id}, project_id=proj.id)
            db.commit()
            dispatch = {"kind": "production", "run_id": run.id, "wf_id": wf_id, "event_id": ev.id, "next_run_at": next_dt.isoformat()}

    if dispatch["kind"] == "series":
        await production.orchestrator.start_series_production(dispatch["wf_id"], dispatch["state"])
    elif dispatch["kind"] == "job":
        with dbm.SessionLocal() as db:
            if (job := db.get(JobModel, dispatch["job_id"])) is not None:
                await production.launch_job(db, job)
    else:
        with dbm.SessionLocal() as db:
            if (run := db.get(WorkflowRunModel, dispatch["run_id"])) is not None:
                await production.launch_run(db, run)
    return {
        "schedule_id": schedule_id, "triggered": True, "dispatch_kind": dispatch["kind"],
        "launched_workflow_id": dispatch["wf_id"], "run_id": dispatch.get("run_id"), "job_id": dispatch.get("job_id"),
        "series_id": dispatch.get("series_id"), "event_id": dispatch["event_id"],
        "last_run_at": now_utc.isoformat(), "next_run_at": dispatch["next_run_at"],
    }


SERIES_ACTIVITIES = [
    check_supply_readiness,
    prepare_episode_run,
    update_series_waiting_state,
    record_series_run_end,
    trigger_next_queued_series,
    prepare_flow_batch_item,
    finalize_flow_batch_item,
    execute_flow_schedule_tick,
]
