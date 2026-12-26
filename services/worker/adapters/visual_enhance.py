"""Thin template-driven AI visual enhancement bridge (SeedVR2 3B, RIFE/FILM, ComfyUI Upscale, SAM3, ai-toolkit).

ZERO hardcoded ComfyUI node graphs in Python: all graphs load from editable `config/workflow_templates/comfyui_*.json`.
"""
from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path
from typing import Any

from .aux_engines import _find_binary, _run_ffmpeg_video_encode, discover_aux_engines
from .comfy_runner import _pick, submit_and_wait_comfyui, upload_image_to_comfyui, upload_video_to_comfyui
from .workflow_loader import load_worker_studio_settings, load_workflow_template, render_template_obj


def build_upscale_workflow(input_image_name: str, catalog: dict[str, Any], target_scale: int = 2) -> tuple[dict[str, Any], str]:
    upscalers = catalog.get("upscale_models") or []
    if not upscalers:
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未检测到可用的 UpscaleModelLoader 神经超分权重")
    model_name = upscalers[0]
    tpl = load_workflow_template("comfyui_enhance_image_upscale")
    wf = render_template_obj(tpl["workflow"], {"__INPUT_IMAGE__": input_image_name, "__UPSCALE_MODEL__": model_name})
    return wf, f"comfy-upscale-image:{model_name}"


def build_video_gan_upscale_workflow(video_name: str, catalog: dict[str, Any], target_fps: float = 24.0) -> tuple[dict[str, Any], str]:
    upscalers = catalog.get("upscale_models") or []
    if not (upscalers and catalog.get("video_load_node") == "LoadVideo" and catalog.get("has_get_video_components") and catalog.get("has_save_video")):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 缺少 LoadVideo/GetVideoComponents 或 UpscaleModelLoader 神经超分权重")
    model_name = upscalers[0]
    tpl = load_workflow_template("comfyui_enhance_video_upscale")
    wf = render_template_obj(tpl["workflow"], {"__INPUT_VIDEO__": video_name, "__UPSCALE_MODEL__": model_name})
    return wf, f"comfy-upscale-video:{model_name}"


def build_rife_vfi_workflow(
    video_name: str,
    catalog: dict[str, Any],
    multiplier: int = 2,
    target_fps: float | None = None,
    prefer_model: str = "rife",
) -> tuple[dict[str, Any], str]:
    interp_models = catalog.get("frame_interpolation_models") or []
    if not (catalog.get("has_frame_interpolate") and interp_models and catalog.get("video_load_node") == "LoadVideo" and catalog.get("has_get_video_components") and catalog.get("has_save_video")):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 FrameInterpolate 节点或 RIFE/FILM 权重（models/frame_interpolation），拒绝用传统 FFmpeg 冒充 AI 补帧")
    tpl = load_workflow_template("comfyui_enhance_rife")
    sels, opts = tpl.get("model_selectors") or {}, tpl.get("optional_nodes") or {}
    model_name = _pick(interp_models, sels.get("rife" if prefer_model == "rife" else "film") or []) or interp_models[0]
    mult = max(2, min(8, int(multiplier)))
    extra: dict[str, Any] = {}
    if target_fps and target_fps > 0:
        fps_in: Any = float(target_fps)
    else:
        mn = render_template_obj(opts["math_fps"], {"__MULTIPLIER__": mult})
        mn_id = str(mn.pop("node_id"))
        extra[mn_id], fps_in = mn, [mn_id, 0]
    wf = render_template_obj(tpl["workflow"], {"__INPUT_VIDEO__": video_name, "__INTERP_MODEL__": model_name, "__MULTIPLIER__": mult, "__FPS_INPUT__": fps_in})
    wf.update(extra)
    return wf, f"comfy-rife-vfi:{model_name}:x{mult}"


def build_seedvr2_video_workflow(video_name: str, catalog: dict[str, Any], scale_factor: float = 2.0, seed: int = 42) -> tuple[dict[str, Any], str]:
    unet, vae = catalog.get("seedvr2_unet"), catalog.get("seedvr2_vae")
    if not (catalog.get("has_seedvr2") and unet and vae and catalog.get("video_load_node") == "LoadVideo" and catalog.get("has_get_video_components")):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 缺少 SeedVR2 权重，拒绝用传统 Lanczos 冒充 SeedVR2")
    tpl = load_workflow_template("comfyui_enhance_seedvr2")
    wf = render_template_obj(tpl["workflow"], {
        "__INPUT_VIDEO__": video_name, "__SCALE_FACTOR__": float(scale_factor),
        "__SEEDVR2_VAE__": vae, "__SEEDVR2_UNET__": unet, "__SEED__": int(seed),
    })
    return wf, f"comfy-seedvr2:{unet}"


def execute_sam3_segmentation(
    comfy_catalog: dict[str, Any],
    input_media: Path,
    prompt_text: str,
    *,
    is_video: bool = False,
    threshold: float = 0.5,
    on_progress=None,
    cancel_event=None,
    on_preview_frame=None,
) -> tuple[list[dict[str, Any]], str]:
    sam_ckpt = comfy_catalog.get("sam3_checkpoint")
    if not (comfy_catalog.get("reachable") and comfy_catalog.get("has_sam3") and sam_ckpt):
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 缺少 SAM3 权重，无法执行开放词表分割")
    if is_video and comfy_catalog.get("has_sam3_video") and comfy_catalog.get("video_load_node") == "LoadVideo":
        vname = upload_video_to_comfyui(comfy_catalog["url"], input_media.name, input_media.read_bytes())
        tpl = load_workflow_template("comfyui_sam3_video")
        wf = render_template_obj(tpl["workflow"], {"__INPUT_VIDEO__": vname, "__SAM_CKPT__": sam_ckpt, "__PROMPT__": prompt_text, "__THRESHOLD__": float(threshold)})
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, on_progress=on_progress, timeout_s=300.0, cancel_event=cancel_event, on_preview_frame=on_preview_frame), f"comfy-sam3-video:{sam_ckpt}"
    uploaded = upload_image_to_comfyui(comfy_catalog["url"], input_media.name, input_media.read_bytes())
    tpl = load_workflow_template("comfyui_sam3_image")
    wf = render_template_obj(tpl["workflow"], {"__INPUT_IMAGE__": uploaded, "__SAM_CKPT__": sam_ckpt, "__PROMPT__": prompt_text, "__THRESHOLD__": float(threshold)})
    return submit_and_wait_comfyui(comfy_catalog["url"], wf, on_progress=on_progress, timeout_s=180.0, cancel_event=cancel_event, on_preview_frame=on_preview_frame), f"comfy-sam3-image:{sam_ckpt}"


def execute_visual_enhance(
    comfy_catalog: dict[str, Any],
    input_files: list[Path],
    params: dict[str, Any],
    work_dir: Path,
    *,
    on_progress=None,
    cancel_event=None,
    on_preview_frame=None,
) -> tuple[list[dict[str, Any]], str]:
    if not input_files:
        raise RuntimeError("enhance.video 需要至少一个输入图片或视频文件")
    src = input_files[0]
    mode = str(params.get("mode", "upscale")).lower()
    allow_fallback = bool(params.get("allow_traditional_fallback", False))

    if mode == "interpolate":
        target_fps = float(params.get("target_fps", 0)) or None
        multiplier = max(2, int(params.get("multiplier", 2)))
        if comfy_catalog.get("reachable") and comfy_catalog.get("has_frame_interpolate"):
            vname = upload_video_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
            wf, model_used = build_rife_vfi_workflow(vname, comfy_catalog, multiplier=multiplier, target_fps=target_fps, prefer_model=str(params.get("interp_model", "rife")))
            return submit_and_wait_comfyui(comfy_catalog["url"], wf, on_progress=on_progress, timeout_s=600.0, cancel_event=cancel_event, on_preview_frame=on_preview_frame), model_used
        vk_rife = _try_vulkan_rife_interpolate(src, work_dir, multiplier=multiplier, target_fps=target_fps, prefer_amf=bool(params.get("_prefer_amf")))
        if vk_rife is not None:
            return vk_rife
        if not allow_fallback:
            raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未就绪 FrameInterpolate / RIFE 权重且未检测到 rife-ncnn-vulkan，拒绝用传统 FFmpeg 冒充 AI 补帧")
        ffmpeg = _find_binary("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("未找到 FFmpeg 二进制")
        out_fps = int(target_fps or 48)
        out = work_dir / f"{src.stem}_traditional_interp_{out_fps}fps.mp4"
        res = subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", f"minterpolate=fps={out_fps}:mi_mode=mci:mc_mode=aobmc:me_mode=bidir:vsbmc=1", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(out)], capture_output=True, text=True, timeout=600, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"FFmpeg traditional interpolation failed: {res.stderr[-300:]}")
        raw = out.read_bytes()
        return [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"ffmpeg_traditional_minterpolate_fallback_{out_fps}fps"

    if mode in {"segment", "segment_video"}:
        is_vid = mode == "segment_video" or src.suffix.lower() in {".mp4", ".mov", ".webm"}
        return execute_sam3_segmentation(comfy_catalog, src, str(params.get("prompt") or "subject"), is_video=is_vid, on_progress=on_progress, cancel_event=cancel_event, on_preview_frame=on_preview_frame)

    if src.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"} and comfy_catalog.get("reachable") and comfy_catalog.get("upscale_models"):
        uploaded_name = upload_image_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        wf, model_used = build_upscale_workflow(uploaded_name, comfy_catalog)
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, on_progress=on_progress, timeout_s=300.0, cancel_event=cancel_event, on_preview_frame=on_preview_frame), model_used

    if src.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}:
        vk_img = _try_vulkan_upscayl_image(src, work_dir, scale=int(params.get("scale_factor", 2)))
        if vk_img is not None:
            return vk_img

    if comfy_catalog.get("reachable") and comfy_catalog.get("has_seedvr2"):
        vname = upload_video_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        wf, model_used = build_seedvr2_video_workflow(vname, comfy_catalog, scale_factor=float(params.get("scale_factor", 2.0)))
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, on_progress=on_progress, timeout_s=900.0, cancel_event=cancel_event, on_preview_frame=on_preview_frame), model_used

    if mode != "seedvr2_strict" and comfy_catalog.get("reachable") and comfy_catalog.get("upscale_models") and comfy_catalog.get("video_load_node") == "LoadVideo":
        vname = upload_video_to_comfyui(comfy_catalog["url"], src.name, src.read_bytes())
        wf, model_used = build_video_gan_upscale_workflow(vname, comfy_catalog)
        return submit_and_wait_comfyui(comfy_catalog["url"], wf, on_progress=on_progress, timeout_s=600.0, cancel_event=cancel_event, on_preview_frame=on_preview_frame), model_used

    if not allow_fallback:
        raise RuntimeError("WAITING_ENGINE: 本机 ComfyUI 未安装 SeedVR2 权重或神经超分模型，拒绝用传统 Lanczos 缩放冒充 AI 超分")

    target_h = int(params.get("target_height", 1080))
    ffmpeg = _find_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("未找到 FFmpeg 二进制")
    out = work_dir / f"{src.stem}_traditional_lanczos_{target_h}p.mp4"
    res = subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", f"scale=-2:{target_h}:flags=lanczos,unsharp=5:5:0.8:3:3:0.4", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", str(out)], capture_output=True, text=True, timeout=600, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg traditional upscale failed: {res.stderr[-300:]}")
    raw = out.read_bytes()
    return [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"ffmpeg_traditional_lanczos_fallback_{target_h}p"


def run_lora_train_job(
    dataset_dir: Path,
    output_dir: Path,
    trigger_word: str,
    base_model: str | None = None,
    steps: int = 1000,
) -> dict[str, Any]:
    """Invoke `ostris/ai-toolkit` local 16GB LoRA training job when installed."""
    cfg = load_worker_studio_settings().get("comfyui_defaults") or {}
    resolved_base = base_model or str(cfg.get("default_lora_base_model") or "black-forest-labs/FLUX.1-schnell")
    toolkit_dir = Path(os.getenv("NARRALUME_AITOOLKIT_DIR", Path(os.getenv("LOCALAPPDATA", ".")) / "Narralume" / "engines" / "ai-toolkit"))
    run_py, venv_py = toolkit_dir / "run.py", toolkit_dir / ".venv" / "Scripts" / "python.exe"
    if not run_py.is_file() or not venv_py.is_file():
        raise RuntimeError(f"WAITING_ENGINE: ai-toolkit 未安装于 {toolkit_dir}，请运行 scripts/install_gpu_50xx_engines.ps1 -IncludeAiToolkit")
    output_dir.mkdir(parents=True, exist_ok=True)
    cfg_path = output_dir / "lora_train_config.yaml"
    cfg_text = (
        f"job: extension\nconfig:\n  name: narralume_{trigger_word}\n  process:\n    - type: sd_trainer\n"
        f"      training_folder: {output_dir.as_posix()}\n      device: cuda:0\n      trigger_word: {trigger_word}\n"
        f"      network:\n        type: lora\n        linear: 16\n      datasets:\n        - folder_path: {dataset_dir.as_posix()}\n"
        f"      train:\n        steps: {steps}\n        dtype: bf16\n        quantize: true\n"
        f"      model:\n        name_or_path: {resolved_base}\n"
    )
    cfg_path.write_text(cfg_text, encoding="utf-8")
    res = subprocess.run([str(venv_py), str(run_py), str(cfg_path)], cwd=str(toolkit_dir), capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ai-toolkit training failed: {(res.stderr or res.stdout)[-400:]}")
    loras = sorted(output_dir.rglob("*.safetensors"))
    return {"status": "SUCCEEDED", "engine": "ostris/ai-toolkit", "config": str(cfg_path), "output_dir": str(output_dir), "lora_path": str(loras[-1]) if loras else None}


def _probe_source_fps(ffprobe: str | None, src: Path, default_fps: float = 24.0) -> float:
    """Probe real source video FPS via ffprobe, falling back to default_fps only if unavailable/invalid."""
    if not ffprobe:
        return default_fps
    try:
        res = subprocess.run(
            [ffprobe, "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate,r_frame_rate", "-of", "default=noprint_wrappers=1:nokey=1", str(src)],
            capture_output=True, text=True, timeout=15, check=False,
        )
        for line in (res.stdout or "").splitlines():
            tok = line.strip()
            if not tok or tok in {"0/0", "N/A"}:
                continue
            try:
                if "/" in tok:
                    num, den = tok.split("/", 1)
                    d = float(den)
                    val = float(num) / d if d > 0 else 0.0
                else:
                    val = float(tok)
                if 1.0 <= val <= 240.0:
                    return val
            except ValueError:
                continue
    except Exception:
        pass
    return default_fps


def _try_vulkan_upscayl_image(src: Path, work_dir: Path, scale: int = 2) -> tuple[list[dict[str, Any]], str] | None:
    """Invoke active open-source `upscayl-bin` (Vulkan NCNN) on AMD RX 6700/6600 when installed."""
    bin_path = discover_aux_engines().get("upscayl_vulkan")
    if not bin_path:
        return None
    bin_dir = Path(bin_path).parent
    models_dir = bin_dir / "models"
    params_files = sorted(models_dir.glob("*.param")) if models_dir.is_dir() else []
    if not params_files:
        models_dir = bin_dir
        params_files = sorted(bin_dir.glob("*.param"))
    if not params_files:
        return None
    model_stem = params_files[0].stem
    s = max(2, min(4, int(scale)))
    work_dir.mkdir(parents=True, exist_ok=True)
    out = work_dir / f"{src.stem}_vulkan_x{s}.png"
    cmd = [bin_path, "-i", str(src), "-o", str(out), "-s", str(s), "-m", str(models_dir), "-n", model_stem]
    res = subprocess.run(cmd, cwd=str(bin_dir), capture_output=True, text=True, timeout=240, check=False)
    if res.returncode != 0 or not out.is_file() or out.stat().st_size == 0:
        return None
    raw = out.read_bytes()
    return [{"filename": out.name, "mime": "image/png", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"upscayl-vulkan:x{s}"


def _try_vulkan_rife_interpolate(src: Path, work_dir: Path, *, multiplier: int = 2, target_fps: float | None = None, prefer_amf: bool = False) -> tuple[list[dict[str, Any]], str] | None:
    """Invoke native `rife-ncnn-vulkan` + FFmpeg AMF/x264 muxing on AMD RX 6700/6600 when installed."""
    eng = discover_aux_engines()
    rife_bin, ffmpeg, ffprobe = eng.get("rife_vulkan"), eng.get("ffmpeg"), eng.get("ffprobe")
    if not (rife_bin and ffmpeg):
        return None
    rife_dir = Path(rife_bin).parent
    search_roots = [rife_dir, rife_dir / "models"] if (rife_dir / "models").is_dir() else [rife_dir]
    subdirs = [d for root in search_roots for d in root.iterdir() if d.is_dir() and d.name.lower().startswith("rife")]
    v4_dirs = sorted([d for d in subdirs if d.name.lower().startswith("rife-v4")], key=lambda p: p.name.lower(), reverse=True)
    model_dir = v4_dirs[0] if v4_dirs else (sorted(subdirs, key=lambda p: p.name.lower(), reverse=True)[0] if subdirs else None)
    if model_dir is None:
        return None
    is_v4 = model_dir.name.lower().startswith("rife-v4")
    in_dir, out_dir = work_dir / "vk_in", work_dir / "vk_out"
    in_dir.mkdir(parents=True, exist_ok=True)
    out_dir.mkdir(parents=True, exist_ok=True)
    src_fps = _probe_source_fps(ffprobe, src, default_fps=24.0)
    subprocess.run([ffmpeg, "-y", "-i", str(src), str(in_dir / "f_%06d.png")], capture_output=True, text=True, timeout=240, check=False)
    frames = sorted(in_dir.glob("f_*.png"))
    if len(frames) < 2:
        return None
    mult = max(2, int(multiplier))
    cmd = [rife_bin, "-i", str(in_dir), "-o", str(out_dir), "-m", str(model_dir), "-f", "%08d.png"]
    if is_v4:
        if target_fps and target_fps > 0:
            fps_val = float(target_fps)
            target_n = max(len(frames) + 1, int(round(len(frames) * fps_val / src_fps)))
        else:
            fps_val = src_fps * mult
            target_n = len(frames) * mult
        cmd.extend(["-n", str(target_n)])
        eff_mult = mult
    else:
        fps_val = 2.0 * src_fps
        eff_mult = 2
    res = subprocess.run(cmd, cwd=str(rife_dir), capture_output=True, text=True, timeout=600, check=False)
    out_frames = sorted(out_dir.glob("*.png"))
    if res.returncode != 0 or not out_frames:
        return None
    start_num = int(out_frames[0].stem) if out_frames[0].stem.isdigit() else 1
    out = work_dir / f"{src.stem}_rife_vulkan_{int(round(fps_val))}fps.mp4"
    try:
        _run_ffmpeg_video_encode(
            ffmpeg,
            ["-framerate", f"{fps_val:.3f}", "-start_number", str(start_num), "-i", str(out_dir / "%08d.png"), "-i", str(src), "-map", "0:v:0", "-map", "1:a?"],
            out,
            prefer_amf=prefer_amf,
        )
    except Exception:
        return None
    if not out.is_file() or out.stat().st_size == 0:
        return None
    raw = out.read_bytes()
    return [{"filename": out.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"rife-ncnn-vulkan:x{eff_mult}"
