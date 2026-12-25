"""工作流编排：编辑、分支、循环、定时、文件和接口触发全是 n8n 自己的，这里只管打开它、送模板和 AI 写的流程进去、给它的“叙光”节点供数。"""
from __future__ import annotations

import asyncio
import graphlib
import json
import secrets
import time
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import httpx
import jsonschema
import keyring
from adapters.ai_director import DirectorError
from adapters.orchestrator_bridge import OrchestratorUnavailable
from adapters.route_admission import load_custom_nodes_lock, load_model_manifest
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select
from sqlalchemy.orm import Session
from temporalio.service import RPCError

from .. import activity, flow_ops, production
from .. import db as dbm
from ..config import settings
from ..db import get_db
from ..helpers import (
    canonical_sha256,
    check_idempotency,
    emit_event,
    load_config,
    redact_text,
    save_idempotency,
    strip_secrets,
)
from ..models import FlowBatchModel, FlowScheduleModel, ProjectModel, ShotModel, WorkflowDefModel, WorkflowRunModel
from ..worker_auth import local_only
from .canvas import _models

router = APIRouter(prefix="/api/v1/flows", tags=["flows"], dependencies=[Depends(local_only)])  # n8n 和界面都在这台电脑上
OWNER = "studio@narralume.local"
PLACE = "narralume flows"
DOOR = "叙光 外部调用口令"
DOOR_HEADER = "X-Narralume-Key"
_pass: dict[str, str] = {}


def _n8n_api_key() -> str:
    if settings.n8n_api_key.strip():
        return settings.n8n_api_key.strip()
    try:
        return str(load_config("flows.json").get("n8n_api_key") or "").strip()
    except Exception:
        return ""


@contextmanager
def _n8n_public(api_key: str) -> Iterator[httpx.Client]:
    """Official n8n Public REST API v1 client (`X-N8N-API-KEY` + `/api/v1/*`)."""
    with httpx.Client(base_url=settings.flows_url, timeout=30, trust_env=False, headers={"X-N8N-API-KEY": api_key, "Accept": "application/json"}) as client:
        yield client


@contextmanager
def _n8n() -> Iterator[httpx.Client]:
    """登录 n8n。未配置官方 API Key 时回退本地 Cookie 登录，口令放进 Windows 凭据库。"""
    with httpx.Client(base_url=settings.flows_url, timeout=30, trust_env=False, cookies=_pass) as client:
        try:
            fresh = not client.get("/rest/login").is_success  # 上次的登录还有效就接着用：它限制登录次数，不能每次都重来
            if fresh and client.get("/rest/settings").raise_for_status().json()["data"]["userManagement"]["showSetupOnFirstLoad"]:
                keyring.set_password(PLACE, OWNER, f"Nl1{secrets.token_urlsafe(24)}")
                client.post("/rest/owner/setup", json={"email": OWNER, "firstName": "叙光", "lastName": "工作室", "password": keyring.get_password(PLACE, OWNER)}).raise_for_status()
            if fresh:
                client.post("/rest/login", json={"emailOrLdapLoginId": OWNER, "password": keyring.get_password(PLACE, OWNER)}).raise_for_status()
                _pass["n8n-auth"] = client.cookies["n8n-auth"]
        except (httpx.HTTPError, ValueError, KeyError) as exc:
            raise HTTPException(status_code=503, detail={"code": "flows_offline", "message": "工作流服务还没有启动，稍等片刻再打开"}) from exc
        yield client


def _data(answer: httpx.Response) -> Any:
    if answer.is_error:
        raise HTTPException(status_code=422, detail={"code": "flow_refused", "message": f"这个流程存不进去：{answer.text[:400]}"})
    body = answer.json()
    return body["data"] if isinstance(body, dict) and "data" in body else body


def _card(flow: dict[str, Any]) -> dict[str, Any]:
    return {"id": flow["id"], "name": flow["name"], "on": bool(flow.get("activeVersionId") or flow.get("active")), "updated_at": flow.get("updatedAt")}


@router.get("")
def list_flows():
    templates = [{"id": t["id"], "name": t["name"], "hint": t["hint"]} for t in _templates()]
    if api_key := _n8n_api_key():
        try:
            with _n8n_public(api_key) as client:
                flows = _data(client.get("/api/v1/workflows"))
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=503, detail={"code": "flows_offline", "message": "工作流服务还没有启动，稍等片刻再打开"}) from exc
        return {"items": [_card(f) for f in flows if not f.get("isArchived")], "templates": templates, "api_mode": "public_v1"}
    with _n8n() as client:
        flows = _data(client.get("/rest/workflows"))
    return {"items": [_card(f) for f in flows if not f.get("isArchived")], "templates": templates, "api_mode": "local_cookie"}


@router.get("/executions", include_in_schema=False)
def list_flow_executions(workflow_id: str | None = None, limit: int = Query(default=20, ge=1, le=100)):
    params = {"limit": limit, **({"workflowId": workflow_id} if workflow_id else {})}
    if api_key := _n8n_api_key():
        try:
            with _n8n_public(api_key) as client:
                items = _data(client.get("/api/v1/executions", params=params))
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=503, detail={"code": "flows_offline", "message": f"无法读取 n8n 执行历史：{exc}"}) from exc
        return {"items": items if isinstance(items, list) else [], "api_mode": "public_v1"}
    with _n8n() as client:
        raw = _data(client.get("/rest/executions", params=params))
    return {"items": raw.get("results", []) if isinstance(raw, dict) else (raw if isinstance(raw, list) else []), "api_mode": "local_cookie"}


class FlowOpenReq(BaseModel):
    flow_id: str = ""


@router.post("/open")
def open_flow(req: FlowOpenReq, response: Response):
    """打开编辑器，不用再登录一次。"""
    with _n8n():
        response.set_cookie("n8n-auth", _pass["n8n-auth"], httponly=True, samesite="lax", max_age=7 * 86400)
    return {"url": f"{settings.flows_url}/workflow/{req.flow_id or 'new'}"}


def _templates() -> list[dict[str, Any]]:
    """自带的模板。收件文件夹在数据目录里，n8n 也只准读这一个文件夹。"""
    inbox = settings.resolved_data_dir() / "inbox"
    inbox.mkdir(parents=True, exist_ok=True)
    cfg = load_config("flows.json")["templates"]
    return json.loads(json.dumps(cfg, ensure_ascii=False).replace("{inbox}", inbox.as_posix()))


def _check(flow: dict[str, Any], known: set[str]) -> None:
    """n8n 收下也跑不起来的，先拦住：节点要装着、连线两头都要在、绕圈的地方要有出口。"""
    names = {n["name"] for n in flow["nodes"]}
    missing = sorted({n["type"] for n in flow["nodes"]} - known)
    loose = sorted({x for a, outs in flow["connections"].items() for ways in outs.values() for way in ways for x in (a, *(c["node"] for c in way or [])) if x not in names})
    if missing or loose:
        raise ValueError("；".join([*(["没有装这些节点：" + "、".join(missing)] if missing else []), *(["连到了不存在的步骤：" + "、".join(loose)] if loose else [])]))
    exits = {n["name"] for n in flow["nodes"] if n["type"].rsplit(".", 1)[-1] in {"splitInBatches", "if", "switch"}}
    graph = {a: {c["node"] for ways in outs.values() for way in ways for c in way or []} - exits for a, outs in flow["connections"].items() if a not in exits}
    try:
        graphlib.TopologicalSorter(graph).prepare()
    except graphlib.CycleError as exc:
        raise ValueError("这几步会一直绕圈停不下来：" + "、".join(exc.args[1])) from exc


def _door(client: httpx.Client) -> dict[str, str]:
    """别的软件来叫时要带的口令，用 n8n 自带的请求头验证。"""
    found = next((c for c in _data(client.get("/rest/credentials")) if c["name"] == DOOR), None)
    if found is None or not keyring.get_password(PLACE, DOOR):
        keyring.set_password(PLACE, DOOR, secrets.token_urlsafe(24))
        body = {"name": DOOR, "type": "httpHeaderAuth", "data": {"name": DOOR_HEADER, "value": keyring.get_password(PLACE, DOOR)}}
        found = _data(client.patch(f"/rest/credentials/{found['id']}", json=body) if found else client.post("/rest/credentials", json=body))
    return {"id": found["id"], "name": DOOR}


def _guard(client: httpx.Client, nodes: list[dict[str, Any]], fresh: bool) -> list[dict[str, Any]]:
    """外部触发一律要口令；从模板新建的各用各的地址。"""
    out = []
    for n in nodes:
        if n["type"] == "n8n-nodes-base.webhook":
            path = f"{n['parameters'].get('path') or 'call'}-{secrets.token_hex(3)}" if fresh else n["parameters"].get("path")
            n = {**n, "webhookId": path, "parameters": {**n["parameters"], "path": path, "authentication": "headerAuth"}, "credentials": {"httpHeaderAuth": _door(client)}}
        out.append(n)
    return out


def _known(client: httpx.Client) -> set[str]:
    return {n["name"] for n in client.get("/types/nodes.json", timeout=90).raise_for_status().json()}


@router.get("/door")
def flow_door():
    with _n8n() as client:
        _door(client)
    return {"header": DOOR_HEADER, "key": keyring.get_password(PLACE, DOOR)}


class FlowMakeReq(BaseModel):
    template: str = ""
    want: str = Field(default="", max_length=100_000)
    flow_id: str = ""  # 写了就是改这一个
    flow: dict[str, Any] | None = None  # 看过改动、点了确定，或者从文件导入


def _write(want: str, old: dict[str, Any] | None, known: set[str]) -> dict[str, Any]:
    d = production.director("flows")
    cfg = load_config("flows.json")
    prompt = d.question("flow_write", {"now": old, "examples": [t["flow"] for t in _templates()]}, want, nodes="、".join(n for n in cfg["nodes"] if n in known))
    cwd = settings.resolved_data_dir() / "director" / "flows"
    cwd.mkdir(parents=True, exist_ok=True)
    answer = d.consult("flow_write", prompt, cwd)
    for _ in range(d.cfg["repair_rounds"]):
        try:
            _check(answer["flow"], known)
            return answer
        except ValueError as exc:
            answer = d.consult("flow_write", f"{prompt}\n\n你上一次写的：\n{json.dumps(answer, ensure_ascii=False)}\n\n问题：{exc}。改好后整份交回。", cwd)
    _check(answer["flow"], known)
    return answer


def _changes(old: dict[str, Any] | None, new: dict[str, Any]) -> list[dict[str, str]]:
    was, now = ({n["name"]: n for n in f["nodes"]} if f else {} for f in (old, new))
    differs = lambda n: any(was[n].get(k) != now[n].get(k) for k in ("type", "parameters")) or (old or {})["connections"].get(n) != new["connections"].get(n)  # noqa: E731
    return [*({"do": "加上", "step": n} for n in now if n not in was), *({"do": "去掉", "step": n} for n in was if n not in now), *({"do": "改动", "step": n} for n in now if n in was and differs(n))]


@router.post("")
def make_flow(req: FlowMakeReq):
    """用模板建、说一句话让 AI 写或改、从文件导入。优先走官方 n8n Public REST API `/api/v1/workflows`。"""
    if (api_key := _n8n_api_key()) and not req.want:
        flow = req.flow or next((t["flow"] for t in _templates() if t["id"] == req.template), None)
        if flow is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这个模板"})
        body = {"name": flow.get("name") or "新流程", "nodes": flow["nodes"], "connections": flow["connections"], "settings": flow.get("settings") or {"executionOrder": "v1"}}
        try:
            with _n8n_public(api_key) as client:
                saved = _data(client.put(f"/api/v1/workflows/{req.flow_id}", json=body) if req.flow_id else client.post("/api/v1/workflows", json=body))
        except httpx.HTTPError as exc:
            raise HTTPException(status_code=503, detail={"code": "flows_offline", "message": f"n8n Public API 不可用：{exc}"}) from exc
        return {**_card(saved), "api_mode": "public_v1"}
    with _n8n() as client:
        old = _data(client.get(f"/rest/workflows/{req.flow_id}")) if req.flow_id else None
        if req.want:
            try:
                answer = _write(req.want, old and {k: old[k] for k in ("name", "nodes", "connections")}, _known(client))
            except (jsonschema.ValidationError, DirectorError, ValueError) as exc:
                raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": f"流程没写成：{getattr(exc, 'message', exc)}"[:500]}) from exc
            return {"say": answer["say"], "flow": answer["flow"], "changes": _changes(old, answer["flow"])}
        flow = req.flow or next((t["flow"] for t in _templates() if t["id"] == req.template), None)
        if flow is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这个模板"})
        try:
            _check(flow, _known(client))
        except (ValueError, KeyError) as exc:
            raise HTTPException(status_code=422, detail={"code": "flow_invalid", "message": f"这个流程用不了：{exc}"}) from exc
        body = {"name": flow.get("name") or "新流程", "nodes": _guard(client, flow["nodes"], bool(req.template)), "connections": flow["connections"], "settings": flow.get("settings") or {"executionOrder": "v1"}}
        saved = _data(client.patch(f"/rest/workflows/{req.flow_id}", json={**body, "versionId": old["versionId"]}) if old else client.post("/rest/workflows", json=body))
    return _card(saved)


# —— 供 n8n 里的“叙光”节点用 ——
@router.get("/projects")
def flow_projects(db: Session = Depends(get_db)):
    return {"items": [{"name": "只放进素材库", "value": "library"}, *({"name": p.title, "value": p.id} for p in db.scalars(select(ProjectModel).order_by(desc(ProjectModel.updated_at)).limit(1000)) if "trashed_at" not in (p.settings or {}))]}


@router.get("/projects/{project_id}")
def flow_project(project_id: str, db: Session = Depends(get_db)):
    project = db.get(ProjectModel, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = select(func.count()).select_from(ShotModel).where(ShotModel.project_id == project_id)
    run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == project_id).order_by(desc(WorkflowRunModel.created_at)).limit(1))
    return {"project_id": project.id, "title": project.title, "shots": db.scalar(shots), "shots_ready": db.scalar(shots.where(ShotModel.status == "generated")), "state": run.state if run else None, "asset_id": (run.outputs or [None])[0] if run else None}


@router.get("/models")
def flow_models():
    extra = load_config("flows.json")["models"]
    return {"items": [{"name": m["label"], "value": m["id"]} for m in [*_models(load_config("canvas.json")), *extra]]}


class FilmReq(BaseModel):
    project_id: str = ""
    title: str = ""
    prompt: str = ""
    aspect: str = ""  # 画幅和时长不写，就用设置里的默认
    seconds: float | None = Field(default=None, gt=0)
    key: str = ""


def _film(db: Session, run: WorkflowRunModel) -> dict[str, Any]:
    glance = activity.glance(db, run)
    return {"run_id": run.id, "project_id": run.project_id, "state": run.state, "percent": glance["percent"], "saying": glance.get("saying"), "asset_id": (run.outputs or [None])[0]}


@router.post("/films")
async def flow_film(req: FilmReq, db: Session = Depends(get_db)):
    """无人值守地做一部：分镜不停下来等人确认。"""
    done = check_idempotency(db, "flow_film", req.key or None, req.model_dump())
    last = db.get(WorkflowRunModel, done["run_id"]) if done else None
    if last and last.state not in {"FAILED", "CANCELED"}:
        return _film(db, last)
    # 上一次没做成又来叫：接着那部片子做，不另开一部
    project = db.get(ProjectModel, last.project_id if last else req.project_id) if last or req.project_id else None
    if project is None:
        if not req.prompt.strip():
            raise HTTPException(status_code=422, detail={"code": "empty", "message": "先写清楚想做什么片子"})
        project = production.create_project(db, req.title or req.prompt[:20], req.prompt, settings={**({"aspect": req.aspect} if req.aspect else {}), **({"duration_seconds": req.seconds} if req.seconds else {}), "confirm_storyboard_before_generate": False})
        db.commit()
    run = await production.start_run(db, project, {"mode": "auto"})
    out = _film(db, run)
    if last is None:
        save_idempotency(db, "flow_film", req.key or None, req.model_dump(), out)
    db.commit()
    return out


@router.get("/films/{run_id}/wait")
async def wait_film(run_id: str):
    """做完马上回；没做完最多等一阵回一次现状，流程会接着等。"""
    until = time.monotonic() + 50
    while True:
        with dbm.SessionLocal() as db:
            run = db.get(WorkflowRunModel, run_id)
            if run is None:
                raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这次制作"})
            if run.state in {"SUCCEEDED", "FAILED", "CANCELED"} or time.monotonic() > until:
                return _film(db, run)
        await asyncio.sleep(1)


class TriggerEventReq(BaseModel):
    event_id: str = Field(min_length=1, max_length=200)
    timezone: str = "UTC"
    source: str = "inbox"
    payload: dict[str, Any] = Field(default_factory=dict)


def accept_trigger_event(
    db: Session,
    event_id: str,
    *,
    timezone: str = "UTC",
    source: str = "inbox",
    payload: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Unified idempotent event trigger shared by REST endpoint and inbox_watch background task (A27-12)."""
    try:
        tz = ZoneInfo(timezone)
    except ZoneInfoNotFoundError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_timezone", "message": f"不支持的时区：{timezone}"}) from exc
    body = {"event_id": event_id, "timezone": timezone, "source": source, "payload": payload or {}}
    if (cached := check_idempotency(db, "flow_trigger_event", event_id, body)) is not None:
        return {**cached, "deduplicated": True}
    now_local = datetime.now(tz).isoformat()
    ev = emit_event(db, "flow.trigger.accepted", {"event_id": event_id, "source": source, "timezone": timezone, "triggered_at": now_local, "payload": strip_secrets(payload or {})})
    resp = {"event_id": event_id, "event_log_id": ev.id, "source": source, "timezone": timezone, "triggered_at": now_local, "deduplicated": False}
    save_idempotency(db, "flow_trigger_event", event_id, body, resp)
    db.commit()
    return resp


@router.post("/trigger-event")
def trigger_event(req: TriggerEventReq, db: Session = Depends(get_db)):
    """Unified idempotent event trigger with timezone validation & event_id dedup (A27-12)."""
    return accept_trigger_event(db, req.event_id, timezone=req.timezone, source=req.source, payload=req.payload)


class PortableExportReq(BaseModel):
    workflow_id: str | None = None
    workflow: dict[str, Any] | None = None
    referenced_models: list[str] = Field(default_factory=list)
    referenced_custom_nodes: list[str] = Field(default_factory=list)


def export_portable_workflow(req: PortableExportReq, db: Session) -> dict[str, Any]:
    """Export secret-stripped portable workflow package with model/node locks & checksum (A27-14)."""
    wf_data = req.workflow
    wf_version = "1.0.0"
    if wf_data is None and req.workflow_id:
        row = db.get(WorkflowDefModel, req.workflow_id)
        if row is None:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "工作流不存在"})
        wf_data, wf_version = row.schema_data, row.version
    if not isinstance(wf_data, dict):
        raise HTTPException(status_code=422, detail={"code": "missing_workflow", "message": "请提供 workflow_id 或 workflow 模板"})
    sanitized = strip_secrets(wf_data)
    manifest_models = {m["filename"]: m for m in load_model_manifest().get("models", [])}
    node_locks = load_custom_nodes_lock().get("nodes") or {}
    models_out = [
        {"filename": name, "sha256": manifest_models.get(name, {}).get("sha256", ""), "backend": manifest_models.get(name, {}).get("backend", "comfyui")}
        for name in dict.fromkeys(req.referenced_models)
    ]
    nodes_out = [
        {"name": name, "repo": node_locks.get(name, {}).get("repo", ""), "commit": node_locks.get(name, {}).get("commit", "")}
        for name in dict.fromkeys(req.referenced_custom_nodes)
    ]
    bundle_core = {
        "bundle_format": "narralume.portable_workflow.v1",
        "version": wf_version,
        "exported_at": datetime.now(UTC).isoformat(),
        "workflow": sanitized,
        "models": models_out,
        "custom_nodes": nodes_out,
    }
    raw_text = json.dumps(bundle_core, ensure_ascii=False, sort_keys=True)
    if redact_text(raw_text) != raw_text:
        raise HTTPException(status_code=422, detail={"code": "secret_leak_blocked", "message": "导出包仍包含敏感凭据片段，已拦截导出"})
    return {**bundle_core, "checksum_sha256": canonical_sha256(bundle_core)}


def import_portable_workflow(bundle: dict[str, Any], db: Session, *, dry_run: bool = True) -> dict[str, Any]:
    """Verify checksum & dependencies for a portable workflow bundle; dry_run skips DB writes (A27-14)."""
    expected_sha = str(bundle.get("checksum_sha256") or "").lower()
    core = {k: v for k, v in bundle.items() if k != "checksum_sha256"}
    if not expected_sha or canonical_sha256(core) != expected_sha:
        raise HTTPException(status_code=422, detail={"code": "checksum_mismatch", "message": "可移植包校验和不匹配，拒绝导入"})
    known_models = {m["filename"] for m in load_model_manifest().get("models", [])}
    approved_nodes = load_custom_nodes_lock().get("nodes") or {}
    missing_models = [m["filename"] for m in bundle.get("models") or [] if m.get("filename") not in known_models]
    unapproved_nodes = [
        n["name"]
        for n in bundle.get("custom_nodes") or []
        if n.get("name") not in approved_nodes or (n.get("commit") and approved_nodes[n["name"]].get("commit") != n["commit"])
    ]
    wf_digest = canonical_sha256(bundle.get("workflow") or {})
    existing = db.scalar(select(WorkflowDefModel).where(WorkflowDefModel.digest == wf_digest))
    report = {
        "dry_run": dry_run,
        "checksum_ok": True,
        "missing_models": missing_models,
        "unapproved_custom_nodes": unapproved_nodes,
        "already_exists": existing is not None,
        "imported_workflow_id": existing.id if existing else None,
    }
    if dry_run:
        return report
    if unapproved_nodes:
        raise HTTPException(status_code=422, detail={"code": "unapproved_custom_nodes", "message": f"包含未授权或提交不符的自定义节点：{unapproved_nodes}"})
    if existing is None:
        wf = WorkflowDefModel(version=str(bundle.get("version") or "1.0.0"), schema_data=strip_secrets(bundle.get("workflow") or {}), digest=wf_digest)
        db.add(wf)
        db.commit()
        report["imported_workflow_id"] = wf.id
    return report


@router.post("/portable/export")
def flows_portable_export(req: PortableExportReq, db: Session = Depends(get_db)):
    return export_portable_workflow(req, db)


@router.post("/portable/import")
def flows_portable_import(bundle: dict[str, Any], dry_run: bool = Query(default=True), db: Session = Depends(get_db)):
    return import_portable_workflow(bundle, db, dry_run=dry_run)


@router.get("/projects/{project_id}/quality-gate")
def flow_project_quality_gate(project_id: str, db: Session = Depends(get_db)):
    return flow_ops.evaluate_project_quality_gate(db, project_id)


class FlowBatchCreateReq(BaseModel):
    project_id: str
    workflow_id: str = Field(min_length=1, max_length=200)
    items: list[dict[str, Any]] = Field(min_length=1, max_length=500)
    max_concurrency: int = Field(default=4, ge=1, le=32)
    idempotency_key: str | None = None


@router.post("/batches")
async def create_flow_batch(req: FlowBatchCreateReq, db: Session = Depends(get_db)):
    if (cached := check_idempotency(db, "flow_batch", req.idempotency_key, req.model_dump())) is not None:
        return cached
    if req.project_id not in {"library", "desk"} and db.get(ProjectModel, req.project_id) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    now_iso = datetime.now(UTC).isoformat()
    entries = [{"item_id": str(r.get("item_id") or f"item-{i:03d}"), "index": i, "payload": r, "state": "queued", "attempts": 0, "error": None, "output": None, "updated_at": now_iso} for i, r in enumerate(req.items, 1)]
    batch = FlowBatchModel(project_id=req.project_id, workflow_id=req.workflow_id, max_concurrency=req.max_concurrency, state="queued", items=entries)
    flow_ops.rebalance_batch(batch)
    db.add(batch)
    db.flush()
    emit_event(db, "flow.batch.created", {"batch_id": batch.id, "workflow_id": batch.workflow_id, "total": len(entries), "max_concurrency": batch.max_concurrency}, project_id=req.project_id)
    try:
        await production.orchestrator.start_flow_batch(batch.id, [e["item_id"] for e in entries], batch.max_concurrency)
    except (OrchestratorUnavailable, RPCError) as exc:
        db.rollback()
        raise production.unavailable(exc) from exc
    resp = {**flow_ops.serialize_batch(batch), "temporal_dispatched": True}
    save_idempotency(db, "flow_batch", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


@router.get("/batches/{batch_id}")
def get_flow_batch(batch_id: str, db: Session = Depends(get_db)):
    if (batch := db.get(FlowBatchModel, batch_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "批处理记录不存在"})
    return flow_ops.serialize_batch(batch)


class FlowBatchItemUpdateReq(BaseModel):
    state: Literal["succeeded", "failed"]
    error: str | None = None
    output: dict[str, Any] | None = None


@router.patch("/batches/{batch_id}/items/{item_id}", include_in_schema=False)
def update_flow_batch_item(batch_id: str, item_id: str, req: FlowBatchItemUpdateReq, db: Session = Depends(get_db)):
    return flow_ops.update_batch_item(db, batch_id, item_id, state=req.state, error=req.error, output=req.output)


@router.post("/batches/{batch_id}/items/{item_id}/retry", include_in_schema=False)
def retry_flow_batch_item(batch_id: str, item_id: str, db: Session = Depends(get_db)):
    return flow_ops.update_batch_item(db, batch_id, item_id, state="queued", error=None, retry_only=True)


class FlowInvalidateReq(BaseModel):
    project_id: str
    changed_node_ids: list[str] = Field(min_length=1, max_length=500)
    reason: str = Field(default="upstream_node_changed", max_length=300)
    apply_stale_markers: bool = True


@router.post("/invalidate")
def flow_invalidate(req: FlowInvalidateReq, db: Session = Depends(get_db)):
    return flow_ops.compute_invalidation(db, req.project_id, req.changed_node_ids, reason=req.reason, apply_stale_markers=req.apply_stale_markers)


class FlowScheduleCreateReq(BaseModel):
    project_id: str = "library"
    workflow_id: str = Field(min_length=1, max_length=200)
    name: str = Field(default="", max_length=120)
    cron: str = Field(min_length=9, max_length=100)
    timezone: str = Field(default="UTC", max_length=64)
    overlap_policy: Literal["skip", "queue", "cancel_previous"] = "skip"
    enabled: bool = True
    inputs: dict[str, Any] = Field(default_factory=dict)


@router.post("/schedules")
async def create_flow_schedule(req: FlowScheduleCreateReq, db: Session = Depends(get_db)):
    sched = flow_ops.create_schedule(db, **req.model_dump(), commit=False)
    temporal_registered = False
    if req.enabled:
        try:
            await production.orchestrator.upsert_cron_schedule(sched["schedule_id"], sched["cron"], sched["timezone"], sched["temporal_overlap_policy"])
            temporal_registered = True
        except (OrchestratorUnavailable, RPCError) as exc:
            db.rollback()
            raise production.unavailable(exc) from exc
    db.commit()
    return {**sched, "temporal_registered": temporal_registered}


@router.get("/schedules")
def list_flow_schedules(project_id: str | None = None, db: Session = Depends(get_db)):
    stmt = select(FlowScheduleModel).order_by(desc(FlowScheduleModel.created_at))
    rows = db.scalars((stmt.where(FlowScheduleModel.project_id == project_id) if project_id else stmt).limit(200)).all()
    return {"items": [flow_ops.serialize_schedule(r) for r in rows]}


@router.delete("/schedules/{schedule_id}")
async def delete_flow_schedule(schedule_id: str, db: Session = Depends(get_db)):
    if (row := db.get(FlowScheduleModel, schedule_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "定时排程不存在"})
    pid = row.project_id
    try:
        temporal_deleted = await production.orchestrator.delete_schedule(schedule_id)
    except (OrchestratorUnavailable, RPCError) as exc:
        raise production.unavailable(exc) from exc
    db.delete(row)
    emit_event(db, "flow.schedule.deleted", {"schedule_id": schedule_id, "temporal_deleted": temporal_deleted}, project_id=pid)
    db.commit()
    return {"deleted": schedule_id, "temporal_deleted": temporal_deleted}
