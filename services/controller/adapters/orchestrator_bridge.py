"""Crash-recoverable durable orchestration adapter strictly on Temporal (`temporalio`) / optional Prefect 3."""
from __future__ import annotations

import asyncio, atexit, json, os, sys, tempfile, threading, time, uuid
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any, Callable

import temporalio
from temporalio import activity, workflow
from temporalio.client import Client as TemporalClient
from temporalio.common import RetryPolicy
from temporalio.worker import Worker

TASK_QUEUE_VIDEO_50XX = "narralume-video-50xx"
TASK_QUEUE_AUX_3050 = "narralume-aux-3050"
TASK_QUEUE_CPU = "narralume-cpu-control"
_ALL_QUEUES = (TASK_QUEUE_VIDEO_50XX, TASK_QUEUE_AUX_3050, TASK_QUEUE_CPU)

DurableHandler = Callable[[dict[str, Any], int], dict[str, Any]]
_DURABLE_HANDLERS: dict[str, DurableHandler] = {}


def register_durable_handler(name: str, fn: DurableHandler) -> None:
    _DURABLE_HANDLERS[name] = fn


def _handle_validate_dispatch(payload: dict[str, Any], attempt: int) -> dict[str, Any]:
    from adapters.route_admission import allowed_pools_for_task
    cap = str(payload.get("capability") or "video.generate")
    return {"validated": True, "attempt": attempt, "capability": cap, "allowed_pools": allowed_pools_for_task(cap), "keys": sorted(payload.keys())}


def _handle_dag_run_node(payload: dict[str, Any], attempt: int) -> dict[str, Any]:
    from adapters.asset_vault import AssetVault
    from adapters.dag_engine import _run_node_action
    from narralume_controller.config import settings
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ProjectModel, WorkflowDefModel, WorkflowRunModel
    run_id, nid, prior_attempts = str(payload["workflow_run_id"]), str(payload["node_id"]), int(payload.get("prior_attempts", 0))
    with SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        wf_def = db.get(WorkflowDefModel, run.workflow_id) if run else None
        proj = db.get(ProjectModel, run.project_id) if run else None
        if not run or not wf_def or not proj:
            raise RuntimeError(f"WorkflowRun/Def/Project `{run_id}` missing during durable Temporal replay")
        node = next((n for n in ((wf_def.schema_data or {}).get("nodes") or []) if str(n.get("id")) == nid), None)
        if not node:
            raise RuntimeError(f"DAG node `{nid}` missing from workflow `{wf_def.id}`")
        outs = dict(run.outputs or {})
        node_outputs, node_job_ids = dict(outs.get("node_outputs") or {}), dict(outs.get("node_job_ids") or {})
        ctx = {"inputs": run.inputs or {}, "nodes": node_outputs, "project": {"id": proj.id, "title": proj.title, "settings": proj.settings or {}}}
        n_state, n_out = _run_node_action(db, proj, wf_def, run, AssetVault(settings.resolved_data_dir() / "vault"), node, ctx, node_outputs, node_job_ids, prior_attempts + attempt)
        db.commit()
        return {"node_state": n_state, "node_output": n_out, "node_job_ids": list(node_job_ids.get(nid) or [])}


def _handle_autofilm_preproduction(payload: dict[str, Any], attempt: int) -> dict[str, Any]:
    from adapters.auto_pipeline import execute_auto_preproduction
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ProjectModel, WorkflowRunModel
    with SessionLocal() as db:
        run = db.get(WorkflowRunModel, str(payload["workflow_run_id"]))
        proj = db.get(ProjectModel, str(payload["project_id"])) if run else None
        if not run or not proj:
            raise RuntimeError("Missing run/project for autofilm.preproduction")
        steps = execute_auto_preproduction(db, proj, run)
        run.steps = steps
        db.commit()
        return {"steps": steps}


def _handle_autofilm_dispatch_jobs(payload: dict[str, Any], attempt: int) -> dict[str, Any]:
    from adapters.auto_pipeline import dispatch_auto_generation_jobs
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ProjectModel, WorkflowRunModel
    with SessionLocal() as db:
        run = db.get(WorkflowRunModel, str(payload["workflow_run_id"]))
        proj = db.get(ProjectModel, str(payload["project_id"])) if run else None
        if not run or not proj:
            raise RuntimeError("Missing run/project for autofilm.dispatch_jobs")
        disp = dispatch_auto_generation_jobs(db, proj, run)
        db.commit()
        return disp


def _handle_dag_frontier(payload: dict[str, Any], attempt: int) -> dict[str, Any]:
    from adapters.dag_engine import execute_dag_frontier
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ProjectModel, WorkflowDefModel, WorkflowRunModel
    with SessionLocal() as db:
        run = db.get(WorkflowRunModel, str(payload["workflow_run_id"]))
        wf_def = db.get(WorkflowDefModel, str(payload["workflow_id"])) if run else None
        proj = db.get(ProjectModel, str(payload["project_id"])) if run else None
        if not run or not wf_def or not proj:
            raise RuntimeError("Missing run/wf_def/project for dag.frontier")
        res = execute_dag_frontier(db, proj, wf_def, run)
        db.commit()
        return res


for _hname, _hfn in (("noop", _handle_validate_dispatch), ("dag.validate_dispatch", _handle_validate_dispatch), ("dag.run_node", _handle_dag_run_node), ("autofilm.preproduction", _handle_autofilm_preproduction), ("autofilm.dispatch_jobs", _handle_autofilm_dispatch_jobs), ("dag.frontier", _handle_dag_frontier)):
    register_durable_handler(_hname, _hfn)


@dataclass
class _StepInput:
    handler_name: str
    workflow_id: str
    step_name: str
    capability: str
    payload_json: str
    max_retries: int


@activity.defn(name="narralume_execute_dag_step")
async def _temporal_execute_step_activity(inp: _StepInput) -> dict[str, Any]:
    attempt, handler = int(activity.info().attempt), _DURABLE_HANDLERS.get(inp.handler_name)
    if handler is None:
        raise RuntimeError(f"Unknown durable Temporal handler `{inp.handler_name}`")
    t0 = time.perf_counter()
    output = await asyncio.to_thread(handler, json.loads(inp.payload_json or "{}"), attempt)
    return {"step_executed": True, "attempt": attempt, "elapsed_ms": round((time.perf_counter() - t0) * 1000.0, 2), "output_json": json.dumps(output, ensure_ascii=False, default=str)}


@workflow.defn(name="NarralumeStepWorkflow")
class NarralumeStepWorkflow:
    @workflow.run
    async def run(self, inp: _StepInput) -> dict[str, Any]:
        return await workflow.execute_activity(_temporal_execute_step_activity, inp, start_to_close_timeout=timedelta(minutes=20), retry_policy=RetryPolicy(maximum_attempts=max(1, int(inp.max_retries)), initial_interval=timedelta(milliseconds=40), maximum_interval=timedelta(seconds=2), backoff_coefficient=1.5))


def resolve_task_queue(capability: str) -> str:
    if capability.startswith("video.") or capability in {"image.generate", "image.keyframe", "enhance.video", "lora.train"}:
        return TASK_QUEUE_VIDEO_50XX
    if capability.startswith(("asr.", "ocr.", "audio.", "media.", "scene.", "color.", "render.")):
        return TASK_QUEUE_AUX_3050
    return TASK_QUEUE_CPU


def _find_bundled_temporal_cli() -> str | None:
    candidates: list[Path] = [Path(p)] if (p := os.getenv("NARRALUME_TEMPORAL_CLI", "").strip()) else []
    if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
        mp = Path(str(getattr(sys, "_MEIPASS")))
        candidates.extend([*sorted((mp / "bin").glob("temporal*.exe"), reverse=True), mp / "bin" / "temporal.exe", mp / "temporal.exe"])
    candidates.extend(sorted(Path(tempfile.gettempdir()).glob("temporal-sdk-python-*.exe"), reverse=True))
    return next((str(c) for c in candidates if c.is_file()), None)


class _TemporalRuntimeManager:
    """Singleton background Temporal loop hosting official Temporal Server + isolated stateless Workers."""

    def __init__(self) -> None:
        self._lock, self._loop, self._client = threading.Lock(), None, None
        self._mode, self._endpoint, self._starting = "uninitialized", "", False
        self._ready, self._error, self._stop_evt, self._done = threading.Event(), None, None, threading.Event()

    def shutdown(self) -> None:
        if self._loop and self._stop_evt and not self._loop.is_closed():
            try:
                self._loop.call_soon_threadsafe(self._stop_evt.set)
                self._done.wait(timeout=8.0)
            except Exception:
                pass

    def ensure_started(self) -> tuple[asyncio.AbstractEventLoop, TemporalClient, str, str]:
        with self._lock:
            if self._loop and self._client and self._ready.is_set() and not self._error:
                return self._loop, self._client, self._mode, self._endpoint
            if not self._starting:
                self._starting = True
                self._ready.clear()
                self._error = None
                threading.Thread(target=self._thread_main, name="narralume-temporal-runtime", daemon=True).start()
        if not self._ready.wait(timeout=45.0):
            raise RuntimeError("Timed out waiting for Temporal runtime initialization")
        if self._error is not None:
            raise RuntimeError(f"Temporal runtime failed to start: {self._error}") from self._error
        assert self._loop is not None and self._client is not None
        return self._loop, self._client, self._mode, self._endpoint

    def _thread_main(self) -> None:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        self._loop = loop
        try:
            loop.run_until_complete(self._serve_forever())
        except BaseException as exc:
            with self._lock:
                self._error = exc
                self._starting = False
                self._ready.set()

    async def _serve_forever(self) -> None:
        from adapters.studio_config import load_studio_settings
        from narralume_controller import config as ctrl_config
        from temporalio.testing import WorkflowEnvironment

        orch_cfg = dict(load_studio_settings().get("orchestrator") or {})
        temporal_addr = os.getenv("TEMPORAL_ADDRESS") or str(orch_cfg.get("temporal_address") or "127.0.0.1:7233")
        namespace = os.getenv("TEMPORAL_NAMESPACE") or str(orch_cfg.get("temporal_namespace") or "default")
        allow_dev_fallback = bool(orch_cfg.get("allow_embedded_dev_fallback", False)) or bool(os.getenv("PYTEST_CURRENT_TEST")) or os.getenv("NARRALUME_TEST_MODE") == "1" or os.getenv("NARRALUME_ALLOW_TEMPORAL_DEV") == "1"
        env, client = None, None
        try:
            client = await asyncio.wait_for(TemporalClient.connect(temporal_addr, namespace=namespace), timeout=1.2)
            self._mode, self._endpoint = "temporal_production_pg", temporal_addr
        except Exception as conn_exc:
            if not allow_dev_fallback:
                raise RuntimeError(f"正式 Temporal Server ({temporal_addr}) 未连接，且生产配置禁止静默降级至开发服务器；请前往「设置 → 系统维护」启动正式 Temporal + PostgreSQL 服务 ({conn_exc})") from conn_exc
            db_path = ctrl_config.settings.resolved_data_dir() / "temporal_durable.db"
            db_path.parent.mkdir(parents=True, exist_ok=True)
            env = await WorkflowEnvironment.start_local(namespace=namespace, dev_server_database_filename=str(db_path), dev_server_existing_path=_find_bundled_temporal_cli(), dev_server_log_level="error")
            client, self._mode, self._endpoint = env.client, "temporal_dev_test_only", f"sqlite://{db_path.name}"

        from adapters.temporal_activities import ALL_ACTIVITIES
        from adapters.temporal_workflows import ALL_WORKFLOWS

        self._client, self._stop_evt = client, asyncio.Event()
        workers = [Worker(client, task_queue=q, workflows=[NarralumeStepWorkflow, *ALL_WORKFLOWS], activities=[_temporal_execute_step_activity, *ALL_ACTIVITIES]) for q in _ALL_QUEUES]
        tasks = [asyncio.create_task(w.run()) for w in workers]
        await asyncio.sleep(0.05)
        with self._lock:
            self._starting = False
            self._ready.set()
        try:
            await self._stop_evt.wait()
        finally:
            for t in tasks:
                t.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            if env is not None:
                await env.shutdown()
            self._done.set()


_TEMPORAL_RUNTIME = _TemporalRuntimeManager()
atexit.register(_TEMPORAL_RUNTIME.shutdown)
shutdown_temporal_runtime = _TEMPORAL_RUNTIME.shutdown


def build_canonical_autofilm_dag_schema(confirm_before: bool = True, template_id: str = "pipeline_auto_film_v1") -> dict[str, Any]:
    """Load editable Pipeline DAG template from `config/workflow_templates/` (ZERO hardcoded graphs)."""
    from adapters.studio_config import get_workflow_template

    tpl = get_workflow_template(template_id) or {}
    raw_nodes, raw_edges = list(tpl.get("nodes") or []), list(tpl.get("edges") or [])
    if not raw_nodes:
        raise RuntimeError(f"未找到可编辑工作流模板 `{template_id}`（请检查 config/workflow_templates/）")
    skipped_ids = {str(n["id"]) for n in raw_nodes if (not confirm_before) and n.get("optional_flag") == "confirm_before"}
    nodes = [{k: v for k, v in n.items() if k != "optional_flag"} for n in raw_nodes if str(n["id"]) not in skipped_ids]
    edges, incoming, outgoing = [], {}, {}
    for e in raw_edges:
        fr, to = str(e.get("from")), str(e.get("to"))
        outgoing.setdefault(fr, []).append(to)
        incoming.setdefault(to, []).append(fr)
    for e in raw_edges:
        fr, to = str(e.get("from")), str(e.get("to"))
        if fr not in skipped_ids and to not in skipped_ids:
            edges.append({"from": fr, "to": to})
    for sid in skipped_ids:
        for pred in incoming.get(sid, []):
            for succ in outgoing.get(sid, []):
                if pred not in skipped_ids and succ not in skipped_ids:
                    edges.append({"from": pred, "to": succ})
    return {"schema_version": str(tpl.get("schema_version") or "narralume-dag/v1"), "unified_canonical": True, "template_id": template_id, "nodes": nodes, "edges": edges}


def execute_step_via_temporal(workflow_id: str, step_name: str, capability: str, payload: dict[str, Any], handler_name: str = "dag.validate_dispatch", *, max_retries: int = 1) -> tuple[Any, dict[str, Any]]:
    """Execute one crash-durable step via Temporal stateless Activity + native `RetryPolicy` (or Prefect 3 if configured)."""
    if handler_name not in _DURABLE_HANDLERS:
        raise RuntimeError(f"Unregistered durable Temporal handler `{handler_name}`")
    from adapters.studio_config import load_studio_settings

    if str((load_studio_settings().get("orchestrator") or {}).get("backend") or "temporal").lower() == "prefect3":
        from adapters.prefect_bridge import execute_step_native_prefect3

        return execute_step_native_prefect3(workflow_id, step_name, capability, payload, handler_name, _DURABLE_HANDLERS[handler_name], max_retries=max_retries)
    loop, client, mode, endpoint = _TEMPORAL_RUNTIME.ensure_started()
    queue = resolve_task_queue(capability)
    wf_exec_id = f"narralume-{workflow_id[:16]}-{step_name}-{uuid.uuid4().hex[:8]}"
    payload_json = json.dumps(payload, ensure_ascii=False, default=str)

    async def _run_wf() -> tuple[str, dict[str, Any]]:
        handle = await client.start_workflow(NarralumeStepWorkflow.run, _StepInput(handler_name, str(workflow_id), step_name, capability, payload_json, max(1, int(max_retries))), id=wf_exec_id, task_queue=queue)
        return str(handle.first_execution_run_id or ""), dict((await handle.result()) or {})

    try:
        run_id, act_meta = asyncio.run_coroutine_threadsafe(_run_wf(), loop).result(timeout=120.0)
    except Exception as wf_exc:
        cur: BaseException | None = wf_exc
        while getattr(cur, "__cause__", None) is not None:
            cur = cur.__cause__
        raise RuntimeError(str(cur or wf_exc)) from wf_exc

    out = json.loads(str(act_meta.get("output_json") or "null"))
    meta = {"workflow_id": wf_exec_id, "workflow_run_id": str(payload.get("workflow_run_id") or workflow_id), "step_name": step_name, "handler_name": handler_name, "temporal_workflow_id": wf_exec_id, "temporal_run_id": run_id, "capability": capability, "task_queue": queue, "endpoint": endpoint, "payload_keys": sorted(payload.keys()), "unified_state_source": "temporal_and_controller_sqlite", "orchestrator_mode": "temporal_native", "temporal_mode": mode, "temporal_executed": True, "crash_recoverable_stateless": True, "step_executed": bool(act_meta.get("step_executed", True)), "attempts": int(act_meta.get("attempt") or 1), "elapsed_ms": float(act_meta.get("elapsed_ms") or 0.0)}
    return out, meta


execute_step_via_prefect = execute_step_via_temporal


async def probe_orchestrator_health() -> dict[str, Any]:
    from adapters.studio_config import load_studio_settings

    orch_cfg = dict(load_studio_settings().get("orchestrator") or {})
    backend = str(orch_cfg.get("backend") or "temporal").lower()
    temporal_addr = os.getenv("TEMPORAL_ADDRESS") or str(orch_cfg.get("temporal_address") or "127.0.0.1:7233")
    namespace = os.getenv("TEMPORAL_NAMESPACE") or str(orch_cfg.get("temporal_namespace") or "default")
    try:
        client = await asyncio.wait_for(TemporalClient.connect(temporal_addr, namespace=namespace), timeout=1.0)
        return {"active_engine": "temporal", "configured_backend": backend, "temporal_sdk": temporalio.__version__, "endpoint": temporal_addr, "namespace": namespace, "connected": True, "external_cluster_connected": True, "local_embedded_available": True, "service_client": bool(client.service_client), "task_queues": list(_ALL_QUEUES)}
    except Exception:
        allow_dev = bool(orch_cfg.get("allow_embedded_dev_fallback", False))
        return {"active_engine": "prefect3" if backend == "prefect3" else ("temporal_dev_test_only" if allow_dev else "temporal_production_offline"), "configured_backend": backend, "temporal_sdk": temporalio.__version__, "endpoint": temporal_addr, "namespace": namespace, "connected": False, "external_cluster_connected": False, "allow_embedded_dev_fallback": allow_dev, "temporal_ui_url": str(orch_cfg.get("temporal_ui_url") or "http://127.0.0.1:8233"), "task_queues": list(_ALL_QUEUES)}


async def dispatch_durable_workflow(workflow_id: str, capability: str, payload: dict[str, Any], handler_name: str = "dag.validate_dispatch") -> dict[str, Any]:
    queue = resolve_task_queue(capability)
    try:
        _, meta = await asyncio.to_thread(execute_step_via_temporal, workflow_id, "dispatch", capability, {**payload, "capability": capability}, handler_name)
        return {"engine": meta.get("orchestrator_mode") or "temporal", "temporal_sdk": temporalio.__version__, "workflow_id": meta.get("temporal_workflow_id") or meta.get("workflow_id"), "run_id": meta.get("temporal_run_id") or meta.get("workflow_id"), "task_queue": queue, "dispatched": True, "temporal_executed": bool(meta.get("temporal_executed", True)), "crash_recoverable_stateless": True, "temporal_result": meta}
    except Exception as exc:
        return {"engine": "temporal", "workflow_id": workflow_id, "task_queue": queue, "dispatched": False, "error": str(exc)[:240]}
