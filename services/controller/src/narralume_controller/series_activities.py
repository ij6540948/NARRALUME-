"""Temporal activities for SeriesProductionWorkflow, FlowBatchWorkflow & FlowScheduledRunWorkflow (Stage S1 Module 3)."""
from __future__ import annotations

import shutil
from datetime import UTC, datetime
from typing import Any
from zoneinfo import ZoneInfo

from adapters import ai_client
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
def prepare_episode_run(series_id: str, project_id: str, policy: dict[str, Any]) -> dict[str, Any]:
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
        inputs = {"mode": str(policy.get("mode") or "auto"), "rewrite": bool(policy.get("force_rewrite", False)), "series_id": series_id, "episode_number": ep_num}
        budget = {"budget_cap": policy["budget_cap"]} if policy.get("budget_cap") is not None else {}
        run = production.open_run(db, proj, inputs, workflow_id="auto-produce", budget=budget)
        db.commit()
        return {"skip": False, "already_completed": False, "episode_number": ep_num, "run_id": run.id, "steps": run.steps}


@activity.defn(name="record_series_run_end")
def record_series_run_end(series_id: str, summary: dict[str, Any]) -> dict[str, Any]:
    with dbm.SessionLocal() as db:
        series = db.get(SeriesModel, series_id)
        if series is None:
            return {"recorded": False}
        bible = series_ledger.normalize_story_bible(series.story_bible)
        run_meta = dict(bible.get("production_run") or {})
        run_meta.update({**summary, "ended_at": datetime.now(UTC).isoformat()})
        bible["production_run"] = run_meta
        series.story_bible = bible
        emit_event(db, "series.production.ended", {"series_id": series_id, "state": summary.get("state"), "completed": len(summary.get("completed_ids") or []), "failed": len(summary.get("failed_ids") or []), "skipped": len(summary.get("skipped_ids") or [])})
        db.commit()
        return {"recorded": True, "state": summary.get("state")}


@activity.defn(name="execute_flow_batch_item")
def execute_flow_batch_item(batch_id: str, item_id: str) -> dict[str, Any]:
    with dbm.SessionLocal() as db:
        batch = db.get(FlowBatchModel, batch_id)
        if batch is None:
            return {"batch_id": batch_id, "item_id": item_id, "state": "failed", "error": "batch_not_found"}
        target = next((it for it in (batch.items or []) if it.get("item_id") == item_id), None)
        if target is None:
            return {"batch_id": batch_id, "item_id": item_id, "state": "failed", "error": "item_not_found"}
        payload = dict(target.get("payload") or {})
        try:
            output: dict[str, Any] = {"executed_at": datetime.now(UTC).isoformat(), "workflow_id": batch.workflow_id}
            if cap := payload.get("capability"):
                pid = str(payload.get("project_id") or batch.project_id)
                job = production.add_job(db, pid, str(cap), dict(payload.get("params") or {}), asset_ids=list(payload.get("asset_ids") or []), idempotency_key=f"batch:{batch.id}:{item_id}")
                output["job_id"] = job.id
                output["job_state"] = job.state
            else:
                ev = emit_event(db, "flow.batch.item.executed", {"batch_id": batch.id, "item_id": item_id, "workflow_id": batch.workflow_id}, project_id=batch.project_id)
                output["event_id"] = ev.id
            flow_ops.update_batch_item(db, batch.id, item_id, state="succeeded", output=output)
            return {"batch_id": batch_id, "item_id": item_id, "state": "succeeded", "output": output}
        except Exception as exc:
            flow_ops.update_batch_item(db, batch.id, item_id, state="failed", error=str(exc)[:400])
            return {"batch_id": batch_id, "item_id": item_id, "state": "failed", "error": str(exc)[:400]}


@activity.defn(name="execute_flow_schedule_tick")
def execute_flow_schedule_tick(schedule_id: str) -> dict[str, Any]:
    with dbm.SessionLocal() as db:
        row = db.get(FlowScheduleModel, schedule_id)
        if row is None or not row.enabled:
            return {"schedule_id": schedule_id, "triggered": False}
        now_utc = datetime.now(UTC)
        tz = ZoneInfo(row.timezone or "UTC")
        row.last_run_at = now_utc
        row.next_run_at = croniter(row.cron, now_utc.astimezone(tz)).get_next(datetime).astimezone(UTC)
        ev = emit_event(db, "flow.schedule.triggered", {"schedule_id": row.id, "workflow_id": row.workflow_id, "inputs": row.inputs or {}}, project_id=row.project_id)
        db.commit()
        return {"schedule_id": row.id, "triggered": True, "event_id": ev.id, "next_run_at": row.next_run_at.isoformat()}


SERIES_ACTIVITIES = [check_supply_readiness, prepare_episode_run, record_series_run_end, execute_flow_batch_item, execute_flow_schedule_tick]
