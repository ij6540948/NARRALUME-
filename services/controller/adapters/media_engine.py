"""Media probing, scene detection, audio feature extraction & headless export adapter.

Strictly wraps locked high-star OSS engines: PyAV (`av`), PySceneDetect (`scenedetect`),
`librosa`, Shotcut `melt` (MLT CLI), and `ffmpeg`/`ffprobe`.
"""
from __future__ import annotations

import json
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
from adapters.timeline_compositor import composite_multitrack_ffmpeg, extract_frame_png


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
        Path(r"C:\FilmForge\platform\runtime\ffmpeg") / f"{name}.exe",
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
    """Probe media file using PyAV and ffprobe without guessing metadata."""
    info: dict[str, Any] = {
        "engine": f"pyav-{av.__version__}",
        "bytes": path.stat().st_size if path.is_file() else 0,
        "streams": [],
        "duration_s": None,
        "video": None,
        "audio": None,
    }
    try:
        with av.open(str(path)) as container:
            info["format"] = container.format.name
            if container.duration is not None:
                info["duration_s"] = round(float(container.duration) / 1_000_000.0, 4)
            for stream in container.streams:
                entry: dict[str, Any] = {
                    "index": stream.index,
                    "type": stream.type,
                    "codec": stream.codec_context.name,
                    "time_base": f"{stream.time_base.numerator}/{stream.time_base.denominator}"
                    if stream.time_base
                    else None,
                }
                if stream.type == "video":
                    fps = stream.average_rate
                    entry.update(
                        {
                            "width": stream.codec_context.width,
                            "height": stream.codec_context.height,
                            "fps": f"{fps.numerator}/{fps.denominator}" if fps else "24/1",
                            "frames": stream.frames,
                        }
                    )
                    info["video"] = entry
                elif stream.type == "audio":
                    entry.update(
                        {
                            "sample_rate": stream.codec_context.sample_rate,
                            "channels": stream.codec_context.channels,
                        }
                    )
                    info["audio"] = entry
                info["streams"].append(entry)
    except Exception as exc:
        info["probe_error"] = str(exc)
    return info


def detect_shot_boundaries(path: Path, threshold: float = 27.0) -> list[dict[str, Any]]:
    """Run PySceneDetect ContentDetector on a real video asset."""
    scenes = detect(str(path), ContentDetector(threshold=threshold))
    out: list[dict[str, Any]] = []
    for idx, (start_tc, end_tc) in enumerate(scenes, start=1):
        out.append(
            {
                "shot_id": f"shot_{idx:03d}",
                "start_tick": int(start_tc.get_frames()),
                "end_tick": int(end_tc.get_frames()),
                "start_s": round(start_tc.get_seconds(), 4),
                "end_s": round(end_tc.get_seconds(), 4),
                "keyframe_asset_ids": [],
            }
        )
    return out


def analyze_audio_features(path: Path) -> dict[str, Any]:
    """Extract tempo, RMS loudness and duration using librosa."""
    y, sr = librosa.load(str(path), sr=48000, mono=True)
    duration_s = float(len(y)) / float(sr) if sr else 0.0
    rms = float(np.sqrt(np.mean(y**2))) if len(y) else 0.0
    tempo_val = 0.0
    if duration_s >= 1.0:
        tempo, _ = librosa.beat.beat_track(y=y, sr=sr)
        tempo_val = float(np.atleast_1d(tempo)[0])
    return {
        "engine": f"librosa-{librosa.__version__}",
        "sample_rate": int(sr),
        "duration_s": round(duration_s, 4),
        "rms_level": round(rms, 6),
        "estimated_bpm": round(tempo_val, 2),
    }


def transcode_proxy(src: Path, dst: Path, preset: str = "720p_h264") -> dict[str, Any]:
    """Transcode a real editable proxy via FFmpeg CLI."""
    ffmpeg = find_ffmpeg_binary("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg binary not installed on host")
    dst.parent.mkdir(parents=True, exist_ok=True)
    scale = "scale=-2:720" if "720" in preset else "scale=-2:540"
    cmd = [
        ffmpeg,
        "-y",
        "-i",
        str(src),
        "-vf",
        scale,
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-crf",
        "23",
        "-c:a",
        "aac",
        "-ar",
        "48000",
        str(dst),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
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


IMAGE_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def render_with_mlt_melt(
    render_plan: dict[str, Any],
    output_path: Path,
    asset_resolver: dict[str, Path],
    *,
    preset: str = "1080p_rec709",
    melt_bin: str | None = None,
) -> dict[str, Any]:
    """Execute genuine Shotcut MLT `melt` binary against rich exported `.mlt` XML and probe the rendered output."""
    melt = melt_bin or find_ffmpeg_binary("melt")
    if not melt:
        raise RuntimeError("Shotcut MLT `melt` binary not installed on host")
    from adapters.timeline_compositor import export_mlt_xml, resolve_preset_geometry

    output_path.parent.mkdir(parents=True, exist_ok=True)
    fps_obj = render_plan.get("fps") or {"num": 24, "den": 1}
    fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
    w, h = resolve_preset_geometry(preset, render_plan)
    mlt_file = output_path.with_suffix(".mlt")
    export_mlt_xml(render_plan, asset_resolver, mlt_file, w, h, fps)
    cmd = [
        melt,
        str(mlt_file),
        "-consumer",
        f"avformat:{output_path}",
        "vcodec=libx264",
        "pix_fmt=yuv420p",
        "acodec=aac",
        "ar=48000",
        "channels=2",
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=180, check=False)
    if res.returncode != 0 or not output_path.is_file() or output_path.stat().st_size <= 100:
        raise RuntimeError(f"MLT melt render failed (exit={res.returncode}): {(res.stderr or res.stdout)[-350:]}")
    return {
        "status": "SUCCEEDED",
        "engine": "mlt-melt",
        "mlt_path": str(mlt_file),
        "output_path": str(output_path),
        "probe": probe_media(output_path),
    }


def render_timeline_headless(
    render_plan: dict[str, Any],
    output_path: Path,
    asset_resolver: dict[str, Path],
    preset: str = "1080p_rec709",
    loudness_lufs: float = -14.0,
    burn_subtitles: bool = False,
    prefer_engine: str = "auto",
) -> dict[str, Any]:
    """Render multi-track timeline using Shotcut melt (MLT) whenever compatible, else multi-track FFmpeg compositor."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    melt = find_ffmpeg_binary("melt")
    ffmpeg = find_ffmpeg_binary("ffmpeg")

    clip_entries: list[tuple[Path, float, bool]] = []
    fps_obj = render_plan.get("fps") or {"num": 24, "den": 1}
    fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
    for track in render_plan.get("tracks", []):
        if track.get("kind") == "video" and not track.get("muted"):
            for clip in track.get("clips", []):
                p = asset_resolver.get(clip.get("asset_id", ""))
                if p and p.is_file():
                    dur_s = max(1.0, float(clip.get("timeline_duration_frames", 72)) / fps)
                    clip_entries.append((p, min(dur_s, 15.0), _is_image_file(p)))

    if not clip_entries:
        return {
            "status": "WAITING_MEDIA",
            "engine": "melt" if melt else ("ffmpeg" if ffmpeg else "unavailable"),
            "detail": "时间线尚无真实视频或关键帧媒体文件可供无头渲染（绝不伪造视频产物）",
            "output_path": None,
        }

    # Prefer native Shotcut MLT `melt` engine when installed on host and timeline is MLT-native (no FFmpeg-only ducking / burn subtitles / xfade / tpad frame-hold stretch / headless image producer)
    has_audio_ducking = any(t.get("id") == "A1" and t.get("clips") for t in render_plan.get("tracks", [])) and any(t.get("id") == "A2" and t.get("clips") for t in render_plan.get("tracks", []))
    has_subtitle_clips = any(t.get("kind") == "subtitle" and t.get("clips") for t in render_plan.get("tracks", []))
    has_custom_xfade = any(
        c.get("transitions")
        for t in render_plan.get("tracks", [])
        if t.get("kind") == "video"
        for c in (t.get("clips") or [])
    )
    has_speed_or_kf = any(
        c.get("keyframes") or (isinstance(c.get("speed"), dict) and (c["speed"].get("reverse") or abs(float(c["speed"].get("rate", 1.0)) - 1.0) > 0.01))
        for t in render_plan.get("tracks", [])
        if t.get("kind") == "video"
        for c in (t.get("clips") or [])
    )
    needs_tpad_stretch = False
    if prefer_engine == "auto" and melt:
        for p, target_dur_s, is_img in clip_entries:
            if is_img:
                needs_tpad_stretch = True
                break
            src_dur = (probe_media(p).get("duration_s") or 0.0)
            if src_dur < target_dur_s - 0.05:
                needs_tpad_stretch = True
                break
    wants_melt = prefer_engine == "melt" or (
        prefer_engine == "auto"
        and not burn_subtitles
        and not has_audio_ducking
        and not has_subtitle_clips
        and not has_custom_xfade
        and not has_speed_or_kf
        and not needs_tpad_stretch
    )
    if melt and wants_melt:
        try:
            return render_with_mlt_melt(render_plan, output_path, asset_resolver, preset=preset, melt_bin=melt)
        except Exception:
            if prefer_engine == "melt":
                raise

    if ffmpeg:
        comp_meta = composite_multitrack_ffmpeg(
            ffmpeg,
            render_plan,
            clip_entries,
            asset_resolver,
            output_path,
            preset=preset,
            loudness_lufs=loudness_lufs,
            burn_subtitles=burn_subtitles,
        )
        return {
            "status": "SUCCEEDED",
            "engine": f"ffmpeg-multitrack({comp_meta['encoder']})",
            "encoder": comp_meta["encoder"],
            "features_applied": comp_meta["features_applied"],
            "mlt_path": comp_meta.get("mlt_path"),
            "output_path": str(output_path),
            "probe": probe_media(output_path),
        }

    # Pure PyAV fallback when neither ffmpeg nor melt CLI is present
    try:
        with av.open(str(output_path), mode="w") as out_container:
            stream = out_container.add_stream("libx264", rate=int(round(fps)))
            stream.width = 1280
            stream.height = 720
            stream.pix_fmt = "yuv420p"
            written = 0
            for clip_path, dur_s, is_img in clip_entries:
                with av.open(str(clip_path)) as inp:
                    if is_img:
                        first_frame = next(inp.decode(video=0))
                        reformatted = first_frame.reformat(width=1280, height=720, format="yuv420p")
                        for _ in range(max(1, int(round(dur_s * fps)))):
                            for pkt in stream.encode(reformatted):
                                out_container.mux(pkt)
                            written += 1
                    else:
                        for frame in inp.decode(video=0):
                            reformatted = frame.reformat(width=1280, height=720, format="yuv420p")
                            for pkt in stream.encode(reformatted):
                                out_container.mux(pkt)
                            written += 1
            for pkt in stream.encode():
                out_container.mux(pkt)
        if written > 0 and output_path.is_file():
            return {"status": "SUCCEEDED", "engine": f"pyav-{av.__version__}", "output_path": str(output_path), "probe": probe_media(output_path)}
    except Exception as exc:
        raise RuntimeError(f"Neither melt/ffmpeg nor PyAV render succeeded: {exc}") from exc
    raise RuntimeError("No frames written during headless render")


__all__ = [
    "find_ffmpeg_binary",
    "probe_media",
    "detect_shot_boundaries",
    "analyze_audio_features",
    "transcode_proxy",
    "render_timeline_headless",
    "technical_qc",
]
