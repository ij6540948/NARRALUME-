"""Wave 3 ops router: agent log redaction, timings, benchmarks, quant validation, offline bundle, egress consent, provider probe & release audit."""
from __future__ import annotations

import importlib.util
import math
import shutil
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from adapters.route_admission import REPO_ROOT, load_model_manifest
from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import desc, or_, select
from sqlalchemy.orm import Session

from .. import quant_policy
from ..config import settings
from ..db import get_db
from ..helpers import emit_event, load_config
from ..models import EventLogModel, JobModel, ProjectModel, ProviderConnectionModel, WorkerModel

router = APIRouter(tags=["wave3-ops"])
DbSession = Annotated[Session, Depends(get_db)]

_AGENT_PREFIXES = ("agent.", "director.", "cognition.", "provider.", "egress.")
_TIMING_KEYS = ("queue_ms", "model_load_ms", "inference_ms", "encode_ms")
_STANDARD_CAPS = ("text", "image", "video", "audio", "web_search", "structured_output", "tools")


def _stage_stats(values: list[float]) -> dict[str, Any]:
    if not values:
        return {"count": 0, "avg_ms": 0.0, "p50_ms": 0.0, "p95_ms": 0.0, "max_ms": 0.0}
    ordered = sorted(values)
    p = lambda q: round(float(ordered[max(0, min(len(ordered) - 1, math.ceil(q * len(ordered)) - 1))]), 2)  # noqa: E731
    return {"count": len(ordered), "avg_ms": round(sum(ordered) / len(ordered), 2), "p50_ms": p(0.5), "p95_ms": p(0.95), "max_ms": round(ordered[-1], 2)}


def _job_timings(job: JobModel) -> dict[str, float]:
    out: dict[str, float] = {}
    for ev in reversed(job.events or []):
        m = ev.get("metrics") if isinstance(ev, dict) else None
        if not isinstance(m, dict):
            continue
        src = m.get("timings") if isinstance(m.get("timings"), dict) else m
        for k in _TIMING_KEYS:
            if k not in out and isinstance(src.get(k), (int, float)) and src[k] >= 0:
                out[k] = float(src[k])
    if "queue_ms" not in out and job.created_at:
        for ev in job.events or []:
            if isinstance(ev, dict) and ev.get("state") in {"leased", "running"} and ev.get("ts"):
                try:
                    ts = datetime.fromisoformat(str(ev["ts"]).replace("Z", "+00:00"))
                    c = job.created_at if job.created_at.tzinfo else job.created_at.replace(tzinfo=UTC)
                    out["queue_ms"] = max(0.0, round((ts - c).total_seconds() * 1000.0, 2))
                except ValueError:
                    pass
                break
    return out


def _agent_events(db: Session, project_id: str | None, limit: int) -> list[EventLogModel]:
    stmt = select(EventLogModel).where(or_(*(EventLogModel.event_type.startswith(p) for p in _AGENT_PREFIXES)))
    if project_id:
        stmt = stmt.where(EventLogModel.project_id == project_id)
    return list(db.scalars(stmt.order_by(desc(EventLogModel.id)).limit(limit)))


@router.get("/api/v1/agent/logs")
def get_agent_logs(project_id: str | None = None, limit: int = Query(default=100, ge=1, le=500), db: DbSession = ...):
    """Query redacted agent/director/cognition audit logs (A14-24 / A24-10)."""
    items = [{"id": e.id, "event_type": e.event_type, "project_id": e.project_id, "payload": quant_policy.redact_sensitive(e.payload or {}), "created_at": e.created_at.isoformat() if e.created_at else None} for e in _agent_events(db, project_id, limit)]
    return {"items": items, "count": len(items), "redacted": True}


class AgentLogAuditReq(BaseModel):
    project_id: str | None = None
    limit: int = Field(default=200, ge=1, le=1000)
    sample_payloads: list[dict[str, Any]] = Field(default_factory=list, max_length=100)


@router.post("/api/v1/agent/logs/audit")
def audit_agent_logs(req: AgentLogAuditReq = Body(default_factory=AgentLogAuditReq), db: DbSession = ...):
    """Self-audit redaction rule coverage across agent events and optional samples (A14-24 / A24-10)."""
    return quant_policy.audit_redaction_leak([e.payload or {} for e in _agent_events(db, req.project_id, req.limit)] + list(req.sample_payloads))


@router.get("/api/v1/platform/metrics/timings")
def get_platform_timings(project_id: str | None = None, limit: int = Query(default=500, ge=1, le=2000), db: DbSession = ...):
    """Aggregate per-stage job timings with P50/P95 & capability breakdown (A18-15)."""
    stmt = select(JobModel).where(JobModel.project_id == project_id) if project_id else select(JobModel)
    jobs = list(db.scalars(stmt.order_by(desc(JobModel.updated_at)).limit(limit)))
    all_keys = (*_TIMING_KEYS, "total_ms")
    overall: dict[str, list[float]] = {k: [] for k in all_keys}
    by_cap: dict[str, dict[str, list[float]]] = defaultdict(lambda: {k: [] for k in all_keys})
    measured = 0
    for job in jobs:
        t = _job_timings(job)
        if not t:
            continue
        measured += 1
        for k, val in (*t.items(), ("total_ms", sum(t.values()))):
            overall[k].append(val)
            by_cap[job.kind][k].append(val)
    return {"sample_jobs": len(jobs), "jobs_with_timings": measured, "overall": {k: _stage_stats(v) for k, v in overall.items()}, "by_capability": {cap: {k: _stage_stats(v) for k, v in b.items()} for cap, b in sorted(by_cap.items())}}


class BenchmarkRecordReq(BaseModel):
    media_kind: Literal["image", "video"] = "video"
    preset_tier: Literal["max_quality", "balanced"] = "balanced"
    model_ref: str = Field(min_length=1, max_length=120)
    dataset_version: str = Field(min_length=1, max_length=80)
    seed: int = Field(ge=0)
    gpu_name: str = Field(min_length=1, max_length=120)
    quant_format: str = Field(min_length=1, max_length=32)
    peak_vram_mb: float = Field(gt=0)
    ram_mb: float | None = Field(default=None, ge=0.0)
    total_s: float = Field(gt=0)
    output_duration_s: float | None = Field(default=None, gt=0.0)
    steps: int | None = Field(default=None, ge=1, le=500)
    quality_score: float = Field(ge=0.0, le=100.0)
    failed_attempts: int = Field(ge=0)
    reviewer_kind: Literal["vlm", "human"]
    reviewer_id: str = Field(default="", max_length=80)
    candidate_category: Literal["reference", "gguf", "fp8", "int4_int8", "distillation", "accel_lora"] = "reference"
    reference_model_ref: str = Field(default="", max_length=120)
    blind_pair_id: str = Field(default="", max_length=80)
    dimensions: dict[str, float] = Field(default_factory=dict)
    project_id: str | None = None
    locked_rerun: bool = False
    notes: str = Field(default="", max_length=500)


def _benchmark_pack_summary() -> dict[str, Any]:
    manifest_p = REPO_ROOT / "tests" / "fixtures" / "benchmark_pack" / "manifest.json"
    if not manifest_p.is_file():
        return {"present": False, "dataset_version": "", "asset_count": 0, "coverage": []}
    try:
        data = quant_policy.json.loads(manifest_p.read_text(encoding="utf-8"))
        assets = list(data.get("assets") or [])
        return {
            "present": True,
            "dataset_version": str(data.get("dataset_version") or ""),
            "license": str(data.get("license") or ""),
            "asset_count": len(assets),
            "coverage": list(data.get("coverage") or []),
            "all_files_exist": all((manifest_p.parent / str(a.get("relpath") or a.get("filename") or "")).is_file() for a in assets),
        }
    except (OSError, ValueError):
        return {"present": False, "dataset_version": "", "asset_count": 0, "coverage": []}


@router.post("/api/v1/platform/benchmarks")
def record_benchmark(req: BenchmarkRecordReq, db: DbSession):
    """Record benchmark / blind-review entry strictly distinguishing VLM vs human (A18-16 / A24-02 / A24-03 / A27-07..15)."""
    data = req.model_dump()
    if req.output_duration_s:
        data["sec_per_output_s"] = round(req.total_s / req.output_duration_s, 4)
    payload = quant_policy.redact_sensitive({**data, "quant_format": req.quant_format.upper()})
    ev = emit_event(db, "benchmark.recorded", payload, project_id=req.project_id)
    db.commit()
    return {"id": ev.id, "recorded_at": ev.created_at.isoformat() if ev.created_at else None, **payload}


@router.get("/api/v1/platform/benchmarks")
def list_benchmarks(media_kind: Literal["image", "video"] | None = None, dataset_version: str | None = None, reviewer_kind: Literal["vlm", "human"] | None = None, quant_format: str | None = None, limit: int = Query(default=100, ge=1, le=500), db: DbSession = ...):
    """Query benchmark & blind-review ledger separated by VLM vs human and ranked solely by measured metrics."""
    rows = db.scalars(select(EventLogModel).where(EventLogModel.event_type == "benchmark.recorded").order_by(desc(EventLogModel.id)).limit(limit)).all()
    items = [
        {"id": e.id, "recorded_at": e.created_at.isoformat() if e.created_at else None, **p}
        for e in rows for p in [dict(e.payload or {})]
        if (not media_kind or p.get("media_kind") == media_kind) and (not dataset_version or p.get("dataset_version") == dataset_version)
        and (not reviewer_kind or p.get("reviewer_kind") == reviewer_kind) and (not quant_format or str(p.get("quant_format", "")).upper() == quant_format.upper())
    ]
    rk = lambda r: (-float(r.get("quality_score") or 0), float(r.get("total_s") or 1e9), float(r.get("peak_vram_mb") or 1e9), int(r.get("failed_attempts") or 0))  # noqa: E731
    q_policy = quant_policy.load_quant_policy()
    pairs_map: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for it in items:
        if pid := str(it.get("blind_pair_id") or "").strip():
            pairs_map[pid].append(it)
    blind_pairs = [
        {
            "blind_pair_id": pid,
            "seed": group[0].get("seed"),
            "dataset_version": group[0].get("dataset_version"),
            "same_seed": len({g.get("seed") for g in group}) == 1,
            "entries": sorted(group, key=rk),
        }
        for pid, group in sorted(pairs_map.items())
    ]
    return {
        "items": items,
        "count": len(items),
        "by_reviewer_kind": {k: sorted([i for i in items if i.get("reviewer_kind") == k], key=rk) for k in ("vlm", "human")},
        "blind_pairs": blind_pairs,
        "benchmark_pack": _benchmark_pack_summary(),
        "quant_candidates": list(q_policy.get("quant_candidates") or []),
        "presets_policy": q_policy.get("quality_throughput_presets") or {},
        "winner_selection_rule": "measured_metrics_only_never_model_name",
    }


class QuantValidateReq(BaseModel):
    quant_format: str = Field(min_length=1, max_length=32)
    backend: str = Field(min_length=1, max_length=40)
    loader: str = Field(min_length=1, max_length=80)
    gpu_arch: str | None = None
    vram_gb: float | None = Field(default=None, ge=0.0)


@router.post("/api/v1/models/validate-quant")
def post_validate_quant(req: QuantValidateReq):
    """Validate quant/backend/loader/GPU compatibility; return 422 on conflict without silent downgrade (A27-06 / A27-09)."""
    res = quant_policy.validate_quant_loader(req.quant_format, req.backend, req.loader, req.gpu_arch, req.vram_gb)
    if not res["valid"]:
        raise HTTPException(status_code=422, detail=res)
    return res


class OfflineBundlePlanReq(BaseModel):
    worker_ids: list[str] = Field(default_factory=list, max_length=64)
    manifest_override: dict[str, Any] | None = None


@router.post("/api/v1/models/offline-bundle/plan")
def post_offline_bundle_plan(req: OfflineBundlePlanReq = Body(default_factory=OfflineBundlePlanReq), db: DbSession = ...):
    """Generate offline model distribution manifest with SHA-256 digests and deployment steps (A23-08)."""
    manifest = req.manifest_override if req.manifest_override is not None else load_model_manifest()
    workers = db.scalars(select(WorkerModel).order_by(WorkerModel.id)).all()
    if req.worker_ids:
        workers = [w for w in workers if w.id in set(req.worker_ids)]
    caches = [{"worker_id": w.id, "files": ((w.metrics or {}).get("cache") or {}).get("files") or ((w.capability_manifest or {}).get("files") or {})} for w in workers]
    return quant_policy.plan_offline_model_bundle(manifest, caches)


def _default_egress() -> dict[str, Any]:
    return {"allow_external": False, "mode": "local_only", "approved_providers": [], "approved_asset_ids": [], "prefer_text_and_keyframes": True, "token_storage": "system_keyring", "updated_at": None}


class EgressConsentReq(BaseModel):
    allow_external: bool = False
    mode: Literal["local_only", "text_and_keyframes", "full_media"] = "local_only"
    approved_providers: list[str] = Field(default_factory=list, max_length=32)
    approved_asset_ids: list[str] = Field(default_factory=list, max_length=500)
    reason: str = Field(default="", max_length=300)


@router.get("/api/v1/projects/{project_id}/egress-consent")
def get_egress_consent(project_id: str, db: DbSession):
    """Read project-level external data egress consent; defaults strictly to local_only (X02-08 / A23-05)."""
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return {"project_id": proj.id, **{**_default_egress(), **((proj.settings or {}).get("egress_consent") or {})}}


@router.put("/api/v1/projects/{project_id}/egress-consent")
def put_egress_consent(project_id: str, req: EgressConsentReq, db: DbSession):
    """Update project-level external data egress consent with audit trail; denial stays strictly local (X02-08 / A23-05)."""
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if not req.allow_external:
        if req.mode != "local_only":
            raise HTTPException(status_code=422, detail={"code": "egress_denied_mode_conflict", "message": "拒绝外部出境时 mode 必须为 local_only"})
        saved = {**_default_egress(), "updated_at": datetime.now(UTC).isoformat(), "reason": req.reason}
    else:
        if req.mode == "local_only" or not req.approved_providers:
            raise HTTPException(status_code=422, detail={"code": "egress_provider_required", "message": "允许外部出境必须指定非 local_only 模式及明确授权的服务商"})
        if req.mode == "full_media" and not req.approved_asset_ids:
            raise HTTPException(status_code=422, detail={"code": "egress_assets_required", "message": "full_media 模式必须显式勾选授权的素材 ID"})
        saved = {"allow_external": True, "mode": req.mode, "approved_providers": sorted(set(req.approved_providers)), "approved_asset_ids": list(dict.fromkeys(req.approved_asset_ids)), "prefer_text_and_keyframes": req.mode != "full_media", "token_storage": "system_keyring", "updated_at": datetime.now(UTC).isoformat(), "reason": req.reason}
    proj.settings = {**(proj.settings or {}), "egress_consent": saved}
    emit_event(db, "egress.consent.updated", quant_policy.redact_sensitive({"project_id": proj.id, **saved}), project_id=proj.id)
    db.commit()
    return {"project_id": proj.id, **saved}


class ProviderProbeReq(BaseModel):
    ttl_minutes: int = Field(default=60, ge=5, le=1440)
    check_capabilities: list[str] = Field(default_factory=list, max_length=16)


@router.post("/api/v3/providers/{provider_id}/probe")
def probe_provider_capabilities(provider_id: str, req: ProviderProbeReq = Body(default_factory=ProviderProbeReq), db: DbSession = ...):
    """Honest provider capability probe with expiry; never impersonates cloud models with weak local models (X02-02 / X02-09)."""
    now, expires = datetime.now(UTC), datetime.now(UTC) + timedelta(minutes=req.ttl_minutes)
    spec = (load_config("director.json").get("clients") or {}).get(provider_id)
    conn = db.scalar(select(ProviderConnectionModel).where(ProviderConnectionModel.provider_id == provider_id, ProviderConnectionModel.active.is_(True)))
    offline, installed = settings.is_offline_mode(), bool(spec and spec.get("command") and shutil.which(spec["command"][0]))
    wanted = [c for c in (req.check_capabilities or list(_STANDARD_CAPS)) if c]
    status, reason = (
        ("unknown_provider", f"未登记的外部服务商：{provider_id}") if spec is None else
        ("offline", "当前处于离线模式，已阻断外部服务探测，保留本地与人工交接路径") if offline else
        ("uninstalled", f"主控未安装 {spec.get('name', provider_id)} 官方客户端") if not installed else
        ("disconnected", f"{spec.get('name', provider_id)} 尚未建立有效单订阅授权连接") if conn is None else
        ("available", "")
    )
    available, scope, caps = status == "available", set(conn.consent_scope or []) if conn else set(), {}
    for cap in wanted:
        if not available:
            caps[cap] = {"supported": False, "reason": reason}
        elif cap in {"text", "structured_output"}:
            caps[cap] = {"supported": True, "reason": "官方 CLI 文本与结构化 JSON 输出已授权"}
        elif cap == "image":
            ok_img = bool(spec.get("pictures"))
            caps[cap] = {"supported": ok_img, "reason": "支持视觉看图输入" if ok_img else "当前客户端未配置图片输入"}
        elif cap == "tools":
            caps[cap] = {"supported": False, "reason": "按安全隔离基线禁用外部 AI 文件/命令工具权限"}
        else:
            ok_sc = cap in scope
            caps[cap] = {"supported": ok_sc, "reason": "已在单订阅授权范围声明" if ok_sc else f"当前连接未声明 `{cap}` 授权能力"}
    missing = [c for c, info in caps.items() if not info["supported"]]
    result = {
        "provider_id": provider_id, "available": available, "status": status, "reason": reason,
        "offline_mode": offline, "installed": installed, "connected": conn is not None,
        "probed_at": now.isoformat(), "expires_at": expires.isoformat(),
        "capabilities": caps, "missing_capabilities": missing, "weak_local_impersonation": False,
        "local_or_manual_alternatives": [
            {"mode": "manual_handoff_envelope_v1", "endpoint": "/api/v3/cognition/tasks/{task_id}/handoff", "note": "导出标准交接包，由人工在自有订阅完成后回传校验"},
            {"mode": "local_worker_tools", "note": "本地 GPU/CPU 算力节点执行视频、图像、ASR、OCR、音频与 MLT 合成，不以弱本地小模型冒充高阶云模型"},
        ],
    }
    emit_event(db, "provider.probed", quant_policy.redact_sensitive({"provider_id": provider_id, "available": available, "status": status, "missing_capabilities": missing, "expires_at": result["expires_at"]}))
    db.commit()
    return result


@router.get("/api/v1/platform/release-verify")
def get_release_verify(db: DbSession):
    """Read-only machine-level release verification summary combining static audit and live log privacy check (A30-09~A30-14)."""
    script_p = REPO_ROOT / "scripts" / "verify_release.py"
    spec = importlib.util.spec_from_file_location("narralume_verify_release", str(script_p)) if script_p.is_file() else None
    if spec is None or spec.loader is None:
        raise HTTPException(status_code=500, detail={"code": "verify_script_missing", "message": "无法加载 scripts/verify_release.py"})
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    audit = mod.build_release_audit(REPO_ROOT)
    log_audit = quant_policy.audit_redaction_leak([e.payload or {} for e in _agent_events(db, None, 200)])
    return {
        "ok": bool(audit["ok"] and log_audit["ok"]), "generated_at": audit["generated_at"], "manifest_sha256": audit["manifest_sha256"],
        "locks": {k: audit["locks"][k] for k in ("ok", "vendor_commits_count", "runtime_binaries_count", "source_lock_rows", "issues")},
        "checklist_summary": {k: audit["checklist"][k] for k in ("total_rows", "status_counts", "open_count", "step9_hardware_network_or_human_count", "local_closable_count") if k in audit["checklist"]},
        "fake_buttons_disabled_ok": audit["web_fake_button_scan"]["ok"], "web_fake_button_scan": audit["web_fake_button_scan"],
        "routes_count": audit["routes"]["count"], "adapters_ok": audit["adapters"]["ok"], "sensitive_log_audit": log_audit,
    }
