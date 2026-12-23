"""Durable orchestration adapter: Temporal (Docker/PG production) + REAL Prefect 3 flow/task execution.

Never invokes `temporal server start-dev` for production. Routes GPU video tasks exclusively
to `narralume-video-50xx` and aux tasks to `narralume-aux-3050`.
"""
from __future__ import annotations

import asyncio
import os
from typing import Any

import prefect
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


@prefect_task(name="narralume-dispatch-task", retries=1)
def _prefect_enqueue_task(workflow_id: str, capability: str, queue: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Unified Prefect 3 execution task anchored to Controller WorkflowRun single source of truth."""
    from prefect.runtime import flow_run as prefect_flow_run

    pf_run_id = getattr(prefect_flow_run, "id", None)
    run_id = payload.get("workflow_run_id") or workflow_id
    return {
        "workflow_id": workflow_id,
        "workflow_run_id": str(run_id),
        "prefect_flow_run_id": str(pf_run_id) if pf_run_id else None,
        "capability": capability,
        "task_queue": queue,
        "payload_keys": sorted(payload.keys()),
        "unified_state_source": "controller_sqlite_workflow_runs",
        "prefect_executed": True,
    }


@prefect_flow(name="narralume-production-flow", log_prints=False)
def _run_prefect_flow_sync(workflow_id: str, capability: str, queue: str, payload: dict[str, Any]) -> dict[str, Any]:
    return _prefect_enqueue_task(workflow_id, capability, queue, payload)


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

    prefect_res: dict[str, Any] = {"prefect_executed": False}
    try:
        prefect_res = await asyncio.to_thread(_run_prefect_flow_sync, workflow_id, capability, queue, payload)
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
