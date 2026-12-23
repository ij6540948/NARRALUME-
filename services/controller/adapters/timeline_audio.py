"""Pro audio mixing (EQ/compressor/fade envelopes/sidechain dialogue ducking/LUFS) & NVENC probe."""
from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Any

from adapters.timeline_filters import build_atempo_chain, parse_clip_speed

_NVENC_CACHE: dict[str, dict[str, bool]] = {}


def probe_nvenc_encoders(ffmpeg: str) -> dict[str, bool]:
    """Verify real usable GPU NVENC encoders with a 1-frame live smoke encode (cached)."""
    if ffmpeg in _NVENC_CACHE:
        return _NVENC_CACHE[ffmpeg]
    result = {"h264_nvenc": False, "hevc_nvenc": False}
    for enc in ("h264_nvenc", "hevc_nvenc"):
        try:
            r = subprocess.run(
                [ffmpeg, "-y", "-f", "lavfi", "-i", "color=c=black:s=256x256:d=0.1:r=24", "-frames:v", "1", "-c:v", enc, "-f", "null", "-"],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
            result[enc] = r.returncode == 0
        except Exception:
            result[enc] = False
    _NVENC_CACHE[ffmpeg] = result
    return result


def container_codec_args(ffmpeg: str, output_path: Path, preset: str = "1080p", prefer_nvenc: bool = True) -> tuple[list[str], str]:
    """Select GPU NVENC when genuinely available on host, else clean libx264/libvpx-vp9."""
    ext = output_path.suffix.lower()
    low = (preset or "").lower()
    if ext == ".webm":
        pix = "yuva420p" if "alpha" in low else "yuv420p"
        return ["-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", "-pix_fmt", pix, "-c:a", "libopus", "-ar", "48000"], "libvpx-vp9"
    if ext == ".mov" and ("alpha" in low or "prores4444" in low):
        return ["-c:v", "prores_ks", "-profile:v", "4444", "-pix_fmt", "yuva444p10le", "-c:a", "pcm_s16le", "-ar", "48000"], "prores_ks_4444_alpha"
    if ext == ".mov" and "prores" in low:
        return ["-c:v", "prores_ks", "-profile:v", "3", "-pix_fmt", "yuv422p10le", "-c:a", "pcm_s16le", "-ar", "48000"], "prores_ks_422hq"

    nvenc = probe_nvenc_encoders(ffmpeg) if prefer_nvenc else {"h264_nvenc": False, "hevc_nvenc": False}
    if ("hevc" in low or "h265" in low or "4k" in low) and nvenc.get("hevc_nvenc"):
        args = ["-c:v", "hevc_nvenc", "-preset", "p5", "-cq", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", "-ar", "48000"]
        if ext == ".mp4":
            args.extend(["-movflags", "+faststart"])
        return args, "hevc_nvenc"
    if nvenc.get("h264_nvenc"):
        args = ["-c:v", "h264_nvenc", "-preset", "p5", "-cq", "19", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-ar", "48000"]
        if ext == ".mp4":
            args.extend(["-movflags", "+faststart"])
        return args, "h264_nvenc"
    if ext == ".mov":
        return ["-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", "-ar", "48000"], "libx264"
    return ["-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-c:a", "aac", "-b:a", "192k", "-ar", "48000"], "libx264"


def _classify_audio_bus(trk: dict[str, Any], clip: dict[str, Any]) -> str:
    tid = str(trk.get("id", "")).upper()
    tname = str(trk.get("name", ""))
    kind = str(clip.get("kind", "")).lower()
    if tid == "A2" or "音乐" in tname or kind == "audio.music":
        return "music"
    if tid == "A3" or "音效" in tname or kind == "audio.sfx":
        return "sfx"
    return "dialogue"


def build_pro_audio_filtergraph(
    render_plan: dict[str, Any],
    asset_resolver: dict[str, Path],
    fps: float,
    loudness_lufs: float,
    total_duration_s: float,
) -> tuple[list[Path], str, dict[str, Any]]:
    """Build multi-bus FFmpeg audio filtergraph with EQ, compression, fade envelopes & sidechain ducking."""
    entries: list[dict[str, Any]] = []
    for trk in render_plan.get("tracks", []):
        if trk.get("kind") != "audio" or trk.get("muted"):
            continue
        trk_gain = float(trk.get("gain", 1.0) or 1.0)
        for clip in trk.get("clips", []):
            p = asset_resolver.get(str(clip.get("asset_id", "")))
            if not p or not p.is_file():
                continue
            bus = _classify_audio_bus(trk, clip)
            start_s = max(0.0, float(clip.get("timeline_start_frame", 0)) / max(1.0, fps))
            dur_s = max(0.1, float(clip.get("timeline_duration_frames", 72)) / max(1.0, fps))
            src_in_s = max(0.0, float(clip.get("source_pts", 0)) / max(1.0, fps))
            default_gain = 0.42 if bus == "music" else (0.85 if bus == "sfx" else 1.0)
            gain = float(clip.get("gain", default_gain)) * trk_gain
            fade_in = max(0.0, float(clip.get("fade_in_s", 0.05 if bus == "dialogue" else 0.4)))
            fade_out = max(0.0, float(clip.get("fade_out_s", 0.08 if bus == "dialogue" else 0.6)))
            speed, is_rev = parse_clip_speed(clip)
            entries.append({
                "path": p,
                "bus": bus,
                "start_ms": int(round(start_s * 1000)),
                "dur_s": min(dur_s, max(dur_s, total_duration_s)) if clip.get("loop") else dur_s,
                "src_in_s": src_in_s,
                "gain": max(0.0, min(4.0, gain)),
                "fade_in": min(fade_in, dur_s * 0.4),
                "fade_out": min(fade_out, dur_s * 0.4),
                "loop": bool(clip.get("loop", False)),
                "speed": speed,
                "reverse": is_rev,
            })

    if not entries:
        return [], "", {"dialogue_clips": 0, "music_clips": 0, "sfx_clips": 0, "sidechain_ducking": False, "dialogue_eq": False}

    input_paths = [e["path"] for e in entries]
    filters: list[str] = []
    bus_labels: dict[str, list[str]] = {"dialogue": [], "music": [], "sfx": []}

    for idx, e in enumerate(entries, start=1):
        lbl = f"ac{idx}"
        chain: list[str] = ["aresample=48000:async=1:first_pts=0", "aformat=sample_fmts=fltp:channel_layouts=stereo"]
        if e["src_in_s"] > 0.001 or e["dur_s"] > 0.1:
            end_trim = e["src_in_s"] + e["dur_s"] * e["speed"]
            if e["loop"]:
                chain.append(f"aloop=loop=-1:size=2147483647,atrim=start=0:end={max(total_duration_s, e['dur_s']):.3f},asetpts=PTS-STARTPTS")
            else:
                chain.append(f"atrim=start={e['src_in_s']:.3f}:end={end_trim:.3f},asetpts=PTS-STARTPTS")
        chain.extend(build_atempo_chain(e["speed"]))
        if e["reverse"]:
            chain.append("areverse")
        if e["fade_in"] > 0.005:
            chain.append(f"afade=t=in:st=0:d={e['fade_in']:.3f}")
        if e["fade_out"] > 0.005 and e["dur_s"] > e["fade_out"] + 0.05:
            out_st = max(0.0, e["dur_s"] - e["fade_out"])
            chain.append(f"afade=t=out:st={out_st:.3f}:d={e['fade_out']:.3f}")
        chain.append(f"volume={e['gain']:.3f}")
        if e["start_ms"] > 0:
            chain.append(f"adelay={e['start_ms']}|{e['start_ms']}")
        filters.append(f"[{idx}:a]{','.join(chain)}[{lbl}]")
        bus_labels[e["bus"]].append(f"[{lbl}]")

    def _sum_bus(labels: list[str], out_lbl: str, post_fx: str | None = None) -> str:
        if len(labels) == 1:
            fx = f",{post_fx}" if post_fx else ""
            filters.append(f"{labels[0]}anull{fx}[{out_lbl}]")
        else:
            fx = f",{post_fx}" if post_fx else ""
            filters.append(f"{''.join(labels)}amix=inputs={len(labels)}:duration=longest:normalize=0{fx}[{out_lbl}]")
        return f"[{out_lbl}]"

    audio_cfg = render_plan.get("audio_config") or {}
    if isinstance(audio_cfg.get("loudness_lufs"), (int, float)):
        loudness_lufs = float(audio_cfg["loudness_lufs"])
    enable_ducking = bool(audio_cfg.get("sidechain_ducking", True))
    enable_dialogue_eq = bool(audio_cfg.get("dialogue_eq", True))

    final_buses: list[str] = []
    has_dlg = bool(bus_labels["dialogue"])
    has_bgm = bool(bus_labels["music"])
    has_sfx = bool(bus_labels["sfx"])
    ducking = False

    if has_dlg:
        # Broadcast Dialogue EQ (80Hz highpass + 3kHz presence boost) + Dynamics Compressor
        dlg_fx = "highpass=f=80,equalizer=f=3000:t=q:w=1.2:g=2.5,acompressor=threshold=-18dB:ratio=3:attack=5:release=120" if enable_dialogue_eq else None
        _sum_bus(bus_labels["dialogue"], "dlg_bus", dlg_fx)
        if has_bgm and enable_ducking:
            filters.append("[dlg_bus]asplit=2[dlg_mix][dlg_sc_raw]")
            # Pad sidechain control signal to full video duration so BGM never truncates when dialogue ends early!
            filters.append(f"[dlg_sc_raw]apad=whole_dur={max(0.5, total_duration_s):.3f},atrim=0:{max(0.5, total_duration_s):.3f}[dlg_sc]")
            _sum_bus(bus_labels["music"], "bgm_bus")
            filters.append("[bgm_bus][dlg_sc]sidechaincompress=threshold=0.03:ratio=6:attack=20:release=350[bgm_ducked]")
            final_buses.extend(["[dlg_mix]", "[bgm_ducked]"])
            ducking = True
        elif has_bgm:
            final_buses.extend(["[dlg_bus]", _sum_bus(bus_labels["music"], "bgm_bus")])
        else:
            final_buses.append("[dlg_bus]")
    elif has_bgm:
        final_buses.append(_sum_bus(bus_labels["music"], "bgm_bus"))

    if has_sfx:
        final_buses.append(_sum_bus(bus_labels["sfx"], "sfx_bus"))

    pad_tail = f"apad=whole_dur={max(0.5, total_duration_s):.3f},atrim=0:{max(0.5, total_duration_s):.3f}"
    if len(final_buses) == 1:
        filters.append(f"{final_buses[0]}{pad_tail},loudnorm=I={loudness_lufs:.1f}:TP=-1.0:LRA=11[aout]")
    else:
        filters.append(f"{''.join(final_buses)}amix=inputs={len(final_buses)}:duration=longest:normalize=0,{pad_tail},loudnorm=I={loudness_lufs:.1f}:TP=-1.0:LRA=11[aout]")

    meta = {
        "dialogue_clips": len(bus_labels["dialogue"]),
        "music_clips": len(bus_labels["music"]),
        "sfx_clips": len(bus_labels["sfx"]),
        "sidechain_ducking": ducking,
        "dialogue_eq": bool(has_dlg and enable_dialogue_eq),
        "loudness_lufs": loudness_lufs,
    }
    return input_paths, ";".join(filters), meta
