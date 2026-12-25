"""Flow orchestration helpers: quality gate (A20-08), bounded batching (A20-11), lineage invalidation (A20-25) & cron schedules (A20-26)."""
from __future__ import annotations

import threading
import uuid
from datetime import UTC, datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import networkx as nx
from croniter import croniter
from fastapi import HTTPException
from sqlalchemy import desc, or_, select
from sqlalchemy.orm import Session

from . import lineage, quality
from .helpers import emit_event, strip_secrets
from .models import (
    AssetDependencyModel,
    AssetModel,
    FlowBatchModel,
    FlowScheduleModel,
    ProjectModel,
    ShotModel,
    TakeModel,
)

TEMPORAL_OVERLAP_MAP = {"skip": "SKIP", "queue": "BUFFER_ALL", "cancel_previous": "CANCEL_OTHER"}
_BATCH_UPDATE_LOCK = threading.Lock()


def evaluate_project_quality_gate(db: Session, project_id: str) -> dict[str, Any]:
    project = db.get(ProjectModel, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    shot_rows, failed_ids, unchecked_ids = [], [], []
    for shot in shots:
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else db.scalar(select(TakeModel).where(TakeModel.shot_id == shot.id).order_by(desc(TakeModel.created_at)).limit(1))
        scores = list(take.scores or []) if take else []
        ai_verdict = quality.verdict(take)
        vmaf = next((s for s in scores if s.get("id") == "vmaf"), None) or ((take.params or {}).get("vmaf") if take else None)
        shot_ok: bool | None = True if (take and take.approved) else (quality.passed(take) if take else None)
        if isinstance(vmaf, dict) and vmaf.get("ok") is False and not (take and take.approved):
            shot_ok = False
        reasons = [f"{s.get('name') or s.get('id')}：{s.get('detail')}" if s.get("detail") else str(s.get("name") or s.get("id")) for s in scores if s.get("ok") is False and not s.get("soft")]
        if shot_ok is False:
            failed_ids.append(shot.id)
        elif shot_ok is None:
            unchecked_ids.append(shot.id)
        shot_rows.append({"shot_id": shot.id, "order": shot.order_index, "title": shot.title, "take_id": take.id if take else None, "approved": bool(take.approved) if take else False, "passed": shot_ok, "technical_checks": [s for s in scores if s.get("id") not in {"director", "vmaf"}], "vmaf": vmaf, "ai_verdict": ai_verdict, "reasons": reasons})
    film_delivery = quality.delivery(db, project)
    film_failed = bool(film_delivery and film_delivery.get("state") == "wrong")
    ok = (not failed_ids) and (not film_failed) and (len(shots) == 0 or len(unchecked_ids) == 0)
    return {"project_id": project.id, "passed": ok, "failed_shot_ids": failed_ids, "unchecked_shot_ids": unchecked_ids, "recommended_action": "proceed" if ok else "retry", "film_delivery": film_delivery, "shots": shot_rows}


def rebalance_batch(batch: FlowBatchModel) -> None:
    items = [dict(it) for it in (batch.items or [])]
    running = sum(1 for it in items if it.get("state") == "running")
    now_iso = datetime.now(UTC).isoformat()
    for it in items:
        if running >= batch.max_concurrency:
            break
        if it.get("state") == "queued":
            it["state"], it["attempts"], it["updated_at"] = "running", int(it.get("attempts") or 0) + 1, now_iso
            running += 1
    states = {str(it.get("state") or "queued") for it in items}
    batch.state = "succeeded" if (not items or states == {"succeeded"}) else ("running" if ("running" in states or "queued" in states) else ("partial" if ("failed" in states and "succeeded" in states) else ("failed" if states == {"failed"} else "queued")))
    batch.items = items


def serialize_batch(batch: FlowBatchModel) -> dict[str, Any]:
    items = list(batch.items or [])
    counts = {st: sum(1 for it in items if it.get("state") == st) for st in ("queued", "running", "succeeded", "failed")}
    done, total = counts["succeeded"] + counts["failed"], len(items)
    return {"batch_id": batch.id, "project_id": batch.project_id, "workflow_id": batch.workflow_id, "max_concurrency": batch.max_concurrency, "active_count": counts["running"], "state": batch.state, "progress": {**counts, "total": total, "completed": done, "percent": round((done / total) * 100.0, 2) if total else 100.0}, "items": items, "created_at": batch.created_at.isoformat() if batch.created_at else None, "updated_at": batch.updated_at.isoformat() if batch.updated_at else None}


def update_batch_item(db: Session, batch_id: str, item_id: str, *, state: str, error: str | None = None, output: dict[str, Any] | None = None, retry_only: bool = False) -> dict[str, Any]:
    with _BATCH_UPDATE_LOCK:
        db.expire_all()
        batch = db.scalar(select(FlowBatchModel).where(FlowBatchModel.id == batch_id).with_for_update())
        if batch is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "批处理记录不存在"})
        items = [dict(it) for it in (batch.items or [])]
        target = next((it for it in items if it.get("item_id") == item_id), None)
        if target is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"批处理子项不存在：{item_id}"})
        if retry_only and target.get("state") != "failed":
            raise HTTPException(status_code=409, detail={"code": "not_failed", "message": "仅失败状态的子项可重试"})
        target["state"], target["error"], target["updated_at"] = state, error, datetime.now(UTC).isoformat()
        if output is not None:
            target["output"] = output
        batch.items = items
        rebalance_batch(batch)
        if retry_only:
            emit_event(db, "flow.batch.item_retried", {"batch_id": batch.id, "item_id": item_id}, project_id=batch.project_id)
        db.commit()
        return serialize_batch(batch)


def compute_invalidation(db: Session, project_id: str, changed_node_ids: list[str], *, reason: str = "upstream_node_changed", apply_stale_markers: bool = True) -> dict[str, Any]:
    project = db.get(ProjectModel, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    graph = lineage._dependency_graph(db)
    roots: list[str] = []
    for nid in dict.fromkeys(changed_node_ids):
        roots.append(nid)
        if (shot := db.get(ShotModel, nid)) is not None and shot.project_id == project_id and shot.selected_take_id:
            if (take := db.get(TakeModel, shot.selected_take_id)) is not None:
                roots.extend(take.output_asset_ids or [])
    downstream: set[str] = set()
    for root in roots:
        if root in graph:
            downstream.update(nx.descendants(graph, root))
    invalidated_nodes = sorted(set(roots) | downstream)
    marked_stale: set[str] = set()
    if apply_stale_markers:
        for root in roots:
            marked_stale.update(lineage.mark_downstream_stale(db, root, None, reason=reason, project_id=project_id))
    related_ids = set((project.settings or {}).get("linked_assets") or [])
    for edge in db.scalars(select(AssetDependencyModel).where(AssetDependencyModel.project_id == project_id)):
        related_ids.update((edge.upstream_asset_id, edge.downstream_asset_id))
    cond = or_(AssetModel.project_id == project_id, AssetModel.id.in_(related_ids)) if related_ids else (AssetModel.project_id == project_id)
    inv_set = set(invalidated_nodes) | marked_stale
    affected, reusable = [], []
    for a in db.scalars(select(AssetModel).where(cond).order_by(AssetModel.created_at)):
        entry = {"asset_id": a.id, "original_name": a.original_name, "mime": a.mime, "sha256": a.sha256}
        (affected if a.id in inv_set else reusable).append({**entry, **({"stale": True} if a.id in inv_set else {"hash_unchanged": True, "reusable": True})})
    emit_event(db, "flow.invalidated", {"project_id": project_id, "changed_node_ids": changed_node_ids, "invalidated_count": len(invalidated_nodes), "reusable_count": len(reusable)}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "engine": "networkx", "changed_node_ids": changed_node_ids, "invalidated_node_ids": invalidated_nodes, "affected_asset_ids": [x["asset_id"] for x in affected], "affected_assets": affected, "reusable_asset_ids": [x["asset_id"] for x in reusable], "reusable_assets": reusable}


def serialize_schedule(row: FlowScheduleModel) -> dict[str, Any]:
    return {"id": row.id, "schedule_id": row.id, "project_id": row.project_id, "workflow_id": row.workflow_id, "name": row.name, "cron": row.cron, "timezone": row.timezone, "overlap_policy": row.overlap_policy, "temporal_overlap_policy": TEMPORAL_OVERLAP_MAP.get(row.overlap_policy, "SKIP"), "enabled": row.enabled, "inputs": row.inputs or {}, "next_run_at": row.next_run_at.isoformat() if row.next_run_at else None, "last_run_at": row.last_run_at.isoformat() if row.last_run_at else None, "created_at": row.created_at.isoformat() if row.created_at else None}


def create_schedule(db: Session, *, project_id: str, workflow_id: str, name: str, cron: str, timezone: str, overlap_policy: Literal["skip", "queue", "cancel_previous"], enabled: bool, inputs: dict[str, Any], commit: bool = True) -> dict[str, Any]:
    expr = " ".join(cron.strip().split())
    if len(expr.split(" ")) != 5 or not croniter.is_valid(expr):
        raise HTTPException(status_code=422, detail={"code": "invalid_cron", "message": f"Cron 表达式必须为标准 5 段格式：{cron}"})
    try:
        tz = ZoneInfo(timezone)
    except ZoneInfoNotFoundError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_timezone", "message": f"不支持的时区：{timezone}"}) from exc
    if project_id not in {"library", "desk"} and db.get(ProjectModel, project_id) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    next_dt = croniter(expr, datetime.now(tz)).get_next(datetime).astimezone(UTC)
    row = FlowScheduleModel(id=f"sched-{uuid.uuid4().hex[:12]}", project_id=project_id, workflow_id=workflow_id, name=name.strip() or f"{workflow_id} ({expr})", cron=expr, timezone=timezone, overlap_policy=overlap_policy, enabled=enabled, inputs=strip_secrets(inputs), next_run_at=next_dt)
    db.add(row)
    db.flush()
    emit_event(db, "flow.schedule.created", {"schedule_id": row.id, "cron": expr, "timezone": timezone, "overlap_policy": overlap_policy}, project_id=project_id)
    if commit:
        db.commit()
    return serialize_schedule(row)
