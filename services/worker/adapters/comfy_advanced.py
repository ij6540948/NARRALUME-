"""Advanced ComfyUI workflow compiler & validation adapter (P08, P14, P15, P17, P18, P19).

Provides:
- Pre-flight `/object_info` node validation (A27-02)
- Real `image.edit` / localized inpaint / img2img workflow compilation (P14/P15)
- Real `video.extend` last-frame extraction & seamless FFmpeg continuation stitching (A06-19)
- Camera motion & Character LoRA injection into live ComfyUI workflows (P18/P19)
"""
from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path
from typing import Any

import httpx

from adapters.aux_engines import discover_aux_engines
from adapters.comfy_runner import (
    _pick,
    build_live_video_workflow,
    submit_and_wait_comfyui,
    upload_image_to_comfyui,
)

CAMERA_PROMPT_MAP: dict[str, str] = {
    "wide": "wide establishing shot, expansive cinematic composition",
    "medium": "medium narrative shot, natural cinematic framing",
    "closeup": "intimate close-up portrait, subtle facial expression detail",
    "over_shoulder": "over-the-shoulder shot, strong depth layering",
    "tracking": "smooth stabilized tracking camera movement",
    "push_in": "slow deliberate dolly push-in camera movement",
    "dolly_in": "smooth dolly push-in camera movement",
    "orbit": "cinematic orbital arc camera movement around subject",
    "overhead": "high-angle overhead bird's-eye camera perspective",
    "static": "locked-off tripod cinematic framing",
}


def enrich_prompt_with_camera(prompt: str, camera: dict[str, Any] | None) -> str:
    if not isinstance(camera, dict) or not camera:
        return prompt
    tags = []
    for k in ("shot_size", "movement", "motion"):
        v = str(camera.get(k) or "").lower()
        if v in CAMERA_PROMPT_MAP and CAMERA_PROMPT_MAP[v] not in tags:
            tags.append(CAMERA_PROMPT_MAP[v])
    lens = camera.get("lens_mm")
    if lens:
        tags.append(f"{lens}mm cinematic lens")
    if not tags:
        return prompt
    return f"{prompt}, {', '.join(tags)}"


def interrupt_and_free_comfyui(base_url: str) -> dict[str, bool]:
    """Cancel active ComfyUI inference via `/interrupt` and reclaim GPU VRAM via `/free`."""
    root = base_url.rstrip("/")
    ok_int, ok_free = False, False
    try:
        with httpx.Client(timeout=5.0) as client:
            ok_int = client.post(f"{root}/interrupt").status_code == 200
            ok_free = client.post(f"{root}/free", json={"unload_models": False, "free_memory": True}).status_code == 200
    except Exception:
        pass
    return {"interrupted": ok_int, "vram_freed": ok_free}


def validate_workflow_against_object_info(base_url: str, workflow: dict[str, Any]) -> list[str]:
    """Verify every node `class_type` in workflow exists in live ComfyUI `/object_info` (A27-02)."""
    try:
        r = httpx.get(f"{base_url.rstrip('/')}/object_info", timeout=6.0)
        if r.status_code != 200:
            return []
        obj_info = r.json()
    except Exception:
        return []
    missing = sorted({str(node.get("class_type")) for node in workflow.values() if isinstance(node, dict) and node.get("class_type") not in obj_info})
    return missing


def build_image_edit_workflow(
    prompt: str,
    catalog: dict[str, Any],
    source_image_name: str,
    *,
    mask_image_name: str | None = None,
    extra_ref_image_names: list[str] | None = None,
    outpaint_pad: dict[str, int] | None = None,
    protect_unmasked: bool = True,
    denoise: float = 0.65,
    seed: int = 42,
    lora_name: str | None = None,
    negative_prompt: str = "blurry, distorted, artifacts, watermark",
) -> tuple[dict[str, Any], str]:
    """Compile executable ComfyUI image edit workflow:
    - Multi-ref generation/editing (up to 3 images via TextEncodeQwenImageEditPlus image1/image2/image3, A04-03..07)
    - Outpaint via native ImagePadForOutpaint (A05-19)
    - Strict unmasked pixel protection via ImageCompositeMasked when mask_image_name is provided (A05-04/05/07..13, A28-04)
    """
    qwen_unet = _pick(catalog.get("unets", []), ("qwen_image_edit_2511", "qwen_image_edit"))
    qwen_clip = _pick(catalog.get("clips", []), ("qwen_2.5_vl_7b", "qwen_image"))
    qwen_vae = _pick(catalog.get("vaes", []), ("qwen_image_vae", "qwen_image_2.1_vae"))
    qwen_lightning = _pick(catalog.get("loras", []), ("qwen-image-edit-2511-lightning", "qwen_image_edit_2511_lightning"))
    if not outpaint_pad and catalog.get("has_qwen_edit") and qwen_unet and qwen_clip and qwen_vae:
        steps = 4 if qwen_lightning else 20
        cfg = 1.0 if qwen_lightning else 4.0
        wf_q: dict[str, Any] = {
            "1": {"class_type": "UNETLoader", "inputs": {"unet_name": qwen_unet, "weight_dtype": "default"}},
            "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": qwen_clip, "type": "qwen_image", "device": "default"}},
            "3": {"class_type": "VAELoader", "inputs": {"vae_name": qwen_vae}},
            "4": {"class_type": "LoadImage", "inputs": {"image": source_image_name}},
            "5": {"class_type": "FluxKontextImageScale", "inputs": {"image": ["4", 0]}},
        }
        m_ref: list[Any] = ["1", 0]
        if qwen_lightning:
            wf_q["15"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": m_ref, "lora_name": qwen_lightning, "strength_model": 1.0}}
            m_ref = ["15", 0]
        wf_q["6"] = {"class_type": "ModelSamplingAuraFlow", "inputs": {"model": m_ref, "shift": 3.1}}
        wf_q["7"] = {"class_type": "CFGNorm", "inputs": {"model": ["6", 0], "strength": 1.0}}
        enc_in: dict[str, Any] = {"clip": ["2", 0], "vae": ["3", 0], "image1": ["5", 0], "prompt": prompt}
        neg_in: dict[str, Any] = {"clip": ["2", 0], "vae": ["3", 0], "image1": ["5", 0], "prompt": ""}
        for r_idx, r_name in enumerate((extra_ref_image_names or [])[:2], start=2):
            nid = str(20 + r_idx)
            snid = str(25 + r_idx)
            wf_q[nid] = {"class_type": "LoadImage", "inputs": {"image": r_name}}
            wf_q[snid] = {"class_type": "FluxKontextImageScale", "inputs": {"image": [nid, 0]}}
            enc_in[f"image{r_idx}"] = [snid, 0]
            neg_in[f"image{r_idx}"] = [snid, 0]
        wf_q["8"] = {"class_type": "TextEncodeQwenImageEditPlus", "inputs": enc_in}
        wf_q["9"] = {"class_type": "TextEncodeQwenImageEditPlus", "inputs": neg_in}
        wf_q["10"] = {"class_type": "FluxKontextMultiReferenceLatentMethod", "inputs": {"conditioning": ["8", 0], "reference_latents_method": "index_timestep_zero"}}
        wf_q["11"] = {"class_type": "FluxKontextMultiReferenceLatentMethod", "inputs": {"conditioning": ["9", 0], "reference_latents_method": "index_timestep_zero"}}
        wf_q["12"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["5", 0], "vae": ["3", 0]}}
        lat_ref: list[Any] = ["12", 0]
        if mask_image_name:
            wf_q["17"] = {"class_type": "LoadImageMask", "inputs": {"image": mask_image_name, "channel": "red"}}
            wf_q["18"] = {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["12", 0], "mask": ["17", 0]}}
            lat_ref = ["18", 0]
        wf_q["13"] = {"class_type": "KSampler", "inputs": {"model": ["7", 0], "positive": ["10", 0], "negative": ["11", 0], "latent_image": lat_ref, "seed": int(seed), "steps": steps, "cfg": cfg, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}}
        wf_q["14"] = {"class_type": "VAEDecode", "inputs": {"samples": ["13", 0], "vae": ["3", 0]}}
        out_img_ref: list[Any] = ["14", 0]
        if mask_image_name and protect_unmasked and catalog.get("has_composite_masked", True):
            # Enforce pixel-identical preservation outside edited mask region (A28-04)
            wf_q["19"] = {"class_type": "ImageCompositeMasked", "inputs": {"destination": ["5", 0], "source": ["14", 0], "x": 0, "y": 0, "resize_source": True, "mask": ["17", 0]}}
            out_img_ref = ["19", 0]
        wf_q["16"] = {"class_type": "SaveImage", "inputs": {"images": out_img_ref, "filename_prefix": "narralume_qwen_edit"}}
        tag = f"qwen_edit_{steps}step" + ("_masked" if mask_image_name else "") + (f"_refs{1 + len(extra_ref_image_names or [])}" if extra_ref_image_names else "")
        return wf_q, f"{qwen_unet}:{tag}"

    ckpt = _pick(catalog.get("checkpoints", []), ("flux1-schnell", "flux", "sdxl", "sd")) or (
        catalog["checkpoints"][0] if catalog.get("checkpoints") else None
    )
    if not ckpt:
        raise RuntimeError("本机 ComfyUI 未检测到可用的图像 Checkpoint 或 Qwen-Image-Edit 模型，无法执行局部编辑/图生图")

    is_schnell = "schnell" in ckpt.lower()
    steps = 6 if is_schnell else 20
    cfg = 1.0 if is_schnell else 5.5
    wf: dict[str, Any] = {
        "1": {"class_type": "CheckpointLoaderSimple", "inputs": {"ckpt_name": ckpt}},
        "2": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["1", 1]}},
        "3": {"class_type": "CLIPTextEncode", "inputs": {"text": negative_prompt, "clip": ["1", 1]}},
        "4": {"class_type": "LoadImage", "inputs": {"image": source_image_name}},
    }
    src_px_ref: list[Any] = ["4", 0]
    mask_ref: list[Any] | None = None
    if outpaint_pad and catalog.get("has_outpaint", True):
        wf["15"] = {
            "class_type": "ImagePadForOutpaint",
            "inputs": {
                "image": ["4", 0],
                "left": max(0, int(outpaint_pad.get("left", 128))),
                "top": max(0, int(outpaint_pad.get("top", 0))),
                "right": max(0, int(outpaint_pad.get("right", 128))),
                "bottom": max(0, int(outpaint_pad.get("bottom", 0))),
                "feathering": max(8, int(outpaint_pad.get("feathering", 40))),
            },
        }
        src_px_ref = ["15", 0]
        mask_ref = ["15", 1]
    wf["5"] = {"class_type": "VAEEncode", "inputs": {"pixels": src_px_ref, "vae": ["1", 2]}}
    model_ref: list[Any] = ["1", 0]
    if lora_name and lora_name in (catalog.get("loras") or []):
        wf["11"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": model_ref, "lora_name": lora_name, "strength_model": 0.85}}
        model_ref = ["11", 0]
    if catalog.get("has_sage_kj"):
        wf["12"] = {"class_type": "PathchSageAttentionKJ", "inputs": {"model": model_ref, "sage_attention": "sageattn_qk_int8_pv_fp16_cuda"}}
        model_ref = ["12", 0]

    latent_ref: list[Any] = ["5", 0]
    if mask_image_name and not mask_ref:
        wf["13"] = {"class_type": "LoadImageMask", "inputs": {"image": mask_image_name, "channel": "red"}}
        mask_ref = ["13", 0]
    if mask_ref:
        wf["14"] = {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["5", 0], "mask": mask_ref}}
        latent_ref = ["14", 0]

    wf["6"] = {
        "class_type": "KSampler",
        "inputs": {
            "model": model_ref,
            "positive": ["2", 0],
            "negative": ["3", 0],
            "latent_image": latent_ref,
            "seed": int(seed),
            "steps": steps,
            "cfg": cfg,
            "sampler_name": "euler",
            "scheduler": "simple",
            "denoise": 1.0 if outpaint_pad else max(0.15, min(1.0, float(denoise))),
        },
    }
    wf["7"] = {"class_type": "VAEDecode", "inputs": {"samples": ["6", 0], "vae": ["1", 2]}}
    final_img_ref: list[Any] = ["7", 0]
    if mask_ref and protect_unmasked and not outpaint_pad and catalog.get("has_composite_masked", True):
        wf["16"] = {"class_type": "ImageCompositeMasked", "inputs": {"destination": src_px_ref, "source": ["7", 0], "x": 0, "y": 0, "resize_source": True, "mask": mask_ref}}
        final_img_ref = ["16", 0]
    wf["8"] = {"class_type": "SaveImage", "inputs": {"images": final_img_ref, "filename_prefix": "narralume_outpaint" if outpaint_pad else "narralume_edit"}}
    return wf, f"{ckpt}:{'outpaint' if outpaint_pad else 'img2img'}"


def build_wan_motion_track_workflow(
    prompt: str,
    catalog: dict[str, Any],
    start_image_name: str,
    track_coords: list[dict[str, Any]],
    *,
    width: int = 832,
    height: int = 480,
    frames: int = 33,
    fps: float = 16.0,
    seed: int = 42,
) -> tuple[dict[str, Any], str]:
    """Compile ComfyUI 0.48 WanMoveTracksFromCoords + WanMoveTrackToVideo motion trajectory workflow (A06-12)."""
    import json as _json

    wan_unet = _pick(catalog.get("unets", []), ("wan2.2_i2v_low_noise", "wan2.2_i2v_high_noise", "wan2.2"))
    wan_clip = _pick(catalog.get("clips", []), ("umt5_xxl",))
    wan_vae = _pick(catalog.get("vaes", []), ("wan_2.1_vae", "wan2_1_vae"))
    if not (wan_unet and wan_clip and wan_vae and catalog.get("has_wan_move_track")):
        raise RuntimeError("本机 ComfyUI 缺少 WanMoveTrackToVideo 节点或 Wan 2.2 权重")
    w, h = max(256, (int(width) // 16) * 16), max(256, (int(height) // 16) * 16)
    length = max(17, ((int(frames) - 1) // 4) * 4 + 1)
    coords_str = _json.dumps([[{"x": int(p.get("x", 0)), "y": int(p.get("y", 0))} for p in (track_coords or [{"x": 120, "y": 120}, {"x": 400, "y": 140}])]])
    wf: dict[str, Any] = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": wan_unet, "weight_dtype": "fp8_e4m3fn"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": wan_clip, "type": "wan"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": wan_vae}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt, "clip": ["2", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry, distorted, low quality", "clip": ["2", 0]}},
        "6": {"class_type": "LoadImage", "inputs": {"image": start_image_name}},
        "7": {"class_type": "WanMoveTracksFromCoords", "inputs": {"track_coords": coords_str}},
        "8": {"class_type": "WanMoveTrackToVideo", "inputs": {"positive": ["4", 0], "negative": ["5", 0], "vae": ["3", 0], "strength": 1.0, "width": w, "height": h, "length": length, "batch_size": 1, "start_image": ["6", 0], "tracks": ["7", 0]}},
        "9": {"class_type": "KSampler", "inputs": {"model": ["1", 0], "positive": ["8", 0], "negative": ["8", 1], "latent_image": ["8", 2], "seed": int(seed), "steps": 12, "cfg": 3.5, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}},
        "10": {"class_type": "VAEDecode", "inputs": {"samples": ["9", 0], "vae": ["3", 0]}},
        "11": {"class_type": "CreateVideo", "inputs": {"images": ["10", 0], "fps": float(fps)}},
        "12": {"class_type": "SaveVideo", "inputs": {"video": ["11", 0], "filename_prefix": "video/narralume_wan_track", "format": "auto", "codec": "auto"}},
    }
    return wf, f"{wan_unet}:wan_move_track"


def extract_last_frame(video_path: Path, out_png: Path) -> Path:
    """Extract the final frame of a video clip for seamless SceneBuilder `video.extend` (A06-19)."""
    ffmpeg = discover_aux_engines().get("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg 未就绪，无法抽取视频末帧用于续写")
    out_png.parent.mkdir(parents=True, exist_ok=True)
    cmd = [ffmpeg, "-y", "-sseof", "-0.15", "-i", str(video_path), "-update", "1", "-frames:v", "1", str(out_png)]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_png.is_file():
        cmd2 = [ffmpeg, "-y", "-i", str(video_path), "-frames:v", "1", str(out_png)]
        subprocess.run(cmd2, capture_output=True, text=True, check=False)
    if not out_png.is_file():
        raise RuntimeError("视频末帧抽取失败")
    return out_png


def build_wan_vace_video_edit_workflow(
    prompt: str,
    catalog: dict[str, Any],
    *,
    edit_mode: str = "remove_object",
    ref_image_name: str | None = None,
    mask_image_name: str | None = None,
    width: int = 640,
    height: int = 384,
    frames: int = 25,
    fps: float = 16.0,
    seed: int = 42,
) -> tuple[dict[str, Any], str]:
    """Compile ComfyUI 0.48 WanVaceToVideo / Wan2_1-MiniMaxRemover / WanAnimateToVideo workflow (A07-06..15)."""
    use_remover = edit_mode == "remove_object" and bool(catalog.get("has_minimax_remover"))
    unet = (
        _pick(catalog.get("unets", []), ("minimaxremover", "remover"))
        if use_remover
        else _pick(catalog.get("unets", []), ("wan2.2_i2v_low_noise", "wan2.2_i2v_high_noise", "wan2.2"))
    )
    wan_clip = _pick(catalog.get("clips", []), ("umt5_xxl",))
    wan_vae = _pick(catalog.get("vaes", []), ("wan_2.1_vae", "wan2_1_vae"))
    if not (unet and wan_clip and wan_vae):
        raise RuntimeError("本机 ComfyUI 缺少 Wan VACE / MiniMaxRemover 视频编辑所需权重")
    w, h = max(256, (int(width) // 16) * 16), max(256, (int(height) // 16) * 16)
    length = max(17, ((int(frames) - 1) // 4) * 4 + 1)

    wf: dict[str, Any] = {
        "1": {"class_type": "UNETLoader", "inputs": {"unet_name": unet, "weight_dtype": "default" if use_remover else "fp8_e4m3fn"}},
        "2": {"class_type": "CLIPLoader", "inputs": {"clip_name": wan_clip, "type": "wan"}},
        "3": {"class_type": "VAELoader", "inputs": {"vae_name": wan_vae}},
        "4": {"class_type": "CLIPTextEncode", "inputs": {"text": prompt or "clean seamless video continuation", "clip": ["2", 0]}},
        "5": {"class_type": "CLIPTextEncode", "inputs": {"text": "blurry, artifacts, distorted, flicker, watermark", "clip": ["2", 0]}},
    }
    if edit_mode == "motion_transfer" and catalog.get("has_wan_animate") and ref_image_name:
        wf["10"] = {"class_type": "LoadImage", "inputs": {"image": ref_image_name}}
        wf["6"] = {
            "class_type": "WanAnimateToVideo",
            "inputs": {
                "positive": ["4", 0],
                "negative": ["5", 0],
                "vae": ["3", 0],
                "width": w,
                "height": h,
                "length": length,
                "batch_size": 1,
                "continue_motion_max_frames": 5,
                "video_frame_offset": 0,
                "reference_image": ["10", 0],
            },
        }
        tag = "wan_animate_motion_transfer"
    else:
        vace_in: dict[str, Any] = {
            "positive": ["4", 0],
            "negative": ["5", 0],
            "vae": ["3", 0],
            "width": w,
            "height": h,
            "length": length,
            "batch_size": 1,
            "strength": 1.0,
        }
        if ref_image_name:
            wf["10"] = {"class_type": "LoadImage", "inputs": {"image": ref_image_name}}
            vace_in["reference_image"] = ["10", 0]
        if mask_image_name:
            wf["11"] = {"class_type": "LoadImageMask", "inputs": {"image": mask_image_name, "channel": "red"}}
            vace_in["control_masks"] = ["11", 0]
        wf["6"] = {"class_type": "WanVaceToVideo", "inputs": vace_in}
        tag = f"{'minimax_remover' if use_remover else 'wan_vace'}_{edit_mode}"

    wf["7"] = {
        "class_type": "KSampler",
        "inputs": {
            "model": ["1", 0],
            "positive": ["6", 0],
            "negative": ["6", 1],
            "latent_image": ["6", 2],
            "seed": int(seed),
            "steps": 6,
            "cfg": 1.0,
            "sampler_name": "euler",
            "scheduler": "simple",
            "denoise": 1.0,
        },
    }
    wf["8"] = {"class_type": "VAEDecode", "inputs": {"samples": ["7", 0], "vae": ["3", 0]}}
    wf["9"] = {"class_type": "CreateVideo", "inputs": {"images": ["8", 0], "fps": float(fps)}}
    wf["12"] = {"class_type": "SaveVideo", "inputs": {"video": ["9", 0], "filename_prefix": f"video/narralume_{tag}", "format": "auto", "codec": "auto"}}
    return wf, f"{unet}:{tag}"


def stitch_extended_video(
    orig_mp4: Path,
    ext_mp4: Path,
    out_mp4: Path,
    *,
    width: int = 832,
    height: int = 480,
    fps: float = 16.0,
) -> Path:
    """Concatenate original video and seamless extension into one playable H.264 MP4 preserving target dims & fps."""
    ffmpeg = discover_aux_engines().get("ffmpeg")
    if not ffmpeg:
        return ext_mp4
    seg1 = out_mp4.parent / f"{out_mp4.stem}_part1.mp4"
    seg2 = out_mp4.parent / f"{out_mp4.stem}_part2.mp4"
    vf = f"scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p"
    fps_s = f"{max(1, int(round(fps)))}"
    for src, dst in ((orig_mp4, seg1), (ext_mp4, seg2)):
        subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", vf, "-r", fps_s, "-c:v", "libx264", "-an", str(dst)], capture_output=True, text=True, check=False)
    if not (seg1.is_file() and seg2.is_file()):
        return ext_mp4
    lst = out_mp4.parent / f"{out_mp4.stem}_concat.txt"
    lst.write_text(f"file '{seg1.as_posix()}'\nfile '{seg2.as_posix()}'\n", encoding="utf-8")
    res = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:v", "copy", str(out_mp4)], capture_output=True, text=True, check=False)
    return out_mp4 if res.returncode == 0 and out_mp4.is_file() else ext_mp4


def execute_video_extend(
    comfy: dict[str, Any],
    input_files: list[Path],
    prompt: str,
    params: dict[str, Any],
    work_dir: Path,
    on_progress=None,
) -> tuple[list[dict[str, Any]], str]:
    """Execute true SceneBuilder `video.extend`: extract last frame -> Wan 2.2 I2V -> stitch full MP4."""
    orig_video = next((p for p in input_files if p.suffix.lower() in {".mp4", ".mov", ".webm"}), None)
    start_img_name: str | None = None
    if orig_video:
        last_png = extract_last_frame(orig_video, work_dir / "last_frame.png")
        start_img_name = upload_image_to_comfyui(comfy["url"], last_png.name, last_png.read_bytes())
    elif input_files and input_files[0].suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
        start_img_name = upload_image_to_comfyui(comfy["url"], input_files[0].name, input_files[0].read_bytes())

    w, h, fps = int(params.get("width", 832)), int(params.get("height", 480)), float(params.get("fps", 16.0))
    full_prompt = enrich_prompt_with_camera(prompt, params.get("camera"))
    wf, model_used = build_live_video_workflow(
        prompt=full_prompt,
        catalog=comfy,
        start_image_name=start_img_name,
        width=w,
        height=h,
        frames=int(params.get("frames", 33)),
        fps=fps,
        seed=int(params.get("seed", 42)),
    )
    missing = validate_workflow_against_object_info(comfy["url"], wf)
    if missing:
        raise RuntimeError(f"ComfyUI 缺少节点，拒绝提交：{', '.join(missing)}")
    artifacts = submit_and_wait_comfyui(comfy["url"], wf, on_progress=on_progress)
    if orig_video and artifacts and artifacts[0]["filename"].endswith(".mp4") and params.get("stitch", True):
        ext_path = work_dir / "extension_only.mp4"
        ext_path.write_bytes(artifacts[0]["bytes"])
        stitched = stitch_extended_video(orig_video, ext_path, work_dir / "extended_stitched.mp4", width=w, height=h, fps=fps)
        raw = stitched.read_bytes()
        artifacts[0] = {**artifacts[0], "filename": "narralume_extended.mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}
    return artifacts, f"{model_used}:extend"


def execute_multi_segment_video(
    comfy: dict[str, Any],
    base_artifacts: list[dict[str, Any]],
    prompt: str,
    params: dict[str, Any],
    work_dir: Path,
    on_progress=None,
) -> tuple[list[dict[str, Any]], str]:
    """Automatically chain I2V `video.extend` segments until shot target_duration_seconds is reached."""
    ext_segs = [int(f) for f in (params.get("extend_segments") or []) if int(f) >= 17]
    if not ext_segs or not base_artifacts:
        return base_artifacts, ""
    w, h, fps = int(params.get("width", 832)), int(params.get("height", 480)), float(params.get("fps", 16.0))
    base_seed = int(params.get("seed", 42))
    cur_path = work_dir / "seg_accum_0.mp4"
    cur_path.write_bytes(base_artifacts[0]["bytes"])
    last_model = ""
    for idx, seg_frames in enumerate(ext_segs, start=1):
        if on_progress:
            on_progress(min(0.92, 0.45 + 0.45 * (idx / (len(ext_segs) + 1))), f"按目标时长自动续写第 {idx + 1}/{len(ext_segs) + 1} 段（{seg_frames} 帧）...")
        seg_arts, last_model = execute_video_extend(
            comfy,
            [cur_path],
            prompt,
            {**params, "frames": seg_frames, "width": w, "height": h, "fps": fps, "seed": base_seed + idx * 101, "stitch": True},
            work_dir / f"seg_{idx}",
            on_progress=on_progress,
        )
        if not seg_arts:
            break
        next_path = work_dir / f"seg_accum_{idx}.mp4"
        next_path.write_bytes(seg_arts[0]["bytes"])
        cur_path = next_path
    raw = cur_path.read_bytes()
    out = [{**base_artifacts[0], "filename": "narralume_full_shot.mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}]
    return out, f"{last_model}:multi_seg({len(ext_segs) + 1})"
