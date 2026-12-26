"""Localized time-range & masked video retake adapter with First-Last-Frame continuity and feathered spatial blending."""
from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path
from typing import Any

from .aux_engines import _find_binary
from .comfy_advanced import build_wan_vace_video_edit_workflow, enrich_prompt_with_camera, validate_workflow_against_object_info
from .comfy_runner import build_live_video_workflow, submit_and_wait_comfyui, upload_image_to_comfyui, upload_video_to_comfyui


def _run_ff(cmd: list[str]) -> None:
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"FFmpeg retake step failed: {res.stderr[-350:]}")


def _probe_duration_s(ffprobe: str | None, video: Path) -> float:
    if not ffprobe:
        return 0.0
    r = subprocess.run([ffprobe, "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", str(video)], capture_output=True, text=True, check=False)
    try:
        return max(0.0, float(r.stdout.strip()))
    except Exception:
        return 0.0


def _build_edit_mode_prompt_and_grade(edit_mode: str, base_prompt: str, params: dict[str, Any]) -> tuple[str, str]:
    """Condition Wan 2.2 FL2V/I2V prompt & optional post-grade for A07-07/13/14/15 video editing modes."""
    mode = str(edit_mode or "localized_retake").lower()
    if mode == "remove_object":
        target = str(params.get("target_object") or "unwanted foreground object").strip()
        p = f"{base_prompt}, cleanly remove {target} and seamlessly reconstruct natural consistent background textures and lighting, zero artifacts"
        return p, ""
    if mode in {"relight", "lighting_weather"}:
        preset = str(params.get("lighting_preset") or params.get("lighting") or params.get("weather_preset") or "warm golden key light").strip()
        p = f"{base_prompt}, relight and transform atmosphere with {preset}, physically consistent shadows, reflections, specular highlights and skin tone bounce light"
        grade = "colorbalance=rs=0.05:gs=0.02:bs=-0.04,eq=contrast=1.06:brightness=0.02" if any(k in preset.lower() for k in ("warm", "gold", "sun")) else (
            "colorbalance=rs=-0.05:gs=0.01:bs=0.07,eq=contrast=1.08" if any(k in preset.lower() for k in ("cool", "moon", "neon", "rain", "night")) else "eq=contrast=1.05"
        )
        return p, grade
    if mode in {"add_object", "replace_object", "replace_bg", "replace_person", "replace_wardrobe", "motion_transfer"}:
        mode_desc = {
            "add_object": "seamlessly insert the requested object with accurate occlusion, contact shadow and matching lighting",
            "replace_object": "replace the masked target object while preserving surrounding geometry, camera motion and lighting",
            "replace_bg": "replace the background environment while keeping the foreground subject identity, hair edges and motion intact",
            "replace_person": "replace the subject with the reference character identity while faithfully preserving body pose, gesture and timing",
            "replace_wardrobe": "swap the character's outfit and fabric texture naturally following body motion and scene lighting",
            "motion_transfer": "transfer the exact driving motion trajectory, camera dynamics and rhythm onto the reference subject",
        }[mode]
        return f"{base_prompt}, {mode_desc}", ""
    if mode == "weather":
        weather = str(params.get("weather_preset") or params.get("weather") or "cinematic evening rain").strip()
        p = f"{base_prompt}, transform weather atmosphere into {weather}, realistic wet reflections, atmospheric depth and matching overcast illumination"
        grade = "eq=saturation=0.88:contrast=1.06,colorbalance=bs=0.05" if any(k in weather.lower() for k in ("rain", "storm", "fog", "snow")) else "eq=saturation=1.06"
        return p, grade
    if mode == "style_transfer":
        style = str(params.get("style_preset") or params.get("style") or "cinematic cel-shaded anime").strip()
        p = f"{base_prompt}, restyle video into cohesive {style} art direction while preserving original subject pose, motion trajectory and framing"
        grade = "eq=saturation=1.18:contrast=1.10" if "anime" in style.lower() or "cyber" in style.lower() else (
            "hue=s=0.25,eq=contrast=1.22" if "noir" in style.lower() else "eq=contrast=1.06:saturation=1.08"
        )
        return p, grade
    return base_prompt, ""


def _piecewise_kf_expr(kfs: list[dict[str, Any]], key: str, default_val: int, dur_safe: float) -> str:
    """Build piecewise-linear FFmpeg time expression across ALL sorted mask keyframes (not just first/last)."""
    n = len(kfs)
    pts: list[tuple[float, float]] = []
    for idx, k in enumerate(kfs):
        t = float(k["t"]) if k.get("t") is not None else (float(k["time_s"]) if k.get("time_s") is not None else (dur_safe * idx / max(1, n - 1)))
        pts.append((max(0.0, min(dur_safe, t)), float(k.get(key, default_val))))
    pts.sort(key=lambda x: x[0])
    terms: list[str] = []
    for i in range(len(pts) - 1):
        t0, v0 = pts[i]
        t1, v1 = pts[i + 1]
        span = max(0.001, t1 - t0)
        cond = f"between(t,{t0:.3f},{t1:.3f})" if i < len(pts) - 2 else f"gte(t,{t0:.3f})"
        terms.append(f"{cond}*({v0:.1f}+({v1 - v0:.1f})*(t-{t0:.3f})/{span:.3f})")
    return "+".join(terms) if terms else f"{default_val}"


def execute_localized_video_retake(
    comfy: dict[str, Any],
    input_files: list[Path],
    prompt: str,
    params: dict[str, Any],
    work_dir: Path,
    on_progress=None,
    asset_files_by_id: dict[str, Path] | None = None,
    cancel_event=None,
    on_preview_frame=None,
) -> tuple[list[dict[str, Any]], str]:
    """Replace ONLY `[edit_start_s, edit_end_s]` using Wan VACE/Animate or FL2V anchoring & feathered mask blending (A07-06..17, A28-06)."""
    work_dir.mkdir(parents=True, exist_ok=True)
    ffmpeg = _find_binary("ffmpeg")
    ffprobe = _find_binary("ffprobe")
    id_map = asset_files_by_id or {}
    vid_exts, img_exts = {".mp4", ".mov", ".webm"}, {".png", ".jpg", ".jpeg", ".webp"}
    src_vid_id = str(params.get("source_video_asset_id") or "")
    drive_vid_id = str(params.get("drive_video_asset_id") or "")
    mask_id = str(params.get("mask_asset_id") or "")
    ref_img_id = str(params.get("ref_image_asset_id") or "")
    orig_video = id_map.get(src_vid_id) or next((p for p in input_files if p.suffix.lower() in vid_exts), None)
    drive_video = id_map.get(drive_vid_id) or next((p for p in input_files if p.suffix.lower() in vid_exts and p != orig_video), None)
    mask_img = id_map.get(mask_id) or next((p for p in input_files if p.suffix.lower() in img_exts and "mask" in p.name.lower()), None)
    if not orig_video or not ffmpeg:
        raise RuntimeError("video.retake 局部重绘需要原始视频输入文件与 FFmpeg")

    total_s = _probe_duration_s(ffprobe, orig_video) or float(params.get("total_duration_s", 4.0))
    start_s = max(0.0, min(total_s - 0.2, float(params.get("edit_start_s", 0.0))))
    end_s = max(start_s + 0.2, min(total_s, float(params.get("edit_end_s", min(total_s, start_s + 2.0)))))
    win_dur = end_s - start_s
    w, h = int(params.get("width", 832)), int(params.get("height", 480))
    fps = float(params.get("fps", 16.0))
    seed = int(params.get("seed", 42))
    edit_mode = str(params.get("edit_mode") or "localized_retake")
    conditioned_prompt, mode_grade = _build_edit_mode_prompt_and_grade(edit_mode, prompt, params)

    # 1. Extract original audio stream cleanly so non-edited & edited timeline audio stays intact
    orig_audio = work_dir / "orig_audio.m4a"
    r_aud = subprocess.run([ffmpeg, "-y", "-i", str(orig_video), "-vn", "-c:a", "aac", "-ar", "48000", str(orig_audio)], capture_output=True, text=True, check=False)
    has_audio = r_aud.returncode == 0 and orig_audio.is_file() and orig_audio.stat().st_size > 100

    # 2. Extract untouched before/after segments + BOTH start & end boundary frames for FL2V continuity
    parts: list[Path] = []
    vf_norm = f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,fps={fps:.2f},format=yuv420p"
    if start_s > 0.05:
        before_mp4 = work_dir / "retake_before.mp4"
        _run_ff([ffmpeg, "-y", "-i", str(orig_video), "-t", f"{start_s:.3f}", "-vf", vf_norm, "-c:v", "libx264", "-an", str(before_mp4)])
        parts.append(before_mp4)

    orig_window = work_dir / "retake_orig_win.mp4"
    _run_ff([ffmpeg, "-y", "-ss", f"{start_s:.3f}", "-t", f"{win_dur:.3f}", "-i", str(orig_video), "-vf", vf_norm, "-c:v", "libx264", "-an", str(orig_window)])

    anchor_start = work_dir / "retake_anchor_start.png"
    _run_ff([ffmpeg, "-y", "-ss", f"{start_s:.3f}", "-i", str(orig_video), "-frames:v", "1", str(anchor_start)])
    start_img_name = upload_image_to_comfyui(comfy["url"], anchor_start.name, anchor_start.read_bytes())

    end_img_name: str | None = None
    if total_s - end_s > 0.05 and comfy.get("has_wan_fl2v"):
        anchor_end = work_dir / "retake_anchor_end.png"
        _run_ff([ffmpeg, "-y", "-ss", f"{max(0.0, end_s - 0.04):.3f}", "-i", str(orig_video), "-frames:v", "1", str(anchor_end)])
        if anchor_end.is_file():
            end_img_name = upload_image_to_comfyui(comfy["url"], anchor_end.name, anchor_end.read_bytes())

    # 3. Prefer native Wan VACE/Animate workflow for structural/object/person/bg/motion video edits when ComfyUI exposes WanVaceToVideo!
    win_frames = max(17, ((int(round(win_dur * fps)) - 1) // 4) * 4 + 1)
    raw_rw = params.get("ref_weights") if isinstance(params.get("ref_weights"), dict) else {}
    ref_strength = max((float(v) for v in raw_rw.values() if isinstance(v, (int, float))), default=None) if raw_rw else None
    ref_img = id_map.get(ref_img_id) or next((p for p in input_files if p.suffix.lower() in img_exts and p != mask_img), None)
    vace_modes = {"add_object", "remove_object", "replace_object", "replace_bg", "replace_person", "replace_wardrobe", "motion_transfer"}
    use_vace = bool(comfy.get("has_wan_vace") or (edit_mode == "motion_transfer" and comfy.get("has_wan_animate"))) and edit_mode in vace_modes
    if use_vace:
        ctrl_vid_name = upload_video_to_comfyui(comfy["url"], orig_window.name, orig_window.read_bytes())
        drive_vid_name: str | None = None
        if drive_video and drive_video.is_file():
            drive_win = work_dir / "retake_drive_win.mp4"
            _run_ff([ffmpeg, "-y", "-i", str(drive_video), "-t", f"{win_dur:.3f}", "-vf", vf_norm, "-c:v", "libx264", "-an", str(drive_win)])
            drive_vid_name = upload_video_to_comfyui(comfy["url"], drive_win.name, drive_win.read_bytes())
        ref_img_name = upload_image_to_comfyui(comfy["url"], ref_img.name, ref_img.read_bytes()) if ref_img else start_img_name
        mask_up_name = upload_image_to_comfyui(comfy["url"], mask_img.name, mask_img.read_bytes()) if mask_img else None
        wf, model_used = build_wan_vace_video_edit_workflow(
            prompt=enrich_prompt_with_camera(conditioned_prompt, params.get("camera")),
            catalog=comfy,
            edit_mode=edit_mode,
            control_video_name=ctrl_vid_name,
            drive_video_name=drive_vid_name,
            ref_image_name=ref_img_name,
            mask_image_name=mask_up_name,
            width=w,
            height=h,
            frames=win_frames,
            fps=fps,
            seed=seed,
            ref_strength=ref_strength,
        )
    else:
        wf, model_used = build_live_video_workflow(
            prompt=enrich_prompt_with_camera(conditioned_prompt, params.get("camera")),
            catalog=comfy,
            start_image_name=start_img_name,
            end_image_name=end_img_name,
            camera=params.get("camera"),
            lora_name=params.get("lora_name"),
            width=w,
            height=h,
            frames=win_frames,
            fps=fps,
            seed=seed,
            ref_strength=ref_strength,
        )
    missing = validate_workflow_against_object_info(comfy["url"], wf)
    if missing:
        raise RuntimeError(f"ComfyUI 缺少节点：{', '.join(missing)}")
    gen_arts = submit_and_wait_comfyui(comfy["url"], wf, on_progress=on_progress, cancel_event=cancel_event, on_preview_frame=on_preview_frame)
    gen_win = work_dir / "retake_gen_win.mp4"
    gen_win.write_bytes(gen_arts[0]["bytes"])
    vf_gen_norm = f"{vf_norm},{mode_grade}" if mode_grade else vf_norm

    # 4. Feathered spatial mask / mask keyframes occlusion interpolation (A28-06) / deterministic text replacement (A07-17)
    edited_win = work_dir / "retake_edited_win.mp4"
    bbox = params.get("bbox")
    mask_kfs = params.get("mask_keyframes") or []
    feather = max(2, int(params.get("feather_sigma", 8)))
    rep_text = str(params.get("replacement_text") or "").strip() if edit_mode == "replace_text" else ""
    if isinstance(mask_kfs, list) and len(mask_kfs) >= 2 and all(isinstance(k, dict) and "x" in k for k in mask_kfs):
        # Piecewise-linear interpolation across ALL user-corrected occlusion keyframes (x, y, w, h) (A28-06)
        dur_safe = max(0.2, win_dur)
        k0 = mask_kfs[0]
        x_expr = _piecewise_kf_expr(mask_kfs, "x", int(k0.get("x", 80)), dur_safe)
        y_expr = _piecewise_kf_expr(mask_kfs, "y", int(k0.get("y", 40)), dur_safe)
        bw_val = max(16, int(sum(int(k.get("w", k0.get("w", 160))) for k in mask_kfs) / len(mask_kfs)))
        bh_val = max(16, int(sum(int(k.get("h", k0.get("h", 120))) for k in mask_kfs) / len(mask_kfs)))
        _run_ff([
            ffmpeg, "-y", "-i", str(orig_window), "-i", str(gen_win),
            "-filter_complex",
            f"color=black:s={w}x{h}:d={win_dur:.3f},format=gray,"
            f"drawbox=x='{x_expr}':y='{y_expr}':w={bw_val}:h={bh_val}:color=white:t=fill,"
            f"gblur=sigma={feather}[m];"
            f"[1:v]{vf_gen_norm}[gen];[gen][m]alphamerge[fg];[0:v][fg]overlay=0:0:shortest=1,format=yuv420p[out]",
            "-map", "[out]", "-t", f"{win_dur:.3f}", "-c:v", "libx264", "-an", str(edited_win),
        ])
    elif mask_img and mask_img.is_file():
        _run_ff([
            ffmpeg, "-y", "-i", str(orig_window), "-i", str(gen_win), "-loop", "1", "-t", f"{win_dur:.3f}", "-i", str(mask_img),
            "-filter_complex", f"[1:v]{vf_gen_norm}[gen];[2:v]scale={w}:{h},format=gray,gblur=sigma={feather}[m];[gen][m]alphamerge[fg];[0:v][fg]overlay=0:0:shortest=1,format=yuv420p[out]",
            "-map", "[out]", "-t", f"{win_dur:.3f}", "-c:v", "libx264", "-an", str(edited_win),
        ])
    elif isinstance(bbox, dict) and all(k in bbox for k in ("x", "y", "w", "h")):
        bx, by, bw, bh = int(bbox["x"]), int(bbox["y"]), max(16, int(bbox["w"])), max(16, int(bbox["h"]))
        text_chain = ""
        if rep_text:
            safe_txt = rep_text.replace("\\", "\\\\").replace(":", "\\:").replace("'", "")
            fsize = max(18, min(64, int(bh * 0.52)))
            win_font = Path("C:/Windows/Fonts/msyh.ttc")
            font_arg = f":fontfile='{win_font.as_posix().replace(':', '\\:')}'" if win_font.is_file() else ""
            text_chain = f",drawtext=text='{safe_txt}'{font_arg}:x={bx + 8}:y={by + max(4, (bh - fsize) // 2)}:fontsize={fsize}:fontcolor=white:borderw=2:bordercolor=black@0.75"
        _run_ff([
            ffmpeg, "-y", "-i", str(orig_window), "-i", str(gen_win),
            "-filter_complex",
            f"color=black:s={w}x{h}:d={win_dur:.3f},format=gray,drawbox=x={bx}:y={by}:w={bw}:h={bh}:color=white:t=fill,gblur=sigma={feather}[m];"
            f"[1:v]{vf_gen_norm}[gen];[gen][m]alphamerge[fg];[0:v][fg]overlay=0:0:shortest=1{text_chain},format=yuv420p[out]",
            "-map", "[out]", "-t", f"{win_dur:.3f}", "-c:v", "libx264", "-an", str(edited_win),
        ])
    else:
        _run_ff([ffmpeg, "-y", "-i", str(gen_win), "-t", f"{win_dur:.3f}", "-vf", vf_gen_norm, "-c:v", "libx264", "-an", str(edited_win)])
    parts.append(edited_win)

    if total_s - end_s > 0.05:
        after_mp4 = work_dir / "retake_after.mp4"
        _run_ff([ffmpeg, "-y", "-ss", f"{end_s:.3f}", "-i", str(orig_video), "-vf", vf_norm, "-c:v", "libx264", "-an", str(after_mp4)])
        parts.append(after_mp4)

    # 5. Stitch preserved before + seamless FL2V edited window + preserved after, and re-mux original audio intact
    concat_txt = work_dir / "retake_concat.txt"
    concat_txt.write_text("\n".join(f"file '{p.as_posix()}'" for p in parts), encoding="utf-8")
    video_only = work_dir / "retake_video_only.mp4"
    _run_ff([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(concat_txt), "-c:v", "copy", str(video_only)])

    final_mp4 = work_dir / "narralume_localized_retake.mp4"
    if has_audio:
        _run_ff([ffmpeg, "-y", "-i", str(video_only), "-i", str(orig_audio), "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "copy", "-shortest", str(final_mp4)])
    else:
        final_mp4 = video_only

    raw = final_mp4.read_bytes()
    return [{"filename": final_mp4.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"{model_used}:{edit_mode}({start_s:.1f}s-{end_s:.1f}s)"
