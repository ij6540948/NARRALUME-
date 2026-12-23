"""Temporal durable worker runner for NARRALUME GPU & Aux nodes.

Connects to master controller's Docker/PostgreSQL Temporal Server and listens exclusively
on the hardware-isolated task queue (`narralume-video-50xx` or `narralume-aux-3050`),
executing REAL ComfyUI or Aux engine workloads instead of returning stubs.
"""
from __future__ import annotations

import tempfile
from datetime import timedelta
from pathlib import Path
from typing import Any

from temporalio import activity, workflow
from temporalio.client import Client as TemporalClient
from temporalio.worker import Worker

from .aux_engines import execute_aux_task
from .comfy_runner import (
    build_live_image_workflow,
    build_live_video_workflow,
    discover_comfyui,
    submit_and_wait_comfyui,
)
from .gpu_discovery import probe_local_hardware


@activity.defn(name="narralume_execute_isolated_job")
async def execute_isolated_job(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute one real hardware-isolated media/generation activity on this worker node."""
    hw = probe_local_hardware()
    kind = str(payload.get("kind", ""))
    pool = hw["pool"]
    if pool == "aux_cuda" and kind.startswith("video."):
        raise PermissionError("RTX 3050 8GB strictly refuses all video generation activities")
    if pool == "video" and kind.startswith(("asr.", "ocr.", "audio.", "trend.", "agent.", "media.proxy", "render.final")):
        raise PermissionError("RTX 50-series 16GB video pool strictly refuses non-visual chores")
    if pool == "video":
        comfy = discover_comfyui()
        if not comfy["reachable"]:
            return {"status": "WAITING_DEVICE", "reason": f"ComfyUI loopback unreachable at {comfy['url']}", "pool": pool}
        prompt = str(payload.get("prompt", "cinematic film still"))
        if kind in {"image.generate", "image.keyframe"}:
            wf, model_used = build_live_image_workflow(prompt=prompt, catalog=comfy)
        else:
            wf, model_used = build_live_video_workflow(prompt=prompt, catalog=comfy)
        artifacts = submit_and_wait_comfyui(comfy["url"], wf)
        return {
            "status": "SUCCEEDED",
            "pool": pool,
            "model_used": model_used,
            "artifacts": [{"filename": a["filename"], "sha256": a["sha256"], "size": a["size"]} for a in artifacts],
        }
    with tempfile.TemporaryDirectory(prefix="nrlm_temporal_aux_") as tmp:
        inputs = [Path(p) for p in payload.get("input_paths", []) if Path(p).is_file()]
        artifacts = execute_aux_task(kind, payload.get("params") or {}, inputs, Path(tmp))
        return {
            "status": "SUCCEEDED",
            "pool": pool,
            "kind": kind,
            "artifacts": [{"filename": a["filename"], "sha256": a["sha256"], "size": a["size"]} for a in artifacts],
        }


@workflow.defn(name="NarralumeProductionWorkflow")
class NarralumeProductionWorkflow:
    @workflow.run
    async def run(self, payload: dict[str, Any]) -> dict[str, Any]:
        return await workflow.execute_activity(
            execute_isolated_job,
            payload,
            start_to_close_timeout=timedelta(minutes=20),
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
