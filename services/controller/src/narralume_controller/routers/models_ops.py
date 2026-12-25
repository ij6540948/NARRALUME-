"""REST endpoints for character LoRA training, asset lineage, and model cache quota/eviction."""
from __future__ import annotations

import json
from typing import Annotated, Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from .. import lineage, loras, production, toolbox
from ..db import get_db
from ..helpers import emit_event, load_config, save_preference
from ..models import EventLogModel, JobModel, WorkerModel
from .core_v1 import _serialize_job, reported

router = APIRouter(prefix="/api/v1", tags=["models-ops"])
DbSession = Annotated[Session, Depends(get_db)]


class ConsentSpec(BaseModel):
    owner_confirmed: bool = False
    rights_basis: str = ""
    note: str = Field(default="", max_length=500)


class LoraTrainReq(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    family: str = Field(min_length=1, max_length=60)
    trigger_word: str = Field(min_length=2, max_length=48)
    asset_ids: list[str] = Field(min_length=1, max_length=100)
    consent: ConsentSpec
    character_id: str = ""
    cast_id: str = ""
    project_id: str = ""
    steps: int | None = None
    learning_rate: float | None = Field(default=None, gt=0, le=0.1)
    rank: int | None = None
    strength: float = Field(default=0.85, ge=0.0, le=2.0)
    existing_lora_item_id: str = ""
    resume_from_job_id: str = ""


@router.get("/loras/training/options")
def lora_training_options(db: DbSession):
    return loras.training_options(db)


@router.post("/loras/train")
async def start_lora_training(req: LoraTrainReq, db: DbSession):
    assets = loras.validate_training_samples(db, req.asset_ids, req.consent.model_dump())
    resume_checkpoints: list[dict[str, Any]] = []
    if req.resume_from_job_id:
        prev = db.get(JobModel, req.resume_from_job_id)
        if prev is None or prev.kind != "lora.train":
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "找不到要续训的历史任务"})
        resume_checkpoints = reported(prev).get("checkpoints") or []
    yaml_text, manifest, manifest_asset = loras.build_train_config(
        db,
        name=req.name,
        family=req.family,
        trigger_word=req.trigger_word,
        assets=assets,
        consent=req.consent.model_dump(),
        character_id=req.character_id,
        cast_id=req.cast_id,
        project_id=req.project_id,
        steps=req.steps,
        learning_rate=req.learning_rate,
        rank=req.rank,
        resume_from_job_id=req.resume_from_job_id,
    )
    params: dict[str, Any] = {
        "train_yaml": yaml_text,
        "manifest_json": json.dumps(manifest, ensure_ascii=False, indent=2),
        "manifest": manifest,
        "manifest_asset_id": manifest_asset.id,
        "strength": req.strength,
        "existing_lora_item_id": req.existing_lora_item_id,
        "resume_from_job_id": req.resume_from_job_id,
        "resume_checkpoints": resume_checkpoints,
        "min_vram_gb": loras.training_config()["engine"]["min_vram_gb"],
    }
    scope_id = req.project_id or req.cast_id or "lora-training"
    job = production.add_job(
        db,
        scope_id,
        "lora.train",
        params,
        asset_ids=[a.id for a in assets],
        model_ids=["default"],
        budget={"gpu_seconds": 6 * 3600, "retries": 1},
        as_is=True,
    )
    lineage.record_edges(db, [a.id for a in assets], [manifest_asset.id], relation="lora_manifest_from", project_id=req.project_id or None)
    db.commit()
    await production.launch_job(db, job)
    return {"job": _serialize_job(job), "manifest_asset_id": manifest_asset.id, "manifest": manifest}


@router.get("/loras/train/{job_id}")
def get_lora_training(job_id: str, db: DbSession):
    job = db.get(JobModel, job_id)
    if job is None or job.kind != "lora.train":
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "训练任务不存在"})
    metrics = reported(job)
    lora_item = next(
        (i for i in toolbox.of_kind(db, "lora") if any((v.get("body") or {}).get("train_job_id") == job.id for v in i.versions)),
        None,
    )
    checkpoints = metrics.get("checkpoints") or []
    return {
        "job": _serialize_job(job),
        "manifest": (job.params or {}).get("manifest"),
        "manifest_asset_id": (job.params or {}).get("manifest_asset_id"),
        "checkpoints": checkpoints,
        "base_model_hash": metrics.get("base_model_hash", ""),
        "lora_item_id": lora_item.id if lora_item else None,
        "resumable": job.state in {"failed", "cancelled"} and bool(checkpoints),
        "cleaned": bool((job.params or {}).get("cleaned")),
    }


@router.post("/loras/train/{job_id}/cleanup")
async def cleanup_lora_training(job_id: str, db: DbSession):
    job = db.get(JobModel, job_id)
    if job is None or job.kind != "lora.train":
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "训练任务不存在"})
    if job.state in production.ACTIVE_JOB_STATES:
        await production.cancel_job(db, job, "用户清理训练任务")
    job.params = {**(job.params or {}), "cleaned": True}
    emit_event(db, "lora.train.cleaned", {"job_id": job.id, "project_id": job.project_id}, project_id=job.project_id)
    db.commit()
    return {"job_id": job.id, "state": job.state, "cleaned": True}


@router.get("/assets/{asset_id}/dependencies")
def asset_dependencies(asset_id: str, db: DbSession):
    return lineage.get_dependencies(db, asset_id)


@router.get("/projects/{project_id}/affected-assets")
def project_affected_assets(project_id: str, db: DbSession):
    return lineage.get_affected_assets(db, project_id)


@router.post("/assets/{asset_id}/acknowledge-stale")
def acknowledge_asset_stale(asset_id: str, db: DbSession):
    cleared = lineage.acknowledge_stale(db, [asset_id])
    db.commit()
    return {"asset_id": asset_id, "acknowledged": asset_id in cleared, "cleared": cleared}


@router.get("/models/cache")
def model_cache_overview(db: DbSession):
    cfg = load_config("platform.json").get("model_cache") or {"disk_quota_gb": 0, "warn_ratio": 0.85, "evict_policy": "lru"}
    per_worker_quotas = cfg.get("worker_quotas") or {}
    workers_out: list[dict[str, Any]] = []
    hits_by_worker: dict[str, dict[str, int]] = {}
    for job in db.scalars(select(JobModel).where(JobModel.state == "succeeded").order_by(desc(JobModel.updated_at)).limit(500)):
        cache = reported(job).get("cache")
        if isinstance(cache, dict) and job.worker_id:
            stat = hits_by_worker.setdefault(job.worker_id, {"vram_hits": 0, "vram_misses": 0, "disk_hits": 0, "disk_misses": 0})
            if "vram_cache_hit" in cache:
                stat["vram_hits" if cache["vram_cache_hit"] else "vram_misses"] += 1
            if "disk_cache_hit" in cache:
                stat["disk_hits" if cache["disk_cache_hit"] else "disk_misses"] += 1
    for w in db.scalars(select(WorkerModel).order_by(WorkerModel.id)):
        cache_metrics = (w.metrics or {}).get("cache") or {}
        used_bytes = int(cache_metrics.get("total_bytes") or 0)
        quota_gb = float(per_worker_quotas.get(w.id, cfg.get("disk_quota_gb", 0)))
        quota_bytes = int(quota_gb * (1024**3)) if quota_gb > 0 else 0
        workers_out.append({
            "worker_id": w.id,
            "pool": w.pool,
            "online": production.is_online(w),
            "used_bytes": used_bytes,
            "quota_gb": quota_gb,
            "remaining_bytes": max(0, quota_bytes - used_bytes) if quota_bytes else None,
            "over_quota": bool(quota_bytes and used_bytes > quota_bytes),
            "warn": bool(quota_bytes and used_bytes >= quota_bytes * float(cfg.get("warn_ratio", 0.85))),
            "sources": cache_metrics.get("sources") or {},
            "stats": hits_by_worker.get(w.id, {"vram_hits": 0, "vram_misses": 0, "disk_hits": 0, "disk_misses": 0}),
        })
    evictions = [
        {"id": e.id, "at": e.created_at.isoformat(), "payload": e.payload}
        for e in db.scalars(select(EventLogModel).where(EventLogModel.event_type == "model.cache.evicted").order_by(desc(EventLogModel.id)).limit(50))
    ]
    return {"policy": cfg, "workers": workers_out, "evictions": evictions}


class CacheQuotaReq(BaseModel):
    disk_quota_gb: float = Field(ge=0.0, le=100_000.0)
    warn_ratio: float = Field(default=0.85, gt=0.0, le=1.0)
    worker_id: str = ""


@router.put("/models/cache/quota")
def update_cache_quota(req: CacheQuotaReq, db: DbSession):
    current = load_config("platform.json").get("model_cache") or {"disk_quota_gb": 0, "warn_ratio": 0.85, "evict_policy": "lru"}
    if req.worker_id:
        if db.get(WorkerModel, req.worker_id) is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点不存在"})
        updated = {"worker_quotas": {**(current.get("worker_quotas") or {}), req.worker_id: req.disk_quota_gb}, "warn_ratio": req.warn_ratio}
    else:
        updated = {"disk_quota_gb": req.disk_quota_gb, "warn_ratio": req.warn_ratio}
    save_preference("platform.json", {"model_cache": updated})
    emit_event(db, "model.cache.quota_updated", {"worker_id": req.worker_id or None, "disk_quota_gb": req.disk_quota_gb, "warn_ratio": req.warn_ratio})
    db.commit()
    return {"model_cache": load_config("platform.json").get("model_cache")}


class CacheEvictReq(BaseModel):
    worker_id: str
    quota_gb: float | None = Field(default=None, ge=0.0, le=100_000.0)
    dry_run: bool = False


@router.post("/models/cache/evict")
async def trigger_cache_eviction(req: CacheEvictReq, db: DbSession):
    w = db.get(WorkerModel, req.worker_id)
    if w is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点不存在"})
    cfg = load_config("platform.json").get("model_cache") or {}
    quota_gb = req.quota_gb if req.quota_gb is not None else float((cfg.get("worker_quotas") or {}).get(w.id, cfg.get("disk_quota_gb", 0)))
    protected: set[str] = set()
    for job in db.scalars(select(JobModel).where(JobModel.state.in_(production.ACTIVE_JOB_STATES))):
        for m in job.model_ids or []:
            protected.add(m.partition("@")[0])
        for lora in (job.params or {}).get("loras") or []:
            if isinstance(lora, dict) and lora.get("filename"):
                protected.add(str(lora["filename"]))
    job = production.add_job(
        db,
        "system",
        "model.cache_evict",
        {"worker_id": w.id, "quota_gb": quota_gb, "protected_models": sorted(protected), "dry_run": req.dry_run},
        model_ids=["default"],
        budget={"gpu_seconds": 3600, "retries": 1},
        as_is=True,
    )
    emit_event(db, "model.cache.evicted", {"job_id": job.id, "worker_id": w.id, "quota_gb": quota_gb, "dry_run": req.dry_run, "protected_count": len(protected)})
    db.commit()
    await production.launch_job(db, job)
    return _serialize_job(job)
