"""Smart Aspect Ratio Conversion & Face-Centered Reframing Adapter (A16-08, A16-09, A28-13).

Uses OpenCV YuNet face detection (when present) or visual saliency centroid to compute the exact
subject-centered crop window when reframing 16:9 -> 9:16 / 1:1 / 4:3, rendered via FFmpeg.
"""
from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

from adapters.media_engine import find_ffmpeg_binary, probe_media


def _detect_subject_center_x(video_path: Path, src_w: int, src_h: int) -> tuple[float, str]:
    """Sample representative frames via PyAV and locate subject X centroid using YuNet face detection or saliency."""
    centers: list[float] = []
    method = "center_default"
    try:
        import av
        import cv2
        import numpy as np
        from adapters.character_consistency import _load_face_engines

        det, _, engine = _load_face_engines()
        with av.open(str(video_path)) as container:
            vs = next((s for s in container.streams if s.type == "video"), None)
            if vs is not None:
                step = max(1, (vs.frames or 60) // 6)
                for idx, frame in enumerate(container.decode(vs)):
                    if idx % step != 0:
                        continue
                    bgr = frame.to_ndarray(format="bgr24")
                    fh, fw = bgr.shape[:2]
                    if det is not None:
                        if isinstance(det, tuple) and det[0] == "haar":
                            gray_f = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
                            faces = det[1].detectMultiScale(gray_f, 1.1, 4)
                            if len(faces) > 0:
                                bx, _by, bw, _bh = max(faces, key=lambda f: int(f[2]) * int(f[3]))
                                centers.append(float(bx + bw * 0.5) / max(1, fw))
                                method = "haar_face_centered"
                                continue
                        else:
                            det.setInputSize((fw, fh))
                            _, faces = det.detect(bgr)
                            if faces is not None and len(faces) > 0:
                                best = max(faces, key=lambda f: float(f[2] * f[3]))
                                centers.append(float(best[0] + best[2] * 0.5) / max(1, fw))
                                method = f"{engine}_face_centered"
                                continue
                    # Gradient energy centroid fallback when no face in frame
                    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
                    gx = np.abs(cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)).mean(axis=0)
                    tot = float(gx.sum())
                    if tot > 1e-3:
                        xs = np.arange(len(gx), dtype=np.float32)
                        centers.append(float((xs * gx).sum() / tot) / max(1, fw))
                        if method == "center_default":
                            method = "saliency_centroid"
                    if len(centers) >= 6:
                        break
    except Exception:
        pass
    if not centers:
        return 0.5, method
    centers.sort()
    return float(centers[len(centers) // 2]), method


def _probe_stream_meta(src_video: Path) -> tuple[int, int, bool, float]:
    """Read exact width, height, audio presence, and duration via PyAV (works without ffprobe)."""
    try:
        import av

        with av.open(str(src_video)) as container:
            vs = next((s for s in container.streams if s.type == "video"), None)
            has_audio = any(s.type == "audio" for s in container.streams)
            dur = float(container.duration / 1_000_000) if container.duration else 1.0
            if vs is not None and vs.codec_context.width and vs.codec_context.height:
                return int(vs.codec_context.width), int(vs.codec_context.height), has_audio, max(0.1, dur)
    except Exception:
        pass
    info = probe_media(src_video)
    return int(info.get("width") or 1920), int(info.get("height") or 1080), bool(info.get("has_audio", True)), float(info.get("duration") or 1.0)


def smart_reframe_video(
    src_video: Path,
    out_video: Path,
    target_aspect: str = "9:16",
    *,
    smart_track: bool = True,
) -> dict[str, Any]:
    """Reframe a source video to 9:16, 1:1, 4:3, or 16:9 with optional face-centered smart framing."""
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg 未就绪，无法执行智能画幅重构")
    src_w, src_h, has_audio, _ = _probe_stream_meta(src_video)

    aspect_dims = {
        "9:16": (1080, 1920),
        "1:1": (1080, 1080),
        "4:3": (1440, 1080),
        "16:9": (1920, 1080),
    }
    out_w, out_h = aspect_dims.get(target_aspect, (1080, 1920))
    target_ratio = out_w / out_h
    src_ratio = src_w / max(1, src_h)

    center_x = 0.5
    method = "center_crop"
    if smart_track and src_ratio > target_ratio * 1.02:
        center_x, method = _detect_subject_center_x(src_video, src_w, src_h)

    if src_ratio > target_ratio:
        crop_h = src_h
        crop_w = min(src_w, max(16, int(round(src_h * target_ratio)) // 2 * 2))
        cx_px = int(round(center_x * src_w))
        crop_x = max(0, min(src_w - crop_w, cx_px - crop_w // 2))
        crop_y = 0
    else:
        crop_w = src_w
        crop_h = min(src_h, max(16, int(round(src_w / target_ratio)) // 2 * 2))
        crop_x = 0
        crop_y = max(0, (src_h - crop_h) // 2)

    vf = f"crop={crop_w}:{crop_h}:{crop_x}:{crop_y},scale={out_w}:{out_h}:flags=lanczos,format=yuv420p"
    out_video.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        ffmpeg, "-y", "-i", str(src_video),
        "-vf", vf,
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
        *(["-c:a", "aac", "-b:a", "192k"] if has_audio else ["-an"]),
        "-movflags", "+faststart",
        str(out_video),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_video.is_file():
        raise RuntimeError(f"FFmpeg 智能重构失败：{res.stderr[-300:]}")
    return {
        "status": "succeeded",
        "target_aspect": target_aspect,
        "output_dims": [out_w, out_h],
        "crop_window": {"x": crop_x, "y": crop_y, "w": crop_w, "h": crop_h},
        "framing_method": method,
        "subject_center_x": round(center_x, 3),
        "probe": probe_media(out_video),
    }


def extract_audio_only(src_media: Path, out_audio: Path, fmt: str = "wav", *, loudness_lufs: float | None = None) -> dict[str, Any]:
    """Export standalone audio master (.wav / .mp3) from video or timeline master (A16-12)."""
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg 未就绪，无法独立导出音频")
    _, _, has_audio, dur = _probe_stream_meta(src_media)
    out_audio.parent.mkdir(parents=True, exist_ok=True)
    codec = ["-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2"] if fmt == "wav" else ["-c:a", "libmp3lame", "-b:a", "320k", "-ar", "48000"]
    af_args = ["-af", f"loudnorm=I={max(-36.0, min(-5.0, float(loudness_lufs))):.1f}:TP=-1.5:LRA=11"] if (has_audio and loudness_lufs is not None) else []
    if has_audio:
        cmd = [ffmpeg, "-y", "-i", str(src_media), "-vn", *af_args, *codec, str(out_audio)]
    else:
        cmd = [ffmpeg, "-y", "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo", "-t", f"{dur:.2f}", *codec, str(out_audio)]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_audio.is_file():
        raise RuntimeError(f"独立音频导出失败：{res.stderr[-300:]}")
    return {"status": "succeeded", "format": fmt, "bytes": out_audio.stat().st_size, "synthesized_silence": not has_audio, **({"loudness_lufs": float(loudness_lufs)} if loudness_lufs is not None else {})}
