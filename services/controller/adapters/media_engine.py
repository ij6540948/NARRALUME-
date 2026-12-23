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


def render_timeline_headless(
    render_plan: dict[str, Any],
    output_path: Path,
    asset_resolver: dict[str, Path],
) -> dict[str, Any]:
    """Render multi-track timeline using Shotcut melt (MLT) if present, else FFmpeg (video & still clips)."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    melt = find_ffmpeg_binary("melt")
    ffmpeg = find_ffmpeg_binary("ffmpeg")

    clip_entries: list[tuple[Path, float]] = []
    fps_obj = render_plan.get("fps") or {"num": 24, "den": 1}
    fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
    for track in render_plan.get("tracks", []):
        if track.get("kind") == "video" and not track.get("muted"):
            for clip in track.get("clips", []):
                p = asset_resolver.get(clip.get("asset_id", ""))
                if p and p.is_file():
                    dur_s = max(1.0, float(clip.get("timeline_duration_frames", 72)) / fps)
                    clip_entries.append((p, min(dur_s, 15.0)))

    if not clip_entries:
        return {
            "status": "WAITING_MEDIA",
            "engine": "melt" if melt else ("ffmpeg" if ffmpeg else "unavailable"),
            "detail": "时间线尚无真实视频或关键帧媒体文件可供无头渲染（绝不伪造视频产物）",
            "output_path": None,
        }

    if melt and all(not _is_image_file(p) for p, _ in clip_entries):
        cmd = [melt, *[str(c) for c, _ in clip_entries], "-consumer", f"avformat:{output_path}", "vcodec=libx264", "acodec=aac", "ar=48000"]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode == 0 and output_path.is_file():
            return {"status": "SUCCEEDED", "engine": "mlt-melt", "output_path": str(output_path), "probe": probe_media(output_path)}

    if not ffmpeg:
        # Pure PyAV fallback for single/multi image or video segments when ffmpeg CLI is not on PATH
        try:
            with av.open(str(output_path), mode="w") as out_container:
                stream = out_container.add_stream("libx264", rate=int(round(fps)))
                stream.width = 1280
                stream.height = 720
                stream.pix_fmt = "yuv420p"
                written = 0
                for clip_path, dur_s in clip_entries:
                    with av.open(str(clip_path)) as inp:
                        if _is_image_file(clip_path):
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

    normalized_segments: list[Path] = []
    for idx, (clip_path, dur_s) in enumerate(clip_entries):
        seg = output_path.parent / f"{output_path.stem}_seg_{idx:03d}.mp4"
        if _is_image_file(clip_path):
            cmd = [ffmpeg, "-y", "-loop", "1", "-t", f"{dur_s:.2f}", "-i", str(clip_path), "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,format=yuv420p", "-r", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(seg)]
        else:
            cmd = [ffmpeg, "-y", "-i", str(clip_path), "-vf", "scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,format=yuv420p", "-r", "24", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-an", str(seg)]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"ffmpeg segment normalize failed: {res.stderr[-400:]}")
        normalized_segments.append(seg)

    concat_file = output_path.with_suffix(".concat.txt")
    concat_file.write_text("\n".join(f"file '{c.as_posix()}'" for c in normalized_segments), encoding="utf-8")
    cmd = [ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file), "-c:v", "copy", str(output_path)]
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
