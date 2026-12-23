"""Real AI visual enhancement (ComfyUI SeedVR2 / RIFE VFI / SAM 3 / ai-toolkit LoRA).

STRICT HONESTY POLICY:
- NEVER mislabel traditional FFmpeg Lanczos or minterpolate as `seedvr2-*` or `rife-*`!
- When requested AI engine nodes (SeedVR2 / RIFE VFI / SAM3) are absent on a worker, fail honestly
  with `WAITING_ENGINE` unless caller explicitly sets `allow_traditional_fallback=True` (in which case
  the output is explicitly labeled `ffmpeg_traditional_*_fallback`).
"""
from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path
from typing import Any

from .aux_engines import _find_binary
from .comfy_runner import submit_and_wait_comfyui, upload_image_to_comfyui, upload_video_to_comfyui


def build_upscale_workflow(input_image_name: str, catalog: dict[str, Any], target_scale: int = 2) -> tuple[dict[str, Any], str]:
    """Build real ComfyUI neural image upscale workflow (UpscaleModelLoader / SeedVR2)."""
    upscalers = catalog.get("upscale_models") or []
    if upscalers:
        model_name = upscalers[0]
        wf = {
            "1": {"class_type": "LoadImage", "inputs": {"image": input_image_name}},
            "2": {"class_type": "UpscaleModelLoader", "inputs": {"model_name": model_name}},
            "3": {"class_type": "ImageUpscaleWithModel", "inputs": {"upscale_model": ["2", 0], "image": ["1", 0]}},
            "4": {"class_type": "SaveImage", "inputs": {"images": ["3", 0], "filename_prefix": "narralume_upscale"}},
        }
        return wf, f"comfy-upscale:{model_name}"
    raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未检测到可用的 SeedVR2 或 UpscaleModelLoader 神经超分权重")


def build_rife_vfi_workflow(video_name: str, catalog: dict[str, Any], multiplier: int = 2, target_fps: int = 48) -> tuple[dict[str, Any], str]:
    """Build REAL executable ComfyUI RIFE VFI neural frame interpolation workflow."""
    rife_node = catalog.get("rife_node")
    load_v = catalog.get("video_load_node")
    if not rife_node or not load_v or not catalog.get("has_save_video"):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 RIFE VFI（ComfyUI-Frame-Interpolation）或 VHS_LoadVideo 节点，拒绝用传统 FFmpeg 冒充 AI 补帧")
    wf = {
        "1": {"class_type": load_v, "inputs": {"video": video_name, "force_rate": 0, "frame_load_cap": 0, "skip_first_frames": 0, "select_every_nth": 1}},
        "2": {"class_type": rife_node, "inputs": {"frames": ["1", 0], "ckpt_name": "rife47.pth", "clear_cache_after_n_frames": 10, "multiplier": max(2, int(multiplier)), "fast_mode": True, "ensemble": True, "scale_factor": 1.0}},
        "3": {"class_type": "CreateVideo", "inputs": {"images": ["2", 0], "fps": float(target_fps)}},
        "4": {"class_type": "SaveVideo", "inputs": {"video": ["3", 0], "filename_prefix": "video/narralume_rife_vfi", "format": "auto", "codec": "auto"}},
    }
    return wf, f"comfy-rife-vfi:{rife_node}"


def build_seedvr2_video_workflow(video_name: str, catalog: dict[str, Any], target_height: int = 1080) -> tuple[dict[str, Any], str]:
    """Build REAL executable ComfyUI SeedVR2 temporal video super-resolution workflow."""
    seed_node = catalog.get("seedvr2_node")
    load_v = catalog.get("video_load_node")
    if not seed_node or not load_v or not catalog.get("has_save_video"):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 SeedVR2 视频超分节点（ComfyUI-SeedVR2_VideoUpscaler），拒绝用传统 Lanczos 冒充 SeedVR2")
    wf = {
        "1": {"class_type": load_v, "inputs": {"video": video_name, "force_rate": 0, "frame_load_cap": 0, "skip_first_frames": 0, "select_every_nth": 1}},
        "2": {"class_type": seed_node, "inputs": {"images": ["1", 0], "resolution": int(target_height), "batch_size": 5, "seed": 42}},
        "3": {"class_type": "CreateVideo", "inputs": {"images": ["2", 0], "fps": 24.0}},
        "4": {"class_type": "SaveVideo", "inputs": {"video": ["3", 0], "filename_prefix": "video/narralume_seedvr2", "format": "auto", "codec": "auto"}},
    }
    return wf, f"comfy-seedvr2:{seed_node}"


def execute_visual_enhance(
    comfy_catalog: dict[str, Any],
    input_files: list[Path],
    params: dict[str, Any],
    work_dir: Path,
) -> tuple[list[dict[str, Any]], str]:
    """Execute genuine AI upscale (`SeedVR2`/model upscale) or `RIFE VFI` interpolation; NEVER fake AI labels."""
    if not input_files:
        raise RuntimeError("enhance.video 需要至少一个输入图片或视频文件")
    src = input_files[0]
    mode = str(params.get("mode", "upscale")).lower()
    allow_fallback = bool(params.get("allow_traditional_fallback", False))

    if mode == "interpolate":
        target_fps = int(params.get("target_fps", 48))
        multiplier = max(2, int(params.get("multiplier", 2)))
        if comfy_catalog.get("reachable") and comfy_catalog.get("has_rife") and comfy_catalog.get("video_load_node"):
            vname = upload_video_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
            wf, model_used = build_rife_vfi_workflow(vname, comfy_catalog, multiplier=multiplier, target_fps=target_fps)
            return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=600.0), model_used
        if not allow_fallback:
            raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 RIFE VFI 节点，拒绝用 FFmpeg minterpolate 冒充 AI 补帧（如需传统插帧请显式设置 allow_traditional_fallback=True）")
        ffmpeg = _find_binary("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("未找到 FFmpeg 二进制")
        out = work_dir / f"{src.stem}_traditional_interp_{target_fps}fps.mp4"
        res = subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", f"minterpolate=fps={target_fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)], capture_output=True, text=True, timeout=600, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"FFmpeg traditional interpolation failed: {res.stderr[-300:]}")
        raw = out.read_bytes()
        return [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"ffmpeg_traditional_minterpolate_fallback_{target_fps}fps"

    if mode == "segment":
        mask_arts, model_used = execute_sam3_segmentation(comfy_catalog, src, str(params.get("prompt") or "subject"))
        return mask_arts, model_used

    # Image neural upscale via ComfyUI UpscaleModelLoader
    if src.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"} and comfy_catalog.get("reachable") and comfy_catalog.get("upscale_models"):
        uploaded_name = upload_image_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        wf, model_used = build_upscale_workflow(uploaded_name, comfy_catalog)
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=300.0), model_used

    # Video neural upscale via REAL SeedVR2 ComfyUI workflow
    target_h = int(params.get("target_height", 1080))
    if comfy_catalog.get("reachable") and comfy_catalog.get("has_seedvr2") and comfy_catalog.get("video_load_node"):
        vname = upload_video_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        wf, model_used = build_seedvr2_video_workflow(vname, comfy_catalog, target_height=target_h)
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=900.0), model_used

    if not allow_fallback:
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 SeedVR2 节点或超分权重，拒绝用传统 Lanczos 缩放冒充 SeedVR2（如需传统算法降级请显式传 allow_traditional_fallback=True）")

    ffmpeg = _find_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("未找到 FFmpeg 二进制")
    out = work_dir / f"{src.stem}_traditional_lanczos_{target_h}p.mp4"
    res = subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", f"scale=-2:{target_h}:flags=lanczos,unsharp=5:5:0.8:3:3:0.4", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", str(out)], capture_output=True, text=True, timeout=600, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg traditional upscale failed: {res.stderr[-300:]}")
    raw = out.read_bytes()
    return [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"ffmpeg_traditional_lanczos_fallback_{target_h}p"


def execute_sam3_segmentation(
    comfy_catalog: dict[str, Any],
    input_image: Path,
    prompt_text: str,
) -> tuple[list[dict[str, Any]], str]:
    """Execute REAL SAM 3 segmentation workflow on ComfyUI and return real mask PNG artifact(s)."""
    sam_node = comfy_catalog.get("sam3_node") or ("SAM3_Detect" if comfy_catalog.get("has_sam3") else None)
    if not comfy_catalog.get("reachable") or not sam_node:
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 SAM3_Detect 节点，请先安装 facebookresearch/sam3 节点包")
    uploaded = upload_image_to_comfyui(comfy_catalog["url"], input_image.name, input_image.read_bytes())
    wf = {
        "1": {"class_type": "LoadImage", "inputs": {"image": uploaded}},
        "2": {"class_type": sam_node, "inputs": {"image": ["1", 0], "prompt": prompt_text}},
        "3": {"class_type": "MaskToImage", "inputs": {"mask": ["2", 0]}},
        "4": {"class_type": "SaveImage", "inputs": {"images": ["3", 0], "filename_prefix": "narralume_sam3_mask"}},
    }
    arts = submit_and_wait_comfyui(comfy_catalog["url"], wf, timeout_s=180.0)
    return arts, f"comfy-sam3:{sam_node}"


def run_lora_train_job(
    dataset_dir: Path,
    output_dir: Path,
    trigger_word: str,
    base_model: str = "black-forest-labs/FLUX.1-schnell",
    steps: int = 1000,
) -> dict[str, Any]:
    """Invoke `ostris/ai-toolkit` local 16GB LoRA training job when installed."""
    toolkit_dir = Path(os.getenv("NARRALUME_AITOOLKIT_DIR", Path(os.getenv("LOCALAPPDATA", ".")) / "Narralume" / "engines" / "ai-toolkit"))
    run_py = toolkit_dir / "run.py"
    venv_py = toolkit_dir / ".venv" / "Scripts" / "python.exe"
    if not run_py.is_file() or not venv_py.is_file():
        raise RuntimeError(f"WAITING_ENGINE: ai-toolkit 未安装于 {toolkit_dir}，请运行 scripts/install_gpu_50xx_engines.ps1 -IncludeAiToolkit")
    output_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = output_dir / "lora_train_config.yaml"
    cfg_text = (
        f"job: extension\nconfig:\n  name: narralume_{trigger_word}\n  process:\n    - type: sd_trainer\n"
        f"      training_folder: {output_dir.as_posix()}\n      device: cuda:0\n      trigger_word: {trigger_word}\n"
        f"      network:\n        type: lora\n        linear: 16\n      datasets:\n        - folder_path: {dataset_dir.as_posix()}\n"
        f"      train:\n        steps: {steps}\n        dtype: bf16\n        quantize: true\n"
        f"      model:\n        name_or_path: {base_model}\n"
    )
    cfg_path.write_text(cfg_text, encoding="utf-8")
    res = subprocess.run([str(venv_py), str(run_py), str(cfg_path)], cwd=str(toolkit_dir), capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ai-toolkit training failed: {(res.stderr or res.stdout)[-400:]}")
    loras = sorted(output_dir.rglob("*.safetensors"))
    return {"status": "SUCCEEDED", "engine": "ostris/ai-toolkit", "config": str(cfg_path), "output_dir": str(output_dir), "lora_path": str(loras[-1]) if loras else None}
