"""Media probing, scene detection, audio feature extraction & Shotcut MLT/FFmpeg headless export bridge.

Strictly wraps locked high-star OSS engines: PyAV (`av`), PySceneDetect (`scenedetect`),
`librosa`, Shotcut `melt` (MLT CLI primary renderer), and `ffmpeg`/`ffprobe`.
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

import av
import librosa
import numpy as np
from scenedetect import ContentDetector, detect

from adapters.media_qc import technical_qc
from adapters.mlt_exporter import export_mlt_xml, find_missing_timeline_assets, flatten_compound_clips
from adapters.studio_config import load_studio_settings
from adapters.timeline_compositor import composite_multitrack_mlt, extract_frame_png, resolve_preset_geometry

IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def _is_real_mlt_melt(exe_path: str) -> bool:
    try:
        res = subprocess.run([exe_path, "-version"], capture_output=True, text=True, timeout=3, check=False)
        out = (res.stdout + "\n" + res.stderr).lower()
        return "mlt" in out and "wix" not in out
    except Exception:
        return False


def find_ffmpeg_binary(name: str = "ffmpeg") -> str | None:
    found = shutil.which(name) or shutil.which(f"{name}.exe")
    if found and (name != "melt" or _is_real_mlt_melt(found)):
        return found
    local_app = os.getenv("LOCALAPPDATA", "")
    candidates = [
        Path(local_app) / "Narralume" / "engines" / "ffmpeg" / f"{name}.exe" if local_app else None,
        Path(local_app) / "Programs" / "Shotcut" / f"{name}.exe" if local_app else None,
        Path(r"C:\Program Files\Shotcut") / f"{name}.exe",
    ]
    for cand in candidates:
        if cand and cand.is_file() and (name != "melt" or _is_real_mlt_melt(str(cand))):
            return str(cand)
    if name == "ffmpeg":
        try:
            import imageio_ffmpeg

            exe = imageio_ffmpeg.get_ffmpeg_exe()
            if exe and Path(exe).is_file():
                return exe
        except Exception:
            pass
    return None


def probe_media(path: Path) -> dict[str, Any]:
    info: dict[str, Any] = {"engine": f"pyav-{av.__version__}", "bytes": path.stat().st_size if path.is_file() else 0, "streams": [], "duration_s": None, "video": None, "audio": None}
    try:
        with av.open(str(path)) as container:
            info["format"] = container.format.name
            if container.duration is not None:
                info["duration_s"] = round(float(container.duration) / 1_000_000.0, 4)
            for stream in container.streams:
                entry: dict[str, Any] = {"index": stream.index, "type": stream.type, "codec": stream.codec_context.name, "time_base": f"{stream.time_base.numerator}/{stream.time_base.denominator}" if stream.time_base else None}
                if stream.type == "video":
                    fps = stream.average_rate
                    entry.update({"width": stream.codec_context.width, "height": stream.codec_context.height, "fps": f"{fps.numerator}/{fps.denominator}" if fps else "24/1", "frames": stream.frames})
                    info["video"] = entry
                elif stream.type == "audio":
                    entry.update({"sample_rate": stream.codec_context.sample_rate, "channels": stream.codec_context.channels})
                    info["audio"] = entry
                info["streams"].append(entry)
    except Exception as exc:
        info["probe_error"] = str(exc)
    return info


def detect_shot_boundaries(path: Path, threshold: float = 27.0) -> list[dict[str, Any]]:
    return [
        {"shot_id": f"shot_{idx:03d}", "start_tick": int(s.get_frames()), "end_tick": int(e.get_frames()), "start_s": round(s.get_seconds(), 4), "end_s": round(e.get_seconds(), 4), "keyframe_asset_ids": []}
        for idx, (s, e) in enumerate(detect(str(path), ContentDetector(threshold=threshold)), start=1)
    ]


def analyze_audio_features(path: Path) -> dict[str, Any]:
    y, sr = librosa.load(str(path), sr=48000, mono=True)
    duration_s = float(len(y)) / float(sr) if sr else 0.0
    rms = float(np.sqrt(np.mean(y**2))) if len(y) else 0.0
    tempo_val = float(np.atleast_1d(librosa.beat.beat_track(y=y, sr=sr)[0])[0]) if duration_s >= 1.0 else 0.0
    return {"engine": f"librosa-{librosa.__version__}", "sample_rate": int(sr), "duration_s": round(duration_s, 4), "rms_level": round(rms, 6), "estimated_bpm": round(tempo_val, 2)}


def transcode_proxy(src: Path, dst: Path, preset: str = "720p_h264") -> dict[str, Any]:
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg binary not installed on host")
    dst.parent.mkdir(parents=True, exist_ok=True)
    scale = "scale=-2:720" if "720" in preset else "scale=-2:540"
    res = subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", scale, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-ar", "48000", str(dst)], capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg proxy failed: {res.stderr[-400:]}")
    return {"engine": "ffmpeg", "output": str(dst), "probe": probe_media(dst)}


def _is_image_file(path: Path) -> bool:
    if path.suffix.lower() in IMAGE_EXTENSIONS:
        return True
    try:
        head = path.read_bytes()[:12]
        return head.startswith(b"\x89PNG\r\n\x1a\n") or head.startswith(b"\xff\xd8\xff") or head.startswith(b"RIFF")
    except Exception:
        return False


def render_with_mlt_melt(
    render_plan: dict[str, Any],
    output_path: Path,
    asset_resolver: dict[str, Path],
    *,
    preset: str = "1080p_rec709",
    melt_bin: str | None = None,
) -> dict[str, Any]:
    """Execute native Shotcut MLT `melt` against full exported `.mlt` XML (primary headless compositor)."""
    melt = melt_bin or find_ffmpeg_binary("melt")
    if not melt:
        raise RuntimeError("Shotcut MLT `melt` binary not installed on host")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fps_obj = render_plan.get("fps") or {"num": 24, "den": 1}
    fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
    w, h = resolve_preset_geometry(preset, render_plan)
    mlt_file = output_path.with_suffix(".mlt")
    export_mlt_xml(render_plan, asset_resolver, mlt_file, w, h, fps)
    cmd = [melt, str(mlt_file), "-consumer", f"avformat:{output_path}", "vcodec=libx264", "pix_fmt=yuv420p", "acodec=aac", "ar=48000", "channels=2"]
    melt_env = dict(os.environ)
    if os.name != "nt" and not melt_env.get("DISPLAY"):
        melt_env.setdefault("QT_QPA_PLATFORM", "offscreen")
    res = subprocess.run(cmd, capture_output=True, text=True, env=melt_env, timeout=180, check=False)
    if res.returncode != 0 or not output_path.is_file() or output_path.stat().st_size <= 100:
        raise RuntimeError(f"MLT melt render failed (exit={res.returncode}): {(res.stderr or res.stdout)[-350:]}")
    return {"status": "SUCCEEDED", "engine": "mlt-melt", "mlt_path": str(mlt_file), "output_path": str(output_path), "probe": probe_media(output_path)}


def render_timeline_headless(
    render_plan: dict[str, Any],
    output_path: Path,
    asset_resolver: dict[str, Path],
    preset: str = "1080p_rec709",
    loudness_lufs: float | None = None,
    burn_subtitles: bool = False,
    prefer_engine: str = "auto",
    allow_missing_assets: bool = False,
) -> dict[str, Any]:
    """Render multi-track timeline prioritizing locked Shotcut MLT `melt.exe` when installed, else FFmpeg/PyAV."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    melt, ffmpeg = find_ffmpeg_binary("melt"), find_ffmpeg_binary("ffmpeg")
    nle_cfg = load_studio_settings().get("nle_presets") or {}
    prefer_mlt = bool(nle_cfg.get("prefer_mlt_melt", True))
    td = load_studio_settings().get("timeline_defaults") or {}
    lufs = float(loudness_lufs if loudness_lufs is not None else td.get("default_loudness_lufs", -14.0))

    fps_obj = render_plan.get("fps") or {"num": 24, "den": 1}
    fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
    clip_entries = [
        (p, min(max(1.0, float(clip.get("timeline_duration_frames", 72)) / fps), 15.0), _is_image_file(p))
        for track in render_plan.get("tracks", [])
        if track.get("kind") == "video" and not track.get("muted")
        for clip in flatten_compound_clips(render_plan, list(track.get("clips", [])))
        if (p := asset_resolver.get(clip.get("asset_id", ""))) and p.is_file()
    ]
    if not clip_entries:
        return {"status": "WAITING_MEDIA", "engine": "melt" if melt else ("ffmpeg" if ffmpeg else "unavailable"), "detail": "时间线尚无真实视频或关键帧媒体文件可供无头渲染（绝不伪造视频产物）", "output_path": None}
    missing_assets = find_missing_timeline_assets(render_plan, asset_resolver)
    if missing_assets and not allow_missing_assets:
        return {
            "status": "FAILED",
            "deliverable": False,
            "error_code": "MISSING_SOURCE_ASSETS",
            "missing_assets": missing_assets,
            "engine": "melt" if melt else ("ffmpeg" if ffmpeg else "unavailable"),
            "detail": f"时间线包含 {len(missing_assets)} 个缺失源文件的片段，已阻断母版导出以防止静默缩短成片",
            "output_path": None,
        }

    if melt or ffmpeg:
        comp_meta = composite_multitrack_mlt(
            ffmpeg or "ffmpeg",
            render_plan,
            clip_entries,
            asset_resolver,
            output_path,
            preset=preset,
            loudness_lufs=lufs,
            burn_subtitles=burn_subtitles,
            melt_bin=melt if (prefer_engine == "melt" or prefer_mlt) else None,
            allow_missing_assets=allow_missing_assets,
        )
        eng = comp_meta["encoder"]
        is_degraded = bool(comp_meta.get("degraded") or (comp_meta.get("features_applied") or {}).get("degraded_mode"))
        return {
            "status": "DEGRADED_PREVIEW" if is_degraded else "SUCCEEDED",
            "deliverable": not is_degraded,
            "degraded": is_degraded,
            "degraded_reason": comp_meta.get("degraded_reason") if is_degraded else None,
            "engine": "mlt-melt" if eng.startswith("mlt:") else eng,
            "encoder": eng,
            "features_applied": comp_meta["features_applied"],
            "mlt_path": comp_meta.get("mlt_path"),
            "output_path": str(output_path),
            "probe": probe_media(output_path),
        }

    with av.open(str(output_path), mode="w") as out_c:
        stream = out_c.add_stream("libx264", rate=int(round(fps)))
        stream.width, stream.height, stream.pix_fmt = 1280, 720, "yuv420p"
        written = 0
        for clip_path, dur_s, is_img in clip_entries:
            with av.open(str(clip_path)) as inp:
                frames_iter = [next(inp.decode(video=0))] * max(1, int(round(dur_s * fps))) if is_img else inp.decode(video=0)
                for frame in frames_iter:
                    for pkt in stream.encode(frame.reformat(width=1280, height=720, format="yuv420p")):
                        out_c.mux(pkt)
                    written += 1
        for pkt in stream.encode():
            out_c.mux(pkt)
    if written > 0 and output_path.is_file():
        return {
            "status": "DEGRADED_PREVIEW",
            "deliverable": False,
            "degraded": True,
            "degraded_reason": "pyav_single_video_stream_only",
            "engine": f"pyav-{av.__version__}",
            "features_applied": {"degraded_mode": True, "degraded_reason": "pyav_single_video_stream_only"},
            "output_path": str(output_path),
            "probe": probe_media(output_path),
        }
    raise RuntimeError("No frames written during headless render")


__all__ = ["find_ffmpeg_binary", "probe_media", "detect_shot_boundaries", "analyze_audio_features", "transcode_proxy", "render_with_mlt_melt", "render_timeline_headless", "technical_qc"]
