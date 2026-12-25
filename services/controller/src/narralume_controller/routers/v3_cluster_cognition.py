"""V3 X01 Cluster Pools/Qualifications/Policies (4) & X02 Single-Subscription Cognition (7)."""
from __future__ import annotations

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.cognition_router import invoke_cognition_json, probe_provider_capabilities
from adapters.director_graph import build_handoff_envelope
from adapters.route_admission import allowed_amd_aux_tasks, allowed_pools_for_task, load_route_policy

from ..db import get_db
from ..helpers import check_idempotency, emit_event, save_idempotency, validate_domain_def
from ..models import (
    ClusterPolicyModel,
    CognitionTaskModel,
    ProviderConnectionModel,
    QualificationModel,
    WorkerModel,
)

router = APIRouter(prefix="/api/v3", tags=["v3-cluster-cognition"])


# 50. GET /api/v3/cluster/pools
@router.get("/cluster/pools")
def get_cluster_pools(db: Session = Depends(get_db)):
    policy = load_route_policy()
    workers = db.scalars(select(WorkerModel)).all()
    quals = db.scalars(select(QualificationModel).where(QualificationModel.enabled.is_(True))).all()
    amd_caps = sorted(allowed_amd_aux_tasks())
    amd_denied = ["video.*", "image.*", "audio.*", "asr.*"]
    raw_pools = list(policy.get("device_pools", []))
    if not any(p.get("id") == "aux_amd" for p in raw_pools):
        raw_pools.append(
            {
                "id": "aux_amd",
                "devices": ["AMD Radeon RX 6700 10GB", "AMD Radeon RX 6600 8GB"],
                "allow": amd_caps,
                "deny": amd_denied,
                "condition": "Windows AMF 硬件成片导出/转码与安全辅助任务（严禁视频生成/生图/音频/ASR）",
            }
        )
    pools_out = []
    for p in raw_pools:
        pid = p["id"]
        pool_workers = [w for w in workers if w.pool == pid]
        caps = amd_caps if pid == "aux_amd" else p.get("allow", [])
        denied = amd_denied if pid == "aux_amd" else p.get("deny", [])
        pools_out.append(
            {
                "pool_id": pid,
                "devices_spec": p.get("devices", []),
                "device_role": p.get("condition") or p.get("exception") or policy.get("principle"),
                "capabilities": caps,
                "denied": denied,
                "online_devices": [
                    {
                        "worker_id": w.id,
                        "device_uuid": w.gpu_uuid,
                        "gpu_name": w.gpu_name,
                        "vram_bytes": w.vram_bytes,
                        "ram_bytes": w.ram_bytes,
                        "disk_free_bytes": w.disk_free_bytes,
                        "driver": w.driver,
                        "metrics": w.metrics,
                        "health": w.health,
                    }
                    for w in pool_workers
                ],
                "qualification": [
                    {"id": q.id, "device_uuid": q.device_uuid, "task_type": q.task_type, "model_lock": q.model_lock}
                    for q in quals
                    if q.pool == pid
                ],
                "resource_budget": {"max_parallel_per_gpu": 1},
                "hold_reason": None if pool_workers else f"WAITING_DEVICE: 尚未连入 {pid} 硬件节点",
            }
        )
    return {"version": policy.get("version"), "pools": pools_out}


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


@router.post("/cluster/qualifications")
def register_qualification(req: QualificationReq, db: Session = Depends(get_db)):
    allowed = allowed_pools_for_task(req.task_type)
    if req.pool not in allowed:
        raise HTTPException(
            status_code=422,
            detail={"code": "unsupported_capability", "message": f"硬件隔离红线拦截：{req.pool} 禁止承接 {req.task_type}"},
        )
    if req.pool == "aux_amd" and req.task_type == "enhance.video" and ("seedvr2" in req.model_lock.lower() or "comfy" in req.model_lock.lower()):
        raise HTTPException(
            status_code=422,
            detail={"code": "unsupported_capability", "message": "硬件隔离红线拦截：aux_amd 禁止承接 SeedVR2/ComfyUI 重型视频超分"},
        )
    expiry = datetime.now(timezone.utc) + timedelta(days=90)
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
    probed = probe_provider_capabilities(active.provider_id if active else None)
    return {
        "active_provider_or_null": (
            {
                "connection_id": active.id,
                "provider_id": active.provider_id,
                "official_flow_id": active.official_flow_id,
                "consent_scope": active.consent_scope,
                "state": active.state,
                "revision": active.revision,
                "expires_at": active.expires_at.isoformat() if active.expires_at else None,
            }
            if active
            else None
        ),
        "eligibility": "single_subscription_only",
        "capabilities": probed["capabilities"],
        "probed": probed,
        "quota_observed": None,
        "modes": ["official_cli_or_sdk", "manual_handoff_envelope_v1", "local_llama_cpp_fallback"],
    }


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
    exp = datetime.now(timezone.utc) + timedelta(days=30)
    probed = probe_provider_capabilities(req.provider_id)
    conn = ProviderConnectionModel(
        provider_id=req.provider_id,
        official_flow_id=req.official_flow_id,
        consent_scope=req.consent_scope,
        state="ready" if probed["live_llm_available"] else "handoff_ready",
        active=True,
        expires_at=exp,
    )
    db.add(conn)
    db.commit()
    return {"connection_id": conn.id, "pending_or_ready": conn.state, "expires_at": exp.isoformat(), "probed": probed}


# 56. POST /api/v3/providers/switch
class ProviderSwitchReq(BaseModel):
    target_provider_or_null: str | None = None
    drain_or_cancel: str = "drain"
    expected_revision: int | None = None
    idempotency_key: str | None = None


@router.post("/providers/switch")
def switch_provider(req: ProviderSwitchReq, db: Session = Depends(get_db)):
    active_list = db.scalars(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True))).all()
    if req.expected_revision is not None and active_list and active_list[0].revision != req.expected_revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "单订阅版本冲突"})
    pending_tasks = db.scalars(select(CognitionTaskModel).where(CognitionTaskModel.state.in_(["RUNNING", "WAITING_MANUAL"]))).all()
    if req.drain_or_cancel == "cancel":
        for t in pending_tasks:
            t.state = "CANCELED"
            t.route_reason = "切换单订阅时按 cancel 策略取消"
    for c in active_list:
        c.active = False
        c.state = "disconnected"
        c.revision += 1
    new_active = None
    if req.target_provider_or_null:
        new_conn = ProviderConnectionModel(
            provider_id=req.target_provider_or_null,
            consent_scope=["director.plan", "script.adapt", "quality.semantic"],
            state="ready",
            active=True,
        )
        db.add(new_conn)
        db.flush()
        new_active = new_conn.provider_id
    db.commit()
    return {
        "switch_state": "completed",
        "pending_jobs": 0 if req.drain_or_cancel == "cancel" else len(pending_tasks),
        "active_provider": new_active,
    }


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
    conn.revision += 1
    db.commit()
    return {"state": "disconnected", "revocation_status": "revoked"}


# 58. POST /api/v3/cognition/tasks
class CognitionTaskReq(BaseModel):
    project_id: str
    role: str
    input_asset_ids: list[str] = Field(default_factory=list)
    context_version: str = "1"
    schema_id: str = "Script"
    consent_id: str | None = None
    deadline: str | None = None
    prompt: str = ""
    force_manual_handoff: bool = False
    idempotency_key: str | None = None


@router.post("/cognition/tasks")
def create_cognition_task(req: CognitionTaskReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "cognition_task", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    active_conn = db.scalar(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True)))
    task_id = str(uuid.uuid4())
    handoff_id = f"hoff-{task_id[:8]}"
    envelope = build_handoff_envelope(task_id, req.role, req.schema_id, req.prompt or f"Execute {req.role}", req.input_asset_ids)

    state = "WAITING_MANUAL"
    route = "manual_handoff"
    validated_result: dict[str, Any] | None = None
    receipts: list[dict[str, Any]] = []
    route_reason = "未检测到可用外部官方 CLI/SDK 或本地大模型，按合规红线进入 WAITING_MANUAL 人工交接模式（handoff_envelope.v1）"

    # Attempt real execution via authorized single-subscription CLI / Multi-Account Vault / local LLM when not forced manual
    if not req.force_manual_handoff:
        from ..helpers import resolve_active_cognition_provider

        active_dict = resolve_active_cognition_provider(db, role=req.role)
        probed = probe_provider_capabilities(active_conn.provider_id if active_conn else None)
        has_vault_key = bool((active_dict or {}).get("account_credentials", {}).get("api_key"))
        if probed["live_llm_available"] or has_vault_key:
            sys_p = f"你是叙光 NARRALUME 单订阅认知执行器（角色：{req.role}）。请严格按 {req.schema_id} 结构输出完整合法 JSON。"
            exec_res = invoke_cognition_json(sys_p, req.prompt or f"执行 {req.role}", active_provider=active_dict)
            if exec_res["ok"] and isinstance(exec_res["data"], dict):
                errs = validate_domain_def(req.schema_id, exec_res["data"])
                if not errs:
                    state = "SUCCEEDED"
                    route = str(exec_res["route_source"])
                    validated_result = exec_res["data"]
                    route_reason = f"已通过 {route} 自动执行并通过 {req.schema_id} Schema 强校验"
                    receipts.append({"source": route, "model": exec_res.get("model"), "schema": req.schema_id, "verified_at": datetime.now(timezone.utc).isoformat()})
                else:
                    route_reason = f"{exec_res['route_source']} 返回未通过 {req.schema_id} 校验（{errs[0]}），已保留交接包等待人工补齐"
            elif active_conn:
                route_reason = f"单订阅 {active_conn.provider_id} 当前不可直接调用（{'; '.join(exec_res.get('errors') or ['需官方授权登录'])}），已导出 handoff_envelope.v1 交接包"
        elif active_conn:
            route_reason = f"已登记单订阅 {active_conn.provider_id}，当前本机未检测到官方 CLI/本地模型，进入 handoff_envelope.v1 人工交接模式"

    task = CognitionTaskModel(
        id=task_id,
        project_id=req.project_id,
        role=req.role,
        input_asset_ids=req.input_asset_ids,
        context_version=req.context_version,
        schema_id=req.schema_id,
        consent_id=req.consent_id,
        state=state,
        route=route,
        route_reason=route_reason,
        handoff_id=handoff_id,
        handoff_envelope=envelope,
        validated_result=validated_result,
        receipts=receipts,
    )
    db.add(task)
    db.flush()
    resp = {
        "task_id": task.id,
        "state": task.state,
        "route": task.route,
        "route_reason": task.route_reason,
        "handoff_id": task.handoff_id,
        "validated_result": task.validated_result,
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
        schema_name = req.expected_schema or task.schema_id
        data = req.payload or {}
        errs = validate_domain_def(schema_name, data)
        if errs:
            raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
        task.validated_result = data
        task.state = "SUCCEEDED"
        task.receipts = [*(task.receipts or []), {"source": "manual_handoff", "schema": schema_name, "verified_at": datetime.now(timezone.utc).isoformat()}]
        emit_event(db, "cognition.handoff.validated", {"task_id": task.id, "schema": schema_name}, project_id=task.project_id)
        db.commit()
        return {"validated_result": data, "state": task.state, "errors": []}
    raise HTTPException(status_code=422, detail={"code": "invalid_action", "message": "action 必须为 export 或 import"})


# 60b. Dynamic Per-Role External AI Subscription Routing (never hardcoded — freely assign Claude/Gemini/Codex per role!)
class RoleRoutingPatchReq(BaseModel):
    routing: dict[str, str] = Field(default_factory=dict)


@router.get("/cognition/role-routing")
def get_cognition_role_routing():
    from ..helpers import load_cognition_role_routing

    return {
        "routing": load_cognition_role_routing(),
        "allowed_values": ["auto", "google_gemini", "anthropic_claude", "openai_codex"],
    }


@router.patch("/cognition/role-routing")
def patch_cognition_role_routing(req: RoleRoutingPatchReq):
    from ..helpers import save_cognition_role_routing

    allowed = {"auto", "google_gemini", "anthropic_claude", "openai_codex"}
    clean = {k: v for k, v in req.routing.items() if v in allowed}
    return {"routing": save_cognition_role_routing(clean), "updated_keys": list(clean.keys())}


# 60c. Full 10-Role Specialist Agent Registry (Editable Prompts, Custom SKILL.md Playbooks, Workflow Stages & Test-Run)
class AgentCreateReq(BaseModel):
    role: str
    title: str
    department: str = "ops_growth"
    system_prompt: str = ""
    workflow_stages: list[str] | None = None
    supports_vision: bool = True
    preferred_vendor: str = "auto"


class AgentPatchReq(BaseModel):
    title: str | None = None
    department: str | None = None
    enabled: bool | None = None
    preferred_vendor: str | None = None
    system_prompt_override: str | None = None
    custom_instructions: str | None = None
    workflow_stages: list[str] | None = None
    max_retries: int | None = None
    timeout_s: float | None = None


class AgentSkillAddReq(BaseModel):
    name: str
    content: str


class AgentTestRunReq(BaseModel):
    sample_prompt: str = "请简述本岗位的审核标准与执行步骤"
    market: str = "CN"


@router.get("/agents")
def list_specialist_agents(department: str | None = None):
    from adapters.agent_registry import AGENT_DEPARTMENTS, list_all_agent_profiles

    items = list_all_agent_profiles()
    if department:
        items = [a for a in items if a.get("department") == department]
    return {"items": items, "total": len(items), "departments": AGENT_DEPARTMENTS}


@router.post("/agents")
def create_specialist_agent(req: AgentCreateReq):
    from adapters.agent_registry import create_custom_agent

    try:
        return create_custom_agent(
            req.role,
            req.title,
            department=req.department,
            system_prompt=req.system_prompt,
            workflow_stages=req.workflow_stages,
            supports_vision=req.supports_vision,
            preferred_vendor=req.preferred_vendor,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_agent_role", "message": str(exc)})


@router.delete("/agents/{role}")
def remove_custom_specialist_agent(role: str):
    from adapters.agent_registry import delete_custom_agent

    try:
        deleted = delete_custom_agent(role)
        if not deleted:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "自定义岗位不存在"})
        return {"deleted": True, "role": role}
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "builtin_protected", "message": str(exc)})


@router.get("/agents/{role}")
def get_specialist_agent(role: str):
    from adapters.agent_registry import get_agent_profile

    try:
        return get_agent_profile(role)
    except KeyError:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"未知 Agent 岗位：{role}"})


@router.patch("/agents/{role}")
def patch_specialist_agent(role: str, req: AgentPatchReq):
    from adapters.agent_registry import update_agent_profile

    try:
        return update_agent_profile(role, req.model_dump(exclude_none=True))
    except KeyError:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"未知 Agent 岗位：{role}"})


@router.post("/agents/{role}/skills")
def add_specialist_agent_skill(role: str, req: AgentSkillAddReq):
    from adapters.agent_registry import add_custom_agent_skill

    if not req.content.strip():
        raise HTTPException(status_code=422, detail={"code": "empty_skill", "message": "Skill 内容不能为空"})
    try:
        return add_custom_agent_skill(role, req.name, req.content)
    except KeyError:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"未知 Agent 岗位：{role}"})


@router.delete("/agents/{role}/skills/{skill_name}")
def remove_specialist_agent_skill(role: str, skill_name: str):
    from adapters.agent_registry import delete_custom_agent_skill

    try:
        return delete_custom_agent_skill(role, skill_name)
    except KeyError:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"未知 Agent 岗位：{role}"})


@router.post("/agents/{role}/reset")
def reset_specialist_agent(role: str):
    from adapters.agent_registry import reset_agent_profile

    try:
        return reset_agent_profile(role)
    except KeyError:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"未知 Agent 岗位：{role}"})


@router.post("/agents/{role}/test-run")
def test_run_specialist_agent(role: str, req: AgentTestRunReq, db: Session = Depends(get_db)):
    from adapters.agent_registry import run_specialist_agent

    try:
        return run_specialist_agent(role, req.sample_prompt, db=db, market=req.market)
    except KeyError:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"未知 Agent 岗位：{role}"})
