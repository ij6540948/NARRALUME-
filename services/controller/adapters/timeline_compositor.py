"""Thin Shotcut MLT `melt.exe` multi-track render bridge, SRT/VTT/ASS subtitle exporter & frame extractor.

Strictly delegates all multi-track video/audio compositing (V1 gaps, V2 PiP/affine keyframes,
effects, color grading/LUT3D, timewarp speed/reverse, audio mix/loudnorm & NVENC encoding)
to locked upstream Shotcut MLT `melt.exe` (`spec/施工总则.md` R06 & §7.3).
"""
from __future__ import annotations

import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

from adapters.mlt_exporter import export_mlt_xml, flatten_compound_clips, mlt_consumer_codec_args, parse_clip_speed
try:
    from adapters.studio_config import load_studio_settings
except ImportError:
    try:
        from adapters.workflow_loader import load_worker_studio_settings as load_studio_settings
    except ImportError:
        def load_studio_settings() -> dict[str, Any]:
            return {}

PRESET_GEOMETRY: dict[str, tuple[int, int]] = {
    "4k": (3840, 2160), "2160": (3840, 2160), "9x16": (1080, 1920), "vertical": (1080, 1920),
    "1x1": (1080, 1080), "square": (1080, 1080), "1080": (1920, 1080), "720": (1280, 720),
}


def resolve_preset_geometry(preset: str, timeline: dict[str, Any] | None = None) -> tuple[int, int]:
    low = (preset or "").lower()
    for key, dims in PRESET_GEOMETRY.items():
        if key in low:
            return dims
    return (1280, 720)


def frames_to_timestamp(frames: int, fps: float = 24.0, vtt: bool = False) -> str:
    ms_total = max(0, int(round((frames / max(1.0, fps)) * 1000)))
    hrs, rem = divmod(ms_total, 3600000)
    mins, rem = divmod(rem, 60000)
    secs, ms = divmod(rem, 1000)
    return f"{hrs:02d}:{mins:02d}:{secs:02d}{'.' if vtt else ','}{ms:03d}"


def _frames_to_ass_ts(frames: int, fps: float = 24.0) -> str:
    cs_total = max(0, int(round((frames / max(1.0, fps)) * 100)))
    hrs, rem = divmod(cs_total, 360000)
    mins, rem = divmod(rem, 6000)
    secs, cs = divmod(rem, 100)
    return f"{hrs}:{mins:02d}:{secs:02d}.{cs:02d}"


def build_subtitle_text(
    timeline: dict[str, Any],
    fallback_title: str = "NARRALUME",
    fmt: str = "srt",
    *,
    allow_fallback: bool = True,
) -> tuple[str, int]:
    fps_obj = timeline.get("fps") or {"num": 24, "den": 1}
    fps = float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1))) if isinstance(fps_obj, dict) else 24.0
    sub_tracks = [t for t in timeline.get("tracks", []) if t.get("kind") == "subtitle" and not t.get("muted")]
    tagged_clips: list[tuple[int, dict[str, Any]]] = [
        (t_idx, c)
        for t_idx, trk in enumerate(sub_tracks)
        for c in (trk.get("clips") or [])
        if str(c.get("text") or c.get("label") or "").strip()
    ]
    tagged_clips.sort(key=lambda pair: (int(pair[1].get("timeline_start_frame", 0)), pair[0]))
    fmt_l = fmt.lower()
    if not tagged_clips and not allow_fallback:
        return ("WEBVTT\n" if fmt_l == "vtt" else ""), 0
    items = tagged_clips or [(0, {"timeline_start_frame": 0, "timeline_duration_frames": int(round(fps * 4)), "text": fallback_title})]
    if fmt_l == "ass":
        cfg = load_studio_settings()
        tl_cfg, as_cfg = cfg.get("timeline_defaults") or {}, cfg.get("audio_and_subtitles") or {}
        sub_font = str(timeline.get("subtitle_font_name") or tl_cfg.get("subtitle_font_name") or as_cfg.get("subtitle_font") or "Microsoft YaHei")
        raw_tl_size = timeline.get("subtitle_font_size")
        sub_size = int(raw_tl_size if raw_tl_size is not None else (tl_cfg.get("subtitle_font_size") or as_cfg.get("subtitle_font_size") or 54))
        max_trk_idx = max(t_idx for t_idx, _ in items)
        margin_step = max(56, int(round(sub_size * 1.5)))
        style_lines = [
            f"Style: {'Default' if i == 0 else f'SubTrack{i + 1}'},{sub_font},{sub_size},&H00FFFFFF,&H000000FF,&H0017181B,&H64000000,0,0,0,0,100,100,0,0,1,2,1,2,40,40,{48 + i * margin_step},1"
            for i in range(max_trk_idx + 1)
        ]
        lines = [
            "[Script Info]", f"Title: {fallback_title}", "ScriptType: v4.00+", "PlayResX: 1920", "PlayResY: 1080", "",
            "[V4+ Styles]",
            "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
            *style_lines, "",
            "[Events]", "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
        ]
        for t_idx, clip in items:
            sf, df = int(clip.get("timeline_start_frame", 0)), max(1, int(clip.get("timeline_duration_frames", int(round(fps * 3)))))
            txt = str(clip.get("text") or clip.get("label") or fallback_title).replace("\n", "\\N")
            style_name = "Default" if t_idx == 0 else f"SubTrack{t_idx + 1}"
            lines.append(f"Dialogue: {t_idx},{_frames_to_ass_ts(sf, fps)},{_frames_to_ass_ts(sf + df, fps)},{style_name},,0,0,0,,{txt}")
        return "\n".join(lines) + "\n", len(items)
    use_vtt = fmt_l == "vtt"
    lines = ["WEBVTT\n"] if use_vtt else []
    for idx, (_t_idx, clip) in enumerate(items, start=1):
        sf, df = int(clip.get("timeline_start_frame", 0)), max(1, int(clip.get("timeline_duration_frames", int(round(fps * 3)))))
        txt = str(clip.get("text") or clip.get("label") or fallback_title)
        t0, t1 = frames_to_timestamp(sf, fps, vtt=use_vtt), frames_to_timestamp(sf + df, fps, vtt=use_vtt)
        lines.append(f"{t0} --> {t1}\n{txt}\n" if use_vtt else f"{idx}\n{t0} --> {t1}\n{txt}\n")
    return "\n".join(lines), len(items)


def _find_melt_exe() -> str | None:
    local_app = os.getenv("LOCALAPPDATA", "")
    candidates = [
        shutil.which("melt"), shutil.which("melt.exe"),
        str(Path(local_app) / "Programs" / "Shotcut" / "melt.exe") if local_app else None,
        r"C:\Program Files\Shotcut\melt.exe", r"C:\Program Files (x86)\Shotcut\melt.exe",
    ]
    for cand in candidates:
        if cand and Path(cand).is_file():
            try:
                r = subprocess.run([cand, "-version"], capture_output=True, text=True, timeout=3, check=False)
                if "mlt" in (r.stdout + r.stderr).lower() and "wix" not in (r.stdout + r.stderr).lower():
                    return cand
            except Exception:
                pass
    return None


def _summarize_timeline_features(render_plan: dict[str, Any], asset_resolver: dict[str, Path], burn_subtitles: bool, lufs: float) -> dict[str, Any]:
    v1_segs, v1_gaps, v2_ov, xfades, spd_rev, kfs, dlg, mus, sfx = 0, 0, 0, 0, 0, 0, 0, 0, 0
    for trk in render_plan.get("tracks", []):
        if trk.get("muted"):
            continue
        tkind, tid = str(trk.get("kind") or ""), str(trk.get("id") or "").upper()
        clips = sorted(flatten_compound_clips(render_plan, list(trk.get("clips", []))), key=lambda c: int(c.get("timeline_start_frame", 0)))
        cursor = 0
        for idx, c in enumerate(clips):
            if tkind in {"video", "graphic", "audio"} and not (asset_resolver.get(str(c.get("asset_id", ""))) and asset_resolver[str(c.get("asset_id", ""))].is_file()):
                continue
            sf, df = max(0, int(c.get("timeline_start_frame", cursor))), max(1, int(c.get("timeline_duration_frames", 72)))
            sp, rev = parse_clip_speed(c)
            if abs(sp - 1.0) > 0.005 or rev:
                spd_rev += 1
            if c.get("keyframes"):
                kfs += 1
            if tid == "V1" or (tkind == "video" and trk.get("order", 1) >= 1):
                if sf > cursor:
                    v1_gaps += 1
                v1_segs += 1
                if idx < len(clips) - 1 and c.get("transitions"):
                    xfades += 1
                cursor = sf + df
            elif tkind in {"video", "graphic"}:
                v2_ov += 1
            elif tkind == "audio":
                kind_l = str(c.get("kind") or "").lower()
                if tid == "A2" or "音乐" in str(trk.get("name", "")) or kind_l == "audio.music":
                    mus += 1
                elif tid == "A3" or "音效" in str(trk.get("name", "")) or kind_l == "audio.sfx":
                    sfx += 1
                else:
                    dlg += 1
    audio_cfg = render_plan.get("audio_config") if isinstance(render_plan.get("audio_config"), dict) else {}
    return {
        "v1_segments": v1_segs, "v1_gaps_filled": v1_gaps, "v2_overlays": v2_ov,
        "xfade_transitions": xfades, "speed_or_reverse_clips": spd_rev, "keyframed_clips": kfs,
        "burn_subtitles": burn_subtitles, "dialogue_clips": dlg, "music_clips": mus, "sfx_clips": sfx,
        "sidechain_ducking": bool(dlg and mus and audio_cfg.get("sidechain_ducking", True)),
        "dialogue_eq": bool(dlg and audio_cfg.get("dialogue_eq", True)), "loudness_lufs": lufs,
    }


def composite_multitrack_mlt(
    ffmpeg: str,
    render_plan: dict[str, Any],
    clip_entries: list[tuple[Path, float, bool]],
    asset_resolver: dict[str, Path],
    output_path: Path,
    *,
    preset: str = "1080p_rec709",
    loudness_lufs: float | None = None,
    burn_subtitles: bool = False,
    prefer_nvenc: bool = True,
    prefer_amf: bool = False,
    melt_bin: str | None = None,
    allow_missing_assets: bool = False,
) -> dict[str, Any]:
    """Render multi-track timeline natively via locked Shotcut MLT `melt.exe` (with minimal CI fallback if melt absent)."""
    cfg = load_studio_settings()
    tl_cfg = cfg.get("timeline_defaults") or {}
    audio_cfg = render_plan.get("audio_config") if isinstance(render_plan.get("audio_config"), dict) else {}
    lufs = float(loudness_lufs if loudness_lufs is not None else (audio_cfg.get("loudness_lufs") if audio_cfg.get("loudness_lufs") is not None else tl_cfg.get("default_loudness_lufs", -14.0)))
    width, height = resolve_preset_geometry(preset, render_plan)
    fps_obj = render_plan.get("fps") or {"num": 24, "den": 1}
    fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
    output_path.parent.mkdir(parents=True, exist_ok=True)

    mlt_path = output_path.with_suffix(".mlt")
    export_mlt_xml(render_plan, asset_resolver, mlt_path, width, height, fps, burn_subtitles=burn_subtitles, loudness_lufs=lufs, allow_missing_assets=allow_missing_assets)
    features = _summarize_timeline_features(render_plan, asset_resolver, burn_subtitles, lufs)

    nle_cfg = cfg.get("nle_presets") or {}
    prefer_mlt = bool(nle_cfg.get("prefer_mlt_melt", True))
    melt = melt_bin if melt_bin else (_find_melt_exe() if prefer_mlt else None)
    if melt:
        melt_env = dict(os.environ)
        if os.name != "nt" and not melt_env.get("DISPLAY"):
            melt_env.setdefault("QT_QPA_PLATFORM", "offscreen")
        ext_l, low_p = output_path.suffix.lower(), (preset or "").lower()
        use_amf = prefer_amf and ext_l != ".webm" and not (ext_l == ".mov" and ("prores" in low_p or "alpha" in low_p))
        if use_amf:
            encoder_used = "hevc_amf" if ("hevc" in low_p or "h265" in low_p) else "h264_amf"
            codec_props = [f"vcodec={encoder_used}", "pix_fmt=yuv420p", "acodec=aac", "ab=192k", "ar=48000", "channels=2", "movflags=+faststart"]
        else:
            codec_props, encoder_used = mlt_consumer_codec_args(output_path, preset=preset, prefer_nvenc=prefer_nvenc)
        res = subprocess.run([melt, str(mlt_path), "-consumer", f"avformat:{output_path}", *codec_props], capture_output=True, text=True, env=melt_env, timeout=240, check=False)
        if (res.returncode != 0 or not output_path.is_file() or output_path.stat().st_size <= 100) and (encoder_used.endswith("_nvenc") or encoder_used.endswith("_amf")):
            codec_props, encoder_used = mlt_consumer_codec_args(output_path, preset=preset, prefer_nvenc=False)
            res = subprocess.run([melt, str(mlt_path), "-consumer", f"avformat:{output_path}", *codec_props], capture_output=True, text=True, env=melt_env, timeout=240, check=False)
        if res.returncode != 0 or not output_path.is_file() or output_path.stat().st_size <= 100:
            raise RuntimeError(f"Shotcut MLT melt.exe render failed (rc={res.returncode}): {(res.stderr or res.stdout)[-400:]}")
        return {"output_path": str(output_path), "mlt_path": str(mlt_path), "encoder": f"mlt:{encoder_used}", "degraded": False, "features_applied": features}

    # Minimal headless CI fallback ONLY when Shotcut melt.exe is unavailable on host (honestly report degraded features!)
    if not clip_entries:
        clip_entries = [
            (p, max(0.5, float(c.get("timeline_duration_frames", 72)) / fps), p.suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"})
            for t in render_plan.get("tracks", []) if t.get("kind") == "video" and not t.get("muted")
            for c in t.get("clips", []) if (p := asset_resolver.get(str(c.get("asset_id", "")))) and p.is_file()
        ]
    if not clip_entries:
        raise RuntimeError("Shotcut MLT melt.exe unavailable and no source clips present for fallback mux")
    lst = output_path.with_suffix(".concat.txt")
    lst.write_text("\n".join(f"file '{p.as_posix()}'" for p, _, _ in clip_entries), encoding="utf-8")
    if output_path.suffix.lower() == ".webm":
        r = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-pix_fmt", "yuv420p", "-c:a", "libopus", str(output_path)], capture_output=True, text=True, check=False)
    elif prefer_amf:
        r = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:v", "h264_amf", "-pix_fmt", "yuv420p", "-c:a", "aac", str(output_path)], capture_output=True, text=True, check=False)
        if r.returncode != 0 or not output_path.is_file() or output_path.stat().st_size <= 100:
            r = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(output_path)], capture_output=True, text=True, check=False)
    else:
        r = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(output_path)], capture_output=True, text=True, check=False)
    if r.returncode != 0 or not output_path.is_file():
        raise RuntimeError(f"Headless fallback concat failed: {r.stderr[-300:]}")
    deg_reason = "melt_exe_absent_v1_concat_only" if prefer_mlt else "prefer_mlt_melt_disabled_v1_concat_only"
    degraded_features = {
        **features,
        "degraded_mode": True,
        "degraded_reason": deg_reason,
        "v2_overlays": 0,
        "xfade_transitions": 0,
        "burn_subtitles": False,
        "sidechain_ducking": False,
        "dialogue_eq": False,
    }
    return {
        "output_path": str(output_path),
        "mlt_path": str(mlt_path),
        "encoder": "ffmpeg-basic-fallback",
        "degraded": True,
        "degraded_reason": deg_reason,
        "features_applied": degraded_features,
    }


# Backwards-compatible alias pointing strictly to native Shotcut MLT melt.exe bridge
composite_multitrack_ffmpeg = composite_multitrack_mlt


def extract_frame_png(ffmpeg: str, video_path: Path, timestamp_s: float, out_png: Path) -> Path:
    """Extract an exact timestamped PNG frame from a video asset (A07-21)."""
    out_png.parent.mkdir(parents=True, exist_ok=True)
    res = subprocess.run([ffmpeg, "-y", "-ss", f"{max(0.0, timestamp_s):.3f}", "-i", str(video_path), "-frames:v", "1", "-q:v", "2", str(out_png)], capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_png.is_file():
        raise RuntimeError(f"frame extract failed: {res.stderr[-300:]}")
    return out_png


__all__ = [
    "resolve_preset_geometry",
    "frames_to_timestamp",
    "build_subtitle_text",
    "composite_multitrack_mlt",
    "composite_multitrack_ffmpeg",
    "extract_frame_png",
    "export_mlt_xml",
]
