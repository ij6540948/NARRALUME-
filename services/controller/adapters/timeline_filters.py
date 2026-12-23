"""Multi-track video filtergraph, xfade transitions, keyframe interpolation, PiP overlays & MLT XML builder."""
from __future__ import annotations

import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any

EFFECT_FILTER_MAP: dict[str, str] = {
    "blur": "gblur=sigma=4",
    "gaussian_blur": "gblur=sigma=4",
    "sharpen": "unsharp=5:5:1.0:5:5:0.0",
    "vignette": "vignette=PI/4",
    "bw": "hue=s=0",
    "grayscale": "hue=s=0",
    "noir": "hue=s=0,eq=contrast=1.18",
    "sepia": "colorchannelmixer=.393:.769:.189:0:.349:.686:.168:0:.272:.534:.131",
    "cinematic_warm": "colorbalance=rs=.08:gs=.02:bs=-.06",
    "cinematic_cool": "colorbalance=rs=-.06:gs=.02:bs=.08",
    "film_grain": "noise=alls=8:allf=t+u",
    "flip_h": "hflip",
    "flip_v": "vflip",
    "optical_flare": "eq=brightness=0.06:contrast=1.08:saturation=1.12",
    "denoise": "hqdn3d=4:3:6:4.5",
    "stabilize": "deshake=rx=16:ry=16",
}

VALID_XFADES = {
    "fade", "fadeblack", "fadewhite", "dissolve", "wipeleft", "wiperight",
    "wipeup", "wipedown", "slideleft", "slideright", "smoothleft", "smoothright",
    "circleopen", "circleclose", "radial", "pixelize", "diagtl", "diagtr",
}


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
    out_space = str(color_cfg.get("output_space") or "").lower()
    if out_space in {"rec.2020", "bt2020"}:
        parts.append("setparams=color_primaries=bt2020:color_trc=bt2020-10:colorspace=bt2020nc")
    elif out_space in {"display-p3", "p3"}:
        parts.append("setparams=color_primaries=smpte432:color_trc=iec61966-2-1:colorspace=bt709")
    elif out_space in {"rec.709", "bt709"}:
        parts.append("setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709")
    return ",".join(parts) if parts else None


def flatten_compound_clips(timeline: dict[str, Any], clips: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Expand nested compound sequence clips back into concrete renderable clips (A25-04)."""
    compounds = timeline.get("compound_clips") or {}
    if not compounds:
        return clips
    out: list[dict[str, Any]] = []
    for c in clips:
        cid = c.get("compound_clip_id")
        if cid and cid in compounds:
            sub = compounds[cid].get("clips") or []
            if sub:
                out.extend(sub)
                continue
        out.append(c)
    return out


def build_clip_effects(clip: dict[str, Any]) -> list[str]:
    out: list[str] = []
    for ef in clip.get("effects") or []:
        key = str(ef.get("type") if isinstance(ef, dict) else ef).lower().strip()
        if key in EFFECT_FILTER_MAP:
            out.append(EFFECT_FILTER_MAP[key])
    c_cfg = build_color_filter(clip.get("color_config"))
    if c_cfg:
        out.append(c_cfg)
    return out


def parse_clip_speed(clip: dict[str, Any]) -> tuple[float, bool]:
    sp = clip.get("speed")
    if isinstance(sp, dict):
        num = float(sp.get("num", 1) or 1)
        den = max(0.01, float(sp.get("den", 1) or 1))
        ratio = max(0.25, min(4.0, num / den))
        return ratio, bool(sp.get("reverse", False))
    if isinstance(sp, (int, float)) and sp > 0:
        return max(0.25, min(4.0, float(sp))), False
    return 1.0, False


def build_atempo_chain(speed: float) -> list[str]:
    """Decompose arbitrary 0.25..4.0 speed into valid FFmpeg atempo (0.5..2.0) stages."""
    chain: list[str] = []
    rem = max(0.25, min(4.0, speed))
    while rem > 2.0:
        chain.append("atempo=2.0")
        rem /= 2.0
    while rem < 0.5:
        chain.append("atempo=0.5")
        rem /= 0.5
    if abs(rem - 1.0) > 0.005:
        chain.append(f"atempo={rem:.4f}")
    return chain


def build_keyframe_expr(keyframes: list[dict[str, Any]], prop: str, default_val: float, fps: float) -> str:
    """Compile piecewise-linear FFmpeg expression from clip keyframes for a numeric property."""
    pts: list[tuple[float, float]] = []
    for kf in keyframes or []:
        if not isinstance(kf, dict):
            continue
        if prop in kf:
            t_s = float(kf.get("time_s")) if kf.get("time_s") is not None else float(kf.get("frame", 0)) / max(1.0, fps)
            pts.append((max(0.0, t_s), float(kf[prop])))
        elif kf.get("property") == prop and kf.get("value") is not None:
            t_s = float(kf.get("time_s")) if kf.get("time_s") is not None else float(kf.get("frame", 0)) / max(1.0, fps)
            pts.append((max(0.0, t_s), float(kf["value"])))
    if not pts:
        return f"{default_val:.3f}"
    pts.sort(key=lambda x: x[0])
    if len(pts) == 1:
        return f"{pts[0][1]:.3f}"
    expr = f"{pts[-1][1]:.3f}"
    for i in range(len(pts) - 2, -1, -1):
        t0, v0 = pts[i]
        t1, v1 = pts[i + 1]
        dt = max(0.001, t1 - t0)
        seg = f"({v0:.3f}+({v1 - v0:.3f})*(t-{t0:.3f})/{dt:.3f})"
        expr = f"if(lt(t,{t1:.3f}),{seg},{expr})"
    return f"if(lt(t,{pts[0][0]:.3f}),{pts[0][1]:.3f},{expr})"


def normalize_v1_segment(
    ffmpeg: str,
    clip: dict[str, Any],
    clip_path: Path,
    is_image: bool,
    width: int,
    height: int,
    fps: float,
    global_color: str | None,
    out_seg: Path,
) -> dict[str, Any]:
    """Render one V1 clip with exact source_pts trim, VFR normalization, speed/reverse, effects & keyframes."""
    dur_s = max(0.2, float(clip.get("timeline_duration_frames", 72)) / max(1.0, fps))
    src_in_s = max(0.0, float(clip.get("source_pts", 0)) / max(1.0, fps))
    speed, is_rev = parse_clip_speed(clip)
    raw_src_dur = max(0.2, dur_s * speed)

    vf_parts = [f"fps={fps:.3f}", "settb=AVTB", "setpts=PTS-STARTPTS"]
    if abs(speed - 1.0) > 0.005:
        vf_parts.append(f"setpts={1.0 / speed:.5f}*PTS")
    if is_rev and not is_image:
        vf_parts.append("reverse")
    vf_parts.append(f"scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2")
    vf_parts.extend(build_clip_effects(clip))
    if global_color:
        vf_parts.append(global_color)
    # Keyframed zoom on V1 clip via centered scale+crop when scale keyframes exist
    kfs = clip.get("keyframes") or []
    has_scale_kf = any((isinstance(k, dict) and ("scale" in k or k.get("property") == "scale")) for k in kfs)
    if has_scale_kf:
        sc_expr = build_keyframe_expr(kfs, "scale", 1.0, fps)
        vf_parts.append(f"scale=w='trunc(iw*max(1.0,{sc_expr})/2)*2':h='trunc(ih*max(1.0,{sc_expr})/2)*2':eval=frame,crop={width}:{height}")
    vf_parts.append("format=yuv420p")

    if is_image:
        cmd = [ffmpeg, "-y", "-loop", "1", "-t", f"{dur_s:.3f}", "-i", str(clip_path), "-vf", ",".join(vf_parts), "-r", f"{fps:.3f}", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-an", str(out_seg)]
    else:
        cmd = [ffmpeg, "-y"]
        if src_in_s > 0.001:
            cmd.extend(["-ss", f"{src_in_s:.3f}"])
        cmd.extend(["-t", f"{raw_src_dur:.3f}", "-i", str(clip_path), "-vf", ",".join(vf_parts), "-t", f"{dur_s:.3f}", "-r", f"{fps:.3f}", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p"])
        af_parts = build_atempo_chain(speed)
        if is_rev:
            af_parts.append("areverse")
        if af_parts:
            cmd.extend(["-af", ",".join(af_parts)])
        cmd.extend(["-c:a", "aac", "-ar", "48000", "-ac", "2", str(out_seg)])

    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"V1 segment normalize failed: {res.stderr[-400:]}")
    trans_list = clip.get("transitions") or []
    t_info = trans_list[0] if (trans_list and isinstance(trans_list[0], dict)) else ({"type": str(trans_list[0])} if trans_list else None)
    return {"path": out_seg, "duration_s": dur_s, "transition": t_info, "speed": speed, "reverse": is_rev, "has_keyframes": bool(kfs), "effects": list(clip.get("effects") or [])}


def stitch_v1_with_transitions(ffmpeg: str, segments: list[dict[str, Any]], out_mp4: Path, fps: float) -> tuple[Path, int]:
    """Join normalized V1 segments preserving EXACT target duration (±1 frame, A28-09).

    - Only applies `xfade` on boundaries that EXPLICITLY configure a transition (zero unrequested default fades!).
    - Extends outgoing clip handle via `tpad=stop_mode=clone:stop_duration=d` before `xfade` so total duration
      equals `sum(segment.duration_s)` with ZERO shrinkage and 100% A/V sync!
    """
    if len(segments) == 1:
        out_mp4.write_bytes(segments[0]["path"].read_bytes())
        return out_mp4, 0
    has_trans = any(s.get("transition") for s in segments[:-1])
    if not has_trans:
        lst = out_mp4.with_suffix(".concat.txt")
        lst.write_text("\n".join(f"file '{s['path'].as_posix()}'" for s in segments), encoding="utf-8")
        res = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c", "copy", str(out_mp4)], capture_output=True, text=True, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"ffmpeg concat failed: {res.stderr[-400:]}")
        return out_mp4, 0

    cmd = [ffmpeg, "-y"]
    for s in segments:
        cmd.extend(["-i", str(s["path"])])
    filters: list[str] = []
    for idx in range(len(segments)):
        filters.append(f"[{idx}:v]fps={fps:.3f},settb=AVTB,setpts=PTS-STARTPTS,format=yuv420p[v{idx}]")
    prev_lbl = "v0"
    running_dur = float(segments[0]["duration_s"])
    trans_count = 0
    for idx in range(1, len(segments)):
        t_cfg = segments[idx - 1].get("transition")
        next_dur = float(segments[idx]["duration_s"])
        out_lbl = f"vx{idx}"
        if t_cfg:
            t_dict = t_cfg if isinstance(t_cfg, dict) else {"type": str(t_cfg)}
            t_type = str(t_dict.get("type") or "fade").lower()
            if t_type not in VALID_XFADES:
                t_type = "fade"
            t_dur = float(t_dict.get("duration_s") or (float(t_dict.get("duration_frames", 12)) / max(1.0, fps)))
            t_dur = max(0.08, min(t_dur, running_dur * 0.45, next_dur * 0.45))
            # Pad outgoing stream tail by `t_dur` so xfade overlap consumes ONLY the padded handle, preserving exact running_dur + next_dur!
            pad_lbl = f"vp{idx}"
            filters.append(f"[{prev_lbl}]tpad=stop_mode=clone:stop_duration={t_dur:.4f},setpts=PTS-STARTPTS[{pad_lbl}]")
            filters.append(f"[{pad_lbl}][v{idx}]xfade=transition={t_type}:duration={t_dur:.4f}:offset={running_dur:.4f}[{out_lbl}]")
            trans_count += 1
        else:
            # Explicit hard cut when no transition was requested on this clip boundary!
            filters.append(f"[{prev_lbl}][v{idx}]concat=n=2:v=1:a=0,setpts=PTS-STARTPTS[{out_lbl}]")
        prev_lbl = out_lbl
        running_dur += next_dur
    cmd.extend([
        "-filter_complex", ";".join(filters),
        "-map", f"[{prev_lbl}]",
        "-t", f"{running_dur:.4f}",
        "-r", f"{fps:.3f}",
        "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-an",
        str(out_mp4),
    ])
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"ffmpeg xfade stitch failed: {res.stderr[-400:]}")
    return out_mp4, trans_count


def apply_overlay_tracks_ffmpeg(
    ffmpeg: str,
    base_video: Path,
    overlays: list[dict[str, Any]],
    width: int,
    height: int,
    fps: float,
    out_video: Path,
) -> tuple[Path, int]:
    """Composite V2+ overlay / graphic / Picture-in-Picture tracks with opacity & keyframe animation."""
    if not overlays:
        return base_video, 0
    cmd = [ffmpeg, "-y", "-i", str(base_video)]
    for ov in overlays:
        if ov["is_image"]:
            cmd.extend(["-loop", "1", "-t", f"{ov['duration_s']:.3f}", "-i", str(ov["path"])])
        else:
            if ov["src_in_s"] > 0.001:
                cmd.extend(["-ss", f"{ov['src_in_s']:.3f}"])
            cmd.extend(["-t", f"{ov['duration_s']:.3f}", "-i", str(ov["path"])])

    filters: list[str] = ["[0:v]format=rgba[base0]"]
    prev = "base0"
    for idx, ov in enumerate(overlays, start=1):
        tr = ov.get("transform") or {}
        scale = max(0.05, min(2.0, float(tr.get("scale", 0.35 if ov.get("pip") else 1.0))))
        ow = max(16, int(tr.get("width") or round(width * scale))) // 2 * 2
        oh = max(16, int(tr.get("height") or round(height * scale))) // 2 * 2
        opacity = max(0.05, min(1.0, float(tr.get("opacity", 1.0))))
        pip = str(ov.get("pip") or tr.get("pip") or "").lower()
        def_x = width - ow - 24 if pip in {"tr", "br", "pip_tr", "pip_br"} else (24 if pip in {"tl", "bl", "pip_tl", "pip_bl"} else float(tr.get("x", 0)))
        def_y = height - oh - 24 if pip in {"bl", "br", "pip_bl", "pip_br"} else (24 if pip in {"tl", "tr", "pip_tl", "pip_tr"} else float(tr.get("y", 0)))
        x_expr = build_keyframe_expr(ov.get("keyframes") or [], "x", def_x, fps)
        y_expr = build_keyframe_expr(ov.get("keyframes") or [], "y", def_y, fps)
        start_s, end_s = ov["start_s"], ov["start_s"] + ov["duration_s"]
        ov_chain = [f"fps={fps:.3f}", f"scale={ow}:{oh}:force_original_aspect_ratio=decrease", "format=rgba"]
        if opacity < 0.995:
            ov_chain.append(f"colorchannelmixer=aa={opacity:.3f}")
        anim = str(tr.get("animation") or ov.get("clip", {}).get("animation") or "").lower()
        if anim in {"fade_in", "fade_slide_up", "zoom_in"}:
            f_dur = min(0.6, max(0.15, ov["duration_s"] * 0.25))
            ov_chain.append(f"fade=t=in:st=0:d={f_dur:.2f}:alpha=1")
            if ov["duration_s"] > f_dur * 2.2:
                ov_chain.append(f"fade=t=out:st={max(0.1, ov['duration_s'] - f_dur):.2f}:d={f_dur:.2f}:alpha=1")
        if anim == "fade_slide_up" and not ov.get("keyframes"):
            y_expr = f"{def_y:.1f}+max(0,36*(1-(t-{start_s:.3f})/0.45))"
        elif anim == "slide_left" and not ov.get("keyframes"):
            x_expr = f"{def_x:.1f}-max(0,80*(1-(t-{start_s:.3f})/0.45))"
        ov_chain.extend(build_clip_effects(ov["clip"]))
        ov_chain.append(f"setpts=PTS-STARTPTS+{start_s:.3f}/TB")
        filters.append(f"[{idx}:v]{','.join(ov_chain)}[ov{idx}]")
        nxt = f"base{idx}"
        filters.append(f"[{prev}][ov{idx}]overlay=x='{x_expr}':y='{y_expr}':enable='between(t,{start_s:.3f},{end_s:.3f})':shortest=0[{nxt}]")
        prev = nxt
    filters.append(f"[{prev}]format=yuv420p[vcomp]")
    cmd.extend(["-filter_complex", ";".join(filters), "-map", "[vcomp]", "-map", "0:a?", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "copy", str(out_video)])
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"V2 overlay composite failed: {res.stderr[-400:]}")
    return out_video, len(overlays)


def export_mlt_xml(
    render_plan: dict[str, Any],
    asset_resolver: dict[str, Path],
    out_mlt: Path,
    width: int = 1920,
    height: int = 1080,
    fps: float = 24.0,
    *,
    title: str | None = None,
) -> Path:
    """Serialize full multi-track render plan in strict MLT XML order (<profile> -> <producer>* -> <playlist>* -> <tractor>)."""
    root = ET.Element("mlt", LC_NUMERIC="C", version="7.0.0", title=str(title or render_plan.get("id", "narralume")))
    ET.SubElement(
        root,
        "profile",
        width=str(width),
        height=str(height),
        frame_rate_num=str(int(round(fps))),
        frame_rate_den="1",
        sample_aspect_num="1",
        sample_aspect_den="1",
        progressive="1",
        colorspace="709",
    )

    producers: list[ET.Element] = []
    playlists: list[ET.Element] = []
    p_idx = 0
    max_end_frame = 0
    track_entries: list[tuple[int, str, str]] = []
    ordered_tracks = sorted(render_plan.get("tracks", []), key=lambda t: t.get("order", 0), reverse=True)
    for trk in ordered_tracks:
        if trk.get("muted"):
            continue
        tkind = str(trk.get("kind") or "video")
        tid = str(trk.get("id", p_idx))
        pl = ET.Element("playlist", id=f"playlist_{tid}")
        ET.SubElement(pl, "property", name="narralume:track_kind").text = tkind
        cursor_f = 0
        entry_count = 0
        flat_clips = flatten_compound_clips(render_plan, list(trk.get("clips", [])))
        for c_i, clip in enumerate(sorted(flat_clips, key=lambda c: int(c.get("timeline_start_frame", 0)))):
            start_f = max(0, int(clip.get("timeline_start_frame", 0)))
            dur_f = max(1, int(clip.get("timeline_duration_frames", 72)))
            if start_f > cursor_f:
                ET.SubElement(pl, "blank", length=str(start_f - cursor_f))
                cursor_f = start_f

            if tkind == "subtitle":
                # Emit MLT dynamictext producer for subtitle track round-trip
                p_idx += 1
                pid = f"producer_{p_idx}"
                prod = ET.Element("producer", id=pid, **{"in": "0", "out": str(dur_f - 1)})
                ET.SubElement(prod, "property", name="length").text = str(dur_f)
                ET.SubElement(prod, "property", name="mlt_service").text = "color"
                ET.SubElement(prod, "property", name="resource").text = "0x00000000"
                f_txt = ET.SubElement(prod, "filter", id=f"sub_{p_idx}")
                ET.SubElement(f_txt, "property", name="mlt_service").text = "dynamictext"
                ET.SubElement(f_txt, "property", name="argument").text = str(clip.get("text") or clip.get("label") or "")
                producers.append(prod)
                ET.SubElement(pl, "entry", producer=pid, **{"in": "0", "out": str(dur_f - 1)})
                entry_count += 1
                cursor_f = start_f + dur_f
                max_end_frame = max(max_end_frame, cursor_f)
                continue

            p = asset_resolver.get(str(clip.get("asset_id", "")))
            if not p or not p.is_file():
                continue
            p_idx += 1
            pid = f"producer_{p_idx}"
            speed, is_rev = parse_clip_speed(clip)
            src_in = max(0, int(clip.get("source_pts", 0)))
            src_out = src_in + dur_f - 1
            prod = ET.Element("producer", id=pid, **{"in": "0", "out": str(src_out)})
            ET.SubElement(prod, "property", name="length").text = str(src_out + 1)
            if abs(speed - 1.0) > 0.005 or is_rev:
                ET.SubElement(prod, "property", name="mlt_service").text = "timewarp"
                ET.SubElement(prod, "property", name="warp_speed").text = f"{(-speed if is_rev else speed):.4f}"
                ET.SubElement(prod, "property", name="resource").text = f"{(-speed if is_rev else speed):.4f}:{p}"
            else:
                ET.SubElement(prod, "property", name="mlt_service").text = "avformat"
                ET.SubElement(prod, "property", name="resource").text = str(p)
                ET.SubElement(prod, "property", name="eof").text = "pause"

            # Per-clip visual effects, transform/PiP & audio envelope filters
            for e_idx, ef in enumerate(clip.get("effects") or []):
                ek = str(ef.get("type") if isinstance(ef, dict) else ef).lower().strip()
                if ek in EFFECT_FILTER_MAP:
                    ef_el = ET.SubElement(prod, "filter", id=f"ef_{p_idx}_{e_idx}")
                    ET.SubElement(ef_el, "property", name="mlt_service").text = f"avfilter.{ek}"
                    ET.SubElement(ef_el, "property", name="narralume:ffmpeg_expr").text = EFFECT_FILTER_MAP[ek]
            if clip.get("transform") or clip.get("pip"):
                tr_el = ET.SubElement(prod, "filter", id=f"affine_{p_idx}")
                ET.SubElement(tr_el, "property", name="mlt_service").text = "affine"
                ET.SubElement(tr_el, "property", name="narralume:transform_json").text = str(clip.get("transform") or {"pip": clip.get("pip")})
            if tkind == "audio":
                gain = float(clip.get("gain", 1.0) or 1.0)
                if abs(gain - 1.0) > 0.01:
                    vf = ET.SubElement(prod, "filter", id=f"vol_{p_idx}")
                    ET.SubElement(vf, "property", name="mlt_service").text = "volume"
                    ET.SubElement(vf, "property", name="level").text = f"{gain:.3f}"
                if float(clip.get("fade_in_s", 0.0) or 0.0) > 0:
                    fi = ET.SubElement(prod, "filter", id=f"fi_{p_idx}")
                    ET.SubElement(fi, "property", name="mlt_service").text = "fadeInVolume"
                    ET.SubElement(fi, "property", name="out").text = str(int(round(float(clip["fade_in_s"]) * fps)))
                if float(clip.get("fade_out_s", 0.0) or 0.0) > 0:
                    fo = ET.SubElement(prod, "filter", id=f"fo_{p_idx}")
                    ET.SubElement(fo, "property", name="mlt_service").text = "fadeOutVolume"
                    ET.SubElement(fo, "property", name="in").text = str(max(0, dur_f - int(round(float(clip["fade_out_s"]) * fps))))

            producers.append(prod)
            entry_el = ET.SubElement(pl, "entry", producer=pid, **{"in": str(src_in), "out": str(src_out)})
            if clip.get("transitions"):
                t0 = clip["transitions"][0]
                t_type = str(t0.get("type") if isinstance(t0, dict) else t0)
                t_frames = int(t0.get("duration_frames", 12)) if isinstance(t0, dict) else 12
                ET.SubElement(entry_el, "property", name="narralume:transition_out").text = f"{t_type}:{t_frames}"
            entry_count += 1
            cursor_f = start_f + dur_f
            max_end_frame = max(max_end_frame, cursor_f)

        playlists.append(pl)
        if entry_count > 0:
            track_idx = len(track_entries)
            track_entries.append((track_idx, tid, tkind))

    # Strict MLT top-down XML declaration order: 1. producers -> 2. playlists -> 3. tractor LAST!
    for prod in producers:
        root.append(prod)
    for pl in playlists:
        root.append(pl)

    tractor_attrs = {"id": "tractor0"}
    if max_end_frame > 0:
        tractor_attrs["in"] = "0"
        tractor_attrs["out"] = str(max_end_frame - 1)
    tractor = ET.SubElement(root, "tractor", **tractor_attrs)
    multitrack = ET.SubElement(tractor, "multitrack")
    for _, tid, _ in track_entries:
        ET.SubElement(multitrack, "track", producer=f"playlist_{tid}")

    # Global color grade / LUT filter on master tractor when configured
    g_color = render_plan.get("color_config") if isinstance(render_plan.get("color_config"), dict) else {}
    if g_color.get("lut_path") and Path(str(g_color["lut_path"])).is_file():
        flt = ET.SubElement(tractor, "filter", id="filter_global_lut3d")
        ET.SubElement(flt, "property", name="mlt_service").text = "avfilter.lut3d"
        ET.SubElement(flt, "property", name="av.file").text = str(g_color["lut_path"])

    # Emit MLT tractor transitions: frei0r.cairoblend for V2+ overlays, mix for audio tracks!
    base_video_idx = next((idx for idx, _, k in track_entries if k == "video"), 0)
    for idx, tid, tkind in track_entries:
        if idx == base_video_idx:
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
