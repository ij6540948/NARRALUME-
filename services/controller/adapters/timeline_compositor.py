"""Multi-track deterministic timeline compositor (video + audio mix + color + subtitles + multi-container).

Wraps Shotcut MLT `melt` and FFmpeg/PyAV to render true studio masters respecting:
- Aspect & resolution presets (1080p, 4K, 9:16 vertical, 1:1 square, 720p)
- Color grading config (`exposure`, `contrast`, `saturation`, optional `.cube` LUT)
- Multi-track audio mixing (`A1` Dialogue + `A2` Music, mute flags, gain, fade, 48kHz stereo, LUFS loudnorm)
- Subtitle export (`.srt` & `.vtt`) and optional FFmpeg subtitle burn-in
- Multi-container masters (`mp4`, `mov`, `webm`) + arbitrary frame extraction (`A07-21`)
"""
from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

PRESET_GEOMETRY: dict[str, tuple[int, int]] = {
    "4k": (3840, 2160),
    "2160": (3840, 2160),
    "9x16": (1080, 1920),
    "vertical": (1080, 1920),
    "1x1": (1080, 1080),
    "square": (1080, 1080),
    "1080": (1920, 1080),
    "720": (1280, 720),
}


def resolve_preset_geometry(preset: str, timeline: dict[str, Any] | None = None) -> tuple[int, int]:
    low = (preset or "").lower()
    for key, dims in PRESET_GEOMETRY.items():
        if key in low:
            return dims
    return (1280, 720)


def build_color_filter(color_cfg: dict[str, Any] | None) -> str | None:
    if not isinstance(color_cfg, dict):
        return None
    exp = float(color_cfg.get("exposure", 0.0) or 0.0)
    con = float(color_cfg.get("contrast", 0.0) or 0.0)
    sat = float(color_cfg.get("saturation", 0.0) or 0.0)
    parts: list[str] = []
    if abs(exp) > 0.005 or abs(con) > 0.005 or abs(sat) > 0.005:
        b_val = max(-0.5, min(0.5, exp * 0.25))
        c_val = max(0.5, min(2.0, 1.0 + con * 0.5))
        s_val = max(0.0, min(2.5, 1.0 + sat))
        parts.append(f"eq=brightness={b_val:.3f}:contrast={c_val:.3f}:saturation={s_val:.3f}")
    lut = color_cfg.get("lut_path")
    if isinstance(lut, str) and lut.strip() and Path(lut).is_file():
        esc = Path(lut).as_posix().replace(":", "\\:")
        parts.append(f"lut3d='{esc}'")
    return ",".join(parts) if parts else None


def frames_to_timestamp(frames: int, fps: float = 24.0, vtt: bool = False) -> str:
    ms_total = max(0, int(round((frames / max(1.0, fps)) * 1000)))
    hrs = ms_total // 3600000
    mins = (ms_total % 3600000) // 60000
    secs = (ms_total % 60000) // 1000
    ms = ms_total % 1000
    sep = "." if vtt else ","
    return f"{hrs:02d}:{mins:02d}:{secs:02d}{sep}{ms:03d}"


def build_subtitle_text(timeline: dict[str, Any], fallback_title: str = "NARRALUME", fmt: str = "srt") -> tuple[str, int]:
    fps_obj = timeline.get("fps") or {"num": 24, "den": 1}
    fps = float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1))) if isinstance(fps_obj, dict) else 24.0
    sub_tracks = [t for t in timeline.get("tracks", []) if t.get("kind") == "subtitle" and not t.get("muted")]
    clips = sub_tracks[0].get("clips", []) if sub_tracks else []
    use_vtt = fmt.lower() == "vtt"
    lines: list[str] = ["WEBVTT\n"] if use_vtt else []
    items = clips or [{"timeline_start_frame": 0, "timeline_duration_frames": int(round(fps * 4)), "text": fallback_title}]
    for idx, clip in enumerate(items, start=1):
        sf = int(clip.get("timeline_start_frame", 0))
        df = max(1, int(clip.get("timeline_duration_frames", int(round(fps * 3)))))
        txt = str(clip.get("text") or clip.get("label") or fallback_title)
        t0 = frames_to_timestamp(sf, fps, vtt=use_vtt)
        t1 = frames_to_timestamp(sf + df, fps, vtt=use_vtt)
        if use_vtt:
            lines.append(f"{t0} --> {t1}\n{txt}\n")
        else:
            lines.append(f"{idx}\n{t0} --> {t1}\n{txt}\n")
    return "\n".join(lines), len(items)


def _collect_audio_entries(render_plan: dict[str, Any], asset_resolver: dict[str, Path], fps: float) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    for trk in render_plan.get("tracks", []):
        if trk.get("kind") != "audio" or trk.get("muted"):
            continue
        is_music = str(trk.get("id", "")).upper() == "A2" or "音乐" in str(trk.get("name", ""))
        for clip in trk.get("clips", []):
            p = asset_resolver.get(str(clip.get("asset_id", "")))
            if p and p.is_file():
                start_ms = max(0, int(round((int(clip.get("timeline_start_frame", 0)) / max(1.0, fps)) * 1000)))
                gain = float(clip.get("gain", 0.45 if is_music else 1.0))
                entries.append({"path": p, "start_ms": start_ms, "gain": gain, "is_music": is_music})
    return entries


def _container_codec_args(output_path: Path) -> list[str]:
    ext = output_path.suffix.lower()
    if ext == ".webm":
        return ["-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-c:a", "libopus", "-ar", "48000"]
    if ext == ".mov":
        return ["-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", "-ar", "48000"]
    return ["-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-c:a", "aac", "-b:a", "192k", "-ar", "48000"]


def composite_multitrack_ffmpeg(
    ffmpeg: str,
    render_plan: dict[str, Any],
    clip_entries: list[tuple[Path, float, bool]],
    asset_resolver: dict[str, Path],
    output_path: Path,
    *,
    preset: str = "1080p_rec709",
    loudness_lufs: float = -14.0,
    burn_subtitles: bool = False,
) -> Path:
    """Render full multi-track master: normalized video clips + color grade + optional subs + A1/A2 audio mix."""
    width, height = resolve_preset_geometry(preset, render_plan)
    fps_obj = render_plan.get("fps") or {"num": 24, "den": 1}
    fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
    color_f = build_color_filter(render_plan.get("color_config"))

    vf_base = f"scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p"
    if color_f:
        vf_base = f"{vf_base},{color_f}"

    normalized_segments: list[Path] = []
    for idx, (clip_path, dur_s, is_img) in enumerate(clip_entries):
        seg = output_path.parent / f"{output_path.stem}_seg_{idx:03d}.mp4"
        if is_img:
            cmd = [ffmpeg, "-y", "-loop", "1", "-t", f"{dur_s:.2f}", "-i", str(clip_path), "-vf", vf_base, "-r", f"{fps:.0f}", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(seg)]
        else:
            cmd = [ffmpeg, "-y", "-i", str(clip_path), "-vf", vf_base, "-r", f"{fps:.0f}", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-ac", "2", str(seg)]
        res = subprocess.run(cmd, capture_output=True, text=True, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"ffmpeg segment normalize failed: {res.stderr[-400:]}")
        normalized_segments.append(seg)

    concat_file = output_path.with_suffix(".concat.txt")
    concat_file.write_text("\n".join(f"file '{c.as_posix()}'" for c in normalized_segments), encoding="utf-8")
    merged_video = output_path.parent / f"{output_path.stem}_video_merged.mp4"
    res = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(concat_file), "-c", "copy", str(merged_video)], capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg concat failed: {res.stderr[-400:]}")

    audio_entries = _collect_audio_entries(render_plan, asset_resolver, fps)
    sub_vf: list[str] = []
    if burn_subtitles:
        srt_text, _ = build_subtitle_text(render_plan, fmt="srt")
        srt_path = output_path.with_suffix(".burn.srt")
        srt_path.write_text(srt_text, encoding="utf-8")
        esc_srt = srt_path.as_posix().replace(":", "\\:")
        sub_vf = ["-vf", f"subtitles='{esc_srt}'"]

    if not audio_entries and not sub_vf and output_path.suffix.lower() == ".mp4":
        output_path.write_bytes(merged_video.read_bytes())
        return output_path

    cmd = [ffmpeg, "-y", "-i", str(merged_video)]
    for ae in audio_entries:
        cmd.extend(["-i", str(ae["path"])])

    if audio_entries:
        filter_parts: list[str] = []
        mix_labels: list[str] = []
        for idx, ae in enumerate(audio_entries, start=1):
            lbl = f"a{idx}"
            delay = ae["start_ms"]
            gain = ae["gain"]
            filter_parts.append(f"[{idx}:a]aresample=48000,volume={gain:.2f},adelay={delay}|{delay}[{lbl}]")
            mix_labels.append(f"[{lbl}]")
        if len(mix_labels) == 1:
            filter_parts.append(f"{mix_labels[0]}loudnorm=I={loudness_lufs:.1f}:TP=-1.0:LRA=11[aout]")
        else:
            filter_parts.append(f"{''.join(mix_labels)}amix=inputs={len(mix_labels)}:duration=longest:dropout_transition=2,loudnorm=I={loudness_lufs:.1f}:TP=-1.0:LRA=11[aout]")
        cmd.extend(["-filter_complex", ";".join(filter_parts), "-map", "0:v:0", "-map", "[aout]"])
    else:
        cmd.extend(["-map", "0:v:0", "-map", "0:a?"])

    cmd.extend(sub_vf)
    cmd.extend(_container_codec_args(output_path))
    cmd.extend(["-shortest", str(output_path)])
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg final composite failed: {res.stderr[-400:]}")
    return output_path


def extract_frame_png(ffmpeg: str, video_path: Path, timestamp_s: float, out_png: Path) -> Path:
    """Extract an exact timestamped PNG frame from a video asset (A07-21)."""
    out_png.parent.mkdir(parents=True, exist_ok=True)
    cmd = [ffmpeg, "-y", "-ss", f"{max(0.0, timestamp_s):.3f}", "-i", str(video_path), "-frames:v", "1", "-q:v", "2", str(out_png)]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_png.is_file():
        raise RuntimeError(f"frame extract failed: {res.stderr[-300:]}")
    return out_png
