"""制作现场：把流程和任务的真实记录整理成界面要的样子。没有依据的数字不给。"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from statistics import median
from typing import Any

from sqlalchemy import desc, or_, select
from sqlalchemy.orm import Session

from adapters.route_admission import allowed_pools_for_task

from . import live, production, quality
from .models import JobModel, ProjectModel, ShotModel, WorkerModel, WorkflowRunModel

_HELD = {"failed", "cancelled"}
_DONE = {"succeeded", "cancelled"}


def _seconds(start: str, end: str | None = None) -> float:
    return ((datetime.fromisoformat(end) if end else datetime.now(timezone.utc)) - datetime.fromisoformat(start)).total_seconds()


def _at(job: JobModel, state: str) -> str | None:
    """最近一次进入某个状态的时间。"""
    return next((e["ts"] for e in reversed(job.events or []) if e.get("state") == state and e.get("ts") and (state != "running" or e.get("seq") == 1)), None)


def _usual(db: Session, job: JobModel) -> float | None:
    """同一种任务、同一个模型最近实际用了多久。没做过就没有。"""
    past = db.scalars(select(JobModel).where(JobModel.kind == job.kind, JobModel.state == "succeeded").order_by(desc(JobModel.updated_at)).limit(20)).all()
    took = [_seconds(a, b) for j in past if j.model_ids == job.model_ids and (a := _at(j, "running")) and (b := _at(j, "succeeded"))]
    return median(took) if took else None


def _left(db: Session, jobs: list[JobModel]) -> float | None:
    """这一步还要多久，按实际做过的速度和在线电脑数算。"""
    waiting = [j for j in jobs if j.state in production.ACTIVE_JOB_STATES]
    if not waiting or any(j.state == "paused" for j in waiting):
        return None
    machines = len(production.online_workers(db, allowed_pools_for_task(waiting[0].kind)))
    each = [_usual(db, j) for j in waiting]
    if not machines or None in each:
        return None
    return sum(max(0.0, e - (_seconds(a) if j.state == "running" and (a := _at(j, "running")) else 0)) for j, e in zip(waiting, each)) / min(machines, len(waiting))


def _attention(run: WorkflowRunModel | None, items: list[dict[str, Any]], doubts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """要用户拿主意的事：等确认的、停在原地的、没电脑能做的、整条没完成的。"""
    asks: list[dict[str, Any]] = []
    going = run is not None and run.state not in production.RUN_ENDED
    step = next((s for s in run.steps if s["state"] not in {"SUCCEEDED", "QUEUED"}), None) if run else None
    if run and run.state == "FAILED":
        reason = next((entry["message"] for entry in reversed(run.logs or []) if entry["level"] == "error"), "").partition("FAILED")[2].strip()
        asks.append({"kind": "stopped", "step_id": step["step_id"] if step else "", "title": step["title"] if step else "", "reason": reason})
    elif going and step and step["state"] == "WAITING_APPROVAL":
        asks.append({"kind": "approve", "step_id": step["step_id"], "title": step["title"]})
    for i in items:
        if not i["has_picture"] and (i["state"] == "failed" or i["state"] == "cancelled" and going and i["in_run"]):
            asks.append({"kind": "item", **{k: i[k] for k in ("job_id", "job_kind", "shot_id", "sheet", "number", "reason")}})
    asks += [{"kind": "check", **d} for d in doubts]
    return asks + ([{"kind": "machine"}] if any(i["state"] == "WAITING_DEVICE" for i in items) else [])


def _doubts(db: Session, project_id: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """检查没过的镜头；正在重拍的先不打扰。"""
    busy = {i["shot_id"] for i in items if i["state"] in production.ACTIVE_JOB_STATES}
    return [d for d in quality.doubts(db, project_id) if d["shot_id"] not in busy]


def _items(db: Session, project_id: str, run: WorkflowRunModel | None) -> list[dict[str, Any]]:
    """每个镜头、每张图、每段声音最近的那一件活；这一轮之前就做完的不再列。"""
    shots = {s.id: s for s in db.scalars(select(ShotModel).where(ShotModel.project_id == project_id))}
    names = {w.id: w.gpu_name for w in db.scalars(select(WorkerModel))}
    sheets = (db.get(ProjectModel, project_id).script_data or {}).get("sheets", {})
    out: dict[Any, dict[str, Any]] = {}
    for j in db.scalars(select(JobModel).where(JobModel.project_id == project_id, or_(*(JobModel.kind.startswith(k) for k in ("video.", "image.", "audio.", "render.")))).order_by(JobModel.created_at)):
        params, key = j.params or {}, j.idempotency_key or ""
        shot = shots.get(params.get("shot_id"))
        in_run = run is not None and key.startswith(f"{run.id}:")
        if params.get("proposal") or ":replaced:" in key or params.get("shot_id") and shot is None or j.state in _DONE and not in_run and (run is None or j.created_at < run.created_at):
            continue
        out[params.get("shot_id") or params.get("sheet") or j.kind] = {
            "job_id": j.id, "job_kind": j.kind, "shot_id": params.get("shot_id"), "sheet": params.get("sheet"), "number": shot.order_index if shot else None,
            "in_run": in_run, "has_picture": bool(shot.selected_take_id if shot else sheets.get(params.get("sheet"), {}).get("asset_id")),
            "state": j.state, "progress": j.progress, "doing": next((e["log_delta"] for e in reversed(j.events or []) if e.get("log_delta")), ""),
            "machine": {"id": j.worker_id, "name": names.get(j.worker_id, "")} if j.worker_id and j.state in {"leased", "running", "succeeded"} else None,
            "started_at": _at(j, "running"), "ended_at": _at(j, "succeeded"), "outputs": j.outputs or [], "reason": j.wait_reason if j.state in _HELD | {"retry_wait", "WAITING_DEVICE"} else None,
        }
    return sorted(out.values(), key=lambda i: (i["number"] is None, i["number"] or 0))


def _latest(db: Session, project_id: str) -> WorkflowRunModel | None:
    return db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == project_id).order_by(desc(WorkflowRunModel.created_at)).limit(1))


def scene(db: Session, project_id: str) -> dict[str, Any]:
    run = _latest(db, project_id)
    items = _items(db, project_id, run)
    return {
        "writing": live.writing(project_id),
        "items": items,
        "attention": _attention(run, items, _doubts(db, project_id, items)),
        "delivery": quality.delivery(db, db.get(ProjectModel, project_id)),
        "seconds_left": _left(db, [db.get(JobModel, i["job_id"]) for i in items]),
        "history": [{k: entry.get(k) for k in ("ts", "step_id", "state")} for entry in (run.logs or [])[-60:]] if run else [],
    }


def glance(db: Session, run: WorkflowRunModel) -> dict[str, Any]:
    """一眼能看懂的样子：最近做出来的画面、做到几分之几、要不要用户管。"""
    items = _items(db, run.project_id, run)
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == run.project_id).order_by(ShotModel.order_index)).all()
    pictures = [i["outputs"][0] for i in items if i["outputs"] and i["job_kind"].startswith(("video.", "image."))]
    ready = sum(bool(s.selected_take_id) for s in shots)
    share = sum(1 if s["state"] == "SUCCEEDED" else ready / len(shots) if s["step_id"] == "video_gen" and shots else 0 for s in run.steps) / max(1, len(run.steps))
    writing = live.writing(run.project_id)
    return {
        "cover": pictures[-1] if pictures else None,
        "percent": round(share * 100),
        "shots_ready": ready,
        "shots": len(shots),
        "saying": writing["lines"][-1] if writing and writing["lines"] else "",
        "attention": _attention(run, items, _doubts(db, run.project_id, items)),
    }


def overview(db: Session) -> list[dict[str, Any]]:
    out = []
    recent = datetime.now(timezone.utc) - timedelta(days=3)
    seen: set[str] = set()
    for run in db.scalars(select(WorkflowRunModel).where(WorkflowRunModel.updated_at > recent).order_by(desc(WorkflowRunModel.created_at))):
        project = db.get(ProjectModel, run.project_id)
        if run.project_id in seen or project is None or run.state == "CANCELED":
            continue
        seen.add(run.project_id)
        step = next((s for s in run.steps if s["state"] not in {"SUCCEEDED", "QUEUED"}), None)
        out.append({"project_id": project.id, "title": project.title, "mode": (run.inputs or {}).get("mode", "auto"), "state": run.state, "step": step["title"] if step else "", "outputs": run.outputs or [], "in_batch": "production_run_id" in (run.inputs or {}), **glance(db, run), "updated_at": run.updated_at.isoformat()})
    return out
