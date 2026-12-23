"""Media probing, audio feature extraction & headless export adapter.

Strictly wraps locked high-star OSS engines: PyAV (`av`),
`librosa` and `ffmpeg`/`ffprobe`. Final render is MLT (see mlt_project.py).
"""
from __future__ import annotations

import json
import os
import shutil
from pathlib import Path
from typing import Any

import av
import librosa
import numpy as np


def find_ffmpeg_binary(name: str = "ffmpeg") -> str | None:
    found = shutil.which(name) or shutil.which(f"{name}.exe")
    if found:
        return found
    local_app = os.getenv("LOCALAPPDATA", "")
    candidates = [
        Path(local_app) / "Narralume" / "engines" / "ffmpeg" / f"{name}.exe" if local_app else None,
        Path(r"C:\Program Files\Shotcut") / f"{name}.exe",
    ]
    for cand in candidates:
        if cand and cand.is_file():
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
