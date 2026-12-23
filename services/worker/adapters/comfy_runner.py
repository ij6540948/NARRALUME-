"""Real ComfyUI & WanGP execution bridge for 6x16GB RTX 50-series video/image pool.

Auto-discovers live ComfyUI across configured URL & loopback ports (8188/8189/8190/8180),
builds executable workflows strictly matching installed checkpoints/UNETs/LoRAs/nodes,
submits via `/prompt`, polls `/history/{id}`, and downloads verified output media bytes.
"""
from __future__ import annotations

import hashlib
import mimetypes
import os
import subprocess
import time
import uuid
from pathlib import Path
from typing import Any, Callable

import httpx

DEFAULT_COMFY_PORTS = (8188, 8189, 8190, 8180)


def _extract_combo_list(obj_info: dict[str, Any], node_name: str, field: str) -> list[str]:
    node = obj_info.get(node_name) or {}
    req = node.get("input", {}).get("required", {})
    spec = req.get(field)
    if isinstance(spec, list) and spec:
        # ComfyUI V1 schema: [["opt1", "opt2"], {...}]
        if isinstance(spec[0], list):
            return [str(x) for x in spec[0]]
        # ComfyUI 0.48+ V3 schema: ["COMBO", {"options": ["opt1", "opt2"]}]
        if spec[0] == "COMBO" and len(spec) > 1 and isinstance(spec[1], dict):
            opts = spec[1].get("options")
            if isinstance(opts, list):
                return [str(x) for x in opts]
    return []


def discover_comfyui(preferred_url: str | None = None) -> dict[str, Any]:
    """Discover a live local ComfyUI server and inspect its real installed models/nodes (V1 & V3 schema)."""
    candidates: list[str] = []
    for raw in (preferred_url, os.getenv("NARRALUME_COMFYUI_URL")):
        if raw and raw.strip():
            candidates.append(raw.strip().rstrip("/"))
    for port in DEFAULT_COMFY_PORTS:
        url = f"http://127.0.0.1:{port}"
        if url not in candidates:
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
                vload_node = next((k for k in ("LoadVideo", "VHS_LoadVideo") if k in obj_info), None)

                has_minimax_h3 = "MiniMaxH3ImageToVideo" in obj_info
                has_minimax_h3_ref = "MiniMaxH3ReferenceToVideo" in obj_info
                has_separate_av = "LTXVSeparateAVLatent" in obj_info
                has_minimax_remover = any("remover" in u.lower() for u in unets)
                camera_poses = _extract_combo_list(obj_info, "WanCameraEmbedding", "camera_pose")
                return {
                    "reachable": True,
                    "url": url,
                    "stats": stats,
                    "node_count": len(obj_info),
                    "has_sage_kj": "PathchSageAttentionKJ" in obj_info,
                    "has_seedvr2_nodes": has_seedvr2_nodes,
                    "has_seedvr2": bool(has_seedvr2_nodes and seedvr2_unet and seedvr2_vae),
                    "seedvr2_unet": seedvr2_unet,
                    "seedvr2_vae": seedvr2_vae,
                    "has_frame_interpolate": bool(has_native_interp and interp_models),
                    "has_rife": bool((has_native_interp and interp_models) or rife_legacy),
                    "rife_node": "FrameInterpolate" if has_native_interp else rife_legacy,
                    "frame_interpolation_models": interp_models,
                    "has_sam3_nodes": "SAM3_Detect" in obj_info,
                    "has_sam3_video": "SAM3_VideoTrack" in obj_info and "SAM3_TrackToMask" in obj_info,
                    "has_sam3": bool("SAM3_Detect" in obj_info and sam3_ckpt),
                    "sam3_checkpoint": sam3_ckpt,
                    "sam3_node": "SAM3_Detect" if "SAM3_Detect" in obj_info else None,
                    "video_load_node": vload_node,
                    "has_get_video_components": "GetVideoComponents" in obj_info,
                    "has_wan_i2v": "WanImageToVideo" in obj_info,
                    "has_wan_fl2v": "WanFirstLastFrameToVideo" in obj_info,
                    "has_wan_camera": "WanCameraEmbedding" in obj_info and "WanCameraImageToVideo" in obj_info,
                    "camera_poses": camera_poses,
                    "has_wan_vace": "WanVaceToVideo" in obj_info,
                    "has_wan_move_track": "WanMoveTrackToVideo" in obj_info and "WanMoveTracksFromCoords" in obj_info,
                    "has_wan_animate": "WanAnimateToVideo" in obj_info or "WanAnimate2ToVideo" in obj_info,
                    "has_outpaint": "ImagePadForOutpaint" in obj_info,
                    "has_composite_masked": "ImageCompositeMasked" in obj_info,
                    "has_qwen_edit": "TextEncodeQwenImageEditPlus" in obj_info,
                    "has_minimax_h3": has_minimax_h3,
                    "has_minimax_h3_ref": has_minimax_h3_ref,
                    "has_minimax_add_guide": "MiniMaxH3AddGuide" in obj_info,
                    "has_separate_av": has_separate_av,
                    "has_minimax_remover": has_minimax_remover,
                    "has_save_video": "SaveVideo" in obj_info,
                    "has_create_video": "CreateVideo" in obj_info,
                    "checkpoints": checkpoints,
                    "unets": unets,
                    "clips": clips,
                    "vaes": vaes,
                    "loras": loras,
                    "upscale_models": upscale_models,
                }
        except Exception:
            continue
    return {"reachable": False, "url": candidates[0] if candidates else "http://127.0.0.1:8188", "checkpoints": [], "unets": [], "clips": [], "vaes": [], "loras": [], "upscale_models": [], "frame_interpolation_models": []}


def _pick(items: list[str], patterns: tuple[str, ...]) -> str | None:
    for pat in patterns:
        for it in items:
            if pat in it.lower():
                return it
    return None


def upload_image_to_comfyui(base_url: str, filename: str, raw_bytes: bytes) -> str:
    """Upload a reference/start image to ComfyUI `/upload/image` and return its server name."""
    with httpx.Client(timeout=30.0) as client:
        r = client.post(f"{base_url.rstrip('/')}/upload/image", files={"image": (filename, raw_bytes, mimetypes.guess_type(filename)[0] or "image/png")}, data={"overwrite": "true"})
        r.raise_for_status()
        return str(r.json().get("name", filename))


def upload_video_to_comfyui(base_url: str, filename: str, raw_bytes: bytes) -> str:
    """Upload an input video clip to ComfyUI `/upload/image` input folder for VHS_LoadVideo / SeedVR2 / RIFE."""
    return upload_image_to_comfyui(base_url, filename, raw_bytes)


def build_live_image_workflow(
    prompt: str,
    catalog: dict[str, Any],
    width: int = 1024,
    height: int = 576,
    seed: int = 42,
    negative_prompt: str = "blurry, distorted, low quality, watermark, text",
    model_override: str | None = None,
) -> tuple[dict[str, Any], str]:
    """Build an executable ComfyUI image workflow matching actual installed checkpoints/UNETs (freely switchable via model_override)."""
    w = max(256, (int(width) // 16) * 16)
    h = max(256, (int(height) // 16) * 16)
    checkpoints = catalog.get("checkpoints", [])
    unets = catalog.get("unets", [])
    ckpt = (model_override if model_override and model_override in checkpoints else None) or (
        None if (model_override and model_override in unets) else (_pick(checkpoints, ("flux1-schnell", "flux", "sdxl", "sd")) or (checkpoints[0] if checkpoints else None))
    )
    if ckpt:
        is_schnell = "schnell" in ckpt.lower()
        steps = 4 if is_schnell else 20
        cfg = 1.0 if is_schnell else 5.0
        wf: dict[str, Any] = {
            "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": ckpt}},
            "2": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["1", 1]}},
            "3": {"class_type": "CLIPTextEncode", "inputs": {"text": negative_prompt, "clip": ["1", 1]}},
            "4": {"class_type": "EmptySD3LatentImage" if "flux" in ckpt.lower() else "EmptyLatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}},
            "5": {
                "class_type": "KSampler",
                "inputs": {
                    "model": ["1", 0],
                    "positive": ["2", 0],
                    "negative": ["3", 0],
                    "latent_image": ["4", 0],
                    "seed": int(seed),
                    "steps": steps,
                    "cfg": cfg,
                    "sampler_name": "euler",
                    "scheduler": "simple",
                    "denoise": 1.0,
                },
            },
            "6": {"class_type": "VAEDecode", "inputs": {"samples": ["5", 0], "vae": ["1", 2]}},
            "7": {"class_type": "SaveImage", "inputs": {"images": ["6", 0], "filename_prefix": "narralume_keyframe"}},
        }
        if catalog.get("has_sage_kj"):
            wf["10"] = {"class_type": "PathchSageAttentionKJ", "inputs": {"model": ["1", 0], "sage_attention": "sageattn_qk_int8_pv_fp16_cuda"}}
            wf["5"]["inputs"]["model"] = ["10", 0]
        return wf, ckpt

    unet = _pick(catalog.get("unets", []), ("z_image", "qwen_image", "flux"))
    clip = _pick(catalog.get("clips", []), ("qwen_3", "qwen_2.5", "clip"))
    vae = _pick(catalog.get("vaes", []), ("ae.safetensors", "qwen_image_vae", "qwen_image_2.1_vae"))
    if unet and clip and vae:
        wf = {
            "1": {"class_type": "UNETLoader", "inputs": {"unet_name": unet, "weight_dtype": "default"}},
            "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": clip, "type": "lumina2" if "z_image" in unet.lower() else "qwen_image"}},
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": vae}},
            "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
            "5": {"class_type": "CLIPTextEncode", "inputs": {"text": negative_prompt, "clip": ["2", 0]}},
            "6": {"class_type": "EmptySD3LatentImage", "inputs": {"width": w, "height": h, "batch_size": 1}},
            "7": {
                "class_type": "KSampler",
                "inputs": {
                    "model": ["1", 0],
                    "positive": ["4", 0],
                    "negative": ["5", 0],
                    "latent_image": ["6", 0],
                    "seed": int(seed),
                    "steps": 8,
                    "cfg": 1.0,
                    "sampler_name": "euler",
                    "scheduler": "simple",
                    "denoise": 1.0,
                },
            },
            "8": {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}},
            "9": {"class_type": "SaveImage", "inputs": {"images": ["8", 0], "filename_prefix": "narralume_keyframe"}},
        }
        return wf, unet
    raise RuntimeError("本机 ComfyUI 未检测到可用的图像 Checkpoint 或 UNET 模型，请先运行 scripts/install_gpu_50xx_engines.ps1")


CAMERA_POSE_TO_WAN: dict[str, str] = {
    "static": "Static",
    "pan_up": "Pan Up",
    "tilt_up": "Pan Up",
    "pan_down": "Pan Down",
    "tilt_down": "Pan Down",
    "pan_left": "Pan Left",
    "pan_right": "Pan Right",
    "push_in": "Zoom In",
    "dolly_in": "Zoom In",
    "zoom_in": "Zoom In",
    "pull_out": "Zoom Out",
    "zoom_out": "Zoom Out",
    "orbit": "ClockWise (CW)",
    "cw": "ClockWise (CW)",
    "acw": "Anti Clockwise (ACW)",
}


def build_minimax_h3_video_workflow(
    prompt: str,
    catalog: dict[str, Any],
    *,
    start_image_name: str | None = None,
    end_image_name: str | None = None,
    ref_image_names: list[str] | None = None,
    guide_keyframes: list[tuple[int, str]] | None = None,
    width: int = 832,
    height: int = 480,
    duration_seconds: float = 5.0,
    seed: int = 42,
) -> tuple[dict[str, Any], str]:
    """Compile official ComfyUI 0.48 MiniMax H3 video+audio workflow (FL2VA or Ref2VA character reference)."""
    w = max(256, (int(width) // 32) * 32)
    h = max(256, (int(height) // 32) * 32)
    raw_f = max(5, int(round(duration_seconds * 24.0)))
    length = raw_f + (5 - (raw_f % 17)) % 17
    use_ref = bool(ref_image_names and catalog.get("has_minimax_h3_ref"))
    unet = _pick(catalog.get("unets", []), ("minimax_h3_ref2va_pruned_nvfp4", "minimax_h3_ref2va") if use_ref else ("minimax_h3_fl2va", "fastvideo_fasth3"))
    clip = _pick(catalog.get("clips", []), ("qwen3vl_32b_minimax_h3", "minimax"))
    v_vae = _pick(catalog.get("vaes", []), ("minimax_h3_video_vae_fp16", "minimax_h3_video_vae"))
    a_vae = _pick(catalog.get("vaes", []), ("minimax_h3_audio_vae",))
    lora = _pick(catalog.get("loras", []), ("minimax_h3_ref2v_turbo", "minimax_h3_turbo") if use_ref else ("minimax_h3_fl2v_turbo_8step", "minimax_h3_fl2v_turbo_4step", "minimax_h3_turbo"))
    if not (unet and clip and v_vae and a_vae):
        raise RuntimeError("本机 ComfyUI 缺少 MiniMax H3 权重（UNET/Qwen3VL-CLIP/Video-VAE/Audio-VAE）")

    wf: dict[str, Any] = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": unet, "weight_dtype": "default"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": clip, "type": "minimax", "device": "default"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": v_vae}},
        "4": {"class_type": "VAELoader", "inputs": {"vae_name": a_vae}},
    }
    model_ref: list[Any] = ["1", 0]
    steps = 8 if (lora and "8step" in lora.lower()) else (4 if lora else 20)
    if lora:
        wf["5"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": model_ref, "lora_name": lora, "strength_model": 1.0}}
        model_ref = ["5", 0]

    if use_ref:
        ref_in: dict[str, Any] = {
            "clip": ["2", 0],
            "vae": ["3", 0],
            "audio_vae": ["4", 0],
            "prompt": prompt,
            "width": w,
            "height": h,
            "length": length,
            "ref_image_size": "match",
        }
        for r_idx, r_name in enumerate((ref_image_names or [])[:9]):
            rnid = str(40 + r_idx)
            wf[rnid] = {"class_type": "LoadImage", "inputs": {"image": r_name}}
            ref_in[f"ref_images.ref_image_{r_idx}"] = [rnid, 0]
        wf["6"] = {"class_type": "MiniMaxH3ReferenceToVideo", "inputs": ref_in}
    else:
        h3_in: dict[str, Any] = {"clip": ["2", 0], "vae": ["3", 0], "prompt": prompt, "width": w, "height": h, "length": length}
        if start_image_name:
            wf["10"] = {"class_type": "LoadImage", "inputs": {"image": start_image_name}}
            h3_in["first_frame"] = ["10", 0]
        if end_image_name:
            wf["11"] = {"class_type": "LoadImage", "inputs": {"image": end_image_name}}
            h3_in["last_frame"] = ["11", 0]
        wf["6"] = {"class_type": "MiniMaxH3ImageToVideo", "inputs": h3_in}

    cond_ref: list[Any] = ["6", 0]
    if guide_keyframes and catalog.get("has_minimax_add_guide", True):
        for g_idx, (frame_idx, img_name) in enumerate(guide_keyframes[:5]):
            lid = str(30 + g_idx * 2)
            gid = str(31 + g_idx * 2)
            wf[lid] = {"class_type": "LoadImage", "inputs": {"image": img_name}}
            wf[gid] = {
                "class_type": "MiniMaxH3AddGuide",
                "inputs": {"positive": cond_ref, "latent": ["6", 1], "vae": ["3", 0], "image": [lid, 0], "frame_idx": int(frame_idx)},
            }
            cond_ref = [gid, 0]

    wf["7"] = {"class_type": "BasicGuider", "inputs": {"model": model_ref, "conditioning": cond_ref}}
    wf["8"] = {"class_type": "RandomNoise", "inputs": {"noise_seed": int(seed)}}
    wf["9"] = {"class_type": "KSamplerSelect", "inputs": {"sampler_name": "res_multistep"}}
    wf["12"] = {"class_type": "BasicScheduler", "inputs": {"model": model_ref, "scheduler": "simple", "steps": steps, "denoise": 1.0}}
    wf["13"] = {"class_type": "SamplerCustomAdvanced", "inputs": {"noise": ["8", 0], "guider": ["7", 0], "sampler": ["9", 0], "sigmas": ["12", 0], "latent_image": ["6", 1]}}
    if catalog.get("has_separate_av", True):
        wf["18"] = {"class_type": "LTXVSeparateAVLatent", "inputs": {"av_latent": ["13", 0]}}
        v_lat_ref: list[Any] = ["18", 0]
        a_lat_ref: list[Any] = ["18", 1]
    else:
        v_lat_ref = ["13", 0]
        a_lat_ref = ["13", 0]
    wf["14"] = {"class_type": "VAEDecode", "inputs": {"samples": v_lat_ref, "vae": ["3", 0]}}
    wf["15"] = {"class_type": "VAEDecodeAudio", "inputs": {"samples": a_lat_ref, "vae": ["4", 0]}}
    wf["16"] = {"class_type": "CreateVideo", "inputs": {"images": ["14", 0], "audio": ["15", 0], "fps": 24.0}}
    wf["17"] = {"class_type": "SaveVideo", "inputs": {"video": ["16", 0], "filename_prefix": "video/narralume_minimax_h3", "format": "auto", "codec": "auto"}}
    return wf, f"{unet}:{'ref2va' if use_ref else 'fl2va'}"


def build_live_video_workflow(
    prompt: str,
    catalog: dict[str, Any],
    start_image_name: str | None = None,
    end_image_name: str | None = None,
    camera: dict[str, Any] | None = None,
    lora_name: str | None = None,
    width: int = 832,
    height: int = 480,
    frames: int = 33,
    fps: float = 16.0,
    seed: int = 42,
) -> tuple[dict[str, Any], str]:
    """Build executable Wan 2.2 14B workflow supporting I2V, First-Last-Frame (FL2V), Camera Embedding & Character LoRA."""
    w = max(256, (int(width) // 16) * 16)
    h = max(256, (int(height) // 16) * 16)
    length = max(17, ((int(frames) - 1) // 4) * 4 + 1)

    wan_unet = _pick(catalog.get("unets", []), ("wan2.2_i2v_low_noise", "wan2.2_i2v_high_noise", "wan2.2"))
    wan_clip = _pick(catalog.get("clips", []), ("umt5_xxl",))
    wan_vae = _pick(catalog.get("vaes", []), ("wan_2.1_vae", "wan2_1_vae"))
    wan_lora = _pick(
        catalog.get("loras", []),
        ("wan2.2_i2v_lightx2v_4steps_lora_v1_low_noise" if wan_unet and "low_noise" in wan_unet.lower() else "wan2.2_i2v_lightx2v_4steps_lora_v1_high_noise", "lightx2v"),
    )
    if not (wan_unet and wan_clip and wan_vae and catalog.get("has_wan_i2v") and catalog.get("has_create_video") and catalog.get("has_save_video")):
        raise RuntimeError("本机 ComfyUI 缺少 Wan 2.2 / UMT5 / Wan2.1 VAE 或 SaveVideo 节点，请先运行 scripts/install_gpu_50xx_engines.ps1")

    wf: dict[str, Any] = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": wan_unet, "weight_dtype": "fp8_e4m3fn"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": wan_clip, "type": "wan"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": wan_vae}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry, static, distorted, low quality, artifacts, watermark", "clip": ["2", 0]}},
    }
    model_ref: list[Any] = ["1", 0]
    steps = 16
    cfg = 5.0
    if wan_lora:
        wf["11"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": model_ref, "lora_name": wan_lora, "strength_model": 1.0}}
        model_ref = ["11", 0]
        steps = 4
        cfg = 1.0
    if lora_name and lora_name in (catalog.get("loras") or []):
        wf["15"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": model_ref, "lora_name": lora_name, "strength_model": 0.85}}
        model_ref = ["15", 0]
    if catalog.get("has_sage_kj"):
        wf["12"] = {"class_type": "PathchSageAttentionKJ", "inputs": {"model": model_ref, "sage_attention": "sageattn_qk_int8_pv_fp16_cuda"}}
        model_ref = ["12", 0]

    base_inputs: dict[str, Any] = {
        "positive": ["4", 0],
        "negative": ["5", 0],
        "vae": ["3", 0],
        "width": w,
        "height": h,
        "length": length,
        "batch_size": 1,
    }
    if start_image_name:
        wf["13"] = {"class_type": "LoadImage", "inputs": {"image": start_image_name}}
        base_inputs["start_image"] = ["13", 0]

    mode_tag = "i2v"
    cam_pose = None
    if isinstance(camera, dict):
        raw_move = str(camera.get("movement") or camera.get("motion") or "").lower().strip()
        cam_pose = CAMERA_POSE_TO_WAN.get(raw_move)

    if start_image_name and end_image_name and catalog.get("has_wan_fl2v"):
        wf["14"] = {"class_type": "LoadImage", "inputs": {"image": end_image_name}}
        base_inputs["end_image"] = ["14", 0]
        wf["6"] = {"class_type": "WanFirstLastFrameToVideo", "inputs": base_inputs}
        mode_tag = "fl2v"
    elif cam_pose and catalog.get("has_wan_camera") and not end_image_name:
        wf["16"] = {"class_type": "WanCameraEmbedding", "inputs": {"camera_pose": cam_pose, "width": w, "height": h, "length": length, "speed": float(camera.get("speed", 1.0))}}
        base_inputs["camera_conditions"] = ["16", 0]
        wf["6"] = {"class_type": "WanCameraImageToVideo", "inputs": base_inputs}
        mode_tag = f"cam:{cam_pose}"
    else:
        wf["6"] = {"class_type": "WanImageToVideo", "inputs": base_inputs}

    wf["7"] = {
        "class_type": "KSampler",
        "inputs": {
            "model": model_ref,
            "positive": ["6", 0],
            "negative": ["6", 1],
            "latent_image": ["6", 2],
            "seed": int(seed),
            "steps": steps,
            "cfg": cfg,
            "sampler_name": "euler",
            "scheduler": "simple",
            "denoise": 1.0,
        },
    }
    wf["8"] = {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}}
    wf["9"] = {"class_type": "CreateVideo", "inputs": {"images": ["8", 0], "fps": float(fps)}}
    wf["10"] = {"class_type": "SaveVideo", "inputs": {"video": ["9", 0], "filename_prefix": f"video/narralume_wan22_{mode_tag.replace(':', '_')}", "format": "auto", "codec": "auto"}}
    return wf, f"{wan_unet}:{mode_tag}"


def submit_and_wait_comfyui(
    base_url: str,
    workflow: dict[str, Any],
    on_progress: Callable[[float, str], None] | None = None,
    timeout_s: float = 900.0,
) -> list[dict[str, Any]]:
    """Submit a workflow to ComfyUI `/prompt`, wait for completion, and fetch real output bytes."""
    root = base_url.rstrip("/")
    client_id = f"narralume-{uuid.uuid4().hex[:10]}"
    with httpx.Client(timeout=30.0) as client:
        r = client.post(f"{root}/prompt", json={"prompt": workflow, "client_id": client_id})
        if r.status_code != 200:
            raise RuntimeError(f"ComfyUI /prompt rejected ({r.status_code}): {r.text[:500]}")
        prompt_id = r.json()["prompt_id"]
        if on_progress:
            on_progress(0.1, f"ComfyUI 已受理任务 prompt_id={prompt_id}")

        deadline = time.time() + timeout_s
        tick = 0
        while time.time() < deadline:
            tick += 1
            hr = client.get(f"{root}/history/{prompt_id}")
            if hr.status_code == 200:
                hdata = hr.json()
                entry = hdata.get(prompt_id)
                if entry:
                    status_obj = entry.get("status") or {}
                    if status_obj.get("status_str") == "error":
                        raise RuntimeError(f"ComfyUI execution error: {status_obj.get('messages')}")
                    outputs = entry.get("outputs") or {}
                    artifacts: list[dict[str, Any]] = []
                    for _nid, out_block in outputs.items():
                        for bucket in ("videos", "gifs", "images", "audio"):
                            for item in out_block.get(bucket) or []:
                                fname = item.get("filename")
                                if not fname or item.get("type", "output") != "output":
                                    continue
                                vr = client.get(
                                    f"{root}/view",
                                    params={"filename": fname, "subfolder": item.get("subfolder", ""), "type": "output"},
                                    timeout=120.0,
                                )
                                vr.raise_for_status()
                                raw = vr.content
                                mime = mimetypes.guess_type(fname)[0] or ("video/mp4" if fname.endswith(".mp4") else "image/png")
                                artifacts.append(
                                    {
                                        "filename": fname,
                                        "mime": mime,
                                        "bytes": raw,
                                        "sha256": hashlib.sha256(raw).hexdigest(),
                                        "size": len(raw),
                                        "comfy_prompt_id": prompt_id,
                                    }
                                )
                    if artifacts:
                        if on_progress:
                            on_progress(0.95, f"ComfyUI 出片完成，产出 {len(artifacts)} 个真实媒体文件")
                        return artifacts
            if on_progress and tick % 5 == 0:
                on_progress(min(0.85, 0.15 + tick * 0.015), f"ComfyUI 显卡推理中 ({tick}s)...")
            time.sleep(1.0)
    raise TimeoutError(f"ComfyUI execution timed out after {timeout_s}s for prompt_id={prompt_id}")
