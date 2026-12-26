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
import inspect
import json
import os
import shutil
import subprocess
import sys

if os.name == "nt" and not getattr(subprocess.Popen.__init__, "_narralume_hidden", False):
    _CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    _orig_popen_init = subprocess.Popen.__init__

    def _hidden_popen_init(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        kwargs.setdefault("creationflags", 0)
        kwargs["creationflags"] |= _CREATE_NO_WINDOW
        return _orig_popen_init(self, *args, **kwargs)

    _hidden_popen_init._narralume_hidden = True  # type: ignore[attr-defined]
    subprocess.Popen.__init__ = _hidden_popen_init  # type: ignore[method-assign]
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import httpx

from adapters.aux_engines import discover_aux_engines, execute_aux_task
from adapters.comfy_advanced import (
    build_image_edit_workflow,
    build_wan_motion_track_workflow,
    build_wan_vace_video_edit_workflow,
    enrich_prompt_with_camera,
    execute_multi_segment_video,
    execute_video_extend,
    interrupt_and_free_comfyui,
    validate_workflow_against_object_info,
)
from adapters.comfy_reinforce import (
    execute_digital_human_talking_head,
    execute_element_swap_remake,
    execute_image_decompose_layers,
)
from adapters.comfy_runner import (
    build_live_image_workflow,
    build_live_video_workflow,
    build_minimax_h3_video_workflow,
    discover_comfyui,
    submit_and_wait_comfyui,
    upload_image_to_comfyui,
    upload_video_to_comfyui,
)
from adapters.gpu_discovery import probe_live_gpu_telemetry, probe_local_hardware
from adapters.pluggable_executor import execute_pluggable_engine
from adapters.video_retake import execute_localized_video_retake
from adapters.visual_enhance import execute_visual_enhance, run_lora_train_job
from adapters.wangp_runner import discover_wangp, execute_wangp_video
from adapters.workflow_loader import load_worker_studio_settings


def default_worker_config_path() -> Path:
    env_cfg = os.getenv("NARRALUME_WORKER_CONFIG")
    if env_cfg:
        return Path(env_cfg)
    if os.name == "nt":
        base = Path(os.getenv("LOCALAPPDATA") or (Path.home() / "AppData" / "Local"))
        return base / "Narralume" / "Worker" / "worker_config.json"
    return Path.home() / ".config" / "narralume" / "worker_config.json"


def load_worker_config(config_path: Path | None = None) -> dict[str, Any]:
    path = config_path or default_worker_config_path()
    if not path.is_file():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def is_task_permitted_on_hardware(hardware: dict[str, Any], task_kind: str) -> bool:
    for pat in hardware.get("deny_tasks", []):
        if fnmatch.fnmatchcase(task_kind, pat):
            return False
    return any(fnmatch.fnmatchcase(task_kind, pat) for pat in hardware.get("allow_tasks", []))


def _resolve_comfy_loras_dir(params: dict[str, Any], comfy: dict[str, Any] | None = None) -> Path | None:
    cfg = dict(load_worker_studio_settings().get("comfyui_defaults") or {})
    wcfg = load_worker_config()
    direct_loras = params.get("loras_dir") or os.getenv("NARRALUME_COMFYUI_LORAS_DIR") or wcfg.get("loras_dir") or cfg.get("loras_dir")
    if direct_loras:
        return Path(str(direct_loras))
    raw_dir = (
        params.get("comfy_dir")
        or (comfy or {}).get("comfy_dir")
        or os.getenv("NARRALUME_COMFYUI_DIR")
        or os.getenv("COMFYUI_DIR")
        or wcfg.get("comfy_dir")
        or cfg.get("comfy_dir")
    )
    if not raw_dir and isinstance((comfy or {}).get("stats"), dict):
        argv = ((comfy or {}).get("stats", {}).get("system") or {}).get("argv") or []
        if argv and str(argv[0]).lower().endswith("main.py"):
            cand = Path(str(argv[0])).resolve().parent
            if cand.is_dir():
                raw_dir = str(cand)
    if not raw_dir:
        for cand in (
            Path(os.getenv("LOCALAPPDATA") or (Path.home() / ".narralume")) / "Narralume" / "engines" / "ComfyUI",
            Path(r"C:\Studio-Next\ComfyUI"),
        ):
            if cand.is_dir():
                raw_dir = str(cand)
                break
    return (Path(str(raw_dir)) / "models" / "loras") if raw_dir else None


def _cb_kwargs(fn: Any, *, on_progress: Any = None, cancel_event: Any = None, on_preview_frame: Any = None) -> dict[str, Any]:
    sig_p = inspect.signature(fn).parameters
    has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in sig_p.values())
    cand = {"on_progress": on_progress, "cancel_event": cancel_event, "on_preview_frame": on_preview_frame}
    return {k: v for k, v in cand.items() if has_var_kw or k in sig_p}


class NarralumeWorkerAgent:
    def __init__(
        self,
        controller_url: str,
        worker_id: str | None = None,
        pairing_code: str | None = None,
        comfy_url: str | None = None,
        chunk_size_mb: int = 16,
        http_retry_attempts: int = 5,
    ) -> None:
        self.controller_url = controller_url.rstrip("/")
        self.hardware = probe_local_hardware()
        self.comfy_url = comfy_url or os.getenv("NARRALUME_COMFYUI_URL")
        self.worker_id = worker_id or f"worker-{self.hardware['pool']}-{self.hardware['hostname']}"
        self.pairing_code = pairing_code or os.getenv("NARRALUME_PAIRING_CODE", "NARRALUME-LOCAL-PAIR")
        self.worker_token: str | None = None
        self.chunk_size_bytes = max(1, min(64, int(chunk_size_mb))) * 1024 * 1024
        self.http_retry_attempts = max(1, int(http_retry_attempts))
        self._quals_published = False

    def _request_with_retry(
        self,
        client: httpx.Client,
        method: str,
        url: str,
        *,
        attempts: int | None = None,
        backoff_s: tuple[float, ...] = (1.0, 2.0, 4.0, 8.0, 12.0),
        reauth_on_401: bool = True,
        **kwargs: Any,
    ) -> httpx.Response:
        max_tries = max(1, attempts if attempts is not None else self.http_retry_attempts)
        last_exc: Exception | None = None
        for attempt in range(max_tries):
            try:
                resp = client.request(method, url, **kwargs)
                if resp.status_code in (401, 403) and reauth_on_401 and attempt + 1 < max_tries:
                    try:
                        self.pair_and_register(client)
                    except Exception:
                        pass
                    time.sleep(backoff_s[min(attempt, len(backoff_s) - 1)])
                    continue
                if resp.status_code >= 500 and attempt + 1 < max_tries:
                    time.sleep(backoff_s[min(attempt, len(backoff_s) - 1)])
                    continue
                resp.raise_for_status()
                return resp
            except (httpx.TransportError, httpx.TimeoutException) as exc:
                last_exc = exc
                if attempt + 1 >= max_tries:
                    raise
                time.sleep(backoff_s[min(attempt, len(backoff_s) - 1)])
            except httpx.HTTPStatusError as exc:
                last_exc = exc
                if exc.response.status_code >= 500 and attempt + 1 < max_tries:
                    time.sleep(backoff_s[min(attempt, len(backoff_s) - 1)])
                    continue
                raise
        if last_exc:
            raise last_exc
        raise RuntimeError(f"HTTP 请求重试耗尽：{method} {url}")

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
            if self.worker_token:
                client.headers["Authorization"] = f"Bearer {self.worker_token}"

        hw_payload = {
            **self.hardware,
            "live_engines": engines,
        }
        reg = client.post(
            f"{self.controller_url}/api/v1/workers/register",
            json={
                "worker_id": self.worker_id,
                "version": "3.0.0",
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

    def _register_verified_qualifications(self, client: httpx.Client, engines: dict[str, Any] | None = None) -> None:
        """Register real hardware qualifications ONLY for capabilities verified present on this node."""
        engines = engines if engines is not None else self.probe_live_engines()
        self._quals_published = True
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
                    pairs.extend([("image.edit", "qwen-image-edit-2511"), ("image.edit", "default")])
                if comfy.get("has_wan_i2v") and comfy.get("has_save_video"):
                    for tk in ("video.generate", "video.extend", "video.retake"):
                        pairs.extend([(tk, "wan-2.2-14b-nvfp4-lightx2v"), (tk, "default")])
                if comfy.get("has_minimax_h3"):
                    pairs.extend([("video.generate", "minimax-h3-nvfp4"), ("video.extend", "minimax-h3-nvfp4")])
                if any("hunyuan" in str(u).lower() for u in (comfy.get("unets") or [])):
                    pairs.append(("video.generate", "hunyuanvideo-1.5"))
                if any("ltx" in str(m).lower() for m in ((comfy.get("checkpoints") or []) + (comfy.get("unets") or []))):
                    pairs.append(("video.generate", "ltx-2.3-nvfp4"))
                if comfy.get("has_seedvr2") or comfy.get("upscale_models") or comfy.get("has_rife"):
                    pairs.extend([("enhance.video", "seedvr2-3b-int8-upscaler"), ("enhance.video", "seedvr2-3b-int8"), ("enhance.video", "default")])
                # Allow user-configured ComfyUI workflow engines on video pool (strictly filtered by is_task_permitted_on_hardware below)
                for tk in ("video.generate", "video.extend", "video.retake", "image.generate", "image.edit", "image.keyframe", "enhance.video", "lora.train"):
                    pairs.append((tk, "default"))
            if wangp.get("installed"):
                for tk in ("video.generate", "video.extend", "video.retake"):
                    pairs.extend([
                        (tk, "wan-2.2-14b-nvfp4-lightx2v"),
                        (tk, "ltx-2.3-nvfp4"),
                        (tk, "hunyuanvideo-1.5"),
                        (tk, "wangp-wan2.2-i2v"),
                        (tk, "default"),
                    ])
        else:
            aux = engines.get("aux") or {}
            if pool in {"aux_cuda", "aux_amd", "cpu"}:
                pairs.append(("media.ingest", "default"))
            if aux.get("ffmpeg"):
                ffmpeg_tasks = ("media.proxy", "render.final", "color.grade", "audio.mix") + (() if pool == "aux_amd" else ("scene.detect",))
                for tk in ffmpeg_tasks:
                    pairs.append((tk, "default"))
            if aux.get("rife_vulkan"):
                pairs.append(("enhance.video", "rife-ncnn-vulkan"))
            if aux.get("upscayl_vulkan"):
                pairs.append(("enhance.video", "upscayl-vulkan"))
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
            # Pluggable CLI/HTTP auxiliary engines can run on any healthy aux_cuda node (still strictly blocked from video.*!)
            if pool == "aux_cuda":
                for tk in ("audio.lip", "audio.tts", "audio.music", "audio.sfx", "audio.mix", "asr.transcribe", "ocr.extract"):
                    pairs.append((tk, "default"))

        ev_hash = hashlib.sha256(json.dumps(engines, sort_keys=True, default=str).encode("utf-8")).hexdigest()
        seen_pairs: set[tuple[str, str]] = set()
        for task_type, model_lock in pairs:
            if (task_type, model_lock) in seen_pairs:
                continue
            seen_pairs.add((task_type, model_lock))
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
        init = self._request_with_retry(
            client,
            "POST",
            f"{self.controller_url}/api/v1/assets/uploads",
            json={"sha256": sha, "size": len(raw), "media_type": artifact["mime"], "filename": artifact["filename"]},
            timeout=60.0,
        )
        upload_id = init.json()["upload_id"]
        # 16MB default chunked upload (10GbE LAN tuned) with per-chunk SHA-256 + 5x exponential backoff retry!
        chunk_size = self.chunk_size_bytes
        if not raw:
            self._request_with_retry(
                client,
                "PUT",
                f"{self.controller_url}/api/v1/assets/uploads/{upload_id}/chunks/0",
                content=b"",
                headers={"x-chunk-sha256": sha},
                timeout=60.0,
            )
        else:
            for c_idx, offset in enumerate(range(0, len(raw), chunk_size)):
                part = raw[offset : offset + chunk_size]
                part_sha = hashlib.sha256(part).hexdigest()
                self._request_with_retry(
                    client,
                    "PUT",
                    f"{self.controller_url}/api/v1/assets/uploads/{upload_id}/chunks/{c_idx}",
                    content=part,
                    headers={"x-chunk-sha256": part_sha},
                    timeout=180.0,
                )
        commit = self._request_with_retry(
            client,
            "POST",
            f"{self.controller_url}/api/v1/assets/uploads/{upload_id}/commit",
            json={"sha256": sha, "project_id": project_id},
            timeout=120.0,
        )
        return commit.json()

    def _emit_event(self, client: httpx.Client, lease: dict[str, Any], seq: int, state: str, progress: float | None, log_delta: str) -> None:
        try:
            self._request_with_retry(
                client,
                "POST",
                f"{self.controller_url}/api/v1/workers/{self.worker_id}/jobs/{lease['job_id']}/events",
                attempts=3,
                backoff_s=(0.5, 1.5, 3.0),
                json={
                    "attempt_id": lease["attempt_id"],
                    "fence": lease["fence"],
                    "seq": seq,
                    "state": state,
                    "progress": progress,
                    "log_delta": log_delta,
                },
                timeout=15.0,
            )
        except Exception:
            # Progress/log event blip must NEVER abort an active GPU render!
            pass

    def _send_heartbeat(self, client: httpx.Client, active_attempt: str | None = None, attempt_fence: int | None = None) -> list[dict[str, Any]]:
        telem = probe_live_gpu_telemetry()
        r = client.post(
            f"{self.controller_url}/api/v1/workers/{self.worker_id}/heartbeat",
            json={"version": "3.0.0", "active_attempt": active_attempt, "attempt_fence": attempt_fence, "metrics": telem, "available_models": []},
            timeout=10.0,
        )
        if r.status_code == 404 and active_attempt is None:
            # Controller DB was restored or reset; immediately re-register & republish hardware qualifications
            self._quals_published = False
            self.pair_and_register(client)
            if not self._quals_published:
                self._register_verified_qualifications(client, self.probe_live_engines())
            r = client.post(
                f"{self.controller_url}/api/v1/workers/{self.worker_id}/heartbeat",
                json={"version": "3.0.0", "active_attempt": None, "attempt_fence": None, "metrics": telem, "available_models": []},
                timeout=10.0,
            )
        return list((r.json() or {}).get("commands") or []) if r.status_code == 200 else []

    def poll_once(self, client: httpx.Client) -> dict[str, Any] | None:
        self._send_heartbeat(client, active_attempt=None)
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

        # Background heartbeat & cancel-abort monitor thread during long GPU/Aux inference
        hb_stop = threading.Event()
        cancelled_flag = threading.Event()
        comfy_url_ref = [self.comfy_url or "http://127.0.0.1:8189"]

        def _hb_loop() -> None:
            hb_headers = {"Authorization": f"Bearer {self.worker_token}"} if self.worker_token else {}
            with httpx.Client(timeout=10.0, headers=hb_headers) as hb_cli:
                while not hb_stop.wait(10.0):
                    try:
                        cmds = self._send_heartbeat(hb_cli, active_attempt=lease["attempt_id"], attempt_fence=lease.get("fence"))
                        if any(c.get("type") == "cancel_attempt" and c.get("attempt_id") == lease["attempt_id"] for c in cmds):
                            cancelled_flag.set()
                            if self.hardware["pool"] == "video":
                                interrupt_and_free_comfyui(comfy_url_ref[0])
                            break
                    except Exception:
                        pass

        hb_thread = threading.Thread(target=_hb_loop, daemon=True)
        hb_thread.start()

        seq = 1
        self._emit_event(client, lease, seq, "running", 0.05, f"节点 {self.worker_id} 已开始执行 {kind}")
        try:
            with tempfile.TemporaryDirectory(prefix="nrlm_job_") as tmp:
                work_dir = Path(tmp)
                input_files: list[Path] = []
                mime_ext_map = {
                    "image/png": ".png",
                    "image/jpeg": ".jpg",
                    "image/jpg": ".jpg",
                    "image/webp": ".webp",
                    "video/mp4": ".mp4",
                    "video/quicktime": ".mov",
                    "video/webm": ".webm",
                    "audio/wav": ".wav",
                    "audio/x-wav": ".wav",
                    "audio/mpeg": ".mp3",
                    "audio/flac": ".flac",
                    "audio/ogg": ".ogg",
                    "application/json": ".json",
                }
                asset_files_by_id: dict[str, Path] = {}
                input_asset_ids = list(job.get("input_assets") or [])
                for idx, ref in enumerate(lease.get("download_refs") or []):
                    try:
                        dr = self._request_with_retry(client, "GET", f"{self.controller_url}{ref}", timeout=180.0)
                    except httpx.HTTPStatusError as dl_exc:
                        raise RuntimeError(f"输入素材下载失败 (idx={idx}, status={dl_exc.response.status_code}): {ref}") from dl_exc
                    if not dr.content:
                        raise RuntimeError(f"输入素材下载失败 (idx={idx}, status={dr.status_code}, bytes=0): {ref}")
                    ctype = (dr.headers.get("content-type") or "").split(";")[0].strip().lower()
                    ext = mime_ext_map.get(ctype) or (".mp4" if ctype.startswith("video/") else (".png" if ctype.startswith("image/") else (".wav" if ctype.startswith("audio/") else ".bin")))
                    p = work_dir / f"input_{idx}{ext}"
                    p.write_bytes(dr.content)
                    input_files.append(p)
                    if idx < len(input_asset_ids):
                        asset_files_by_id[str(input_asset_ids[idx])] = p

                # P1-1: Sort downloaded input_files/asset_files_by_id by descending ref_weights so highest-weighted angle is primary
                ref_weights_map: dict[str, float] = {}
                if isinstance(params.get("ref_weights"), dict):
                    for _rwk, _rwv in params["ref_weights"].items():
                        try:
                            ref_weights_map[str(_rwk)] = float(_rwv)
                        except (TypeError, ValueError):
                            pass
                if ref_weights_map and input_files and kind != "render.final":
                    paired_inputs = [
                        (str(input_asset_ids[i]) if i < len(input_asset_ids) else None, p, i)
                        for i, p in enumerate(input_files)
                    ]
                    paired_inputs.sort(
                        key=lambda it: (
                            0 if (it[0] is not None and it[0] in ref_weights_map) else 1,
                            -(ref_weights_map.get(it[0], 0.0) if it[0] is not None else 0.0),
                            it[2],
                        )
                    )
                    input_files = [p for _, p, _ in paired_inputs]
                    asset_files_by_id = {aid: p for aid, p, _ in paired_inputs if aid is not None}
                top_ref_weight: float | None = max(ref_weights_map.values()) if ref_weights_map else None

                def _progress(pct: float, msg: str) -> None:
                    nonlocal seq
                    seq += 1
                    self._emit_event(client, lease, seq, "running", pct, msg)

                live_preview_enabled = bool(params.get("enable_live_preview", True))

                def _push_preview(img_bytes: bytes, step: int, total_steps: int, mime: str) -> None:
                    if not live_preview_enabled or not img_bytes:
                        return
                    try:
                        hdrs = {"Content-Type": mime}
                        if self.worker_token:
                            hdrs["Authorization"] = f"Bearer {self.worker_token}"
                        with httpx.Client(timeout=4.0, headers=hdrs) as pcli:
                            pcli.post(
                                f"{self.controller_url}/api/v1/jobs/{lease['job_id']}/preview-frame",
                                params={"step": step, "total_steps": total_steps},
                                content=img_bytes,
                            )
                    except Exception:
                        pass

                preview_cb = _push_preview if live_preview_enabled else None

                # Honest OOM & engine-capability bookkeeping
                oom_downscale: dict = {}
                capability_notices: list[str] = []
                installed_lora_name: str | None = None

                # Merge engine_spec default_params cleanly beneath explicit per-job params
                engine_spec = params.get("engine_spec") if isinstance(params.get("engine_spec"), dict) else None
                if engine_spec and isinstance(engine_spec.get("default_params"), dict):
                    params = {**engine_spec["default_params"], **params}

                runner_kind = str((engine_spec or {}).get("runner_kind") or "builtin_runner").lower()
                if engine_spec and runner_kind in {"cli_template", "http_api", "comfyui_workflow"}:
                    comfy_for_plug = discover_comfyui(self.comfy_url) if runner_kind == "comfyui_workflow" else None
                    if comfy_for_plug and comfy_for_plug.get("url"):
                        comfy_url_ref[0] = comfy_for_plug["url"]
                    plugged = execute_pluggable_engine(
                        engine_spec,
                        kind,
                        params,
                        input_files,
                        work_dir,
                        comfy=comfy_for_plug,
                        **_cb_kwargs(execute_pluggable_engine, on_progress=_progress, cancel_event=cancelled_flag, on_preview_frame=preview_cb),
                    )
                    if plugged is None:
                        raise RuntimeError(f"插件引擎 `{engine_spec.get('id')}` 未返回有效结果")
                    artifacts, model_used = plugged
                elif kind == "media.ingest" and params.get("downloader") == "huggingface_hub":
                    from huggingface_hub import hf_hub_download  # type: ignore

                    repo_id = str(params.get("repo_id") or params.get("approved_manifest_id") or "")
                    filename = str(params.get("filename") or "model.safetensors")
                    dest_dir = Path(str(params.get("local_dir") or (work_dir / "models")))
                    dest_dir.mkdir(parents=True, exist_ok=True)
                    local_file = Path(hf_hub_download(repo_id=repo_id, filename=filename, local_dir=str(dest_dir), resume_download=True))
                    h = hashlib.sha256()
                    with local_file.open("rb") as fh:
                        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
                            h.update(chunk)
                    receipt = json.dumps({"status": "VERIFIED", "path": str(local_file), "sha256": h.hexdigest(), "bytes": local_file.stat().st_size}, ensure_ascii=False).encode("utf-8")
                    artifacts = [{"filename": "model_download_receipt.json", "mime": "application/json", "bytes": receipt, "sha256": hashlib.sha256(receipt).hexdigest(), "size": len(receipt)}]
                    model_used = f"hf_hub_download:{repo_id}/{filename}"
                elif self.hardware["pool"] == "video":
                    comfy = discover_comfyui(self.comfy_url)
                    comfy_url_ref[0] = comfy.get("url") or comfy_url_ref[0]
                    wangp = discover_wangp()
                    requested_engine = str(params.get("engine", "auto")).lower()
                    quality_tier = params.get("quality_tier")
                    steps_boost = bool(params.get("steps_boost", False))
                    wf_override = (
                        engine_spec.get("workflow_json")
                        if (isinstance(engine_spec, dict) and isinstance(engine_spec.get("workflow_json"), dict) and engine_spec.get("workflow_json"))
                        else None
                    )
                    prompt_text = enrich_prompt_with_camera(
                        str(params.get("prompt") or "cinematic film still, coastal lighthouse at dusk, 35mm photography"),
                        params.get("camera"),
                    )
                    seed = int(job.get("seed") or params.get("seed") or 42)
                    if kind == "lora.train":
                        ds_dir = work_dir / "lora_dataset"
                        ds_dir.mkdir(parents=True, exist_ok=True)
                        for f in input_files:
                            (ds_dir / f.name).write_bytes(f.read_bytes())
                        lora_out_dir = work_dir / "lora_out"
                        res_lora = dict(run_lora_train_job(ds_dir, lora_out_dir, str(params.get("trigger_word") or "char_trigger"), steps=int(params.get("steps", 500))))
                        artifacts = []
                        # P0-1: Install trained .safetensors into ComfyUI models/loras/ AND upload weights BEFORE TemporaryDirectory exits!
                        lora_p = Path(str(res_lora.get("lora_path") or "")) if res_lora.get("lora_path") else None
                        if lora_p and lora_p.is_file():
                            job_short = str(lease.get("job_id") or lora_p.stem)[:8]
                            installed_filename = f"narralume_char_{job_short}.safetensors"
                            installed_lora_name = installed_filename
                            res_lora["lora_name"] = installed_filename
                            loras_dir = _resolve_comfy_loras_dir(params, comfy)
                            if loras_dir is not None:
                                loras_dir.mkdir(parents=True, exist_ok=True)
                                installed_path = loras_dir / installed_filename
                                shutil.copy2(lora_p, installed_path)
                                res_lora["installed_lora_path"] = str(installed_path)
                                res_lora["lora_path"] = str(installed_path)
                            w_bytes = lora_p.read_bytes()
                            artifacts.append({"filename": installed_filename, "mime": "application/octet-stream", "bytes": w_bytes, "sha256": hashlib.sha256(w_bytes).hexdigest(), "size": len(w_bytes)})
                        raw_meta = json.dumps(res_lora, ensure_ascii=False).encode("utf-8")
                        artifacts.insert(0, {"filename": "lora_train_result.json", "mime": "application/json", "bytes": raw_meta, "sha256": hashlib.sha256(raw_meta).hexdigest(), "size": len(raw_meta)})
                        model_used = "ostris/ai-toolkit"
                    elif kind == "enhance.video":
                        artifacts, model_used = execute_visual_enhance(
                            comfy,
                            input_files,
                            params,
                            work_dir,
                            **_cb_kwargs(execute_visual_enhance, on_progress=_progress, cancel_event=cancelled_flag, on_preview_frame=preview_cb),
                        )
                    elif (
                        (kind == "image.generate" and params.get("operation") == "decompose_layers")
                        or (kind == "video.generate" and params.get("operation") == "digital_human")
                        or (kind == "video.retake" and params.get("operation") == "element_swap")
                    ):
                        if not comfy["reachable"]:
                            seq += 1
                            self._emit_event(client, lease, seq, "retry_wait", None, f"ComfyUI ({comfy['url']}) 未就绪，等待本地推理引擎上线执行 {params.get('operation')}")
                            return {"lease": lease, "engine_status": {"comfyui": comfy, "wangp": wangp}}
                        op = str(params.get("operation"))
                        op_fn = (
                            execute_image_decompose_layers
                            if op == "decompose_layers"
                            else (execute_digital_human_talking_head if op == "digital_human" else execute_element_swap_remake)
                        )
                        artifacts, model_used = op_fn(
                            comfy,
                            input_files,
                            {**params, "prompt": prompt_text, "seed": seed},
                            work_dir,
                            **_cb_kwargs(op_fn, on_progress=_progress, cancel_event=cancelled_flag, on_preview_frame=preview_cb),
                        )
                    elif kind == "video.retake" and any(p.suffix.lower() in {".mp4", ".mov", ".webm"} for p in input_files) and comfy["reachable"]:
                        artifacts, model_used = execute_localized_video_retake(
                            comfy,
                            input_files,
                            prompt_text,
                            {**params, "seed": seed},
                            work_dir,
                            asset_files_by_id=asset_files_by_id,
                            **_cb_kwargs(execute_localized_video_retake, on_progress=_progress, cancel_event=cancelled_flag, on_preview_frame=preview_cb),
                        )
                    elif kind in {"video.generate", "video.extend", "video.retake"} and (
                        (requested_engine == "wangp" and (wangp["installed"] or not (comfy["reachable"] and any(t in str(params.get("wangp_model") or "").lower() for t in ("hunyuan", "ltx")))))
                        or (not comfy["reachable"] and wangp["installed"])
                    ):
                        wp_steps = int(params.get("steps") or (8 if str(quality_tier or "").lower() in {"quality", "high", "direct_hd", "cinema", "cinema_direct_hd"} else 4)) + (2 if steps_boost else 0)
                        wp_sig = inspect.signature(execute_wangp_video).parameters
                        wp_extra = {
                            k: v
                            for k, v in (("steps", wp_steps), ("negative_prompt", params.get("negative_prompt")), ("cancel_event", cancelled_flag))
                            if k in wp_sig
                        }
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
                            **wp_extra,
                        )
                        model_used = f"wangp:{params.get('wangp_model', 'wan2.2_i2v')}"
                    elif not comfy["reachable"]:
                        seq += 1
                        self._emit_event(client, lease, seq, "retry_wait", None, f"ComfyUI ({comfy['url']}) 与 WanGP 均未就绪，等待本地推理引擎上线")
                        return {"lease": lease, "engine_status": {"comfyui": comfy, "wangp": wangp}}
                    elif kind in {"image.generate", "image.edit", "image.keyframe"}:
                        img_inputs = [p for p in input_files if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}]
                        if kind == "image.edit" and not img_inputs:
                            raise RuntimeError("image.edit 缺少源图片输入素材")
                        if img_inputs and (kind == "image.edit" or params.get("edit_mode") or params.get("multi_ref") or params.get("denoise") is not None):
                            src_id = str(params.get("parent_asset_id") or "")
                            mask_id = str(params.get("mask_asset_id") or "")
                            src_path = asset_files_by_id.get(src_id) or img_inputs[0]
                            src_name = upload_image_to_comfyui(comfy["url"], src_path.name, src_path.read_bytes())
                            mask_name = None
                            extra_refs: list[str] = []
                            if mask_id:
                                mp = asset_files_by_id.get(mask_id) or (img_inputs[1] if len(img_inputs) > 1 else None)
                                if mp and mp.is_file():
                                    mask_name = upload_image_to_comfyui(comfy["url"], mp.name, mp.read_bytes())
                            for ep in img_inputs:
                                if ep == src_path or (mask_id and ep == asset_files_by_id.get(mask_id)):
                                    continue
                                if len(extra_refs) < 2:
                                    extra_refs.append(upload_image_to_comfyui(comfy["url"], ep.name, ep.read_bytes()))
                            img_edit_mode = True
                            wf, model_used = build_image_edit_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                source_image_name=src_name,
                                mask_image_name=mask_name,
                                extra_ref_image_names=extra_refs or None,
                                outpaint_pad=params.get("outpaint_pad"),
                                protect_unmasked=bool(params.get("protect_unmasked", True)),
                                denoise=float(params.get("denoise", 0.65)),
                                seed=seed,
                                lora_name=params.get("lora_name"),
                                negative_prompt=str(params.get("negative_prompt") or "blurry, distorted, artifacts, watermark"),
                                model_override=params.get("model_override"),
                                width=params.get("width"),
                                height=params.get("height"),
                                edit_mode=params.get("edit_mode"),
                                quality_tier=quality_tier,
                                steps_boost=steps_boost,
                                override_workflow=wf_override,
                                ref_strength=top_ref_weight,
                            )
                        else:
                            img_edit_mode = False
                            wf, model_used = build_live_image_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                width=int(params.get("width", 1024)),
                                height=int(params.get("height", 576)),
                                seed=seed,
                                negative_prompt=str(params.get("negative_prompt") or "blurry, distorted, low quality, watermark, text"),
                                model_override=params.get("model_override"),
                                quality_tier=quality_tier,
                                steps_boost=steps_boost,
                                override_workflow=wf_override,
                            )
                        missing_nodes = validate_workflow_against_object_info(comfy["url"], wf)
                        if missing_nodes:
                            raise RuntimeError(f"ComfyUI 缺少节点：{', '.join(missing_nodes)}")
                        t0_gen = time.time()
                        try:
                            artifacts = submit_and_wait_comfyui(
                                comfy["url"],
                                wf,
                                on_progress=_progress,
                                cancel_event=cancelled_flag,
                                on_preview_frame=_push_preview if live_preview_enabled else None,
                            )
                        except RuntimeError as oom_exc:
                            if any(tok in str(oom_exc).lower() for tok in ("out of memory", "oom", "allocation on device")):
                                interrupt_and_free_comfyui(comfy["url"])
                                if img_edit_mode:
                                    raise RuntimeError("显存不足 (OOM)：局部改图/多参考任务不允许自动改成普通生图，已终止以保护原图与参考一致性") from oom_exc
                                safe_w = max(512, (int(params.get("width", 1024)) * 3 // 4) // 16 * 16)
                                safe_h = max(384, (int(params.get("height", 576)) * 3 // 4) // 16 * 16)
                                _progress(0.2, f"图像生成显存不足 (OOM)，同模型仅降分辨率至 {safe_w}x{safe_h} 重试...")
                                wf_retry, model_used = build_live_image_workflow(
                                    prompt=prompt_text,
                                    catalog=comfy,
                                    width=safe_w,
                                    height=safe_h,
                                    seed=seed,
                                    negative_prompt=str(params.get("negative_prompt") or "blurry, distorted, low quality, watermark, text"),
                                    model_override=params.get("model_override"),
                                    quality_tier=quality_tier,
                                    steps_boost=steps_boost,
                                    override_workflow=wf_override,
                                )
                                artifacts = submit_and_wait_comfyui(
                                    comfy["url"],
                                    wf_retry,
                                    on_progress=_progress,
                                    cancel_event=cancelled_flag,
                                    on_preview_frame=_push_preview if live_preview_enabled else None,
                                )
                                oom_downscale = {"width": safe_w, "height": safe_h}
                                model_used = f"{model_used}:oom_recovered({safe_w}x{safe_h})"
                            else:
                                raise
                        try:
                            telem_now = probe_live_gpu_telemetry()
                            client.post(
                                f"{self.controller_url}/api/v1/analytics/benchmarks",
                                json={
                                    "worker_id": self.worker_id,
                                    "gpu_name": self.hardware.get("gpu_name", "GPU"),
                                    "task_type": kind,
                                    "model_id": model_used,
                                    "width": int(params.get("width", 1024)),
                                    "height": int(params.get("height", 576)),
                                    "frames": 1,
                                    "duration_s": round(time.time() - t0_gen, 2),
                                    "vram_peak_mb": round(float(telem_now.get("vram_used_bytes", 0.0)) / (1024.0 * 1024.0), 1),
                                    "status": "succeeded",
                                },
                                timeout=5.0,
                            )
                        except Exception:
                            pass
                    elif kind == "video.extend":
                        artifacts, model_used = execute_video_extend(
                            comfy,
                            input_files,
                            prompt_text,
                            {**params, "seed": seed},
                            work_dir,
                            **_cb_kwargs(execute_video_extend, on_progress=_progress, cancel_event=cancelled_flag, on_preview_frame=preview_cb),
                        )
                    elif kind in {"video.generate", "video.retake"}:
                        img_exts = {".png", ".jpg", ".jpeg", ".webp"}
                        vid_exts = {".mp4", ".mov", ".webm"}
                        img_inputs = [p for p in input_files if p.suffix.lower() in img_exts]
                        first_id = str(params.get("first_frame_asset_id") or "")
                        last_id = str(params.get("last_frame_asset_id") or "")
                        ctrl_id = str(params.get("control_signal_asset_id") or "")
                        kf_ids = [str(k) for k in (params.get("keyframe_asset_ids") or []) if str(k) in asset_files_by_id and asset_files_by_id[str(k)].suffix.lower() in img_exts]
                        start_img_name: str | None = None
                        end_img_name: str | None = None
                        ref_img_names: list[str] = []
                        guide_keyframes: list[tuple[int, str]] = []
                        uploaded_by_aid: dict[str, str] = {}
                        used_as_frame_ids: set[str] = set()

                        def _upload_img_once(aid_key: str, path_obj: Path) -> str:
                            if aid_key and aid_key in uploaded_by_aid:
                                return uploaded_by_aid[aid_key]
                            up_name = upload_image_to_comfyui(comfy["url"], path_obj.name, path_obj.read_bytes())
                            if aid_key:
                                uploaded_by_aid[aid_key] = up_name
                            return up_name

                        ref_only_ids: set[str] = {str(x) for x in (params.get("character_ref_asset_ids") or []) if x}
                        for _rr in (params.get("ref_roles") or []):
                            if isinstance(_rr, dict):
                                _r_aid = str(_rr.get("asset_id") or "")
                                _r_kind = str(_rr.get("pack_type") or _rr.get("role") or "").strip().lower()
                                if _r_aid and _r_kind in {"character", "style"}:
                                    ref_only_ids.add(_r_aid)

                        if first_id and first_id in asset_files_by_id and asset_files_by_id[first_id].suffix.lower() in img_exts:
                            start_img_name = _upload_img_once(first_id, asset_files_by_id[first_id])
                            used_as_frame_ids.add(first_id)
                        if last_id and last_id in asset_files_by_id and asset_files_by_id[last_id].suffix.lower() in img_exts:
                            end_img_name = _upload_img_once(last_id, asset_files_by_id[last_id])
                            used_as_frame_ids.add(last_id)
                        if kf_ids:
                            raw_indices = params.get("keyframe_frame_indices") or []
                            h3_dur = float(params.get("target_duration_seconds", 5.0))
                            span_f = max(17, int(round(h3_dur * (24.0 if requested_engine == "minimax_h3" else float(params.get("fps", 16.0))))))
                            if len(kf_ids) > 5:
                                capability_notices.append(f"keyframe_capacity_capped: requested={len(kf_ids)}, applied=5")
                            for k_idx, kid in enumerate(kf_ids[:5]):
                                k_up = _upload_img_once(kid, asset_files_by_id[kid])
                                fr_pos = int(raw_indices[k_idx]) if k_idx < len(raw_indices) else int(round((span_f - 1) * k_idx / max(1, min(5, len(kf_ids)) - 1)))
                                guide_keyframes.append((max(0, fr_pos), k_up))
                            if not start_img_name:
                                start_img_name = guide_keyframes[0][1]
                            if not end_img_name and len(guide_keyframes) >= 2:
                                end_img_name = guide_keyframes[-1][1]
                        is_h3_char_ref_only = bool(requested_engine == "minimax_h3" and params.get("character_ref") and not first_id and not guide_keyframes)
                        if not start_img_name and not last_id and img_inputs and not is_h3_char_ref_only:
                            non_ctrl_pairs = [
                                (aid, p)
                                for aid, p in asset_files_by_id.items()
                                if aid != ctrl_id and aid not in kf_ids and p.suffix.lower() in img_exts
                            ]
                            if params.get("character_ref") and not first_id and ref_only_ids:
                                frame_cands = [(aid, p) for aid, p in non_ctrl_pairs if aid not in ref_only_ids]
                            else:
                                frame_cands = non_ctrl_pairs
                            if frame_cands:
                                aid0, p0 = frame_cands[0]
                                start_img_name = _upload_img_once(aid0, p0)
                                used_as_frame_ids.add(aid0)
                                if len(frame_cands) > 1 and not params.get("character_ref") and not params.get("control_signal_asset_id"):
                                    aid1, p1 = frame_cands[1]
                                    end_img_name = _upload_img_once(aid1, p1)
                                    used_as_frame_ids.add(aid1)
                            elif not asset_files_by_id and not params.get("character_ref"):
                                start_img_name = upload_image_to_comfyui(comfy["url"], img_inputs[0].name, img_inputs[0].read_bytes())
                        excluded_ids = {first_id, last_id, ctrl_id, *kf_ids, *used_as_frame_ids}
                        for aid, p in asset_files_by_id.items():
                            if aid not in excluded_ids and p.suffix.lower() in img_exts and len(ref_img_names) < 9:
                                ref_img_names.append(_upload_img_once(aid, p))
                        ctrl_path = asset_files_by_id.get(ctrl_id) if ctrl_id else None
                        video_engine_hint = " ".join(
                            str(x)
                            for x in (
                                requested_engine,
                                params.get("wangp_model") or "",
                                (engine_spec or {}).get("workflow_template_id") or "",
                                (engine_spec or {}).get("id") or "",
                            )
                            if x
                        ).lower()
                        is_alt_t2v = any(tok in video_engine_hint for tok in ("hunyuan", "ltx"))
                        if not start_img_name and requested_engine != "minimax_h3" and not is_alt_t2v and not (ctrl_path and comfy.get("has_wan_vace")) and (comfy.get("checkpoints") or comfy.get("unets")):
                            kf_wf = None
                            try:
                                kf_wf, _ = build_live_image_workflow(
                                    prompt=prompt_text,
                                    catalog=comfy,
                                    width=int(params.get("width", 832)),
                                    height=int(params.get("height", 480)),
                                    seed=seed,
                                    quality_tier=quality_tier,
                                    steps_boost=steps_boost,
                                )
                            except RuntimeError:
                                kf_wf = None
                            if kf_wf is not None:
                                _progress(0.08, "自动先由 FLUX/主图模型生成首帧关键帧，再送入 Wan 2.2 视频模型...")
                                kf_out = submit_and_wait_comfyui(
                                    comfy["url"],
                                    kf_wf,
                                    on_progress=_progress,
                                    timeout_s=300.0,
                                    cancel_event=cancelled_flag,
                                    on_preview_frame=preview_cb,
                                )
                                start_img_name = upload_image_to_comfyui(comfy["url"], kf_out[0]["filename"], kf_out[0]["bytes"])

                        if params.get("motion_track_coords") and start_img_name and comfy.get("has_wan_move_track"):
                            video_builder = "motion_track"
                            wf, model_used = build_wan_motion_track_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                start_image_name=start_img_name,
                                track_coords=params.get("motion_track_coords") or [],
                                width=int(params.get("width", 832)),
                                height=int(params.get("height", 480)),
                                frames=int(params.get("frames", 33)),
                                fps=float(params.get("fps", 16.0)),
                                seed=seed,
                            )
                        elif ctrl_path and ctrl_path.is_file() and comfy.get("has_wan_vace") and requested_engine != "minimax_h3":
                            video_builder = "wan_vace_control"
                            ctrl_vid_up = upload_video_to_comfyui(comfy["url"], ctrl_path.name, ctrl_path.read_bytes()) if ctrl_path.suffix.lower() in vid_exts else None
                            ctrl_ref_up = upload_image_to_comfyui(comfy["url"], ctrl_path.name, ctrl_path.read_bytes()) if ctrl_path.suffix.lower() in img_exts else start_img_name
                            wf, model_used = build_wan_vace_video_edit_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                edit_mode=str(params.get("control_signal_type") or "v2v_control"),
                                control_video_name=ctrl_vid_up,
                                ref_image_name=ctrl_ref_up,
                                width=int(params.get("width", 832)),
                                height=int(params.get("height", 480)),
                                frames=int(params.get("frames", 33)),
                                fps=float(params.get("fps", 16.0)),
                                seed=seed,
                                ref_strength=top_ref_weight,
                            )
                        elif requested_engine == "minimax_h3" and comfy.get("has_minimax_h3"):
                            ref_names = ref_img_names or ([start_img_name] if (start_img_name and params.get("character_ref")) else None)
                            video_builder = "minimax_h3"
                            wf, model_used = build_minimax_h3_video_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                start_image_name=None if (ref_names and not first_id and not guide_keyframes) else start_img_name,
                                end_image_name=end_img_name,
                                ref_image_names=ref_names,
                                guide_keyframes=guide_keyframes or None,
                                width=int(params.get("width", 832)),
                                height=int(params.get("height", 480)),
                                duration_seconds=float(params.get("target_duration_seconds", 5.0)),
                                seed=seed,
                                quality_tier=quality_tier,
                                steps_boost=steps_boost,
                                override_workflow=wf_override,
                            )
                        else:
                            if ctrl_id:
                                if params.get("strict_control"):
                                    raise RuntimeError("WAITING_ENGINE: 当前视频引擎未就绪 WanVace/ControlNet 节点，严格控制模式下拒绝退化生成")
                                capability_notices.append(f"control_signal_not_consumed:{params.get('control_signal_type') or 'unknown'}")
                            if len(kf_ids) > 2:
                                capability_notices.append(f"multi_keyframe_requires_minimax_h3: received={len(kf_ids)}, applied_endpoints=2")
                            video_builder = "live"
                            wf, model_used = build_live_video_workflow(
                                prompt=prompt_text,
                                catalog=comfy,
                                start_image_name=start_img_name,
                                end_image_name=end_img_name,
                                camera=params.get("camera"),
                                lora_name=params.get("lora_name"),
                                width=int(params.get("width", 832)),
                                height=int(params.get("height", 480)),
                                frames=int(params.get("frames", 33)),
                                fps=float(params.get("fps", 16.0)),
                                seed=seed,
                                negative_prompt=params.get("negative_prompt"),
                                model_override=params.get("model_override"),
                                quality_tier=quality_tier,
                                steps_boost=steps_boost,
                                override_workflow=wf_override,
                                engine=video_engine_hint,
                                ref_strength=top_ref_weight,
                                ref_weights=ref_weights_map or None,
                            )
                        missing_nodes = validate_workflow_against_object_info(comfy["url"], wf)
                        if missing_nodes:
                            raise RuntimeError(f"ComfyUI 缺少节点：{', '.join(missing_nodes)}")
                        t0_gen = time.time()
                        try:
                            artifacts = submit_and_wait_comfyui(
                                comfy["url"],
                                wf,
                                on_progress=_progress,
                                cancel_event=cancelled_flag,
                                on_preview_frame=_push_preview if live_preview_enabled else None,
                            )
                        except RuntimeError as oom_exc:
                            if any(tok in str(oom_exc).lower() for tok in ("out of memory", "oom", "allocation on device")):
                                # Honest OOM Recovery: SAME model family, SAME LoRA/camera, SAME frame count; only spatial resolution steps down
                                interrupt_and_free_comfyui(comfy["url"])
                                if video_builder != "live":
                                    raise RuntimeError(f"显存不足 (OOM)：{video_builder} 引擎不支持同模型自动降档，已终止以避免擅自更换模型；请降低分辨率或释放显存后重试") from oom_exc
                                safe_w = max(384, (int(params.get("width", 832)) * 3 // 4) // 16 * 16)
                                safe_h = max(256, (int(params.get("height", 480)) * 3 // 4) // 16 * 16)
                                keep_f = int(params.get("frames", 33))
                                _progress(0.2, f"检测到显存不足 (OOM)，同模型同时长仅降分辨率至 {safe_w}x{safe_h}（保持 {keep_f} 帧）重试...")
                                wf_retry, model_used = build_live_video_workflow(
                                    prompt=prompt_text,
                                    catalog=comfy,
                                    start_image_name=start_img_name,
                                    end_image_name=end_img_name,
                                    camera=params.get("camera"),
                                    lora_name=params.get("lora_name"),
                                    width=safe_w,
                                    height=safe_h,
                                    frames=keep_f,
                                    fps=float(params.get("fps", 16.0)),
                                    seed=seed,
                                    negative_prompt=params.get("negative_prompt"),
                                    model_override=params.get("model_override"),
                                    quality_tier=quality_tier,
                                    steps_boost=steps_boost,
                                    override_workflow=wf_override,
                                    engine=video_engine_hint,
                                    ref_strength=top_ref_weight,
                                    ref_weights=ref_weights_map or None,
                                )
                                artifacts = submit_and_wait_comfyui(
                                    comfy["url"],
                                    wf_retry,
                                    on_progress=_progress,
                                    cancel_event=cancelled_flag,
                                    on_preview_frame=_push_preview if live_preview_enabled else None,
                                )
                                oom_downscale = {"width": safe_w, "height": safe_h, "frames": keep_f}
                                model_used = f"{model_used}:oom_recovered({safe_w}x{safe_h})"
                            else:
                                raise
                        try:
                            telem_now = probe_live_gpu_telemetry()
                            client.post(
                                f"{self.controller_url}/api/v1/analytics/benchmarks",
                                json={
                                    "worker_id": self.worker_id,
                                    "gpu_name": self.hardware.get("gpu_name", "GPU"),
                                    "task_type": kind,
                                    "model_id": model_used,
                                    "width": int(params.get("width", 832)),
                                    "height": int(params.get("height", 480)),
                                    "frames": int(params.get("frames", 33)),
                                    "duration_s": round(time.time() - t0_gen, 2),
                                    "vram_peak_mb": round(float(telem_now.get("vram_used_bytes", 0.0)) / (1024.0 * 1024.0), 1),
                                    "status": "succeeded",
                                },
                                timeout=5.0,
                            )
                        except Exception:
                            pass
                        if params.get("extend_segments") and requested_engine != "minimax_h3":
                            artifacts, ext_tag = execute_multi_segment_video(
                                comfy,
                                artifacts,
                                prompt_text,
                                {**params, "seed": seed},
                                work_dir,
                                **_cb_kwargs(execute_multi_segment_video, on_progress=_progress, cancel_event=cancelled_flag, on_preview_frame=preview_cb),
                            )
                            if ext_tag:
                                model_used = ext_tag
                    else:
                        raise RuntimeError(f"当前 50 系节点不支持任务类型 {kind}")
                else:
                    aux_params = {**params, "_prefer_amf": self.hardware["pool"] == "aux_amd"}
                    if kind == "enhance.video":
                        artifacts, model_used = execute_visual_enhance(
                            {"reachable": False},
                            input_files,
                            aux_params,
                            work_dir,
                            **_cb_kwargs(execute_visual_enhance, on_progress=_progress, cancel_event=cancelled_flag, on_preview_frame=preview_cb),
                        )
                    else:
                        model_used = f"{self.hardware['pool']}:amf" if self.hardware["pool"] == "aux_amd" else self.hardware["pool"]
                        artifacts = execute_aux_task(kind, aux_params, input_files, work_dir)

                uploaded_ids: list[str] = []
                uploaded_hashes: list[str] = []
                if not artifacts:
                    raise RuntimeError("推理流程结束但没有产出任何文件，按失败上报（绝不以空结果标记成功）")
                for art in artifacts:
                    saved = self._upload_output_asset(client, project_id, art)
                    uploaded_ids.append(saved["id"])
                    uploaded_hashes.append(art["sha256"])

                if cancelled_flag.is_set():
                    seq += 1
                    self._emit_event(client, lease, seq, "cancelled", None, "任务已收到主控端取消指令并释放显存")
                    return {"lease": lease, "cancelled": True}

                commit = self._request_with_retry(
                    client,
                    "POST",
                    f"{self.controller_url}/api/v1/workers/{self.worker_id}/jobs/{lease['job_id']}/commit",
                    json={
                        "attempt_id": lease["attempt_id"],
                        "fence": lease["fence"],
                        "output_asset_ids": uploaded_ids,
                        "output_hashes": uploaded_hashes,
                        "metrics": {"model_used": model_used, "pool": self.hardware["pool"], "artifact_count": len(uploaded_ids), "oom_resolution_downscale": oom_downscale or None, "capability_notices": capability_notices or None, **({"lora_name": installed_lora_name} if installed_lora_name else {}), "telemetry": probe_live_gpu_telemetry()},
                    },
                    timeout=90.0,
                )
                return {"lease": lease, "committed": commit.json(), "output_asset_ids": uploaded_ids, "model_used": model_used}
        except Exception as exc:
            seq += 1
            self._emit_event(client, lease, seq, "failed", None, f"{type(exc).__name__}: {exc}")
            return {"lease": lease, "error": str(exc)}
        finally:
            hb_stop.set()
            hb_thread.join(timeout=1.0)


def main() -> None:
    for _stream in (sys.stdout, sys.stderr):
        if _stream is not None and hasattr(_stream, "reconfigure"):
            try:
                _stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    cfg = load_worker_config()
    ap = argparse.ArgumentParser(description="NARRALUME GPU/Aux Worker")
    ap.add_argument("--config", default=None, help="Path to persistent worker_config.json (defaults to %%LOCALAPPDATA%%\\Narralume\\Worker\\worker_config.json)")
    ap.add_argument("--controller-url", default=os.getenv("NARRALUME_CONTROLLER_URL") or str(cfg.get("controller_url") or "http://127.0.0.1:8000"))
    ap.add_argument("--worker-id", default=os.getenv("NARRALUME_WORKER_ID") or cfg.get("worker_id"))
    ap.add_argument("--pairing-code", default=os.getenv("NARRALUME_PAIRING_CODE") or str(cfg.get("pairing_code") or "NARRALUME-LOCAL-PAIR"))
    ap.add_argument("--comfy-url", default=os.getenv("NARRALUME_COMFYUI_URL") or cfg.get("comfy_url"))
    ap.add_argument("--chunk-size-mb", type=int, default=int(os.getenv("NARRALUME_UPLOAD_CHUNK_MB") or cfg.get("chunk_size_mb") or 16))
    ap.add_argument("--temporal-address", default=os.getenv("TEMPORAL_ADDRESS") or str(cfg.get("temporal_address") or ""))
    ap.add_argument("--probe-only", action="store_true", help="Print detected GPU/pool/engines and exit")
    ap.add_argument("--once", action="store_true", help="Register, execute at most one job, and exit")
    ap.add_argument("--interval", type=float, default=float(cfg.get("interval_s") or 3.0))
    args = ap.parse_args()
    if args.config:
        file_cfg = load_worker_config(Path(args.config))
        if file_cfg:
            if "--controller-url" not in sys.argv and file_cfg.get("controller_url"):
                args.controller_url = str(file_cfg["controller_url"])
            if "--pairing-code" not in sys.argv and file_cfg.get("pairing_code"):
                args.pairing_code = str(file_cfg["pairing_code"])
            if "--comfy-url" not in sys.argv and file_cfg.get("comfy_url"):
                args.comfy_url = str(file_cfg["comfy_url"])
            if "--worker-id" not in sys.argv and file_cfg.get("worker_id"):
                args.worker_id = str(file_cfg["worker_id"])
            if "--chunk-size-mb" not in sys.argv and file_cfg.get("chunk_size_mb"):
                args.chunk_size_mb = int(file_cfg["chunk_size_mb"])
            if "--interval" not in sys.argv and file_cfg.get("interval_s"):
                args.interval = float(file_cfg["interval_s"])

    if not args.probe_only and not args.once:
        try:
            import velopack  # type: ignore

            velopack.App().run()
        except Exception:
            pass

    agent = NarralumeWorkerAgent(
        args.controller_url,
        worker_id=args.worker_id,
        pairing_code=args.pairing_code,
        comfy_url=args.comfy_url,
        chunk_size_mb=args.chunk_size_mb,
    )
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
        reg = None
        while reg is None:
            try:
                reg = agent.pair_and_register(client)
                print(f"[WORKER] Registered {agent.worker_id} -> {reg}", flush=True)
            except KeyboardInterrupt:
                return
            except Exception as exc:
                if args.once:
                    raise
                print(f"[WORKER] 等待主控端 {args.controller_url} 就绪 ({type(exc).__name__}: {exc})，{args.interval}s 后自动重试...", flush=True)
                time.sleep(args.interval)
        if args.once:
            res = agent.poll_once(client)
            print(json.dumps({"once_result": res}, ensure_ascii=False, default=str))
            return
        while True:
            try:
                res = agent.poll_once(client)
                if res:
                    print(f"[WORKER] Processed job -> {res.get('output_asset_ids') or res.get('error')}", flush=True)
            except KeyboardInterrupt:
                break
            except Exception as exc:
                print(f"[WORKER] Poll warning ({type(exc).__name__}): {exc}，尝试重新配对注册...", flush=True)
                try:
                    agent.pair_and_register(client)
                except Exception:
                    pass
            time.sleep(args.interval)


if __name__ == "__main__":
    main()
