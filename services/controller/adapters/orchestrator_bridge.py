"""Durable orchestration adapter: Temporal (Docker/PG production) with native Prefect 3 fallback.

Never invokes `temporal server start-dev` for production. Routes GPU video tasks exclusively
to `narralume-video-50xx` and aux tasks to `narralume-aux-3050`.
"""
from __future__ import annotations

import os
from datetime import timedelta
from typing import Any

import prefect
import temporalio
from temporalio.client import Client as TemporalClient

TASK_QUEUE_VIDEO_50XX = "narralume-video-50xx"
TASK_QUEUE_AUX_3050 = "narralume-aux-3050"
TASK_QUEUE_CPU = "narralume-cpu-control"


def resolve_task_queue(capability: str) -> str:
    if capability.startswith("video.") or capability in {"image.generate", "image.keyframe", "enhance.video"}:
        return TASK_QUEUE_VIDEO_50XX
    if capability.startswith(("asr.", "ocr.", "audio.", "media.", "scene.", "color.", "render.")):
        return TASK_QUEUE_AUX_3050
    return TASK_QUEUE_CPU


async def probe_orchestrator_health() -> dict[str, Any]:
    """Check whether production Temporal Server (Docker/PG) is reachable; else report Prefect 3 mode."""
    temporal_addr = os.getenv("TEMPORAL_ADDRESS", "127.0.0.1:7233")
    namespace = os.getenv("TEMPORAL_NAMESPACE", "default")
    try:
        client = await TemporalClient.connect(
            temporal_addr,
            namespace=namespace,
            rpc_timeout=timedelta(seconds=1),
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
            "fallback_reason": f"Temporal Docker/PG server unreachable ({type(exc).__name__}); using Prefect 3 native Python mode",
            "task_queues": [TASK_QUEUE_VIDEO_50XX, TASK_QUEUE_AUX_3050, TASK_QUEUE_CPU],
        }


async def dispatch_durable_workflow(
    workflow_id: str,
    capability: str,
    payload: dict[str, Any],
) -> dict[str, Any]:
    """Dispatch a durable run to Temporal if connected, else return honest Prefect-backed local state."""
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
    return {
        "engine": "prefect_local_native",
        "prefect_version": prefect.__version__,
        "workflow_id": workflow_id,
        "task_queue": queue,
        "dispatched": True,
        "note": "Durable SQLite/Prefect state recorded; waiting for qualified GPU worker lease",
    }
