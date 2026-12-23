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
    denoise: float = 0.65,
    seed: int = 42,
    lora_name: str | None = None,
    negative_prompt: str = "blurry, distorted, artifacts, watermark",
) -> tuple[dict[str, Any], str]:
    """Compile executable ComfyUI image edit workflow: prefers Qwen-Image-Edit-2511 (4-step Lightning) when installed, else FLUX img2img/inpaint."""
    # Prefer official ComfyUI 0.48 Qwen-Image-Edit-2511 blueprint when no hard alpha mask is requested and weights exist
    qwen_unet = _pick(catalog.get("unets", []), ("qwen_image_edit_2511", "qwen_image_edit"))
    qwen_clip = _pick(catalog.get("clips", []), ("qwen_2.5_vl_7b", "qwen_image"))
    qwen_vae = _pick(catalog.get("vaes", []), ("qwen_image_vae", "qwen_image_2.1_vae"))
    qwen_lightning = _pick(catalog.get("loras", []), ("qwen-image-edit-2511-lightning", "qwen_image_edit_2511_lightning"))
    if not mask_image_name and catalog.get("has_qwen_edit") and qwen_unet and qwen_clip and qwen_vae:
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
        wf_q["8"] = {"class_type": "TextEncodeQwenImageEditPlus", "inputs": {"clip": ["2", 0], "vae": ["3", 0], "image1": ["5", 0], "prompt": prompt}}
        wf_q["9"] = {"class_type": "TextEncodeQwenImageEditPlus", "inputs": {"clip": ["2", 0], "vae": ["3", 0], "image1": ["5", 0], "prompt": ""}}
        wf_q["10"] = {"class_type": "FluxKontextMultiReferenceLatentMethod", "inputs": {"conditioning": ["8", 0], "reference_latents_method": "index_timestep_zero"}}
        wf_q["11"] = {"class_type": "FluxKontextMultiReferenceLatentMethod", "inputs": {"conditioning": ["9", 0], "reference_latents_method": "index_timestep_zero"}}
        wf_q["12"] = {"class_type": "VAEEncode", "inputs": {"pixels": ["5", 0], "vae": ["3", 0]}}
        wf_q["13"] = {"class_type": "KSampler", "inputs": {"model": ["7", 0], "positive": ["10", 0], "negative": ["11", 0], "latent_image": ["12", 0], "seed": int(seed), "steps": steps, "cfg": cfg, "sampler_name": "euler", "scheduler": "simple", "denoise": 1.0}}
        wf_q["14"] = {"class_type": "VAEDecode", "inputs": {"samples": ["13", 0], "vae": ["3", 0]}}
        wf_q["16"] = {"class_type": "SaveImage", "inputs": {"images": ["14", 0], "filename_prefix": "narralume_qwen_edit"}}
        return wf_q, f"{qwen_unet}:qwen_edit_{steps}step"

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
        "5": {"class_type": "VAEEncode", "inputs": {"pixels": ["4", 0], "vae": ["1", 2]}},
    }
    model_ref: list[Any] = ["1", 0]
    if lora_name and lora_name in (catalog.get("loras") or []):
        wf["11"] = {"class_type": "LoraLoaderModelOnly", "inputs": {"model": model_ref, "lora_name": lora_name, "strength_model": 0.85}}
        model_ref = ["11", 0]
    if catalog.get("has_sage_kj"):
        wf["12"] = {"class_type": "PathchSageAttentionKJ", "inputs": {"model": model_ref, "sage_attention": "sageattn_qk_int8_pv_fp16_cuda"}}
        model_ref = ["12", 0]

    latent_ref: list[Any] = ["5", 0]
    if mask_image_name:
        wf["13"] = {"class_type": "LoadImageMask", "inputs": {"image": mask_image_name, "channel": "alpha"}}
        wf["14"] = {"class_type": "SetLatentNoiseMask", "inputs": {"samples": ["5", 0], "mask": ["13", 0]}}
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
            "denoise": max(0.15, min(1.0, float(denoise))),
        },
    }
    wf["7"] = {"class_type": "VAEDecode", "inputs": {"samples": ["6", 0], "vae": ["1", 2]}}
    wf["8"] = {"class_type": "SaveImage", "inputs": {"images": ["7", 0], "filename_prefix": "narralume_edit"}}
    return wf, f"{ckpt}:img2img"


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
