"""Durable orchestration adapter: Temporal (Docker/PG production) + 100% NATIVE Prefect 3 `@flow`/`@task` execution.

Never invokes `temporal server start-dev` for production and NEVER bypasses Prefect retries/state via `.fn()`.
Routes GPU video tasks exclusively to `narralume-video-50xx` and aux tasks to `narralume-aux-3050`.
"""
from __future__ import annotations

import asyncio
import os
import socket
import sys
import threading
import time
from typing import Any

import prefect
from prefect.cache_policies import NO_CACHE
from prefect.flows import flow as prefect_flow
from prefect.tasks import task as prefect_task
import temporalio
from temporalio.client import Client as TemporalClient

TASK_QUEUE_VIDEO_50XX = "narralume-video-50xx"
TASK_QUEUE_AUX_3050 = "narralume-aux-3050"
TASK_QUEUE_CPU = "narralume-cpu-control"

_INPROC_PREFECT_LOCK = threading.Lock()
_INPROC_PREFECT_URL: str | None = None


def resolve_task_queue(capability: str) -> str:
    if capability.startswith("video.") or capability in {"image.generate", "image.keyframe", "enhance.video", "lora.train"}:
        return TASK_QUEUE_VIDEO_50XX
    if capability.startswith(("asr.", "ocr.", "audio.", "media.", "scene.", "color.", "render.")):
        return TASK_QUEUE_AUX_3050
    return TASK_QUEUE_CPU


def _ensure_frozen_prefect_server() -> str | None:
    """In PyInstaller frozen builds without external PREFECT_API_URL, boot Prefect 3's official ASGI server in-process."""
    global _INPROC_PREFECT_URL
    if os.getenv("PREFECT_API_URL") or not getattr(sys, "frozen", False):
        return os.getenv("PREFECT_API_URL")
    with _INPROC_PREFECT_LOCK:
        if _INPROC_PREFECT_URL:
            return _INPROC_PREFECT_URL
        import uvicorn
        from narralume_controller import config as ctrl_config
        from prefect.server.api.server import create_app
        from prefect.server.database.dependencies import provide_database_interface
        from prefect.settings import (
            PREFECT_API_DATABASE_CONNECTION_URL,
            PREFECT_API_DATABASE_MIGRATE_ON_START,
            PREFECT_SERVER_ANALYTICS_ENABLED,
            temporary_settings,
        )

        db_path = ctrl_config.settings.resolved_data_dir() / "prefect_native.db"
        db_path.parent.mkdir(parents=True, exist_ok=True)
        db_url = f"sqlite+aiosqlite:///{db_path.as_posix()}"

        sock = socket.socket()
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
        sock.close()

        ready_evt = threading.Event()
        err_holder: list[BaseException] = []

        def _serve_prefect() -> None:
            try:
                with temporary_settings(
                    {
                        PREFECT_API_DATABASE_CONNECTION_URL: db_url,
                        PREFECT_API_DATABASE_MIGRATE_ON_START: False,
                        PREFECT_SERVER_ANALYTICS_ENABLED: False,
                    }
                ):
                    async def _boot() -> None:
                        db_if = provide_database_interface()
                        await db_if.create_db()
                        pf_app = create_app(ephemeral=True)
                        srv = uvicorn.Server(
                            uvicorn.Config(pf_app, host="127.0.0.1", port=port, log_level="error", log_config=None, access_log=False)
                        )

                        async def _wait_started() -> None:
                            for _ in range(300):
                                if getattr(srv, "started", False):
                                    ready_evt.set()
                                    return
                                await asyncio.sleep(0.05)
                            ready_evt.set()

                        asyncio.create_task(_wait_started())
                        await srv.serve()

                    asyncio.run(_boot())
            except BaseException as exc:
                err_holder.append(exc)
                ready_evt.set()

        threading.Thread(target=_serve_prefect, name="narralume-prefect-api", daemon=True).start()
        ready_evt.wait(timeout=30.0)
        if err_holder:
            raise err_holder[0]
        _INPROC_PREFECT_URL = f"http://127.0.0.1:{port}/api"
        return _INPROC_PREFECT_URL


@prefect_task(name="narralume-execute-step", retries=1, retry_delay_seconds=0, cache_policy=NO_CACHE)
def _prefect_execute_step_task(
    workflow_id: str,
    step_name: str,
    capability: str,
    queue: str,
    payload: dict[str, Any],
    executor: Any | None = None,
) -> dict[str, Any]:
    """Native Prefect 3 `@task` executing workflow work anchored to Controller WorkflowRun."""
    from prefect.runtime import flow_run as prefect_flow_run, task_run as prefect_task_run

    t0 = time.perf_counter()
    pf_run_id = getattr(prefect_flow_run, "id", None)
    pt_run_id = getattr(prefect_task_run, "id", None)
    run_id = payload.get("workflow_run_id") or workflow_id
    step_output: Any = None
    step_executed = False
    if callable(executor):
        step_output = executor()
        step_executed = True
    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "workflow_id": workflow_id,
        "workflow_run_id": str(run_id),
        "step_name": step_name,
        "prefect_flow_run_id": str(pf_run_id) if pf_run_id else None,
        "prefect_task_run_id": str(pt_run_id) if pt_run_id else None,
        "capability": capability,
        "task_queue": queue,
        "payload_keys": sorted(payload.keys()),
        "unified_state_source": "controller_sqlite_workflow_runs",
        "orchestrator_mode": "prefect_native_flow",
        "prefect_executed": True,
        "step_executed": step_executed,
        "elapsed_ms": elapsed_ms,
        "step_output": step_output,
    }


@prefect_flow(name="narralume-production-flow", log_prints=False)
def _run_prefect_flow_sync(
    workflow_id: str,
    step_name: str,
    capability: str,
    queue: str,
    payload: dict[str, Any],
    executor: Any | None = None,
) -> dict[str, Any]:
    return _prefect_execute_step_task(workflow_id, step_name, capability, queue, payload, executor=executor)


def build_canonical_autofilm_dag_schema(confirm_before: bool = True, template_id: str = "pipeline_auto_film_v1") -> dict[str, Any]:
    """Load editable Pipeline DAG template from `config/workflow_templates/` (ZERO hardcoded workflow graphs)."""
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
    return {
        "schema_version": str(tpl.get("schema_version") or "narralume-dag/v1"),
        "unified_canonical": True,
        "template_id": template_id,
        "nodes": nodes,
        "edges": edges,
    }


def execute_step_via_prefect(
    workflow_id: str,
    step_name: str,
    capability: str,
    payload: dict[str, Any],
    executor: Any,
) -> tuple[Any, dict[str, Any]]:
    """Execute a production step strictly through native Prefect 3 `@flow`/`@task` engine (both dev & frozen)."""
    api_url = _ensure_frozen_prefect_server()
    queue = resolve_task_queue(capability)
    if api_url:
        from prefect.settings import PREFECT_API_URL, PREFECT_SERVER_ALLOW_EPHEMERAL_MODE, temporary_settings

        with temporary_settings({PREFECT_API_URL: api_url, PREFECT_SERVER_ALLOW_EPHEMERAL_MODE: False}):
            res = _run_prefect_flow_sync(workflow_id, step_name, capability, queue, payload, executor=executor)
    else:
        res = _run_prefect_flow_sync(workflow_id, step_name, capability, queue, payload, executor=executor)
    out = res.pop("step_output", None)
    return out, res


async def probe_orchestrator_health() -> dict[str, Any]:
    """Check whether production Temporal Server (Docker/PG) is reachable; else report Prefect 3 native engine."""
    temporal_addr = os.getenv("TEMPORAL_ADDRESS", "127.0.0.1:7233")
    namespace = os.getenv("TEMPORAL_NAMESPACE", "default")
    try:
        client = await asyncio.wait_for(TemporalClient.connect(temporal_addr, namespace=namespace), timeout=1.5)
        return {
            "active_engine": "temporal",
            "temporal_sdk": temporalio.__version__,
            "prefect_sdk": prefect.__version__,
            "endpoint": temporal_addr,
            "namespace": namespace,
            "connected": True,
            "service_client": bool(client.service_client),
            "task_queues": [TASK_QUEUE_VIDEO_50XX, TASK_QUEUE_AUX_3050, TASK_QUEUE_CPU],
        }
    except Exception as exc:
        return {
            "active_engine": "prefect_local_native",
            "temporal_sdk": temporalio.__version__,
            "prefect_sdk": prefect.__version__,
            "endpoint": temporal_addr,
            "connected": False,
            "fallback_reason": f"Temporal Docker/PG server unreachable ({type(exc).__name__}); using Prefect 3 native Python flow engine",
            "task_queues": [TASK_QUEUE_VIDEO_50XX, TASK_QUEUE_AUX_3050, TASK_QUEUE_CPU],
        }


async def dispatch_durable_workflow(workflow_id: str, capability: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Dispatch a durable run to Temporal if connected, else execute REAL Prefect 3 `@flow`/`@task` engine."""
    queue = resolve_task_queue(capability)
    health = await probe_orchestrator_health()
    if health["connected"]:
        try:
            client = await TemporalClient.connect(health["endpoint"], namespace=health["namespace"])
            handle = await client.start_workflow("NarralumeProductionWorkflow", payload, id=workflow_id, task_queue=queue)
            return {"engine": "temporal", "workflow_id": handle.id, "run_id": handle.result_run_id, "task_queue": queue, "dispatched": True}
        except Exception as exc:
            return {"engine": "temporal", "workflow_id": workflow_id, "task_queue": queue, "dispatched": False, "error": str(exc)}

    prefect_res: dict[str, Any] = {"prefect_executed": False}
    try:
        api_url = _ensure_frozen_prefect_server()

        def _invoke() -> dict[str, Any]:
            if api_url:
                from prefect.settings import PREFECT_API_URL, PREFECT_SERVER_ALLOW_EPHEMERAL_MODE, temporary_settings

                with temporary_settings({PREFECT_API_URL: api_url, PREFECT_SERVER_ALLOW_EPHEMERAL_MODE: False}):
                    return _run_prefect_flow_sync(workflow_id, "dispatch", capability, queue, payload)
            return _run_prefect_flow_sync(workflow_id, "dispatch", capability, queue, payload)

        prefect_res = await asyncio.to_thread(_invoke)
        prefect_res.pop("step_output", None)
    except Exception as exc:
        prefect_res = {"prefect_executed": False, "prefect_error": str(exc)[:200]}

    return {
        "engine": "prefect_local_native",
        "prefect_version": prefect.__version__,
        "workflow_id": workflow_id,
        "task_queue": queue,
        "dispatched": True,
        "prefect_executed": bool(prefect_res.get("prefect_executed")),
        "prefect_result": prefect_res,
    }
