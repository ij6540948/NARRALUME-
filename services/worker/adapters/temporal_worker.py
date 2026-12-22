"""Temporal durable worker runner for NARRALUME GPU & Aux nodes.

Connects to master controller's Docker/PostgreSQL Temporal Server and listens exclusively
on the hardware-isolated task queue (`narralume-video-50xx` or `narralume-aux-3050`).
"""
from __future__ import annotations

from datetime import timedelta
from typing import Any

from temporalio import activity, workflow
from temporalio.client import Client as TemporalClient
from temporalio.worker import Worker

from .engine_bridge import build_blackwell_comfyui_workflow, probe_loopback_comfyui
from .gpu_discovery import probe_local_hardware


@activity.defn(name="narralume_execute_isolated_job")
async def execute_isolated_job(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute one hardware-isolated media/generation activity on this worker node."""
    hw = probe_local_hardware()
    kind = str(payload.get("kind", ""))
    pool = hw["pool"]
    if pool == "aux_cuda" and kind.startswith("video."):
        raise PermissionError("RTX 3050 8GB strictly refuses all video generation activities")
    if pool == "video" and kind.startswith(("asr.", "ocr.", "audio.", "trend.", "agent.")):
        raise PermissionError("RTX 50-series 16GB video pool strictly refuses non-visual chores")
    if pool == "video":
        comfy = probe_loopback_comfyui()
        if not comfy["reachable"]:
            return {"status": "WAITING_DEVICE", "reason": f"ComfyUI loopback unreachable at {comfy['url']}", "pool": pool}
        wf = build_blackwell_comfyui_workflow(prompt=str(payload.get("prompt", "")))
        return {"status": "READY_FOR_COMFYUI", "pool": pool, "workflow_nodes": len(wf)}
    return {"status": "READY_AUX", "pool": pool, "kind": kind}


@workflow.defn(name="NarralumeProductionWorkflow")
class NarralumeProductionWorkflow:
    @workflow.run
    async def run(self, payload: dict[str, Any]) -> dict[str, Any]:
        return await workflow.execute_activity(
            execute_isolated_job,
            payload,
            start_to_close_timeout=timedelta(minutes=15),
        )


async def run_temporal_worker(temporal_address: str, namespace: str = "default") -> None:
    """Start a production Temporal Worker pinned to this machine's NVML hardware queue."""
    hw = probe_local_hardware()
    queue = hw["task_queue"]
    client = await TemporalClient.connect(temporal_address, namespace=namespace)
    worker = Worker(
        client,
        task_queue=queue,
        workflows=[NarralumeProductionWorkflow],
        activities=[execute_isolated_job],
    )
    await worker.run()
