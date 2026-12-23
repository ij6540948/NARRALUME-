"""Production cluster lifecycle: stale-lease reaper, offline recovery & GPU tier-weighted dispatch."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from narralume_controller.helpers import emit_event
from narralume_controller.models import JobModel, WorkerModel


def worker_tier_score(worker: WorkerModel) -> float:
    """Compute hardware tier weight (RTX 5080 > 5070 Ti > 5060 Ti > 3050 > CPU) incorporating measured throughput."""
    m = worker.metrics or {}
    if isinstance(m.get("measured_fps"), (int, float)) and float(m["measured_fps"]) > 0:
        return round(float(m["measured_fps"]), 3)
    low = (worker.gpu_name or "").lower()
    if "5090" in low:
        return 1.8
    if "5080" in low:
        return 1.35
    if "5070 ti" in low:
        return 1.0
    if "5060 ti" in low:
        return 0.78
    if "3050" in low:
        return 0.45
    return 1.0 if worker.pool == "video" else (0.5 if worker.pool == "aux_cuda" else 0.15)


def job_heaviness_score(job: JobModel) -> float:
    """Estimate job compute demand so heavier multi-segment/high-res jobs prefer higher-tier 50xx GPUs."""
    p = job.params or {}
    frames = float(p.get("target_frames") or p.get("frames") or 33)
    w = float(p.get("width") or 832)
    h = float(p.get("height") or 480)
    return (frames / 33.0) * ((w * h) / (832.0 * 480.0))


def reap_stale_workers_and_leases(db: Session, lease_timeout_s: int = 240) -> dict[str, Any]:
    """Mark silent workers offline and safely reclaim stalled leased/running jobs back to queued."""
    now = datetime.now(timezone.utc)
    cutoff = now - timedelta(seconds=max(30, lease_timeout_s))
    reaped_workers: list[str] = []
    reclaimed_jobs: list[str] = []

    for w in db.scalars(select(WorkerModel).where(WorkerModel.health == "online")).all():
        last = w.last_seen
        if last is None:
            continue
        if last.tzinfo is None:
            last = last.replace(tzinfo=timezone.utc)
        if last < cutoff:
            w.health = "offline"
            w.active_attempt = None
            reaped_workers.append(w.id)
            stalled = db.scalars(
                select(JobModel).where(JobModel.worker_id == w.id, JobModel.state.in_(["leased", "running"]))
            ).all()
            for j in stalled:
                reclaims = int((j.params or {}).get("_reclaim_count", 0))
                max_r = int((j.budget or {}).get("retries", 3))
                if reclaims < max_r:
                    j.state = "queued"
                    j.worker_id = None
                    j.attempt_id = None
                    j.fence = (j.fence or 0) + 1
                    j.params = {**(j.params or {}), "_reclaim_count": reclaims + 1}
                    j.wait_reason = f"原节点 {w.id} 失联超时，已自动回收并重排（第 {reclaims + 1} 次）"
                    j.events = [*(j.events or []), {"seq": len(j.events or []) + 1, "state": "queued", "ts": now.isoformat(), "detail": j.wait_reason}]
                else:
                    j.state = "failed"
                    j.wait_reason = f"节点 {w.id} 多次失联且超过最大重试次数 ({max_r})"
                reclaimed_jobs.append(j.id)
            emit_event(db, "worker.offline_reaped", {"worker_id": w.id, "reclaimed_jobs": reclaimed_jobs})

    return {"reaped_workers": reaped_workers, "reclaimed_jobs": reclaimed_jobs}


def rank_candidates_for_worker(db: Session, worker: WorkerModel, candidates: list[JobModel]) -> list[JobModel]:
    """Order candidate jobs so RTX 5080 picks heaviest jobs first while 5060 Ti picks lighter ones first when peers are online."""
    if len(candidates) <= 1 or worker.pool != "video":
        return candidates
    my_tier = worker_tier_score(worker)
    peers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    if len(peers) <= 1:
        return candidates
    avg_tier = sum(worker_tier_score(p) for p in peers) / len(peers)
    prefer_heavy = my_tier >= avg_tier
    return sorted(
        candidates,
        key=lambda j: (j.priority or 0, job_heaviness_score(j) if prefer_heavy else -job_heaviness_score(j)),
        reverse=True,
    )
