"""Professional multi-track deterministic timeline compositor (V1/V2 PiP, xfade, keyframes, speed/reverse, pro audio & NVENC)."""
from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

from adapters.timeline_audio import build_pro_audio_filtergraph, container_codec_args
from adapters.timeline_filters import (
    apply_overlay_tracks_ffmpeg,
    build_color_filter,
    export_mlt_xml,
    normalize_v1_segment,
    stitch_v1_with_transitions,
)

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

IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def _is_img(path: Path) -> bool:
    if path.suffix.lower() in IMAGE_EXTS:
        return True
    try:
        head = path.read_bytes()[:12]
        return head.startswith(b"\x89PNG\r\n\x1a\n") or head.startswith(b"\xff\xd8\xff") or head.startswith(b"RIFF")
    except Exception:
        return False


def resolve_preset_geometry(preset: str, timeline: dict[str, Any] | None = None) -> tuple[int, int]:
    low = (preset or "").lower()
    for key, dims in PRESET_GEOMETRY.items():
        if key in low:
            return dims
    return (1280, 720)


def frames_to_timestamp(frames: int, fps: float = 24.0, vtt: bool = False) -> str:
    ms_total = max(0, int(round((frames / max(1.0, fps)) * 1000)))
    hrs = ms_total // 3600000
    mins = (ms_total % 3600000) // 60000
    secs = (ms_total % 60000) // 1000
    ms = ms_total % 1000
    sep = "." if vtt else ","
    return f"{hrs:02d}:{mins:02d}:{secs:02d}{sep}{ms:03d}"


def _frames_to_ass_ts(frames: int, fps: float = 24.0) -> str:
    cs_total = max(0, int(round((frames / max(1.0, fps)) * 100)))
    hrs = cs_total // 360000
    mins = (cs_total % 360000) // 6000
    secs = (cs_total % 6000) // 100
    cs = cs_total % 100
    return f"{hrs}:{mins:02d}:{secs:02d}.{cs:02d}"


def build_subtitle_text(timeline: dict[str, Any], fallback_title: str = "NARRALUME", fmt: str = "srt") -> tuple[str, int]:
    fps_obj = timeline.get("fps") or {"num": 24, "den": 1}
    fps = float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1))) if isinstance(fps_obj, dict) else 24.0
    sub_tracks = [t for t in timeline.get("tracks", []) if t.get("kind") == "subtitle" and not t.get("muted")]
    clips = sub_tracks[0].get("clips", []) if sub_tracks else []
    fmt_l = fmt.lower()
    items = clips or [{"timeline_start_frame": 0, "timeline_duration_frames": int(round(fps * 4)), "text": fallback_title}]
    if fmt_l == "ass":
        lines = [
            "[Script Info]",
            f"Title: {fallback_title}",
            "ScriptType: v4.00+",
            "PlayResX: 1920",
            "PlayResY: 1080",
            "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
            "Style: Default,Microsoft YaHei,54,&H00FFFFFF,&H000000FF,&H0017181B,&H64000000,0,0,0,0,100,100,0,0,1,2,1,2,40,40,48,1",
            "",
            "[Events]",
            "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
        for clip in items:
            sf = int(clip.get("timeline_start_frame", 0))
            df = max(1, int(clip.get("timeline_duration_frames", int(round(fps * 3)))))
            txt = str(clip.get("text") or clip.get("label") or fallback_title).replace("\n", "\\N")
            lines.append(f"Dialogue: 0,{_frames_to_ass_ts(sf, fps)},{_frames_to_ass_ts(sf + df, fps)},Default,,0,0,0,,{txt}")
        return "\n".join(lines) + "\n", len(items)
    use_vtt = fmt_l == "vtt"
    lines = ["WEBVTT\n"] if use_vtt else []
    for idx, clip in enumerate(items, start=1):
        sf = int(clip.get("timeline_start_frame", 0))
        df = max(1, int(clip.get("timeline_duration_frames", int(round(fps * 3)))))
        txt = str(clip.get("text") or clip.get("label") or fallback_title)
        t0 = frames_to_timestamp(sf, fps, vtt=use_vtt)
        t1 = frames_to_timestamp(sf + df, fps, vtt=use_vtt)
        lines.append(f"{t0} --> {t1}\n{txt}\n" if use_vtt else f"{idx}\n{t0} --> {t1}\n{txt}\n")
    return "\n".join(lines), len(items)


def _extract_visual_layers(
    render_plan: dict[str, Any],
    asset_resolver: dict[str, Path],
    fps: float,
) -> tuple[list[tuple[dict[str, Any], Path, bool]], list[dict[str, Any]]]:
    """Split visual tracks into bottom V1 primary track + stacked V2+/graphic/PiP overlay clips."""
    vis_tracks = [t for t in render_plan.get("tracks", []) if t.get("kind") in {"video", "graphic"} and not t.get("muted")]
    # Highest order number or id=='V1' is bottom primary track; lower order (V2, V3...) overlays on top
    v1_track = next((t for t in vis_tracks if str(t.get("id", "")).upper() == "V1"), None)
    if v1_track is None:
        v1_track = next((t for t in sorted(vis_tracks, key=lambda x: x.get("order", 99), reverse=True) if t.get("kind") == "video"), None)
    v1_entries: list[tuple[dict[str, Any], Path, bool]] = []
    if v1_track:
        from adapters.timeline_filters import flatten_compound_clips

        flat_v1 = flatten_compound_clips(render_plan, list(v1_track.get("clips", [])))
        for clip in sorted(flat_v1, key=lambda c: int(c.get("timeline_start_frame", 0))):
            p = asset_resolver.get(str(clip.get("asset_id", "")))
            if p and p.is_file():
                v1_entries.append((clip, p, _is_img(p)))

    overlays: list[dict[str, Any]] = []
    overlay_tracks = [t for t in sorted(vis_tracks, key=lambda x: x.get("order", 0), reverse=True) if t is not v1_track]
    for trk in overlay_tracks:
        for clip in sorted(trk.get("clips", []), key=lambda c: int(c.get("timeline_start_frame", 0))):
            p = asset_resolver.get(str(clip.get("asset_id", "")))
            if not p or not p.is_file():
                continue
            overlays.append({
                "clip": clip,
                "path": p,
                "is_image": _is_img(p),
                "start_s": max(0.0, float(clip.get("timeline_start_frame", 0)) / max(1.0, fps)),
                "duration_s": max(0.1, float(clip.get("timeline_duration_frames", 72)) / max(1.0, fps)),
                "src_in_s": max(0.0, float(clip.get("source_pts", 0)) / max(1.0, fps)),
                "transform": clip.get("transform") or {},
                "pip": clip.get("pip"),
                "keyframes": clip.get("keyframes") or [],
            })
    return v1_entries, overlays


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
    prefer_nvenc: bool = True,
) -> dict[str, Any]:
    """Render full commercial multi-track master: V1+xfade+V2 PiP+keyframes+speed/reverse+pro audio+NVENC."""
    width, height = resolve_preset_geometry(preset, render_plan)
    fps_obj = render_plan.get("fps") or {"num": 24, "den": 1}
    fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
    color_f = build_color_filter(render_plan.get("color_config"))
    v1_entries, overlays = _extract_visual_layers(render_plan, asset_resolver, fps)

    # Support callers that pass direct clip_entries without track metadata
    if not v1_entries and clip_entries:
        v1_entries = [({"timeline_duration_frames": int(round(d * fps)), "source_pts": 0}, p, is_i) for p, d, is_i in clip_entries]

    seg_meta: list[dict[str, Any]] = []
    v1_cursor_f = 0
    v1_gaps_filled = 0
    for idx, (clip, cpath, is_i) in enumerate(v1_entries):
        clip_start_f = max(0, int(clip.get("timeline_start_frame", v1_cursor_f)))
        clip_dur_f = max(1, int(clip.get("timeline_duration_frames", 72)))
        # Preserve exact V1 track gaps (insert calibrated black segment so V1 never desyncs from V2/A1/A2/A3/T1!)
        if clip_start_f > v1_cursor_f:
            gap_frames = clip_start_f - v1_cursor_f
            gap_s = max(1.0 / max(1.0, fps), float(gap_frames) / max(1.0, fps))
            gap_out = output_path.parent / f"{output_path.stem}_gap_{v1_gaps_filled:03d}.mp4"
            gap_res = subprocess.run(
                [
                    ffmpeg, "-y",
                    "-f", "lavfi", "-i", f"color=c=black:s={width}x{height}:r={fps:.3f}:d={gap_s:.4f}",
                    "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-an",
                    str(gap_out),
                ],
                capture_output=True,
                text=True,
                check=False,
            )
            if gap_res.returncode == 0 and gap_out.is_file():
                seg_meta.append({
                    "path": gap_out,
                    "duration_s": gap_s,
                    "transition": None,
                    "speed": 1.0,
                    "reverse": False,
                    "has_keyframes": False,
                    "effects": [],
                    "is_gap": True,
                })
                v1_gaps_filled += 1
            v1_cursor_f = clip_start_f
        seg_out = output_path.parent / f"{output_path.stem}_seg_{idx:03d}.mp4"
        seg_meta.append(normalize_v1_segment(ffmpeg, clip, cpath, is_i, width, height, fps, color_f, seg_out))
        v1_cursor_f = max(v1_cursor_f + clip_dur_f, clip_start_f + clip_dur_f)

    merged_v1, xfade_count = stitch_v1_with_transitions(ffmpeg, seg_meta, output_path.parent / f"{output_path.stem}_v1.mp4", fps)
    comp_video, overlay_count = apply_overlay_tracks_ffmpeg(ffmpeg, merged_v1, overlays, width, height, fps, output_path.parent / f"{output_path.stem}_vcomp.mp4")

    total_dur_s = sum(float(s["duration_s"]) for s in seg_meta)
    try:
        import av

        with av.open(str(comp_video)) as _vc:
            if _vc.duration:
                total_dur_s = float(_vc.duration) / 1_000_000.0
    except Exception:
        pass
    audio_paths, audio_fg, audio_meta = build_pro_audio_filtergraph(render_plan, asset_resolver, fps, loudness_lufs, total_dur_s)

    sub_vf: list[str] = []
    if burn_subtitles:
        srt_text, _ = build_subtitle_text(render_plan, fmt="srt")
        srt_path = output_path.with_suffix(".burn.srt")
        srt_path.write_text(srt_text, encoding="utf-8")
        esc_srt = srt_path.as_posix().replace(":", "\\:")
        sub_vf = ["-vf", f"subtitles='{esc_srt}'"]

    codec_args, encoder_used = container_codec_args(ffmpeg, output_path, preset=preset, prefer_nvenc=prefer_nvenc)
    cmd = [ffmpeg, "-y", "-i", str(comp_video)]
    for ap in audio_paths:
        cmd.extend(["-i", str(ap)])

    if audio_fg:
        cmd.extend(["-filter_complex", audio_fg, "-map", "0:v:0", "-map", "[aout]"])
    else:
        cmd.extend(["-map", "0:v:0", "-map", "0:a?"])
    cmd.extend(sub_vf)
    cmd.extend(codec_args)
    cmd.extend(["-shortest", str(output_path)])

    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 and encoder_used.endswith("_nvenc"):
        # Clean fallback if NVENC fails mid-encode (e.g. session limit or driver quirk)
        fb_args, encoder_used = container_codec_args(ffmpeg, output_path, preset=preset, prefer_nvenc=False)
        cmd_fb = cmd[: -len(codec_args) - 2] + fb_args + ["-shortest", str(output_path)]
        res = subprocess.run(cmd_fb, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg final composite failed: {res.stderr[-400:]}")

    # Also write sidecar Shotcut MLT XML manifest for Shotcut/Resolve round-trip
    mlt_path = output_path.with_suffix(".mlt")
    try:
        export_mlt_xml(render_plan, asset_resolver, mlt_path, width, height, fps)
    except Exception:
        mlt_path = None

    return {
        "output_path": str(output_path),
        "mlt_path": str(mlt_path) if mlt_path else None,
        "encoder": encoder_used,
        "features_applied": {
            "v1_segments": len([s for s in seg_meta if not s.get("is_gap")]),
            "v1_gaps_filled": v1_gaps_filled,
            "v2_overlays": overlay_count,
            "xfade_transitions": xfade_count,
            "speed_or_reverse_clips": sum(1 for s in seg_meta if abs(s["speed"] - 1.0) > 0.005 or s["reverse"]),
            "keyframed_clips": sum(1 for s in seg_meta if s["has_keyframes"]) + sum(1 for o in overlays if o["keyframes"]),
            "burn_subtitles": burn_subtitles,
            **audio_meta,
        },
    }


def extract_frame_png(ffmpeg: str, video_path: Path, timestamp_s: float, out_png: Path) -> Path:
    """Extract an exact timestamped PNG frame from a video asset (A07-21)."""
    out_png.parent.mkdir(parents=True, exist_ok=True)
    cmd = [ffmpeg, "-y", "-ss", f"{max(0.0, timestamp_s):.3f}", "-i", str(video_path), "-frames:v", "1", "-q:v", "2", str(out_png)]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_png.is_file():
        raise RuntimeError(f"frame extract failed: {res.stderr[-300:]}")
    return out_png


__all__ = [
    "resolve_preset_geometry",
    "build_color_filter",
    "frames_to_timestamp",
    "build_subtitle_text",
    "composite_multitrack_ffmpeg",
    "extract_frame_png",
    "export_mlt_xml",
]
