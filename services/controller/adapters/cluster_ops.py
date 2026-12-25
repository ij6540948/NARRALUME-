"""Production cluster lifecycle: stale-lease reaper, offline recovery & GPU tier-weighted dispatch."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from narralume_controller.helpers import emit_event
from narralume_controller.models import JobModel, WorkerModel


def load_hardware_affinity_config() -> dict[str, Any]:
    """Load editable multi-GPU / aux-CUDA / AMD / CPU affinity profiles from config/studio_settings.json."""
    try:
        from adapters.studio_config import load_studio_settings

        cfg = load_studio_settings().get("hardware_affinity")
        if isinstance(cfg, dict):
            return cfg
    except Exception:
        pass
    return {"enabled": True, "model_affinity_bonus": 40, "peer_yield_enabled": True, "profiles": []}


def match_worker_affinity_profile(worker: WorkerModel, cfg: dict[str, Any] | None = None) -> dict[str, Any] | None:
    """Match a worker to its editable hardware affinity profile by pool & GPU model keywords."""
    aff = cfg if isinstance(cfg, dict) else load_hardware_affinity_config()
    profiles = aff.get("profiles") or []
    low = (worker.gpu_name or "").lower()
    pool = (worker.pool or "").lower()
    for prof in profiles:
        if str(prof.get("pool") or "").lower() != pool:
            continue
        kws = [str(k).lower() for k in (prof.get("match_keywords") or []) if str(k).strip()]
        if kws and any(k in low for k in kws):
            return prof
    return next((p for p in profiles if str(p.get("pool") or "").lower() == pool), None)


def worker_tier_score(worker: WorkerModel) -> float:
    """Compute hardware tier weight (RTX 5080 > 5070 Ti > 5060 Ti > AMD RX > 3050 > CPU) incorporating measured throughput."""
    m = worker.metrics or {}
    if isinstance(m.get("measured_fps"), (int, float)) and float(m["measured_fps"]) > 0:
        return round(float(m["measured_fps"]), 3)
    prof = match_worker_affinity_profile(worker)
    if prof and isinstance(prof.get("tier_weight"), (int, float)):
        return float(prof["tier_weight"])
    low = (worker.gpu_name or "").lower()
    if "5090" in low:
        return 1.8
    if "5080" in low:
        return 1.35
    if "5070 ti" in low:
        return 1.0
    if "5060 ti" in low:
        return 0.78
    if "6700" in low or "6600" in low or "radeon" in low:
        return 0.65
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
    """Tiered multi-GPU, warm-model affinity & AMD/3050/CPU specialization ranker (config-driven, zero hardcoding)."""
    if len(candidates) <= 1:
        return candidates
    aff = load_hardware_affinity_config()
    if not aff.get("enabled", True):
        return candidates
    prof = match_worker_affinity_profile(worker, aff) or {}
    online_workers = db.scalars(select(WorkerModel).where(WorkerModel.health == "online")).all()
    online_pools = {str(p.pool or "").lower() for p in online_workers}
    video_peers = [p for p in online_workers if p.pool == "video"]
    my_tier = worker_tier_score(worker)
    avg_video_tier = (sum(worker_tier_score(p) for p in video_peers) / len(video_peers)) if video_peers else my_tier
    prefer_heavy = bool(prof.get("prefer_heavy_video", my_tier >= avg_video_tier)) if worker.pool == "video" else False

    preferred = set(prof.get("preferred_tasks") or [])
    secondary = set(prof.get("secondary_tasks") or [])
    yield_map = prof.get("yield_tasks_when_pool_online") or {}
    yielded_tasks: set[str] = set()
    if aff.get("peer_yield_enabled", True) and isinstance(yield_map, dict):
        for other_pool, tlist in yield_map.items():
            if str(other_pool).lower() in online_pools:
                yielded_tasks.update(str(t) for t in (tlist or []))

    last_model = str((worker.metrics or {}).get("last_model_id") or "").strip().lower()
    model_bonus = float(aff.get("model_affinity_bonus", 40))

    def _score(j: JobModel) -> tuple[float, float, float]:
        kind = str(j.kind or "")
        affinity_pts = 100.0 if kind in preferred else (20.0 if kind in secondary else 0.0)
        if kind in yielded_tasks:
            affinity_pts -= 120.0
        j_model = str((j.model_ids[0] if j.model_ids else "") or (j.params or {}).get("engine") or "").strip().lower()
        if last_model and j_model and last_model == j_model:
            affinity_pts += model_bonus
        heaviness = job_heaviness_score(j) if worker.pool == "video" else 0.0
        heavy_key = heaviness if prefer_heavy else -heaviness
        return (float(j.priority or 0) + affinity_pts, heavy_key, -j.created_at.timestamp() if j.created_at else 0.0)

    return sorted(candidates, key=_score, reverse=True)
