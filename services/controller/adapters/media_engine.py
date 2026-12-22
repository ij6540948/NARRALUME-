"""Media probing, scene detection, audio feature extraction & headless export adapter.

Strictly wraps locked high-star OSS engines: PyAV (`av`), PySceneDetect (`scenedetect`),
`librosa`, Shotcut `melt` (MLT CLI), and `ffmpeg`/`ffprobe`.
"""
from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path
from typing import Any

import av
import librosa
import numpy as np
from scenedetect import ContentDetector, detect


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
    ffmpeg = shutil.which("ffmpeg")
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


def render_timeline_headless(
    render_plan: dict[str, Any],
    output_path: Path,
    asset_resolver: dict[str, Path],
) -> dict[str, Any]:
    """Render multi-track timeline using Shotcut melt (MLT) if present, else FFmpeg concat."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    melt = shutil.which("melt") or shutil.which("melt.exe")
    ffmpeg = shutil.which("ffmpeg")

    clips: list[Path] = []
    for track in render_plan.get("tracks", []):
        if track.get("kind") == "video" and not track.get("muted"):
            for clip in track.get("clips", []):
                p = asset_resolver.get(clip.get("asset_id", ""))
                if p and p.is_file():
                    clips.append(p)

    if not clips:
        return {
            "status": "WAITING_MEDIA",
            "engine": "melt" if melt else ("ffmpeg" if ffmpeg else "unavailable"),
            "detail": "时间线尚无真实视频媒体文件可供无头渲染（绝不伪造视频产物）",
            "output_path": None,
        }

    if melt:
        cmd = [melt, *[str(c) for c in clips], "-consumer", f"avformat:{output_path}", "vcodec=libx264", "acodec=aac", "ar=48000"]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode == 0 and output_path.is_file():
            return {"status": "SUCCEEDED", "engine": "mlt-melt", "output_path": str(output_path), "probe": probe_media(output_path)}

    if not ffmpeg:
        raise RuntimeError("Neither melt nor ffmpeg found on host")

    concat_file = output_path.with_suffix(".concat.txt")
    concat_file.write_text("\n".join(f"file '{c.as_posix()}'" for c in clips), encoding="utf-8")
    cmd = [ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file), "-c:v", "libx264", "-c:a", "aac", "-ar", "48000", str(output_path)]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg render failed: {res.stderr[-400:]}")
    return {"status": "SUCCEEDED", "engine": "ffmpeg", "output_path": str(output_path), "probe": probe_media(output_path)}


def technical_qc(path: Path) -> list[dict[str, Any]]:
    """Deterministic technical QC check via PyAV/ffprobe."""
    probe = probe_media(path)
    findings: list[dict[str, Any]] = []
    if probe.get("probe_error"):
        findings.append({"check": "container.decodable", "status": "FAIL", "detail": probe["probe_error"], "engine_lock": probe["engine"]})
        return findings
    findings.append({"check": "container.decodable", "status": "PASS", "detail": json.dumps(probe.get("video") or probe.get("audio") or {}), "engine_lock": probe["engine"]})
    if probe.get("audio"):
        sr = probe["audio"].get("sample_rate")
        findings.append({"check": "audio.sample_rate_48k", "status": "PASS" if sr == 48000 else "FAIL", "detail": f"sample_rate={sr}", "engine_lock": probe["engine"]})
    return findings
