"""Temporal durable worker runner for NARRALUME GPU & Aux nodes.

Connects to master controller's Docker/PostgreSQL Temporal Server and listens exclusively
on the hardware-isolated task queue (`narralume-video-50xx` or `narralume-aux-3050`),
executing REAL ComfyUI or Aux engine workloads instead of returning stubs.
"""
from __future__ import annotations

import hashlib
import os
import tempfile
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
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
from .visual_enhance import execute_visual_enhance


def _upload_artifacts_to_controller(artifacts: list[dict[str, Any]], payload: dict[str, Any]) -> list[str]:
    """Persist produced binary artifacts to Master Controller AssetVault before TemporaryDirectory cleanup."""
    ctrl_url = str(payload.get("controller_url") or os.getenv("NARRALUME_CONTROLLER_URL") or "").rstrip("/")
    project_id = str(payload.get("project_id") or "")
    if not ctrl_url or not project_id or not artifacts:
        return []
    headers = {"Authorization": f"Bearer {payload['worker_token']}"} if payload.get("worker_token") else {}
    uploaded_ids: list[str] = []
    with httpx.Client(timeout=120.0, headers=headers) as cli:
        for art in artifacts:
            raw: bytes = art.get("bytes") or b""
            sha = str(art.get("sha256") or hashlib.sha256(raw).hexdigest())
            init = cli.post(
                f"{ctrl_url}/api/v1/assets/uploads",
                json={"sha256": sha, "size": len(raw), "media_type": art.get("mime", "application/octet-stream"), "filename": art.get("filename", "output.bin")},
            )
            init.raise_for_status()
            uid = init.json()["upload_id"]
            chunk_sz = 4 * 1024 * 1024
            for c_idx, off in enumerate(range(0, max(1, len(raw)), chunk_sz)):
                part = raw[off : off + chunk_sz]
                psha = hashlib.sha256(part).hexdigest()
                cli.put(f"{ctrl_url}/api/v1/assets/uploads/{uid}/chunks/{c_idx}", content=part, headers={"x-chunk-sha256": psha}).raise_for_status()
            comm = cli.post(f"{ctrl_url}/api/v1/assets/uploads/{uid}/commit", json={"sha256": sha, "project_id": project_id})
            comm.raise_for_status()
            uploaded_ids.append(str(comm.json()["id"]))
    return uploaded_ids


@activity.defn(name="narralume_execute_isolated_job")
async def execute_isolated_job(payload: dict[str, Any]) -> dict[str, Any]:
    """Execute one real hardware-isolated media/generation activity on this worker node."""
    hw = probe_local_hardware()
    kind = str(payload.get("kind", ""))
    pool = hw["pool"]
    if pool != "video" and kind.startswith("video."):
        raise PermissionError(f"Non-video pool `{pool}` strictly refuses all video generation activities (`{kind}`)")
    if pool == "video" and kind.startswith(("asr.", "ocr.", "audio.", "trend.", "agent.", "media.proxy", "render.final")):
        raise PermissionError("RTX 50-series 16GB video pool strictly refuses non-visual chores")
    if pool == "video":
        comfy = discover_comfyui()
        if not comfy["reachable"]:
            return {"status": "WAITING_DEVICE", "reason": f"ComfyUI loopback unreachable at {comfy['url']}", "pool": pool}
        params = dict(payload.get("params") or {})
        prompt = str(payload.get("prompt") or params.get("prompt") or "cinematic film still")
        seed = int(payload.get("seed") or params.get("seed") or 42)
        if kind in {"image.generate", "image.keyframe"}:
            wf, model_used = build_live_image_workflow(
                prompt=prompt,
                catalog=comfy,
                width=int(params.get("width", 1024)),
                height=int(params.get("height", 576)),
                seed=seed,
                negative_prompt=params.get("negative_prompt"),
                model_override=params.get("model_override"),
            )
        else:
            wf, model_used = build_live_video_workflow(
                prompt=prompt,
                catalog=comfy,
                camera=params.get("camera"),
                lora_name=params.get("lora_name"),
                width=int(params.get("width", 832)),
                height=int(params.get("height", 480)),
                frames=int(params.get("frames", 33)),
                fps=float(params.get("fps", 16.0)),
                seed=seed,
                negative_prompt=params.get("negative_prompt"),
                model_override=params.get("model_override"),
            )
        artifacts = submit_and_wait_comfyui(comfy["url"], wf)
        if not artifacts:
            raise RuntimeError("Temporal GPU Activity 未产出任何媒体文件，禁止标记成功")
        uploaded_ids = _upload_artifacts_to_controller(artifacts, payload)
        return {
            "status": "SUCCEEDED",
            "pool": pool,
            "model_used": model_used,
            "uploaded_asset_ids": uploaded_ids,
            "artifacts": [{"filename": a["filename"], "sha256": a["sha256"], "size": a["size"]} for a in artifacts],
        }
    with tempfile.TemporaryDirectory(prefix="nrlm_temporal_aux_") as tmp:
        inputs = [Path(p) for p in payload.get("input_paths", []) if Path(p).is_file()]
        aux_params = {**(payload.get("params") or {}), "_prefer_amf": pool == "aux_amd"}
        model_used: str | None = None
        if pool == "aux_amd" and kind == "enhance.video":
            artifacts, model_used = execute_visual_enhance({"reachable": False}, inputs, aux_params, Path(tmp))
        else:
            artifacts = execute_aux_task(kind, aux_params, inputs, Path(tmp))
        if not artifacts:
            raise RuntimeError(f"Temporal Aux Activity `{kind}` 未产出任何文件，禁止标记成功")
        uploaded_ids = _upload_artifacts_to_controller(artifacts, payload)
        return {
            "status": "SUCCEEDED",
            "pool": pool,
            "kind": kind,
            **({"model_used": model_used} if model_used else {}),
            "uploaded_asset_ids": uploaded_ids,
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
