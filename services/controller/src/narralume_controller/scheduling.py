"""几台电脑怎么分活：每种活、每个模型一条 Temporal 队，这里只告诉闲下来的电脑该守哪条。

一条队里急的先做、几部片子轮流，是 Temporal 自带的优先级和公平轮流；领活、重试、断电续跑也全在它那边。
守着同一条队就一直用同一个模型，不用来回装；守的队空了，或者别的队等太久、有急活，才换。
"""
from __future__ import annotations

import time
from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any

from adapters.route_admission import allowed_pools_for_task, load_device_pools
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import production, toolbox
from .models import JobModel, ProjectModel, QualificationModel, WorkerModel

WAITING = ("queued", "WAITING_DEVICE", "retry_wait")
FRESH = 6.0  # 闲着的电脑每两秒来问一次，超过这么久没来的就是正在干活
_watching: dict[tuple[str, int], tuple[str | None, float]] = {}


def own_queue(worker_id: str) -> str:
    return f"narralume-{worker_id}"


def queue_of(job: JobModel) -> str:
    """指明了哪台电脑做的，走那台自己的队。"""
    only = (job.params or {}).get("worker_id")
    return own_queue(only) if only else f"narralume-{job.kind}-{(job.model_ids or ['default'])[0]}"


def urgency(project: ProjectModel | None, job: JobModel) -> int:
    """Temporal 的先后：1 最急，5 最不急。"""
    return max(1, min(5, 3 - (job.priority or 0) - int(((project.settings if project else None) or {}).get("urgency", 0))))


def _abilities(db: Session) -> dict[str, set[tuple[str, str]]]:
    now = datetime.now(timezone.utc)
    out: dict[str, set[tuple[str, str]]] = defaultdict(set)
    for device, kind, model in db.execute(
        select(QualificationModel.device_uuid, QualificationModel.task_type, QualificationModel.model_lock).where(
            QualificationModel.enabled.is_(True),
            QualificationModel.expiry.is_(None) | (QualificationModel.expiry > now),
        )
    ):
        out[device].add((kind, model))
    return out


def able(worker: WorkerModel, job: JobModel, abilities: dict[str, set[tuple[str, str]]]) -> bool:
    return worker.pool in allowed_pools_for_task(job.kind) and (job.kind, (job.model_ids or ["default"])[0]) in abilities[worker.gpu_uuid]


def nobody(db: Session, job: JobModel) -> str | None:
    """这会儿没有在线的电脑做得了，就说清楚差什么。"""
    abilities, only = _abilities(db), (job.params or {}).get("worker_id")
    if any(production.is_online(w) and only in {None, w.id} and able(w, job, abilities) for w in db.scalars(select(WorkerModel))):
        return None
    engine = production.load_config("generation_workflows.json")["engines"].get((job.model_ids or ["default"])[0].partition("@")[2])
    return f"要用{engine['name']}做，还没有在线的电脑装好它。到设置的“模型”里点一下就能装" if engine else "还没有能做这项任务的电脑在线，上线后自动开始"


def lines(db: Session) -> dict[str, list[JobModel]]:
    """每条队上还没人做的活，先来的在前。"""
    out: dict[str, list[JobModel]] = defaultdict(list)
    for job in db.scalars(select(JobModel).where(JobModel.state.in_(WAITING)).order_by(JobModel.created_at)):
        if not (job.params or {}).get("worker_id"):
            out[queue_of(job)].append(job)
    return out


def next_queue(db: Session, worker: WorkerModel, slot: int, now: str | None) -> str | None:
    """闲下来的电脑来问该守哪条队；没有更该去的就回答空，继续守着现在这条，模型不卸。"""
    rules, asked = load_device_pools()["scheduling"], time.monotonic()
    me, abilities = (worker.id, slot), _abilities(db)
    workers = {w.id: w for w in db.scalars(select(WorkerModel)) if production.is_online(w)}
    others = [(queue, asked - at < FRESH) for (wid, n), (queue, at) in _watching.items() if (wid, n) != me and wid in workers and queue]
    best: tuple[Any, ...] | None = None
    for queue, jobs in lines(db).items():
        job, pools = jobs[0], allowed_pools_for_task(jobs[0].kind)
        if not able(worker, job, abilities) or len(jobs) <= sum(1 for q, idle in others if q == queue and idle and q != now):
            continue
        # 出片显卡留着出片：别的组有在线的电脑能做，就不去抢
        if worker.pool in rules["last_resort"] and any(pools.index(w.pool) < pools.index(worker.pool) for w in workers.values() if able(w, job, abilities)):
            continue
        guards = sum(1 for q, _ in others if q == queue)
        waited = (datetime.now(timezone.utc) - job.created_at).total_seconds()
        first = min(urgency(db.get(ProjectModel, j.project_id), j) for j in jobs)
        starving = waited > rules["patience_minutes"] * 60 and not guards
        rank = (first, not starving, queue != now, guards / len(jobs), -waited)
        if best is None or rank < best[0]:
            best = (rank, queue)
    chosen = best[1] if best else None
    _watching[me] = (chosen or now, asked)
    return chosen


def floor(db: Session) -> dict[str, Any]:
    """制作现场：每部片子做到哪、在等什么；每台电脑在做什么、忙不忙得过来。"""
    abilities, now = _abilities(db), datetime.now(timezone.utc)
    workers = list(db.scalars(select(WorkerModel).order_by(WorkerModel.id)))
    online = [w for w in workers if production.is_online(w)]
    films: dict[str, dict[str, Any]] = {}

    def film(project_id: str) -> dict[str, Any]:
        project = db.get(ProjectModel, project_id)
        return films.setdefault(project_id, {"id": project_id if project else None, "title": project.title if project else "工作台", "urgency": ((project.settings if project else None) or {}).get("urgency", 0), "doing": [], "waiting": []})

    def started(job: JobModel) -> datetime | None:
        return next((datetime.fromisoformat(e["ts"]) for e in reversed(job.events or []) if e["state"] == "running" and "开始执行" in e.get("log_delta", "")), None)

    doing: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for job in db.scalars(select(JobModel).where(JobModel.state.in_(("leased", "running"))).order_by(JobModel.created_at)):
        at = started(job)
        line = {"job_id": job.id, "kind": job.kind, "progress": job.progress, "seconds": round((now - at).total_seconds()) if at else None, "detail": next((e["log_delta"] for e in reversed(job.events or []) if e.get("log_delta")), "")}
        film(job.project_id)["doing"].append({**line, "worker_id": job.worker_id})
        doing[job.worker_id or ""].append({**line, "film": film(job.project_id)["title"]})
    for jobs in lines(db).values():
        can = [w.id for w in online if able(w, jobs[0], abilities)]
        for project_id in dict.fromkeys(j.project_id for j in jobs):
            film(project_id)["waiting"].append({"kind": jobs[0].kind, "model": toolbox.made_with(jobs[0].model_ids[0]), "count": sum(j.project_id == project_id for j in jobs), "able": len(can)})
    today: dict[str, list[float]] = defaultdict(list)
    for job in db.scalars(select(JobModel).where(JobModel.state == "succeeded", JobModel.created_at > (now - timedelta(days=2)).replace(tzinfo=None))):
        begin, end = started(job), datetime.fromisoformat(job.events[-1]["ts"]) if job.events else None
        if job.worker_id and begin and end and now - end < timedelta(days=1):
            today[job.worker_id].append((end - begin).total_seconds())
    return {
        "films": sorted(films.values(), key=lambda f: (-f["urgency"], f["title"])),
        "machines": [
            {
                "id": w.id, "name": w.gpu_name, "pool": w.pool, "role": (w.capability_manifest or {}).get("role", ""), "online": production.is_online(w), "vitals": w.metrics or {},
                "doing": doing[w.id], "guarding": sorted({q.removeprefix("narralume-") for (wid, _), (q, _) in _watching.items() if wid == w.id and q}),
                "done": len(today[w.id]), "busy": round(sum(today[w.id]) / 86400, 3),
            }
            for w in workers
        ],
    }
