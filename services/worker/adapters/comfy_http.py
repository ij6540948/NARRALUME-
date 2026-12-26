"""Thin ComfyUI HTTP discovery, upload, /prompt submit, /history poll & /view download transport bridge."""
from __future__ import annotations

import hashlib
import json
import mimetypes
import os
import struct
import threading
import time
import uuid
from typing import Any, Callable

import httpx

from .workflow_loader import load_worker_studio_settings


def _comfy_cfg() -> dict[str, Any]:
    return dict((load_worker_studio_settings().get("comfyui_defaults") or {}))


def _extract_combo_list(obj_info: dict[str, Any], node_name: str, field: str) -> list[str]:
    spec = (obj_info.get(node_name) or {}).get("input", {}).get("required", {}).get(field)
    if isinstance(spec, list) and spec:
        if isinstance(spec[0], list):
            return [str(x) for x in spec[0]]
        if spec[0] == "COMBO" and len(spec) > 1 and isinstance(spec[1], dict) and isinstance(spec[1].get("options"), list):
            return [str(x) for x in spec[1]["options"]]
    return []


def discover_comfyui(preferred_url: str | None = None) -> dict[str, Any]:
    """Discover live local ComfyUI server and inspect installed models/nodes (V1 & V3 schema)."""
    ports = tuple(_comfy_cfg().get("ports") or (8188, 8189, 8190, 8180))
    candidates: list[str] = []
    for raw in (preferred_url, os.getenv("NARRALUME_COMFYUI_URL")):
        if raw and raw.strip():
            candidates.append(raw.strip().rstrip("/"))
    for port in ports:
        if (url := f"http://127.0.0.1:{int(port)}") not in candidates:
            candidates.append(url)

    for url in candidates:
        try:
            with httpx.Client(timeout=2.5) as client:
                r = client.get(f"{url}/system_stats")
                if r.status_code != 200:
                    continue
                stats = r.json()
                info_r = client.get(f"{url}/object_info", timeout=8.0)
                obj_info = info_r.json() if info_r.status_code == 200 else {}
                checkpoints = _extract_combo_list(obj_info, "CheckpointLoaderSimple", "ckpt_name")
                unets = _extract_combo_list(obj_info, "UNETLoader", "unet_name")
                clips = _extract_combo_list(obj_info, "CLIPLoader", "clip_name")
                vaes = _extract_combo_list(obj_info, "VAELoader", "vae_name")
                loras = _extract_combo_list(obj_info, "LoraLoaderModelOnly", "lora_name") or _extract_combo_list(obj_info, "LoraLoader", "lora_name")
                upscale_models = _extract_combo_list(obj_info, "UpscaleModelLoader", "model_name")
                interp_models = _extract_combo_list(obj_info, "FrameInterpolationModelLoader", "model_name")
                has_native_interp = "FrameInterpolate" in obj_info and "FrameInterpolationModelLoader" in obj_info
                rife_legacy = next((k for k in obj_info if "rife" in k.lower() and "vfi" in k.lower()), None)
                has_seedvr2_nodes = all(k in obj_info for k in ("SeedVR2Preprocess", "SeedVR2Conditioning", "SeedVR2PostProcessing"))
                seedvr2_unet = next((u for u in unets if "seedvr2" in u.lower()), None)
                seedvr2_vae = next((v for v in vaes if "seedvr2" in v.lower()), None)
                sam3_ckpt = next((c for c in checkpoints if "sam3" in c.lower()), None)
                return {
                    "reachable": True, "url": url, "stats": stats, "node_count": len(obj_info),
                    "has_sage_kj": "PathchSageAttentionKJ" in obj_info,
                    "has_seedvr2_nodes": has_seedvr2_nodes, "has_seedvr2": bool(has_seedvr2_nodes and seedvr2_unet and seedvr2_vae),
                    "seedvr2_unet": seedvr2_unet, "seedvr2_vae": seedvr2_vae,
                    "has_frame_interpolate": bool(has_native_interp and interp_models),
                    "has_rife": bool((has_native_interp and interp_models) or rife_legacy),
                    "rife_node": "FrameInterpolate" if has_native_interp else rife_legacy,
                    "frame_interpolation_models": interp_models,
                    "has_sam3_nodes": "SAM3_Detect" in obj_info,
                    "has_sam3_video": "SAM3_VideoTrack" in obj_info and "SAM3_TrackToMask" in obj_info,
                    "has_sam3": bool("SAM3_Detect" in obj_info and sam3_ckpt),
                    "sam3_checkpoint": sam3_ckpt, "sam3_node": "SAM3_Detect" if "SAM3_Detect" in obj_info else None,
                    "video_load_node": next((k for k in ("LoadVideo", "VHS_LoadVideo") if k in obj_info), None),
                    "has_get_video_components": "GetVideoComponents" in obj_info,
                    "has_wan_i2v": "WanImageToVideo" in obj_info, "has_wan_fl2v": "WanFirstLastFrameToVideo" in obj_info,
                    "has_wan_camera": "WanCameraEmbedding" in obj_info and "WanCameraImageToVideo" in obj_info,
                    "camera_poses": _extract_combo_list(obj_info, "WanCameraEmbedding", "camera_pose"),
                    "has_wan_vace": "WanVaceToVideo" in obj_info,
                    "has_wan_move_track": "WanMoveTrackToVideo" in obj_info and "WanMoveTracksFromCoords" in obj_info,
                    "has_wan_animate": "WanAnimateToVideo" in obj_info or "WanAnimate2ToVideo" in obj_info,
                    "has_outpaint": "ImagePadForOutpaint" in obj_info, "has_composite_masked": "ImageCompositeMasked" in obj_info,
                    "has_qwen_edit": "TextEncodeQwenImageEditPlus" in obj_info,
                    "has_minimax_h3": "MiniMaxH3ImageToVideo" in obj_info, "has_minimax_h3_ref": "MiniMaxH3ReferenceToVideo" in obj_info,
                    "has_minimax_add_guide": "MiniMaxH3AddGuide" in obj_info, "has_separate_av": "LTXVSeparateAVLatent" in obj_info,
                    "has_minimax_remover": any("remover" in u.lower() for u in unets),
                    "has_save_video": "SaveVideo" in obj_info, "has_create_video": "CreateVideo" in obj_info,
                    "checkpoints": checkpoints, "unets": unets, "clips": clips, "vaes": vaes, "loras": loras, "upscale_models": upscale_models,
                }
        except Exception:
            continue
    return {"reachable": False, "url": candidates[0] if candidates else "http://127.0.0.1:8188", "checkpoints": [], "unets": [], "clips": [], "vaes": [], "loras": [], "upscale_models": [], "frame_interpolation_models": []}


def upload_image_to_comfyui(base_url: str, filename: str, raw_bytes: bytes) -> str:
    with httpx.Client(timeout=30.0) as client:
        r = client.post(f"{base_url.rstrip('/')}/upload/image", files={"image": (filename, raw_bytes, mimetypes.guess_type(filename)[0] or "image/png")}, data={"overwrite": "true"})
        r.raise_for_status()
        return str(r.json().get("name", filename))


def upload_video_to_comfyui(base_url: str, filename: str, raw_bytes: bytes) -> str:
    return upload_image_to_comfyui(base_url, filename, raw_bytes)


def _assert_no_blocked_cloud_nodes(workflow: dict[str, Any]) -> None:
    """Enforce P08 local-only boundary: block paid ComfyUI cloud API nodes unless explicitly permitted in studio_settings.json."""
    sec_cfg = dict((load_worker_studio_settings().get("comfyui_security") or {}))
    if bool(sec_cfg.get("allow_cloud_nodes", False)):
        return
    patterns = [str(p).lower() for p in (sec_cfg.get("blocked_cloud_node_patterns") or ("Kling", "Runway", "Luma", "MinimaxAPI", "OpenAI", "VeoAPI", "ComfyAPINode")) if p]
    blocked: list[str] = []
    for node_id, node_def in (workflow or {}).items():
        if not isinstance(node_def, dict):
            continue
        ctype = str(node_def.get("class_type") or "")
        low = ctype.lower()
        if any(pat in low for pat in patterns):
            blocked.append(f"{node_id}:{ctype}")
    if blocked:
        raise PermissionError(f"CLOUD_NODE_BLOCKED (P08): 本地算力节点禁止执行未授权云端付费节点 {', '.join(blocked)}")


def _interrupt_and_delete_prompt(client: httpx.Client, root: str, prompt_id: str) -> None:
    try:
        client.post(f"{root}/interrupt", json={}, timeout=4.0)
        client.post(f"{root}/queue", json={"delete": [prompt_id]}, timeout=4.0)
    except Exception:
        pass


def _start_comfyui_ws_preview_listener(
    root: str,
    client_id: str,
    prompt_id_ref: list[str],
    on_progress: Callable[[float, str], None] | None,
    on_preview_frame: Callable[[bytes, int, int, str], None] | None,
    stop_event: threading.Event,
) -> threading.Thread | None:
    """Subscribe to official ComfyUI `/ws?clientId=` stream for real sampling progress & binary intermediate preview frames (T10 / A18-06)."""
    if on_preview_frame is None and on_progress is None:
        return None
    ws_url = root.replace("https://", "wss://", 1).replace("http://", "ws://", 1) + f"/ws?clientId={client_id}"

    def _ws_worker() -> None:
        try:
            from websockets.sync.client import connect as ws_connect  # type: ignore
        except Exception:
            return
        cur_step, cur_max, last_frame_ts = 0, 0, -10.0
        try:
            with ws_connect(ws_url, open_timeout=3.0, close_timeout=1.5) as ws:
                while not stop_event.is_set():
                    try:
                        msg = ws.recv(timeout=0.5)
                    except TimeoutError:
                        continue
                    except Exception:
                        break
                    if isinstance(msg, str):
                        try:
                            ev = json.loads(msg)
                        except Exception:
                            continue
                        etype, data = ev.get("type"), ev.get("data") or {}
                        pid = prompt_id_ref[0] if prompt_id_ref else ""
                        if pid and data.get("prompt_id") and data.get("prompt_id") != pid:
                            continue
                        if etype == "progress" and int(data.get("max") or 0) > 0:
                            cur_step, cur_max = int(data.get("value") or 0), int(data.get("max") or 1)
                            if on_progress:
                                pct = round(0.12 + 0.80 * (cur_step / max(1, cur_max)), 3)
                                on_progress(pct, f"实时采样中 · 第 {cur_step}/{cur_max} 步")
                        elif etype == "executing" and data.get("node") is None and pid:
                            break
                    elif isinstance(msg, (bytes, bytearray)) and len(msg) > 12 and on_preview_frame is not None:
                        ev_code, fmt_code = struct.unpack(">II", msg[:8])
                        if ev_code == 1 and fmt_code in {1, 2}:
                            now = time.monotonic()
                            if now - last_frame_ts >= 1.2:
                                last_frame_ts = now
                                mime = "image/jpeg" if fmt_code == 1 else "image/png"
                                try:
                                    on_preview_frame(bytes(msg[8:]), cur_step, cur_max, mime)
                                except Exception:
                                    pass
        except Exception:
            return

    th = threading.Thread(target=_ws_worker, daemon=True)
    th.start()
    return th


def submit_and_wait_comfyui(
    base_url: str,
    workflow: dict[str, Any],
    on_progress: Callable[[float, str], None] | None = None,
    timeout_s: float = 900.0,
    cancel_event: Any | None = None,
    on_preview_frame: Callable[[bytes, int, int, str], None] | None = None,
) -> list[dict[str, Any]]:
    """Submit workflow to ComfyUI `/prompt`, stream WS previews, poll `/queue` + `/history/{id}`, interrupt on timeout/cancel, and fetch `/view`."""
    _assert_no_blocked_cloud_nodes(workflow)
    root, client_id = base_url.rstrip("/"), f"narralume-{uuid.uuid4().hex[:10]}"
    ws_stop = threading.Event()
    prompt_id_ref: list[str] = [""]
    max_pct_ref: list[float] = [0.05]

    def _mono_progress(pct: float, msg: str) -> None:
        if on_progress is None:
            return
        safe_pct = max(max_pct_ref[0], float(pct))
        max_pct_ref[0] = safe_pct
        on_progress(safe_pct, msg)

    ws_thread = _start_comfyui_ws_preview_listener(root, client_id, prompt_id_ref, _mono_progress if on_progress else None, on_preview_frame, ws_stop) if (on_progress is not None or on_preview_frame is not None) else None
    try:
      with httpx.Client(timeout=30.0) as client:
        r = client.post(f"{root}/prompt", json={"prompt": workflow, "client_id": client_id})
        if r.status_code != 200:
            raise RuntimeError(f"ComfyUI /prompt rejected ({r.status_code}): {r.text[:500]}")
        prompt_id = r.json()["prompt_id"]
        prompt_id_ref[0] = prompt_id
        if on_progress:
            _mono_progress(0.1, f"ComfyUI 已受理任务 prompt_id={prompt_id}")
        deadline, tick = time.time() + timeout_s, 0
        while time.time() < deadline:
            if cancel_event is not None and getattr(cancel_event, "is_set", lambda: False)():
                _interrupt_and_delete_prompt(client, root, prompt_id)
                raise RuntimeError(f"ComfyUI execution cancelled by user for prompt_id={prompt_id}")
            tick += 1
            hr = client.get(f"{root}/history/{prompt_id}")
            if hr.status_code == 200 and (entry := hr.json().get(prompt_id)):
                status_obj = entry.get("status") or {}
                if status_obj.get("status_str") == "error":
                    raise RuntimeError(f"ComfyUI execution error: {status_obj.get('messages')}")
                artifacts: list[dict[str, Any]] = []
                for out_block in (entry.get("outputs") or {}).values():
                    for bucket in ("videos", "gifs", "images", "audio"):
                        for item in out_block.get(bucket) or []:
                            fname = item.get("filename")
                            if not fname or item.get("type", "output") != "output":
                                continue
                            vr = client.get(f"{root}/view", params={"filename": fname, "subfolder": item.get("subfolder", ""), "type": "output"}, timeout=120.0)
                            vr.raise_for_status()
                            raw = vr.content
                            mime = mimetypes.guess_type(fname)[0] or ("video/mp4" if fname.endswith(".mp4") else "image/png")
                            artifacts.append({"filename": fname, "mime": mime, "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw), "comfy_prompt_id": prompt_id})
                if artifacts:
                    if on_progress:
                        _mono_progress(0.95, f"ComfyUI 出片完成，产出 {len(artifacts)} 个真实媒体文件")
                    return artifacts
            if on_progress and tick % 5 == 0:
                q_state = "显卡执行中"
                try:
                    qr = client.get(f"{root}/queue", timeout=3.0)
                    if qr.status_code == 200:
                        qd = qr.json()
                        in_run = any(isinstance(x, list) and len(x) > 1 and x[1] == prompt_id for x in (qd.get("queue_running") or []))
                        in_pend = any(isinstance(x, list) and len(x) > 1 and x[1] == prompt_id for x in (qd.get("queue_pending") or []))
                        q_state = "ComfyUI GPU 推理中" if in_run else ("ComfyUI 队列排队中" if in_pend else "ComfyUI 写入输出中")
                except Exception:
                    pass
                _mono_progress(0.5 if "推理" in q_state else 0.25, f"{q_state}（已用 {tick}s）")
            time.sleep(1.0)
        # Redline #3: ALWAYS interrupt & purge timed-out prompt so zombie GPU inference never saturates VRAM!
        _interrupt_and_delete_prompt(client, root, prompt_id)
      raise TimeoutError(f"ComfyUI execution timed out after {timeout_s}s for prompt_id={prompt_id} (interrupted)")
    finally:
        ws_stop.set()
        if ws_thread is not None:
            ws_thread.join(timeout=1.5)
