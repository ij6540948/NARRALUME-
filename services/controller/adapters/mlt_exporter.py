"""Native Shotcut / MLT XML multi-track timeline serializer with frame-accurate A/B `luma` transitions (0-frame drift)."""
from __future__ import annotations

import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

from adapters.studio_config import load_studio_settings


def _nle_cfg() -> dict[str, Any]:
    return dict(load_studio_settings().get("nle_presets") or {})


def flatten_compound_clips(timeline: dict[str, Any], clips: list[dict[str, Any]]) -> list[dict[str, Any]]:
    compounds = timeline.get("compound_clips") or {}
    if not compounds:
        return clips
    out: list[dict[str, Any]] = []
    for c in clips:
        cid = c.get("compound_clip_id")
        if cid and cid in compounds and (sub := compounds[cid].get("clips")):
            out.extend(sub)
        else:
            out.append(c)
    return out


def parse_clip_speed(clip: dict[str, Any]) -> tuple[float, bool]:
    sp = clip.get("speed")
    if isinstance(sp, dict):
        ratio = max(0.25, min(4.0, float(sp["rate"]))) if sp.get("rate") is not None else max(0.25, min(4.0, float(sp.get("num", 1) or 1) / max(0.01, float(sp.get("den", 1) or 1))))
        return ratio, bool(sp.get("reverse", False))
    if isinstance(sp, (int, float)) and sp > 0:
        return max(0.25, min(4.0, float(sp))), False
    return 1.0, False


def mlt_consumer_codec_args(output_path: Path, preset: str = "1080p_rec709", prefer_nvenc: bool = True) -> tuple[list[str], str]:
    """Return native Shotcut MLT `avformat` consumer properties for MP4/MOV/WebM/ProRes/Alpha/NVENC."""
    ext, low = output_path.suffix.lower(), (preset or "").lower()
    if ext == ".webm":
        pix = "yuva420p" if "alpha" in low else "yuv420p"
        return ["vcodec=libvpx-vp9", f"pix_fmt={pix}", "crf=30", "b=0", "acodec=libopus", "ar=48000", "channels=2"], "libvpx-vp9"
    if ext == ".mov" and ("alpha" in low or "prores4444" in low):
        return ["vcodec=prores_ks", "vprofile=4444", "pix_fmt=yuva444p10le", "acodec=pcm_s16le", "ar=48000", "channels=2"], "prores_ks_4444_alpha"
    if ext == ".mov" and "prores" in low:
        return ["vcodec=prores_ks", "vprofile=3", "pix_fmt=yuv422p10le", "acodec=pcm_s16le", "ar=48000", "channels=2"], "prores_ks_422hq"
    if prefer_nvenc and ("hevc" in low or "h265" in low or "4k" in low):
        return ["vcodec=hevc_nvenc", "pix_fmt=yuv420p", "acodec=aac", "ab=256k", "ar=48000", "channels=2", "movflags=+faststart"], "hevc_nvenc"
    if prefer_nvenc:
        return ["vcodec=h264_nvenc", "pix_fmt=yuv420p", "acodec=aac", "ab=192k", "ar=48000", "channels=2", "movflags=+faststart"], "h264_nvenc"
    return ["vcodec=libx264", "crf=19", "pix_fmt=yuv420p", "acodec=aac", "ab=192k", "ar=48000", "channels=2", "movflags=+faststart"], "libx264"


def _affine_geometry_str(clip: dict[str, Any], width: int, height: int, fps: float) -> str:
    tr = clip.get("transform") or {}
    pip = str(clip.get("pip") or tr.get("pip") or "").lower()
    scale = max(0.05, min(2.0, float(tr.get("scale", 0.35 if pip else 1.0))))
    ow, oh = max(16, int(tr.get("width") or round(width * scale))), max(16, int(tr.get("height") or round(height * scale)))
    x0 = width - ow - 24 if pip in {"tr", "br", "pip_tr", "pip_br"} else (24 if pip in {"tl", "bl", "pip_tl", "pip_bl"} else int(tr.get("x", 0)))
    y0 = height - oh - 24 if pip in {"bl", "br", "pip_bl", "pip_br"} else (24 if pip in {"tl", "tr", "pip_tl", "pip_tr"} else int(tr.get("y", 0)))
    op0 = int(round(max(0.05, min(1.0, float(tr.get("opacity", 1.0)))) * 100))
    kfs = [k for k in (clip.get("keyframes") or []) if isinstance(k, dict)]
    if not kfs:
        return f"{x0}/{y0}:{ow}x{oh}:{op0}"
    by_f: dict[int, dict[str, float]] = {}
    for kf in kfs:
        fr = int(kf.get("frame") if kf.get("frame") is not None else round(float(kf.get("time_s", 0.0)) * fps))
        rec = by_f.setdefault(max(0, fr), {})
        for key in ("x", "y", "scale", "opacity"):
            if key in kf and kf[key] is not None:
                rec[key] = float(kf[key])
        if kf.get("property") in {"x", "y", "scale", "opacity"} and kf.get("value") is not None:
            rec[str(kf["property"])] = float(kf["value"])
    if not by_f:
        return f"{x0}/{y0}:{ow}x{oh}:{op0}"
    parts = []
    for fr in sorted(by_f):
        vals = by_f[fr]
        sc = max(0.05, min(2.0, vals.get("scale", scale)))
        parts.append(f"{fr}={int(round(vals.get('x', x0)))}/{int(round(vals.get('y', y0)))}:{max(16, int(round(width * sc)))}x{max(16, int(round(height * sc)))}:{int(round(max(0.05, min(1.0, vals.get('opacity', op0 / 100.0))) * 100))}")
    return ";".join(parts)


def _attach_color_filters(parent: ET.Element, color_cfg: dict[str, Any] | None, prefix: str) -> None:
    if not isinstance(color_cfg, dict):
        return
    exp, con, sat = float(color_cfg.get("exposure", 0.0) or 0.0), float(color_cfg.get("contrast", 0.0) or 0.0), float(color_cfg.get("saturation", 0.0) or 0.0)
    if abs(exp) > 0.005 or abs(con) > 0.005 or abs(sat) > 0.005:
        flt = ET.SubElement(parent, "filter", id=f"{prefix}_eq")
        ET.SubElement(flt, "property", name="mlt_service").text = "avfilter.eq"
        ET.SubElement(flt, "property", name="av.brightness").text = f"{max(-0.5, min(0.5, exp * 0.25)):.3f}"
        ET.SubElement(flt, "property", name="av.contrast").text = f"{max(0.5, min(2.0, 1.0 + con * 0.5)):.3f}"
        ET.SubElement(flt, "property", name="av.saturation").text = f"{max(0.0, min(2.5, 1.0 + sat)):.3f}"
    lut = color_cfg.get("lut_path")
    if isinstance(lut, str) and lut.strip() and Path(lut).is_file():
        flt = ET.SubElement(parent, "filter", id=f"{prefix}_lut3d")
        ET.SubElement(flt, "property", name="mlt_service").text = "avfilter.lut3d"
        ET.SubElement(flt, "property", name="av.file").text = str(lut)


def _build_media_producer(pid: str, path: Path, clip: dict[str, Any], trk: dict[str, Any], tkind: str, src_in: int, src_out: int, dur_f: int, width: int, height: int, fps: float, effect_map: dict[str, Any]) -> ET.Element:
    speed, is_rev = parse_clip_speed(clip)
    prod = ET.Element("producer", id=pid, **{"in": "0", "out": str(src_out)})
    ET.SubElement(prod, "property", name="length").text = str(src_out + 1)
    if abs(speed - 1.0) > 0.005 or is_rev:
        ET.SubElement(prod, "property", name="mlt_service").text = "timewarp"
        ET.SubElement(prod, "property", name="warp_speed").text = f"{(-speed if is_rev else speed):.4f}"
        ET.SubElement(prod, "property", name="resource").text = f"{(-speed if is_rev else speed):.4f}:{path}"
    else:
        ET.SubElement(prod, "property", name="mlt_service").text = "avformat"
        ET.SubElement(prod, "property", name="resource").text = str(path)
        ET.SubElement(prod, "property", name="eof").text = "pause"

    for e_idx, ef in enumerate(clip.get("effects") or []):
        ek = str(ef.get("type") if isinstance(ef, dict) else ef).lower().strip()
        if ek in effect_map:
            ef_el = ET.SubElement(prod, "filter", id=f"ef_{pid}_{e_idx}")
            ET.SubElement(ef_el, "property", name="mlt_service").text = f"avfilter.{ek}"
            ET.SubElement(ef_el, "property", name="narralume:ffmpeg_expr").text = str(effect_map[ek])
    _attach_color_filters(prod, clip.get("color_config"), f"cc_{pid}")
    if clip.get("transform") or clip.get("pip") or clip.get("keyframes"):
        tr_el = ET.SubElement(prod, "filter", id=f"affine_{pid}")
        ET.SubElement(tr_el, "property", name="mlt_service").text = "affine"
        ET.SubElement(tr_el, "property", name="transition.geometry").text = _affine_geometry_str(clip, width, height, fps)
    if tkind == "audio":
        gain = float(clip.get("gain", 1.0) or 1.0) * float(trk.get("gain", 1.0) or 1.0)
        if abs(gain - 1.0) > 0.01:
            vf = ET.SubElement(prod, "filter", id=f"vol_{pid}")
            ET.SubElement(vf, "property", name="mlt_service").text = "volume"
            ET.SubElement(vf, "property", name="level").text = f"{max(0.0, min(4.0, gain)):.3f}"
        if float(clip.get("fade_in_s", 0.0) or 0.0) > 0:
            fi = ET.SubElement(prod, "filter", id=f"fi_{pid}")
            ET.SubElement(fi, "property", name="mlt_service").text = "fadeInVolume"
            ET.SubElement(fi, "property", name="out").text = str(int(round(float(clip["fade_in_s"]) * fps)))
        if float(clip.get("fade_out_s", 0.0) or 0.0) > 0:
            fo = ET.SubElement(prod, "filter", id=f"fo_{pid}")
            ET.SubElement(fo, "property", name="mlt_service").text = "fadeOutVolume"
            ET.SubElement(fo, "property", name="in").text = str(max(0, dur_f - int(round(float(clip["fade_out_s"]) * fps))))
    return prod


def export_mlt_xml(
    render_plan: dict[str, Any],
    asset_resolver: dict[str, Path],
    out_mlt: Path,
    width: int = 1920,
    height: int = 1080,
    fps: float = 24.0,
    *,
    title: str | None = None,
    burn_subtitles: bool = True,
    loudness_lufs: float | None = None,
) -> Path:
    """Serialize full multi-track RenderPlan into strict Shotcut MLT XML with real native A/B `luma` transitions."""
    effect_map = _nle_cfg().get("effect_filter_map") or {}
    root = ET.Element("mlt", LC_NUMERIC="C", version="7.0.0", title=str(title or render_plan.get("id", "narralume")))
    ET.SubElement(root, "profile", width=str(width), height=str(height), frame_rate_num=str(int(round(fps))), frame_rate_den="1", sample_aspect_num="1", sample_aspect_den="1", progressive="1", colorspace="709")

    producers: list[ET.Element] = []
    playlists: list[ET.Element] = []
    p_idx, max_end_frame = 0, 0
    track_entries: list[tuple[int, str, str]] = []
    luma_windows: list[tuple[int, int, int, int, bool, str]] = []  # (a_idx, b_idx, in_f, out_f, reverse, trans_type)
    ordered_tracks = sorted(render_plan.get("tracks", []), key=lambda t: t.get("order", 0), reverse=True)

    for trk in ordered_tracks:
        if trk.get("muted"):
            continue
        tkind, tid = str(trk.get("kind") or "video"), str(trk.get("id", p_idx))
        if tkind == "subtitle" and not burn_subtitles:
            continue
        flat_clips = sorted(flatten_compound_clips(render_plan, list(trk.get("clips", []))), key=lambda c: int(c.get("timeline_start_frame", 0)))
        has_v_trans = tkind == "video" and len(flat_clips) >= 2 and any(bool(c.get("transitions")) for c in flat_clips[:-1])

        if has_v_trans:
            pl_a, pl_b = ET.Element("playlist", id=f"playlist_{tid}_a"), ET.Element("playlist", id=f"playlist_{tid}_b")
            ET.SubElement(pl_a, "property", name="narralume:track_kind").text = "video"
            ET.SubElement(pl_b, "property", name="narralume:track_kind").text = "video_b_transition"
            cur_a, cur_b, cnt_a, cnt_b = 0, 0, 0, 0
            idx_a, idx_b = len(track_entries), len(track_entries) + 1
            pending_trans: tuple[str, int] | None = None
            for c_i, clip in enumerate(flat_clips):
                p = asset_resolver.get(str(clip.get("asset_id", "")))
                if not p or not p.is_file():
                    pending_trans = None
                    continue
                start_f = max(0, int(clip.get("timeline_start_frame", 0)))
                dur_f = max(1, int(clip.get("timeline_duration_frames", 72)))
                ov_f = 0
                if pending_trans is not None and start_f > 0:
                    t_type, req_f = pending_trans
                    ov_f = max(2, min(req_f, dur_f // 2, start_f))
                    luma_windows.append((idx_a, idx_b, start_f - ov_f, start_f - 1, (c_i % 2 == 0), t_type))
                actual_start, actual_dur = start_f - ov_f, dur_f + ov_f
                src_in = max(0, int(clip.get("source_pts", 0)))
                src_out = src_in + actual_dur - 1
                p_idx += 1
                pid = f"producer_{p_idx}"
                producers.append(_build_media_producer(pid, p, clip, trk, tkind, src_in, src_out, actual_dur, width, height, fps, effect_map))
                if c_i % 2 == 0:
                    if actual_start > cur_a:
                        ET.SubElement(pl_a, "blank", length=str(actual_start - cur_a))
                    ET.SubElement(pl_a, "entry", producer=pid, **{"in": str(src_in), "out": str(src_out)})
                    cur_a, cnt_a = actual_start + actual_dur, cnt_a + 1
                else:
                    if actual_start > cur_b:
                        ET.SubElement(pl_b, "blank", length=str(actual_start - cur_b))
                    ET.SubElement(pl_b, "entry", producer=pid, **{"in": str(src_in), "out": str(src_out)})
                    cur_b, cnt_b = actual_start + actual_dur, cnt_b + 1
                max_end_frame = max(max_end_frame, start_f + dur_f)
                if clip.get("transitions"):
                    t0 = clip["transitions"][0]
                    pending_trans = (str(t0.get("type") if isinstance(t0, dict) else t0), int(t0.get("duration_frames", 12)) if isinstance(t0, dict) else 12)
                else:
                    pending_trans = None
            if cnt_a > 0:
                playlists.append(pl_a)
                track_entries.append((len(track_entries), f"{tid}_a", "video"))
            if cnt_b > 0:
                playlists.append(pl_b)
                track_entries.append((len(track_entries), f"{tid}_b", "video_b_transition"))
            continue

        pl = ET.Element("playlist", id=f"playlist_{tid}")
        ET.SubElement(pl, "property", name="narralume:track_kind").text = tkind
        cursor_f, entry_count = 0, 0
        for clip in flat_clips:
            start_f, dur_f = max(0, int(clip.get("timeline_start_frame", 0))), max(1, int(clip.get("timeline_duration_frames", 72)))
            if start_f > cursor_f:
                ET.SubElement(pl, "blank", length=str(start_f - cursor_f))
                cursor_f = start_f
            if tkind == "subtitle":
                p_idx += 1
                pid = f"producer_{p_idx}"
                prod = ET.Element("producer", id=pid, **{"in": "0", "out": str(dur_f - 1)})
                ET.SubElement(prod, "property", name="length").text = str(dur_f)
                ET.SubElement(prod, "property", name="mlt_service").text = "color"
                ET.SubElement(prod, "property", name="resource").text = "0x00000000"
                f_txt = ET.SubElement(prod, "filter", id=f"sub_{p_idx}")
                ET.SubElement(f_txt, "property", name="mlt_service").text = "dynamictext"
                ET.SubElement(f_txt, "property", name="argument").text = str(clip.get("text") or clip.get("label") or "")
                ET.SubElement(f_txt, "property", name="geometry").text = f"0/{int(height * 0.82)}:{width}x{int(height * 0.14)}:100"
                producers.append(prod)
                ET.SubElement(pl, "entry", producer=pid, **{"in": "0", "out": str(dur_f - 1)})
            else:
                p = asset_resolver.get(str(clip.get("asset_id", "")))
                if not p or not p.is_file():
                    continue
                p_idx += 1
                pid = f"producer_{p_idx}"
                src_in, src_out = max(0, int(clip.get("source_pts", 0))), max(0, int(clip.get("source_pts", 0))) + dur_f - 1
                producers.append(_build_media_producer(pid, p, clip, trk, tkind, src_in, src_out, dur_f, width, height, fps, effect_map))
                ET.SubElement(pl, "entry", producer=pid, **{"in": str(src_in), "out": str(src_out)})
            entry_count += 1
            cursor_f = start_f + dur_f
            max_end_frame = max(max_end_frame, cursor_f)
        playlists.append(pl)
        if entry_count > 0:
            track_entries.append((len(track_entries), tid, tkind))

    for prod in producers:
        root.append(prod)
    for pl in playlists:
        root.append(pl)

    tractor = ET.SubElement(root, "tractor", id="tractor0", **({"in": "0", "out": str(max_end_frame - 1)} if max_end_frame > 0 else {}))
    multitrack = ET.SubElement(tractor, "multitrack")
    for _, tid, _ in track_entries:
        ET.SubElement(multitrack, "track", producer=f"playlist_{tid}")

    _attach_color_filters(tractor, render_plan.get("color_config"), "filter_global")
    if loudness_lufs is not None and any(k == "audio" for _, _, k in track_entries):
        ln = ET.SubElement(tractor, "filter", id="filter_global_loudnorm")
        ET.SubElement(ln, "property", name="mlt_service").text = "avfilter.loudnorm"
        ET.SubElement(ln, "property", name="av.I").text = f"{float(loudness_lufs):.1f}"
        ET.SubElement(ln, "property", name="av.TP").text = "-1.0"

    base_video_idx = next((idx for idx, _, k in track_entries if k == "video"), 0)
    b_trans_indices = {b_i for _, b_i, *_ in luma_windows}
    for lw_i, (a_i, b_i, in_f, out_f, rev, t_type) in enumerate(luma_windows):
        tr = ET.SubElement(tractor, "transition", id=f"trans_luma_{lw_i}", **{"in": str(in_f), "out": str(out_f)})
        ET.SubElement(tr, "property", name="a_track").text = str(a_i)
        ET.SubElement(tr, "property", name="b_track").text = str(b_i)
        ET.SubElement(tr, "property", name="mlt_service").text = "luma"
        ET.SubElement(tr, "property", name="softness").text = "0.02" if "wipe" in t_type.lower() else "0.1"
        if rev:
            ET.SubElement(tr, "property", name="reverse").text = "1"
    # Non-transition frames on B track composite cleanly over A blanks via cairoblend + mix audio
    for b_i in sorted(b_trans_indices):
        wins = sorted((in_f, out_f) for _, bi, in_f, out_f, _, _ in luma_windows if bi == b_i)
        cur = 0
        for s_i, (w_in, w_out) in enumerate(wins):
            if w_in > cur:
                tr = ET.SubElement(tractor, "transition", id=f"trans_b_blend_{b_i}_{s_i}", **{"in": str(cur), "out": str(w_in - 1)})
                ET.SubElement(tr, "property", name="a_track").text = str(base_video_idx)
                ET.SubElement(tr, "property", name="b_track").text = str(b_i)
                ET.SubElement(tr, "property", name="mlt_service").text = "frei0r.cairoblend"
            cur = w_out + 1
        if max_end_frame > cur:
            tr = ET.SubElement(tractor, "transition", id=f"trans_b_blend_{b_i}_tail", **{"in": str(cur), "out": str(max_end_frame - 1)})
            ET.SubElement(tr, "property", name="a_track").text = str(base_video_idx)
            ET.SubElement(tr, "property", name="b_track").text = str(b_i)
            ET.SubElement(tr, "property", name="mlt_service").text = "frei0r.cairoblend"
        tr_am = ET.SubElement(tractor, "transition", id=f"trans_b_mix_{b_i}")
        ET.SubElement(tr_am, "property", name="a_track").text = str(base_video_idx)
        ET.SubElement(tr_am, "property", name="b_track").text = str(b_i)
        ET.SubElement(tr_am, "property", name="mlt_service").text = "mix"
        ET.SubElement(tr_am, "property", name="always_active").text = "1"

    for idx, _, tkind in track_entries:
        if idx == base_video_idx or idx in b_trans_indices:
            continue
        if tkind in {"video", "graphic", "subtitle"}:
            tr = ET.SubElement(tractor, "transition", id=f"trans_blend_{idx}")
            ET.SubElement(tr, "property", name="a_track").text = str(base_video_idx)
            ET.SubElement(tr, "property", name="b_track").text = str(idx)
            ET.SubElement(tr, "property", name="mlt_service").text = "frei0r.cairoblend"
        elif tkind == "audio":
            tr = ET.SubElement(tractor, "transition", id=f"trans_mix_{idx}")
            ET.SubElement(tr, "property", name="a_track").text = str(base_video_idx)
            ET.SubElement(tr, "property", name="b_track").text = str(idx)
            ET.SubElement(tr, "property", name="mlt_service").text = "mix"
            ET.SubElement(tr, "property", name="always_active").text = "1"

    out_mlt.parent.mkdir(parents=True, exist_ok=True)
    ET.ElementTree(root).write(out_mlt, encoding="utf-8", xml_declaration=True)
    return out_mlt
