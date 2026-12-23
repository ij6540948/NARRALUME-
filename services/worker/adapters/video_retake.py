"""Localized time-range & masked video retake adapter preserving unedited frames and original audio."""
from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path
from typing import Any

from .aux_engines import _find_binary
from .comfy_advanced import enrich_prompt_with_camera, validate_workflow_against_object_info
from .comfy_runner import build_live_video_workflow, submit_and_wait_comfyui, upload_image_to_comfyui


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


def execute_localized_video_retake(
    comfy: dict[str, Any],
    input_files: list[Path],
    prompt: str,
    params: dict[str, Any],
    work_dir: Path,
    on_progress=None,
) -> tuple[list[dict[str, Any]], str]:
    """Replace ONLY `[edit_start_s, edit_end_s]` (and optional spatial mask/bbox) while preserving unedited video & original audio."""
    ffmpeg = _find_binary("ffmpeg")
    ffprobe = _find_binary("ffprobe")
    orig_video = next((p for p in input_files if p.suffix.lower() in {".mp4", ".mov", ".webm"}), None)
    mask_img = next((p for p in input_files if p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"} and "mask" in p.name.lower()), None)
    if not orig_video or not ffmpeg:
        raise RuntimeError("video.retake 局部重绘需要原始视频输入文件与 FFmpeg")

    total_s = _probe_duration_s(ffprobe, orig_video) or float(params.get("total_duration_s", 4.0))
    start_s = max(0.0, min(total_s - 0.2, float(params.get("edit_start_s", 0.0))))
    end_s = max(start_s + 0.2, min(total_s, float(params.get("edit_end_s", min(total_s, start_s + 2.0)))))
    win_dur = end_s - start_s
    w, h = int(params.get("width", 832)), int(params.get("height", 480))
    fps = float(params.get("fps", 16.0))
    seed = int(params.get("seed", 42))

    # 1. Extract original audio stream cleanly (if present) so audio is strictly preserved
    orig_audio = work_dir / "orig_audio.m4a"
    r_aud = subprocess.run([ffmpeg, "-y", "-i", str(orig_video), "-vn", "-c:a", "aac", "-ar", "48000", str(orig_audio)], capture_output=True, text=True, check=False)
    has_audio = r_aud.returncode == 0 and orig_audio.is_file() and orig_audio.stat().st_size > 100

    # 2. Extract untouched before/after segments + anchor frame at edit_start_s
    parts: list[Path] = []
    vf_norm = f"scale={w}:{h}:force_original_aspect_ratio=decrease,pad={w}:{h}:(ow-iw)/2:(oh-ih)/2,fps={fps:.2f},format=yuv420p"
    if start_s > 0.05:
        before_mp4 = work_dir / "retake_before.mp4"
        _run_ff([ffmpeg, "-y", "-i", str(orig_video), "-t", f"{start_s:.3f}", "-vf", vf_norm, "-c:v", "libx264", "-an", str(before_mp4)])
        parts.append(before_mp4)

    orig_window = work_dir / "retake_orig_win.mp4"
    _run_ff([ffmpeg, "-y", "-ss", f"{start_s:.3f}", "-t", f"{win_dur:.3f}", "-i", str(orig_video), "-vf", vf_norm, "-c:v", "libx264", "-an", str(orig_window)])

    anchor_png = work_dir / "retake_anchor.png"
    _run_ff([ffmpeg, "-y", "-ss", f"{start_s:.3f}", "-i", str(orig_video), "-frames:v", "1", str(anchor_png)])
    start_img_name = upload_image_to_comfyui(comfy["url"], anchor_png.name, anchor_png.read_bytes())

    # 3. Generate replacement edit window via ComfyUI Wan 2.2 anchored to exact start frame
    win_frames = max(17, ((int(round(win_dur * fps)) - 1) // 4) * 4 + 1)
    wf, model_used = build_live_video_workflow(
        prompt=enrich_prompt_with_camera(prompt, params.get("camera")),
        catalog=comfy,
        start_image_name=start_img_name,
        width=w,
        height=h,
        frames=win_frames,
        fps=fps,
        seed=seed,
    )
    missing = validate_workflow_against_object_info(comfy["url"], wf)
    if missing:
        raise RuntimeError(f"ComfyUI 缺少节点：{', '.join(missing)}")
    gen_arts = submit_and_wait_comfyui(comfy["url"], wf, on_progress=on_progress)
    gen_win = work_dir / "retake_gen_win.mp4"
    gen_win.write_bytes(gen_arts[0]["bytes"])

    # 4. If spatial mask or bbox provided, composite ONLY the masked region over orig_window (non-edited pixels strictly preserved!)
    edited_win = work_dir / "retake_edited_win.mp4"
    bbox = params.get("bbox")
    if mask_img and mask_img.is_file():
        _run_ff([
            ffmpeg, "-y", "-i", str(orig_window), "-i", str(gen_win), "-loop", "1", "-t", f"{win_dur:.3f}", "-i", str(mask_img),
            "-filter_complex", f"[1:v]{vf_norm}[gen];[2:v]scale={w}:{h},format=gray[m];[gen][m]alphamerge[fg];[0:v][fg]overlay=0:0:shortest=1,format=yuv420p[out]",
            "-map", "[out]", "-t", f"{win_dur:.3f}", "-c:v", "libx264", "-an", str(edited_win),
        ])
    elif isinstance(bbox, dict) and all(k in bbox for k in ("x", "y", "w", "h")):
        bx, by, bw, bh = int(bbox["x"]), int(bbox["y"]), max(16, int(bbox["w"])), max(16, int(bbox["h"]))
        _run_ff([
            ffmpeg, "-y", "-i", str(orig_window), "-i", str(gen_win),
            "-filter_complex", f"[1:v]{vf_norm},crop={bw}:{bh}:{bx}:{by}[fg];[0:v][fg]overlay={bx}:{by}:shortest=1,format=yuv420p[out]",
            "-map", "[out]", "-t", f"{win_dur:.3f}", "-c:v", "libx264", "-an", str(edited_win),
        ])
    else:
        _run_ff([ffmpeg, "-y", "-i", str(gen_win), "-t", f"{win_dur:.3f}", "-vf", vf_norm, "-c:v", "libx264", "-an", str(edited_win)])
    parts.append(edited_win)

    if total_s - end_s > 0.05:
        after_mp4 = work_dir / "retake_after.mp4"
        _run_ff([ffmpeg, "-y", "-ss", f"{end_s:.3f}", "-i", str(orig_video), "-vf", vf_norm, "-c:v", "libx264", "-an", str(after_mp4)])
        parts.append(after_mp4)

    # 5. Stitch preserved before + localized edited window + preserved after, and re-mux original audio intact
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
    return [{"filename": final_mp4.name, "mime": "video/mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"{model_used}:localized_retake({start_s:.1f}s-{end_s:.1f}s)"
