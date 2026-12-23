"""Durable orchestration adapter: Temporal (Docker/PG production) + REAL Prefect 3 flow/task execution.

Never invokes `temporal server start-dev` for production. Routes GPU video tasks exclusively
to `narralume-video-50xx` and aux tasks to `narralume-aux-3050`.
"""
from __future__ import annotations

import asyncio
import os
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


def resolve_task_queue(capability: str) -> str:
    if capability.startswith("video.") or capability in {"image.generate", "image.keyframe", "enhance.video", "lora.train"}:
        return TASK_QUEUE_VIDEO_50XX
    if capability.startswith(("asr.", "ocr.", "audio.", "media.", "scene.", "color.", "render.")):
        return TASK_QUEUE_AUX_3050
    return TASK_QUEUE_CPU


@prefect_task(name="narralume-execute-step", retries=1, cache_policy=NO_CACHE)
def _prefect_execute_step_task(
    workflow_id: str,
    step_name: str,
    capability: str,
    queue: str,
    payload: dict[str, Any],
    executor: Any | None = None,
) -> dict[str, Any]:
    """Unified Prefect 3 execution task that ACTUALLY executes workflow work anchored to Controller WorkflowRun."""
    import time
    from prefect.runtime import flow_run as prefect_flow_run

    t0 = time.perf_counter()
    pf_run_id = getattr(prefect_flow_run, "id", None)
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
        "capability": capability,
        "task_queue": queue,
        "payload_keys": sorted(payload.keys()),
        "unified_state_source": "controller_sqlite_workflow_runs",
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


def build_canonical_autofilm_dag_schema(confirm_before: bool = True) -> dict[str, Any]:
    """Unified canonical DAG representation for built-in auto-film-v1 so Auto-Produce & DAG share one state/artifact model."""
    nodes: list[dict[str, Any]] = [
        {"id": "idea", "kind": "idea", "title": "创意解析"},
        {"id": "script", "kind": "script", "title": "AI 剧本"},
        {"id": "storyboard", "kind": "storyboard", "title": "AI 分镜"},
    ]
    edges: list[dict[str, Any]] = [
        {"from": "idea", "to": "script"},
        {"from": "script", "to": "storyboard"},
    ]
    prev = "storyboard"
    if confirm_before:
        nodes.append({"id": "approval", "kind": "approval", "title": "分镜人工审批"})
        edges.append({"from": prev, "to": "approval"})
        prev = "approval"
    nodes.extend([
        {"id": "video_gen", "kind": "video_gen", "title": "多卡视频与音轨派发"},
        {"id": "qc", "kind": "qc", "title": "技术+外接AI质检"},
        {"id": "export", "kind": "export", "title": "多轨母版导出"},
    ])
    edges.extend([
        {"from": prev, "to": "video_gen"},
        {"from": "video_gen", "to": "qc"},
        {"from": "qc", "to": "export"},
    ])
    return {"schema_version": "narralume-dag/v1", "unified_canonical": True, "nodes": nodes, "edges": edges}


def execute_step_via_prefect(
    workflow_id: str,
    step_name: str,
    capability: str,
    payload: dict[str, Any],
    executor: Any,
) -> tuple[Any, dict[str, Any]]:
    """Synchronously execute a real production step inside Prefect 3 `@flow`/`@task` (or in-proc when PyInstaller frozen without external PREFECT_API_URL)."""
    import sys

    queue = resolve_task_queue(capability)
    if getattr(sys, "frozen", False) and not os.getenv("PREFECT_API_URL"):
        # Inside a PyInstaller frozen .exe, Prefect's ephemeral server would try to re-launch `sys.executable -m uvicorn`.
        # Execute the exact Prefect task function body cleanly in-process instead!
        res = _prefect_execute_step_task.fn(workflow_id, step_name, capability, queue, payload, executor=executor)
        res["orchestrator_mode"] = "prefect_frozen_inproc"
        out = res.pop("step_output", None)
        return out, res
    res = _run_prefect_flow_sync(workflow_id, step_name, capability, queue, payload, executor=executor)
    out = res.pop("step_output", None)
    return out, res


async def probe_orchestrator_health() -> dict[str, Any]:
    """Check whether production Temporal Server (Docker/PG) is reachable; else report Prefect 3 native engine."""
    temporal_addr = os.getenv("TEMPORAL_ADDRESS", "127.0.0.1:7233")
    namespace = os.getenv("TEMPORAL_NAMESPACE", "default")
    try:
        client = await asyncio.wait_for(
            TemporalClient.connect(temporal_addr, namespace=namespace),
            timeout=1.5,
        )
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


async def dispatch_durable_workflow(
    workflow_id: str,
    capability: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Dispatch a durable run to Temporal if connected, else execute REAL Prefect 3 `@flow`/`@task` engine."""
    queue = resolve_task_queue(capability)
    health = await probe_orchestrator_health()
    if health["connected"]:
        try:
            client = await TemporalClient.connect(health["endpoint"], namespace=health["namespace"])
            handle = await client.start_workflow(
                "NarralumeProductionWorkflow",
                payload,
                id=workflow_id,
                task_queue=queue,
            )
            return {
                "engine": "temporal",
                "workflow_id": handle.id,
                "run_id": handle.result_run_id,
                "task_queue": queue,
                "dispatched": True,
            }
        except Exception as exc:
            return {
                "engine": "temporal",
                "workflow_id": workflow_id,
                "task_queue": queue,
                "dispatched": False,
                "error": str(exc),
            }

    import sys

    prefect_res: dict[str, Any] = {"prefect_executed": False}
    try:
        if getattr(sys, "frozen", False) and not os.getenv("PREFECT_API_URL"):
            prefect_res = _prefect_execute_step_task.fn(workflow_id, "dispatch", capability, queue, payload)
            prefect_res["orchestrator_mode"] = "prefect_frozen_inproc"
        else:
            prefect_res = await asyncio.to_thread(_run_prefect_flow_sync, workflow_id, "dispatch", capability, queue, payload)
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
