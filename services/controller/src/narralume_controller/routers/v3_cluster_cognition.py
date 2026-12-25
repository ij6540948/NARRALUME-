"""V3 X01 Cluster Pools/Qualifications/Policies (4) & X02 Single-Subscription Cognition (7)."""
from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal

from adapters import ai_client
from adapters.ai_director import build_handoff_envelope
from adapters.route_admission import load_route_policy
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import production, scheduling
from ..config import settings
from ..db import get_db
from ..helpers import (
    check_idempotency,
    emit_event,
    enforce_idempotent_human_action,
    load_config,
    record_human_action_result,
    save_idempotency,
    save_preference,
    validate_domain_def,
)
from ..models import (
    ClusterPolicyModel,
    CognitionTaskModel,
    ProjectModel,
    ProviderConnectionModel,
    QualificationModel,
    WorkerModel,
)
from ..worker_auth import WORKER, local_only, paired_worker

router = APIRouter(prefix="/api/v3", tags=["v3-cluster-cognition"])

ROLE_SCHEMA_MAP: dict[str, str] = {
    "director.plan": "ShotList",
    "script.adapt": "Script",
    "vision.deep": "SceneAnalysis",
    "market.interpret": "MarketBrief",
    "quality.semantic": "QualityReport",
}


# 50. GET /api/v3/cluster/pools
@router.get("/cluster/pools")
def get_cluster_pools(db: Session = Depends(get_db)):
    policy = load_route_policy()
    applied_policy = scheduling.applied_cluster_policy(db)
    workers = db.scalars(select(WorkerModel)).all()
    quals = db.scalars(select(QualificationModel).where(QualificationModel.enabled.is_(True))).all()
    pools_out = []
    for p in policy.get("device_pools", []):
        pid = p["id"]
        pool_workers = [w for w in workers if w.pool == pid]
        pool_parallel = scheduling.max_parallel_per_gpu(db, pid)
        pool_override = applied_policy.get(pid) if isinstance(applied_policy.get(pid), dict) else {}
        amd_opt_in_policy = applied_policy.get("aux_amd_opt_in") if isinstance(applied_policy.get("aux_amd_opt_in"), dict) else {}
        online_devs = []
        for w in pool_workers:
            dev_row: dict[str, Any] = {"worker_id": w.id, "device_uuid": w.gpu_uuid, "gpu_name": w.gpu_name, "vram_bytes": w.vram_bytes, "health": w.health}
            if pid == "aux_amd":
                dev_row["amd_status"] = scheduling.amd_admission_status(db, w)
            online_devs.append(dev_row)
        hold_reason: str | None = None
        if not pool_workers:
            hold_reason = (
                "可选 AMD 节点默认关闭（RX 6700 10GB / RX 6600 8GB 轻型），接入并通过后端探针后在策略中显式启用"
                if pid == "aux_amd"
                else f"WAITING_DEVICE: 尚未连入 {pid} 硬件节点"
            )
        elif pid == "aux_amd" and not any((d.get("amd_status") or {}).get("admitted") for d in online_devs):
            hold_reason = "可选 AMD 节点默认关闭，需通过 Windows 后端探针并在集群策略中显式启用"
        pools_out.append(
            {
                "pool_id": pid,
                "devices_spec": p.get("devices", []),
                "device_role": p.get("condition") or p.get("exception") or policy.get("principle"),
                "capabilities": p.get("allow", []),
                "denied": p.get("deny", []),
                "online_devices": online_devs,
                "qualification": [
                    {"id": q.id, "device_uuid": q.device_uuid, "task_type": q.task_type, "model_lock": q.model_lock}
                    for q in quals
                    if q.pool == pid
                ],
                "resource_budget": {
                    "max_parallel_per_gpu": pool_parallel,
                    **({"amd_opt_in": {"default_enabled": False, "enable_rx6700": bool(amd_opt_in_policy.get("enable_rx6700")), "enable_rx6600": bool(amd_opt_in_policy.get("enable_rx6600"))}} if pid == "aux_amd" else {}),
                    **{k: v for k, v in pool_override.items() if k != "max_parallel_per_gpu"},
                },
                "hold_reason": hold_reason,
            }
        )
    return {"version": policy.get("version"), "applied_policy": applied_policy, "pools": pools_out}


# 51. POST /api/v3/cluster/qualifications
class QualificationReq(BaseModel):
    device_uuid: str
    pool: str = "video"
    task_type: str
    model_lock: str
    workflow_sha: str = "default"
    evidence_hash: str
    metrics: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/cluster/qualifications", dependencies=[Depends(paired_worker)], tags=[WORKER])
def register_qualification(req: QualificationReq, caller_worker_id: str = Depends(paired_worker), db: Session = Depends(get_db)):
    if not req.evidence_hash.strip():
        raise HTTPException(status_code=422, detail={"code": "invalid_evidence", "message": "缺少资格证明校验值"})
    w = db.get(WorkerModel, caller_worker_id)
    if w is None:
        raise HTTPException(status_code=403, detail={"code": "worker_not_registered", "message": "请先注册算力节点再登记能力"})
    if w.gpu_uuid != req.device_uuid or w.pool != req.pool:
        raise HTTPException(status_code=403, detail={"code": "worker_identity_mismatch", "message": "登记的设备标识或分组与当前机器不符"})
    policy = load_route_policy()
    allowed = policy.get("concrete_task_routes", {}).get(req.task_type, [])
    if req.pool not in allowed:
        raise HTTPException(
            status_code=422,
            detail={"code": "unsupported_capability", "message": f"硬件隔离红线拦截：{req.pool} 禁止承接 {req.task_type}"},
        )
    expiry = datetime.now(UTC) + timedelta(days=90)
    q = QualificationModel(
        device_uuid=req.device_uuid,
        pool=req.pool,
        task_type=req.task_type,
        model_lock=req.model_lock,
        workflow_sha=req.workflow_sha,
        evidence_hash=req.evidence_hash,
        metrics=req.metrics,
        enabled=True,
        expiry=expiry,
    )
    db.add(q)
    db.commit()
    return {"qualification_id": q.id, "enabled": q.enabled, "expiry": q.expiry.isoformat()}


# 52. POST /api/v3/cluster/policies/preview
class PolicyPreviewReq(BaseModel):
    policy_revision: int = 1
    change: dict[str, Any] = Field(default_factory=dict)
    estimated_workload: dict[str, Any] = Field(default_factory=dict)


@router.post("/cluster/policies/preview")
def preview_cluster_policy(req: PolicyPreviewReq, db: Session = Depends(get_db)):
    violations = []
    if req.change.get("allow_video_on_3050"):
        violations.append("严禁将视频生成路由至 RTX 3050 8GB")
    if req.change.get("allow_asr_on_50xx"):
        violations.append("严禁将 ASR/OCR/代理等杂活路由至 6×16GB RTX 50 系主力池")
    preview_id = str(uuid.uuid4())
    rec = ClusterPolicyModel(revision=req.policy_revision, policy_data=req.change, preview_id=preview_id, applied=False)
    db.add(rec)
    db.commit()
    return {
        "preview_id": preview_id,
        "impact": {"affected_pools": list(req.change.keys()), "estimated_workload": req.estimated_workload},
        "violations": violations,
        "required_approval": "operator_approval_required",
    }


# 53. POST /api/v3/cluster/policies/apply
class PolicyApplyReq(BaseModel):
    preview_id: str
    operator_approval: bool
    expected_revision: int = 1
    idempotency_key: str | None = None


@router.post("/cluster/policies/apply")
def apply_cluster_policy(req: PolicyApplyReq, db: Session = Depends(get_db)):
    rec = db.scalar(select(ClusterPolicyModel).where(ClusterPolicyModel.preview_id == req.preview_id))
    if not rec:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "策略预览不存在"})
    if not req.operator_approval:
        return {"new_revision": rec.revision, "queued_or_denied": "denied"}
    if rec.policy_data.get("allow_video_on_3050") or rec.policy_data.get("allow_asr_on_50xx"):
        raise HTTPException(status_code=422, detail={"code": "policy_violation", "message": "违反硬件隔离红线，拒绝应用"})
    rec.revision += 1
    rec.applied = True
    db.commit()
    return {"new_revision": rec.revision, "queued_or_denied": "applied"}


# 54. GET /api/v3/providers
@router.get("/providers")
def get_providers(db: Session = Depends(get_db)):
    conns = db.scalars(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True))).all()
    active = conns[0] if conns else None
    d_cfg = load_config("director.json")
    return {
        "active_provider_or_null": (
            {
                "connection_id": active.id,
                "provider_id": active.provider_id,
                "official_flow_id": active.official_flow_id,
                "consent_scope": active.consent_scope,
                "state": active.state,
                "revision": active.revision,
            }
            if active
            else None
        ),
        "clients": production.director().clients(),
        "eligibility": "single_subscription_only",
        "capabilities": ["director.plan", "script.adapt", "vision.deep", "market.interpret", "quality.semantic"],
        "quota_observed": None,
        "quota_pool_status": ai_client.quota_pool_snapshot(),
        "role_bindings": d_cfg.get("role_bindings") or {},
        "max_concurrency_per_provider": int(d_cfg.get("max_concurrency_per_provider") or 2),
        "allow_paid_api_fallback": False,
        "modes": ["official_cli", "manual_handoff_envelope_v1"],
    }


def _use_client(provider_id: str) -> None:
    client = next((c for c in production.director().clients() if c["id"] == provider_id), None)
    if client is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_provider", "message": f"没有登记这家 AI：{provider_id}"})
    if not client["installed"]:
        raise HTTPException(status_code=409, detail={"code": "client_missing", "message": f"主控电脑还没有装 {client['name']}。{client['login_help']}"})
    save_preference("director.json", {"active": provider_id})


# 55. POST /api/v3/providers/connect
class ProviderConnectReq(BaseModel):
    provider_id: str
    official_flow_id: str = "official_cli"
    consent_scope: list[str] = Field(default_factory=list)
    idempotency_key: str | None = None


@router.post("/providers/connect")
def connect_provider(req: ProviderConnectReq, db: Session = Depends(get_db)):
    if not req.consent_scope:
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "连接外部单订阅必须明确授权范围 consent_scope"})
    existing = db.scalars(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True))).all()
    if existing:
        raise HTTPException(status_code=409, detail={"code": "single_subscription_conflict", "message": "系统仅允许一个激活的单订阅，请先切换或断开现有连接"})
    _use_client(req.provider_id)
    exp = datetime.now(UTC) + timedelta(days=30)
    conn = ProviderConnectionModel(
        provider_id=req.provider_id,
        official_flow_id=req.official_flow_id,
        consent_scope=req.consent_scope,
        state="ready",
        active=True,
        expires_at=exp,
    )
    db.add(conn)
    db.commit()
    return {"connection_id": conn.id, "pending_or_ready": conn.state, "expires_at": exp.isoformat()}


# 56. POST /api/v3/providers/switch
class ProviderSwitchReq(BaseModel):
    target_provider_or_null: str | None = None
    consent_scope: list[str] | None = None
    drain_or_cancel: str = "drain"
    expected_revision: int | None = None
    idempotency_key: str | None = None


@router.post("/providers/switch")
def switch_provider(req: ProviderSwitchReq, db: Session = Depends(get_db)):
    if req.target_provider_or_null:
        _use_client(req.target_provider_or_null)
    active_list = db.scalars(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True))).all()
    inherited_scope = next((list(c.consent_scope or []) for c in active_list if c.consent_scope), None)
    for c in active_list:
        c.active = False
        c.state = "disconnected"
    new_active = None
    chosen_scope: list[str] = []
    if req.target_provider_or_null:
        chosen_scope = list(req.consent_scope) if req.consent_scope else (inherited_scope or ["director.plan", "script.adapt"])
        new_conn = ProviderConnectionModel(
            provider_id=req.target_provider_or_null,
            consent_scope=chosen_scope,
            state="ready",
            active=True,
        )
        db.add(new_conn)
        db.flush()
        new_active = new_conn.provider_id
    db.commit()
    return {"switch_state": "completed", "pending_jobs": 0, "active_provider": new_active, "consent_scope": chosen_scope}


# 57. POST /api/v3/providers/disconnect
class ProviderDisconnectReq(BaseModel):
    connection_id: str
    drain_or_cancel: str = "drain"


@router.post("/providers/disconnect")
def disconnect_provider(req: ProviderDisconnectReq, db: Session = Depends(get_db)):
    conn = db.get(ProviderConnectionModel, req.connection_id)
    if not conn:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "连接不存在"})
    conn.active = False
    conn.state = "disconnected"
    db.commit()
    return {"state": "disconnected", "revocation_status": "revoked"}


# 58. POST /api/v3/cognition/tasks
class CognitionTaskReq(BaseModel):
    project_id: str
    role: str
    input_asset_ids: list[str] = Field(default_factory=list)
    context_version: str = "1"
    schema_id: str | None = None
    consent_id: str | None = None
    deadline: str | None = None
    prompt: str = ""
    manual_handoff: bool = False
    idempotency_key: str | None = None


@router.post("/cognition/tasks")
def create_cognition_task(req: CognitionTaskReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "cognition_task", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    resolved_schema = (req.schema_id or "").strip() or ROLE_SCHEMA_MAP.get(req.role, "Script")
    proj = db.get(ProjectModel, req.project_id)
    active_conn = db.scalar(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True)))
    task_id = str(uuid.uuid4())
    handoff_id = f"hoff-{task_id[:8]}"
    envelope = build_handoff_envelope(task_id, req.role, resolved_schema, req.prompt or f"Execute {req.role}", req.input_asset_ids)

    route = "manual_handoff"
    state = "WAITING_MANUAL"
    if req.manual_handoff:
        route_reason = "用户显式选择了人工交接模式（handoff_envelope.v1）"
    elif active_conn is None:
        cli_ready = production.director_ready(proj, role=req.role, asset_ids=req.input_asset_ids, strict_egress=True)
        if cli_ready["ready"]:
            route = "official_cli"
            state = "READY_FOR_CLI"
            route_reason = f"主控已配置并就绪官方客户端 {cli_ready['provider_id']} 且项目允许出境，自动直通无需人工交接"
        elif cli_ready.get("installed") and not cli_ready.get("egress_allowed") and cli_ready.get("reason"):
            route_reason = str(cli_ready["reason"])
        else:
            route_reason = "未配置外部单订阅自动化接口，按合规红线进入 WAITING_MANUAL 人工交接模式（handoff_envelope.v1）"
    elif req.role not in set(active_conn.consent_scope or []):
        route_reason = f"单订阅 {active_conn.provider_id} 未授权角色 `{req.role}`（已授权：{list(active_conn.consent_scope or [])}），转入人工交接模式"
    else:
        egress_ok, egress_why = production.egress_allowed(proj, active_conn.provider_id, asset_ids=req.input_asset_ids, strict_opt_in=True)
        if not egress_ok:
            route_reason = egress_why
        else:
            route = "official_cli"
            state = "READY_FOR_CLI"
            route_reason = f"已激活单订阅 {active_conn.provider_id}，角色 `{req.role}` 已授权且项目允许出境，可通过官方 CLI 执行"

    task = CognitionTaskModel(
        id=task_id,
        project_id=req.project_id,
        role=req.role,
        input_asset_ids=req.input_asset_ids,
        context_version=req.context_version,
        schema_id=resolved_schema,
        consent_id=req.consent_id,
        state=state,
        route=route,
        route_reason=route_reason,
        handoff_id=handoff_id,
        handoff_envelope=envelope,
    )
    db.add(task)
    db.flush()
    resp = {
        "task_id": task.id,
        "state": task.state,
        "route": task.route,
        "schema_id": task.schema_id,
        "route_reason": task.route_reason,
        "handoff_id": task.handoff_id,
    }
    save_idempotency(db, "cognition_task", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 59. GET /api/v3/cognition/tasks/{task_id}
@router.get("/cognition/tasks/{task_id}")
def get_cognition_task(task_id: str, db: Session = Depends(get_db)):
    task = db.get(CognitionTaskModel, task_id)
    if not task:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "认知任务不存在"})
    return {
        "task_id": task.id,
        "state": task.state,
        "route": task.route,
        "receipts": task.receipts,
        "quota": None,
        "validated_result_id": f"res-{task.id[:8]}" if task.validated_result else None,
        "validated_result": task.validated_result,
        "reason": task.route_reason,
    }


# 60. POST /api/v3/cognition/tasks/{task_id}/handoff
class HandoffReq(BaseModel):
    action: str  # export | import
    artifact_id: str | None = None
    expected_schema: str | None = None
    payload: dict[str, Any] | None = None
    handoff_id: str | None = None
    idempotency_key: str | None = None
    confirmation_token: str | None = None


@router.post("/cognition/tasks/{task_id}/handoff")
def cognition_handoff(task_id: str, req: HandoffReq, db: Session = Depends(get_db)):
    task = db.get(CognitionTaskModel, task_id)
    if not task:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "认知任务不存在"})
    if req.action == "export":
        return {"handoff_bundle_id": task.handoff_id, "envelope": task.handoff_envelope, "errors": []}
    if req.action == "import":
        if req.handoff_id and req.handoff_id != task.handoff_id:
            raise HTTPException(status_code=409, detail={"code": "handoff_mismatch", "message": "交接 ID 不匹配，拒绝覆盖"})
        schema_name = req.expected_schema or task.schema_id or ROLE_SCHEMA_MAP.get(task.role, "Script")
        data = req.payload or {}
        token = req.confirmation_token or req.idempotency_key
        action_key = f"cognition.handoff.import:{task.id}"
        idem_payload = {"task_id": task.id, "schema": schema_name, "payload": data}
        cached = enforce_idempotent_human_action(db, action_key, token, idem_payload, require_token=False)
        if cached is not None:
            return cached
        if task.state == "SUCCEEDED":
            raise HTTPException(status_code=409, detail={"code": "already_completed", "message": "该认知任务已完成校验，禁止静默覆盖已确认结果"})
        errs = validate_domain_def(schema_name, data)
        if errs:
            raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
        task.validated_result = data
        task.state = "SUCCEEDED"
        task.receipts = [*(task.receipts or []), {"source": "manual_handoff", "schema": schema_name, "verified_at": datetime.now(UTC).isoformat(), "confirmation_token": token}]
        emit_event(db, "cognition.handoff.validated", {"task_id": task.id, "schema": schema_name}, project_id=task.project_id)
        resp = {"validated_result": data, "state": task.state, "errors": []}
        record_human_action_result(db, action_key, token, idem_payload, resp)
        db.commit()
        return resp
    raise HTTPException(status_code=422, detail={"code": "invalid_action", "message": "action 必须为 export 或 import"})


def _bench_history_file() -> Path:
    return settings.resolved_data_dir() / "network-bench-history.json"


class NetworkBenchReq(BaseModel):
    target_host: str = "127.0.0.1"
    port: int = Field(default=5201, ge=1, le=65535)
    seconds: int = Field(default=3, ge=1, le=60)
    bidir: bool = True
    link_nominal_gbps: float = Field(default=10.0, gt=0)
    iperf3_json: dict[str, Any] | None = None


@router.post("/cluster/network-bench", dependencies=[Depends(local_only)])
def post_network_bench(req: NetworkBenchReq):
    """Run or ingest official iperf3 -J bidirectional LAN benchmark (A22-02)."""
    import importlib.util
    import json

    from adapters.route_admission import REPO_ROOT

    nb_path = REPO_ROOT / "services" / "worker" / "adapters" / "net_bench.py"
    spec = importlib.util.spec_from_file_location("narralume_net_bench", str(nb_path))
    if spec is None or spec.loader is None:
        raise HTTPException(status_code=500, detail={"code": "net_bench_missing", "message": "缺少 net_bench 适配器"})
    nb = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(nb)
    try:
        if req.iperf3_json is not None:
            result = nb.parse_iperf3_json(req.iperf3_json, link_nominal_gbps=req.link_nominal_gbps)
        elif req.target_host in {"127.0.0.1", "localhost"}:
            result = nb.run_loopback_bench(seconds=req.seconds, link_nominal_gbps=req.link_nominal_gbps)
        else:
            result = nb.run_iperf3_bench(req.target_host, port=req.port, seconds=req.seconds, bidir=req.bidir, link_nominal_gbps=req.link_nominal_gbps)
    except nb.NetBenchError as exc:
        raise HTTPException(status_code=422, detail={"code": "network_bench_failed", "message": str(exc)}) from exc
    entry = {"id": str(uuid.uuid4()), "recorded_at": datetime.now(UTC).isoformat(), "target_host": req.target_host, **result}
    hist_file = _bench_history_file()
    items = json.loads(hist_file.read_text(encoding="utf-8")) if hist_file.is_file() else []
    items.insert(0, entry)
    hist_file.write_text(json.dumps(items[:50], ensure_ascii=False, indent=2), encoding="utf-8")
    return entry


@router.get("/cluster/network-bench")
def get_network_bench():
    import json

    hist_file = _bench_history_file()
    items = json.loads(hist_file.read_text(encoding="utf-8")) if hist_file.is_file() else []
    return {"items": items}


_VALID_SESSION_STATUSES = ("ok", "rate_limited_429", "quota_exhausted", "timeout", "canceled")


def _session_quota_view(db: Session, proj: ProjectModel) -> dict[str, Any]:
    limits = load_config("platform.json").get("studio_limits") or {}
    raw = dict((proj.settings or {}).get("cognition_session") or {})
    calls_budget = int(raw.get("calls_budget") or limits.get("cognition_session_default_budget_calls") or 200)
    tokens_budget = int(raw.get("tokens_budget") or limits.get("cognition_session_default_budget_tokens") or 500_000)
    calls_used = int(raw.get("calls_used") or 0)
    tokens_used = int(raw.get("tokens_used") or 0)
    summaries = list(raw.get("incremental_summaries") or [])
    status = str(raw.get("status") or "ok")
    if status not in _VALID_SESSION_STATUSES:
        status = "ok"
    active_conn = db.scalar(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True)))
    return {
        "project_id": proj.id,
        "context_summary_version": int(raw.get("context_summary_version") or len(summaries)),
        "incremental_summary_entries": len(summaries),
        "active_provider": active_conn.provider_id if active_conn else None,
        "calls_used": calls_used,
        "calls_budget": calls_budget,
        "tokens_used": tokens_used,
        "tokens_budget": tokens_budget,
        "remaining_calls": max(0, calls_budget - calls_used),
        "remaining_tokens": max(0, tokens_budget - tokens_used),
        "status": status,
        "auto_switch_paid": False,
        "last_event": raw.get("last_event"),
    }


@router.get("/cognition/sessions/{project_id}/quota")
def get_cognition_session_quota(project_id: str, db: Session = Depends(get_db)):
    """Inspect per-project centralized cognition context summary, single-subscription quota & real status (X02-06)."""
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return _session_quota_view(db, proj)


class CognitionSessionRouteReq(BaseModel):
    role: str = Field(min_length=1, max_length=80)
    task_kind: str = Field(default="", max_length=80)
    estimated_tokens: int = Field(default=1000, ge=0, le=10_000_000)
    summary_delta: str = Field(default="", max_length=4000)
    stickiness: Literal["independent", "context_sticky"] = "independent"
    account_slot: str = Field(default="default", max_length=64)
    simulated_status: Literal["ok", "rate_limited_429", "quota_exhausted", "timeout", "canceled"] | None = None


@router.post("/cognition/sessions/{project_id}/route")
def route_cognition_session(project_id: str, req: CognitionSessionRouteReq, db: Session = Depends(get_db)):
    """Route cognitive role vs light task while enforcing single-subscription budget, no video-pool abuse & no auto paid switch (X02-05 / X02-06)."""
    proj = db.get(ProjectModel, project_id)
    if proj is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    cfg = load_config("agent_tools.json").get("cognition_routing") or {}
    high_roles = set(cfg.get("high_order_roles") or [])
    light_tasks = set(cfg.get("light_repetitive_tasks") or [])
    aux_priority = [p for p in (cfg.get("aux_pool_priority") or ["aux_cuda", "aux_amd", "cpu"]) if p != "video"]
    max_hist = int(cfg.get("max_summary_history") or 50)
    raw = dict((proj.settings or {}).get("cognition_session") or {})
    limits = load_config("platform.json").get("studio_limits") or {}
    calls_budget = int(raw.get("calls_budget") or limits.get("cognition_session_default_budget_calls") or 200)
    tokens_budget = int(raw.get("tokens_budget") or limits.get("cognition_session_default_budget_tokens") or 500_000)
    calls_used = int(raw.get("calls_used") or 0)
    tokens_used = int(raw.get("tokens_used") or 0)
    summaries = list(raw.get("incremental_summaries") or [])
    ctx_ver = int(raw.get("context_summary_version") or len(summaries)) + 1
    summaries.append({"version": ctx_ver, "role": req.role, "task_kind": req.task_kind, "delta": req.summary_delta or f"{req.role}:{req.task_kind or 'step'}", "at": datetime.now(UTC).isoformat()})
    summaries = summaries[-max_hist:]

    is_light = (req.task_kind in light_tasks or req.role in light_tasks) and req.role not in high_roles
    active_conn = db.scalar(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True)))
    status = req.simulated_status or "ok"
    if not is_light and status == "ok" and (calls_used + 1 > calls_budget or tokens_used + req.estimated_tokens > tokens_budget):
        status = "quota_exhausted"

    waiting_state: str | None = None
    routed_provider: str | None = active_conn.provider_id if active_conn else None
    if is_light:
        online_aux = [w.pool for w in db.scalars(select(WorkerModel)) if production.is_online(w) and w.pool in aux_priority]
        target_pool = next((p for p in aux_priority if p in online_aux), aux_priority[0])
        route = "aux_pool"
        reason = f"轻量/重复任务交由辅助池 `{target_pool}` 处理，严禁占用主力视频生成池"
    else:
        if status != "ok":
            route = "manual_handoff"
            target_pool = "manual"
            if status in {"rate_limited_429", "quota_exhausted"}:
                waiting_state = "WAITING_AI_QUOTA"
            reason = f"单订阅会话真实状态为 `{status}`，已保持在人工交接/等待模式，绝不自动切换付费渠道"
        elif active_conn is not None and not settings.is_offline_mode():
            cool = ai_client.cooldown_for(active_conn.provider_id, req.account_slot)
            if cool is not None:
                if req.stickiness == "context_sticky":
                    status = "rate_limited_429"
                    waiting_state = "WAITING_AI_QUOTA"
                    route = "manual_handoff"
                    target_pool = "manual"
                    reason = f"主订阅 `{active_conn.provider_id}` 处于局部限流冷却，context_sticky 严禁静默切模型降质，进入 WAITING_AI_QUOTA"
                else:
                    try:
                        alt_pid, _slot, _st, _cli = ai_client.resolve_provider_slot(load_config("director.json"), req.role, stickiness="independent")
                        route = "external_authorized_pool"
                        target_pool = "external"
                        routed_provider = alt_pid
                        reason = f"原槽位 `{active_conn.provider_id}` 局部限流，独立任务路由至同授权池健康客户端 `{alt_pid}`，严禁切换付费 API"
                        calls_used += 1
                        tokens_used += req.estimated_tokens
                    except ai_client.AIQuotaError:
                        status = "rate_limited_429"
                        waiting_state = "WAITING_AI_QUOTA"
                        route = "manual_handoff"
                        target_pool = "manual"
                        reason = "授权池客户端均处于限流冷却，进入 WAITING_AI_QUOTA，严禁自动切换付费 API"
            else:
                route = "external_single_subscription"
                target_pool = "external"
                reason = f"高阶认知角色 `{req.role}` 路由至唯一激活单订阅 `{active_conn.provider_id}`，不占用主力视频池"
                calls_used += 1
                tokens_used += req.estimated_tokens
        else:
            cli_ready = production.director_ready(proj, role=req.role, strict_egress=True)
            if cli_ready["ready"]:
                route = "external_authorized_pool"
                target_pool = "external"
                routed_provider = cli_ready["provider_id"]
                reason = f"高阶认知角色 `{req.role}` 直通主控已配置官方客户端 `{routed_provider}`，不占用主力视频池且无需人工交接"
                calls_used += 1
                tokens_used += req.estimated_tokens
            else:
                route = "manual_handoff"
                target_pool = "manual"
                reason = f"高阶认知角色 `{req.role}` 无可用在线单订阅，按合规红线转入人工交接（handoff_envelope.v1），不占用主力视频池且不自动切换付费渠道"
                calls_used += 1
                tokens_used += req.estimated_tokens

    last_event = {"version": ctx_ver, "role": req.role, "task_kind": req.task_kind, "route": route, "target_pool": target_pool, "status": status, "at": datetime.now(UTC).isoformat()}
    proj.settings = {
        **(proj.settings or {}),
        "cognition_session": {
            "context_summary_version": ctx_ver,
            "incremental_summaries": summaries,
            "calls_used": calls_used,
            "calls_budget": calls_budget,
            "tokens_used": tokens_used,
            "tokens_budget": tokens_budget,
            "status": status,
            "auto_switch_paid": False,
            "last_event": last_event,
        },
    }
    emit_event(db, "cognition.session.routed", {"project_id": project_id, "role": req.role, "task_kind": req.task_kind, "route": route, "target_pool": target_pool, "status": status, "uses_video_pool": False, "auto_switch_paid": False}, project_id=project_id)
    db.commit()
    quota = _session_quota_view(db, proj)
    return {
        "project_id": project_id,
        "role": req.role,
        "task_kind": req.task_kind,
        "route": route,
        "target_pool": target_pool,
        "uses_video_pool": False,
        "auto_switch_paid": False,
        "status": status,
        "waiting_state": waiting_state,
        "stickiness": req.stickiness,
        "provider_id": routed_provider,
        "reason": reason,
        "quota": quota,
    }
