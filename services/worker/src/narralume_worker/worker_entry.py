"""Standalone Windows/Linux Entrypoint for NarralumeWorker.exe.

Automatically detects 6x16GB RTX 50-series vs RTX 3050 8GB via NVML, enforces hard task
isolation (50xx refuses ASR/OCR/audio/proxy; 3050 strictly refuses ALL video generation),
auto-discovers live ComfyUI (8188/8189/8190) and aux engines, registers verified qualifications,
executes real generation/aux jobs, uploads verified SHA-256 outputs, and commits results.
"""
from __future__ import annotations

import argparse
import fnmatch
import hashlib
import json
import os
import tempfile
import time
from pathlib import Path
from typing import Any

import httpx

from adapters.aux_engines import discover_aux_engines, execute_aux_task
from adapters.comfy_advanced import (
    build_image_edit_workflow,
    enrich_prompt_with_camera,
    execute_video_extend,
    validate_workflow_against_object_info,
)
from adapters.comfy_runner import (
    build_live_image_workflow,
    build_live_video_workflow,
    discover_comfyui,
    submit_and_wait_comfyui,
    upload_image_to_comfyui,
)
from adapters.gpu_discovery import probe_local_hardware
from adapters.visual_enhance import execute_visual_enhance
from adapters.wangp_runner import discover_wangp, execute_wangp_video


def is_task_permitted_on_hardware(hardware: dict[str, Any], task_kind: str) -> bool:
    for pat in hardware.get("deny_tasks", []):
        if fnmatch.fnmatchcase(task_kind, pat):
            return False
    return any(fnmatch.fnmatchcase(task_kind, pat) for pat in hardware.get("allow_tasks", []))


class NarralumeWorkerAgent:
    def __init__(
        self,
        controller_url: str,
        worker_id: str | None = None,
        pairing_code: str | None = None,
        comfy_url: str | None = None,
    ) -> None:
        self.controller_url = controller_url.rstrip("/")
        self.hardware = probe_local_hardware()
        self.comfy_url = comfy_url or os.getenv("NARRALUME_COMFYUI_URL")
        self.worker_id = worker_id or f"worker-{self.hardware['pool']}-{self.hardware['hostname']}"
        self.pairing_code = pairing_code or os.getenv("NARRALUME_PAIRING_CODE", "NARRALUME-LOCAL-PAIR")
        self.worker_token: str | None = None

    def probe_live_engines(self) -> dict[str, Any]:
        if self.hardware["pool"] == "video":
            return {"pool": "video", "comfyui": discover_comfyui(self.comfy_url), "wangp": discover_wangp()}
        return {"pool": self.hardware["pool"], "aux": discover_aux_engines()}

    def pair_and_register(self, client: httpx.Client) -> dict[str, Any]:
        engines = self.probe_live_engines()
        pr = client.post(
            f"{self.controller_url}/api/v1/pairing/redeem",
            json={"pairing_code": self.pairing_code, "worker_public_id": self.worker_id, "nonce": str(int(time.time()))},
        )
        if pr.status_code == 200:
            self.worker_token = pr.json().get("worker_token")

        hw_payload = {
            **self.hardware,
            "live_engines": engines,
        }
        reg = client.post(
            f"{self.controller_url}/api/v1/workers/register",
            json={
                "worker_id": self.worker_id,
                "version": "2.0.2",
                "capability_manifest": {
                    "pool": self.hardware["pool"],
                    "allow_tasks": self.hardware["allow_tasks"],
                    "deny_tasks": self.hardware["deny_tasks"],
                    "acceleration": self.hardware["acceleration"],
                    "live_engines": engines,
                },
                "hardware": hw_payload,
            },
        )
        reg.raise_for_status()
        self._register_verified_qualifications(client, engines)
        return reg.json()

    def _register_verified_qualifications(self, client: httpx.Client, engines: dict[str, Any]) -> None:
        """Register real hardware qualifications ONLY for capabilities verified present on this node."""
        pool = self.hardware["pool"]
        gpu_uuid = self.hardware["gpu_uuid"]
        pairs: list[tuple[str, str]] = []
        if pool == "video":
            comfy = engines.get("comfyui") or {}
            wangp = engines.get("wangp") or {}
            if comfy.get("reachable"):
                if comfy.get("checkpoints") or comfy.get("unets"):
                    for tk in ("image.generate", "image.keyframe"):
                        pairs.extend([(tk, "flux-qwen-image-nvfp4"), (tk, "default"), (tk, "wan-2.2-14b-nvfp4-lightx2v")])
                if comfy.get("has_wan_i2v") and comfy.get("has_save_video"):
                    for tk in ("video.generate", "video.extend", "video.retake"):
                        pairs.extend([(tk, "wan-2.2-14b-nvfp4-lightx2v"), (tk, "default")])
                if comfy.get("has_seedvr2") or comfy.get("upscale_models"):
                    pairs.extend([("enhance.video", "seedvr2-3b-int8-upscaler"), ("enhance.video", "default")])
            if wangp.get("installed"):
                for tk in ("video.generate", "video.extend", "video.retake"):
                    pairs.extend([(tk, "wan-2.2-14b-nvfp4-lightx2v"), (tk, "ltx-2.3-nvfp4"), (tk, "default")])
        else:
            aux = engines.get("aux") or {}
            if aux.get("ffmpeg"):
                for tk in ("media.proxy", "render.final", "color.grade", "audio.mix", "scene.detect"):
                    pairs.append((tk, "default"))
            if aux.get("ffprobe"):
                pairs.append(("quality.technical", "default"))
            if aux.get("whisper_python"):
                pairs.extend([("asr.transcribe", "default"), ("asr.diarize", "default")])
            if aux.get("ocr_python"):
                pairs.append(("ocr.extract", "default"))
            if aux.get("tts_python") or aux.get("moss_tts_python"):
                pairs.extend([("audio.tts", "qwen3-tts-0.6b"), ("audio.tts", "default")])
            if aux.get("music_python"):
                pairs.extend([("audio.music", "ace-step-1.5"), ("audio.music", "default")])
            if aux.get("mmaudio_python"):
                pairs.append(("audio.sfx", "default"))
            if aux.get("musetalk_python"):
                pairs.append(("audio.lip", "default"))

        ev_hash = hashlib.sha256(json.dumps(engines, sort_keys=True, default=str).encode("utf-8")).hexdigest()
        for task_type, model_lock in pairs:
            if not is_task_permitted_on_hardware(self.hardware, task_type):
                continue
            client.post(
                f"{self.controller_url}/api/v3/cluster/qualifications",
                json={
                    "device_uuid": gpu_uuid,
                    "pool": pool,
                    "task_type": task_type,
                    "model_lock": model_lock,
                    "workflow_sha": "default",
                    "evidence_hash": ev_hash,
                    "metrics": {"hostname": self.hardware["hostname"], "vram_bytes": self.hardware["vram_bytes"]},
                },
            )

    def _upload_output_asset(self, client: httpx.Client, project_id: str, artifact: dict[str, Any]) -> dict[str, Any]:
        raw: bytes = artifact["bytes"]
        sha = artifact["sha256"]
        init = client.post(
            f"{self.controller_url}/api/v1/assets/uploads",
            json={"sha256": sha, "size": len(raw), "media_type": artifact["mime"], "filename": artifact["filename"]},
        )
        init.raise_for_status()
        upload_id = init.json()["upload_id"]
        put = client.put(
            f"{self.controller_url}/api/v1/assets/uploads/{upload_id}/chunks/0",
            content=raw,
            headers={"x-chunk-sha256": sha},
            timeout=120.0,
        )
        put.raise_for_status()
        commit = client.post(
            f"{self.controller_url}/api/v1/assets/uploads/{upload_id}/commit",
            json={"sha256": sha, "project_id": project_id},
        )
        commit.raise_for_status()
        return commit.json()

    def _emit_event(self, client: httpx.Client, lease: dict[str, Any], seq: int, state: str, progress: float | None, log_delta: str) -> None:
        client.post(
            f"{self.controller_url}/api/v1/workers/{self.worker_id}/jobs/{lease['job_id']}/events",
            json={
                "attempt_id": lease["attempt_id"],
                "fence": lease["fence"],
                "seq": seq,
                "state": state,
                "progress": progress,
                "log_delta": log_delta,
            },
        )

    def poll_once(self, client: httpx.Client) -> dict[str, Any] | None:
        client.post(
            f"{self.controller_url}/api/v1/workers/{self.worker_id}/heartbeat",
            json={"version": "2.0.2", "metrics": {"ram_free_bytes": self.hardware["ram_free_bytes"]}, "available_models": []},
        )
        r = client.post(f"{self.controller_url}/api/v1/workers/{self.worker_id}/lease", json={})
        if r.status_code != 200 or r.json() is None:
            return None
        lease = r.json()
        job = lease.get("job_snapshot", {})
        kind = str(job.get("kind", ""))
        project_id = str(job.get("project_id", ""))
        params = job.get("params") or {}
        if not is_task_permitted_on_hardware(self.hardware, kind):
            self._emit_event(client, lease, 1, "failed", None, f"Hardware pool {self.hardware['pool']} refuses {kind}")
            raise PermissionError(f"Hardware pool `{self.hardware['pool']}` strictly refuses task `{kind}`")

        seq = 1
        self._emit_event(client, lease, seq, "running", 0.05, f"节点 {self.worker_id} 已开始执行 {kind}")
        try:
            with tempfile.TemporaryDirectory(prefix="nrlm_job_") as tmp:
                work_dir = Path(tmp)
                input_files: list[Path] = []
                for idx, ref in enumerate(lease.get("download_refs") or []):
                    dr = client.get(f"{self.controller_url}{ref}", timeout=120.0)
                    if dr.status_code == 200:
                        ext = ".png" if "image/png" in dr.headers.get("content-type", "") else (".mp4" if "video/" in dr.headers.get("content-type", "") else ".bin")
                        p = work_dir / f"input_{idx}{ext}"
                        p.write_bytes(dr.content)
                        input_files.append(p)

                def _progress(pct: float, msg: str) -> None:
                    nonlocal seq
                    seq += 1
                    self._emit_event(client, lease, seq, "running", pct, msg)

                if self.hardware["pool"] == "video":
                    comfy = discover_comfyui(self.comfy_url)
                    wangp = discover_wangp()
                    requested_engine = str(params.get("engine", "auto")).lower()
                    prompt_text = enrich_prompt_with_camera(
                        str(params.get("prompt") or "cinematic film still, coastal lighthouse at dusk, 35mm photography"),
                        params.get("camera"),
                    )
                    seed = int(job.get("seed") or params.get("seed") or 42)
                    if kind == "enhance.video":
                        artifacts, model_used = execute_visual_enhance(comfy, input_files, params, work_dir)
                    elif kind in {"video.generate", "video.extend", "video.retake"} and (requested_engine == "wangp" or (not comfy["reachable"] and wangp["installed"])):
                        artifacts = execute_wangp_video(
                            prompt=prompt_text,
                            work_dir=work_dir,
                            model_type=str(params.get("wangp_model", "wan2.2_i2v")),
                            start_image_path=input_files[0] if input_files else None,
                            width=int(params.get("width", 832)),
                            height=int(params.get("height", 480)),
                            frames=int(params.get("frames", 33)),
                            seed=seed,
                            on_progress=_progress,
                        )
                        model_used = f"wangp:{params.get('wangp_model', 'wan2.2_i2v')}"
                    elif not comfy["reachable"]:
                        seq += 1
                        self._emit_event(client, lease, seq, "retry_wait", None, f"ComfyUI ({comfy['url']}) 与 WanGP 均未就绪，等待本地推理引擎上线")
                        return {"lease": lease, "engine_status": {"comfyui": comfy, "wangp": wangp}}
                    elif kind in {"image.generate", "image.keyframe"}:
                        img_inputs = [p for p in input_files if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}]
                        if img_inputs and (params.get("edit_mode") or len(img_inputs) >= 1 and params.get("denoise") is not None):
                            src_name = upload_image_to_comfyui(comfy["url"], img_inputs[0].name, img_inputs[0].read_bytes())
                            mask_name = upload_image_to_comfyui(comfy["url"], img_inputs[1].name, img_inputs[1].read_bytes()) if len(img_inputs) > 1 else None
                            wf, model_used = build_image_edit_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                source_image_name=src_name,
                                mask_image_name=mask_name,
                                denoise=float(params.get("denoise", 0.65)),
                                seed=seed,
                                lora_name=params.get("lora_name"),
                            )
                        else:
                            wf, model_used = build_live_image_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                width=int(params.get("width", 1024)),
                                height=int(params.get("height", 576)),
                                seed=seed,
                            )
                        missing_nodes = validate_workflow_against_object_info(comfy["url"], wf)
                        if missing_nodes:
                            raise RuntimeError(f"ComfyUI 缺少节点：{', '.join(missing_nodes)}")
                        artifacts = submit_and_wait_comfyui(comfy["url"], wf, on_progress=_progress)
                    elif kind == "video.extend":
                        artifacts, model_used = execute_video_extend(comfy, input_files, prompt_text, {**params, "seed": seed}, work_dir, on_progress=_progress)
                    elif kind in {"video.generate", "video.retake"}:
                        start_img_name: str | None = None
                        if input_files and input_files[0].suffix in {".png", ".jpg", ".jpeg", ".webp"}:
                            start_img_name = upload_image_to_comfyui(comfy["url"], input_files[0].name, input_files[0].read_bytes())
                        elif comfy.get("checkpoints") or comfy.get("unets"):
                            _progress(0.08, "自动先由 FLUX/主图模型生成首帧关键帧，再送入 Wan 2.2 视频模型...")
                            kf_wf, _ = build_live_image_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                width=int(params.get("width", 832)),
                                height=int(params.get("height", 480)),
                                seed=seed,
                            )
                            kf_out = submit_and_wait_comfyui(comfy["url"], kf_wf, on_progress=_progress, timeout_s=300.0)
                            start_img_name = upload_image_to_comfyui(comfy["url"], kf_out[0]["filename"], kf_out[0]["bytes"])
                        wf, model_used = build_live_video_workflow(
                            prompt=prompt_text,
                            catalog=comfy,
                            start_image_name=start_img_name,
                            width=int(params.get("width", 832)),
                            height=int(params.get("height", 480)),
                            frames=int(params.get("frames", 33)),
                            fps=float(params.get("fps", 16.0)),
                            seed=seed,
                        )
                        missing_nodes = validate_workflow_against_object_info(comfy["url"], wf)
                        if missing_nodes:
                            raise RuntimeError(f"ComfyUI 缺少节点：{', '.join(missing_nodes)}")
                        artifacts = submit_and_wait_comfyui(comfy["url"], wf, on_progress=_progress)
                    else:
                        raise RuntimeError(f"当前 50 系节点不支持任务类型 {kind}")
                else:
                    model_used = self.hardware["pool"]
                    artifacts = execute_aux_task(kind, params, input_files, work_dir)

                uploaded_ids: list[str] = []
                uploaded_hashes: list[str] = []
                for art in artifacts:
                    saved = self._upload_output_asset(client, project_id, art)
                    uploaded_ids.append(saved["id"])
                    uploaded_hashes.append(art["sha256"])

                commit = client.post(
                    f"{self.controller_url}/api/v1/workers/{self.worker_id}/jobs/{lease['job_id']}/commit",
                    json={
                        "attempt_id": lease["attempt_id"],
                        "fence": lease["fence"],
                        "output_asset_ids": uploaded_ids,
                        "output_hashes": uploaded_hashes,
                        "metrics": {"model_used": model_used, "pool": self.hardware["pool"], "artifact_count": len(uploaded_ids)},
                    },
                )
                commit.raise_for_status()
                return {"lease": lease, "committed": commit.json(), "output_asset_ids": uploaded_ids, "model_used": model_used}
        except Exception as exc:
            seq += 1
            self._emit_event(client, lease, seq, "failed", None, f"{type(exc).__name__}: {exc}")
            return {"lease": lease, "error": str(exc)}


def main() -> None:
    ap = argparse.ArgumentParser(description="NARRALUME GPU/Aux Worker")
    ap.add_argument("--controller-url", default=os.getenv("NARRALUME_CONTROLLER_URL", "http://127.0.0.1:8000"))
    ap.add_argument("--worker-id", default=None)
    ap.add_argument("--pairing-code", default=os.getenv("NARRALUME_PAIRING_CODE", "NARRALUME-LOCAL-PAIR"))
    ap.add_argument("--comfy-url", default=os.getenv("NARRALUME_COMFYUI_URL"))
    ap.add_argument("--temporal-address", default=os.getenv("TEMPORAL_ADDRESS", ""))
    ap.add_argument("--probe-only", action="store_true", help="Print detected GPU/pool/engines and exit")
    ap.add_argument("--once", action="store_true", help="Register, execute at most one job, and exit")
    ap.add_argument("--interval", type=float, default=3.0)
    args = ap.parse_args()

    if not args.probe_only and not args.once:
        try:
            import velopack  # type: ignore

            velopack.App().run()
        except Exception:
            pass

    agent = NarralumeWorkerAgent(args.controller_url, worker_id=args.worker_id, pairing_code=args.pairing_code, comfy_url=args.comfy_url)
    engines = agent.probe_live_engines()
    print(json.dumps({"narralume_worker_hardware": agent.hardware, "live_engines": engines}, ensure_ascii=False, indent=2))
    if args.probe_only:
        return

    if args.temporal_address:
        import asyncio
        from adapters.temporal_worker import run_temporal_worker

        print(f"[WORKER] Connecting to Temporal @ {args.temporal_address} on queue {agent.hardware['task_queue']}")
        asyncio.run(run_temporal_worker(args.temporal_address))
        return

    with httpx.Client(timeout=30.0) as client:
        reg = agent.pair_and_register(client)
        print(f"[WORKER] Registered {agent.worker_id} -> {reg}")
        if args.once:
            res = agent.poll_once(client)
            print(json.dumps({"once_result": res}, ensure_ascii=False, default=str))
            return
        while True:
            try:
                res = agent.poll_once(client)
                if res:
                    print(f"[WORKER] Processed job -> {res.get('output_asset_ids') or res.get('error')}")
            except KeyboardInterrupt:
                break
            except Exception as exc:
                print(f"[WORKER] Poll warning: {exc}")
            time.sleep(args.interval)


if __name__ == "__main__":
    main()
