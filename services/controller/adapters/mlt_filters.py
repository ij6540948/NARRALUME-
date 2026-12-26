"""Real Shotcut MLT avfilter / color / dialogue-EQ / music-ducking & OCIO LUT serializer helpers."""
from __future__ import annotations

import math
import xml.etree.ElementTree as ET
from pathlib import Path
from typing import Any


def linear_gain_to_db(gain: float) -> float:
    g = max(0.0, min(4.0, float(gain)))
    return -70.0 if g <= 0.0003 else max(-70.0, min(12.0, 20.0 * math.log10(g)))


def attach_audio_volume_and_fades(prod: ET.Element, pid: str, gain: float, fade_in_s: float, fade_out_s: float, src_in: int, src_out: int, fps: float) -> None:
    base_db = linear_gain_to_db(gain) if abs(gain - 1.0) > 0.01 else 0.0
    fi_f, fo_f = max(0, int(round(max(0.0, fade_in_s) * fps))), max(0, int(round(max(0.0, fade_out_s) * fps)))
    if fi_f > 0 or fo_f > 0:
        kf: dict[int, float] = {src_in: -70.0, min(src_out, src_in + fi_f): base_db} if fi_f > 0 else {src_in: base_db}
        if fo_f > 0:
            fo_start = max(src_in, src_out - fo_f)
            if fo_start > src_in and fo_start not in kf:
                kf[fo_start] = base_db
            kf[src_out] = -70.0
        vf = ET.SubElement(prod, "filter", id=f"vol_{pid}")
        ET.SubElement(vf, "property", name="mlt_service").text = "volume"
        ET.SubElement(vf, "property", name="level").text = ";".join(f"{fr}={val:.2f}" for fr, val in sorted(kf.items()))
    elif abs(gain - 1.0) > 0.01:
        vf = ET.SubElement(prod, "filter", id=f"vol_{pid}")
        ET.SubElement(vf, "property", name="mlt_service").text = "volume"
        ET.SubElement(vf, "property", name="level").text = f"{base_db:.2f}"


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


def _compile_animation_preset_keyframes(
    anim: str, x0: int, y0: int, ow: int, oh: int, scale: float, op0: int, width: int, height: int, fps: float, dur_f: int
) -> str | None:
    """Compile brand motion presets into official MLT property animation keyframes (`0=...;in_f=...`)."""
    a = (anim or "").strip().lower()
    if a in {"", "none", "static"}:
        return None
    in_f = max(4, min(int(round(fps * 0.6)), max(6, dur_f // 3)))
    end_f = max(in_f + 1, dur_f - 1)
    if a == "fade_in":
        return f"0={x0}/{y0}:{ow}x{oh}:0;{in_f}={x0}/{y0}:{ow}x{oh}:{op0};{end_f}={x0}/{y0}:{ow}x{oh}:{op0}"
    if a == "fade_in_out":
        out_f = max(in_f + 1, end_f - in_f)
        return f"0={x0}/{y0}:{ow}x{oh}:0;{in_f}={x0}/{y0}:{ow}x{oh}:{op0};{out_f}={x0}/{y0}:{ow}x{oh}:{op0};{end_f}={x0}/{y0}:{ow}x{oh}:0"
    if a in {"fade_slide_up", "slide_up"}:
        sy = y0 + max(24, int(round(height * 0.12)))
        return f"0={x0}/{sy}:{ow}x{oh}:0;{in_f}={x0}/{y0}:{ow}x{oh}:{op0};{end_f}={x0}/{y0}:{ow}x{oh}:{op0}"
    if a == "slide_left":
        sx = x0 + max(48, int(round(width * 0.22)))
        return f"0={sx}/{y0}:{ow}x{oh}:0;{in_f}={x0}/{y0}:{ow}x{oh}:{op0};{end_f}={x0}/{y0}:{ow}x{oh}:{op0}"
    if a == "slide_right":
        sx = x0 - max(48, int(round(width * 0.22)))
        return f"0={sx}/{y0}:{ow}x{oh}:0;{in_f}={x0}/{y0}:{ow}x{oh}:{op0};{end_f}={x0}/{y0}:{ow}x{oh}:{op0}"
    if a in {"zoom_in", "scale_pop"}:
        zs = max(0.2, scale * 0.72)
        zw, zh = max(16, int(round(width * zs))), max(16, int(round(height * zs)))
        zx, zy = x0 + (ow - zw) // 2, y0 + (oh - zh) // 2
        return f"0={zx}/{zy}:{zw}x{zh}:0;{in_f}={x0}/{y0}:{ow}x{oh}:{op0};{end_f}={x0}/{y0}:{ow}x{oh}:{op0}"
    return f"0={x0}/{y0}:{ow}x{oh}:0;{in_f}={x0}/{y0}:{ow}x{oh}:{op0}"


def affine_geometry_str(clip: dict[str, Any], width: int, height: int, fps: float) -> str:
    tr = clip.get("transform") or {}
    pip = str(clip.get("pip") or tr.get("pip") or "").lower()
    scale = max(0.05, min(2.0, float(tr.get("scale", 0.35 if pip else 1.0))))
    ow, oh = max(16, int(tr.get("width") or round(width * scale))), max(16, int(tr.get("height") or round(height * scale)))
    x0 = width - ow - 24 if pip in {"tr", "br", "pip_tr", "pip_br"} else (24 if pip in {"tl", "bl", "pip_tl", "pip_bl"} else int(tr.get("x", 0)))
    y0 = height - oh - 24 if pip in {"bl", "br", "pip_bl", "pip_br"} else (24 if pip in {"tl", "tr", "pip_tl", "pip_tr"} else int(tr.get("y", 0)))
    op0 = int(round(max(0.0, min(1.0, float(tr.get("opacity", 1.0)))) * 100))
    kfs = [k for k in (clip.get("keyframes") or []) if isinstance(k, dict)]
    if not kfs:
        anim = str(tr.get("animation") or clip.get("animation") or "none")
        dur_f = max(12, int(clip.get("timeline_duration_frames") or round(fps * 3)))
        if (anim_geom := _compile_animation_preset_keyframes(anim, x0, y0, ow, oh, scale, op0, width, height, fps, dur_f)):
            return anim_geom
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
    cur_x, cur_y, cur_sc, cur_op = float(x0), float(y0), float(scale), float(op0) / 100.0
    for fr in sorted(by_f):
        vals = by_f[fr]
        if "x" in vals:
            cur_x = vals["x"]
        if "y" in vals:
            cur_y = vals["y"]
        if "scale" in vals:
            cur_sc = max(0.05, min(2.0, vals["scale"]))
        if "opacity" in vals:
            cur_op = max(0.0, min(1.0, vals["opacity"]))
        parts.append(f"{fr}={int(round(cur_x))}/{int(round(cur_y))}:{max(16, int(round(width * cur_sc)))}x{max(16, int(round(height * cur_sc)))}:{int(round(cur_op * 100))}")
    return ";".join(parts)


_FFMPEG_POSITIONAL_PARAMS: dict[str, tuple[str, ...]] = {
    "colorchannelmixer": ("rr", "rg", "rb", "ra", "gr", "gg", "gb", "ga", "br", "bg", "bb", "ba", "ar", "ag", "ab", "aa"),
    "unsharp": ("luma_msize_x", "luma_msize_y", "luma_amount", "chroma_msize_x", "chroma_msize_y", "chroma_amount", "alpha_msize_x", "alpha_msize_y", "alpha_amount"),
    "vignette": ("angle", "x0", "y0", "mode", "eval", "dither", "aspect"),
    "hqdn3d": ("luma_spatial", "chroma_spatial", "luma_tmp", "chroma_tmp"),
    "gblur": ("sigma", "steps", "planes", "sigmaV"),
    "eq": ("contrast", "brightness", "saturation", "gamma", "gamma_r", "gamma_g", "gamma_b", "gamma_weight", "eval"),
    "hue": ("h", "s", "H", "b"),
}


def _parse_ffmpeg_filter_chain(expr: str) -> list[tuple[str, dict[str, str]]]:
    """Parse an FFmpeg filter expression like `hue=s=0,eq=contrast=1.18` or positional `unsharp=5:5:1.0` into (filter, params)."""
    chain: list[tuple[str, dict[str, str]]] = []
    for seg in str(expr or "").split(","):
        s = seg.strip()
        if not s:
            continue
        if "=" not in s:
            chain.append((s, {}))
            continue
        name, rest = s.split("=", 1)
        fname = name.strip()
        pos_names = _FFMPEG_POSITIONAL_PARAMS.get(fname, ())
        params: dict[str, str] = {}
        pos_idx = 0
        for tok in rest.split(":"):
            if "=" in tok:
                k, v = tok.split("=", 1)
                params[k.strip()] = v.strip()
            elif tok.strip():
                key = pos_names[pos_idx] if pos_idx < len(pos_names) else f"pos_{pos_idx}"
                params[key] = tok.strip()
                pos_idx += 1
        chain.append((fname, params))
    return chain


def attach_real_mlt_effects(
    parent: ET.Element,
    effects: list[Any],
    effect_map: dict[str, Any],
    pid: str,
) -> int:
    """Emit genuine Shotcut MLT `avfilter.<real_name>` nodes with `av.*` properties from `studio_settings.json`."""
    attached = 0
    for e_idx, ef in enumerate(effects or []):
        ek = str(ef.get("type") if isinstance(ef, dict) else ef).lower().strip()
        raw_expr = effect_map.get(ek)
        if not raw_expr:
            continue
        if isinstance(raw_expr, dict) and raw_expr.get("service"):
            flt = ET.SubElement(parent, "filter", id=f"ef_{pid}_{e_idx}")
            ET.SubElement(flt, "property", name="mlt_service").text = str(raw_expr["service"])
            for k, v in (raw_expr.get("params") or {}).items():
                ET.SubElement(flt, "property", name=str(k)).text = str(v)
            attached += 1
            continue
        for c_idx, (fname, fparams) in enumerate(_parse_ffmpeg_filter_chain(str(raw_expr))):
            flt = ET.SubElement(parent, "filter", id=f"ef_{pid}_{e_idx}_{c_idx}")
            ET.SubElement(flt, "property", name="mlt_service").text = f"avfilter.{fname}"
            for k, v in fparams.items():
                if not k.startswith("pos_"):
                    ET.SubElement(flt, "property", name=f"av.{k}").text = v
            attached += 1
    return attached


def maybe_bake_ocio_lut(color_cfg: dict[str, Any] | None, out_dir: Path) -> Path | None:
    """When PyOpenColorIO is installed and color_cfg specifies a transform without an explicit .cube, generate a real 3D LUT."""
    if not isinstance(color_cfg, dict):
        return None
    explicit = color_cfg.get("lut_path")
    if isinstance(explicit, str) and explicit.strip() and Path(explicit).is_file():
        return Path(explicit)
    src_sp = str(color_cfg.get("working_space") or "").strip()
    dst_sp = str(color_cfg.get("output_space") or "").strip()
    if not src_sp or not dst_sp or src_sp == dst_sp:
        return None
    try:
        import PyOpenColorIO as ocio  # type: ignore

        cfg = ocio.Config.CreateFromBuiltinConfig("cg-config-v2.1.0_aces-v1.3_ocio-v2.3")
        proc = cfg.getProcessor(src_sp, dst_sp).getDefaultCPUProcessor()
        size = 17
        out_cube = out_dir / f"ocio_{src_sp.replace(' ', '_')}_to_{dst_sp.replace(' ', '_')}.cube"
        out_cube.parent.mkdir(parents=True, exist_ok=True)
        lines = [f"# Generated via PyOpenColorIO ({src_sp} -> {dst_sp})", f"LUT_3D_SIZE {size}"]
        for b in range(size):
            for g in range(size):
                for r in range(size):
                    rgb = [r / (size - 1), g / (size - 1), b / (size - 1)]
                    proc.applyRGB(rgb)
                    lines.append(f"{rgb[0]:.6f} {rgb[1]:.6f} {rgb[2]:.6f}")
        out_cube.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return out_cube
    except Exception:
        return None


def attach_color_filters(parent: ET.Element, color_cfg: dict[str, Any] | None, prefix: str, out_dir: Path | None = None) -> None:
    if not isinstance(color_cfg, dict):
        return
    exp, con, sat = float(color_cfg.get("exposure", 0.0) or 0.0), float(color_cfg.get("contrast", 0.0) or 0.0), float(color_cfg.get("saturation", 0.0) or 0.0)
    hl, sh = float(color_cfg.get("highlights", 0.0) or 0.0), float(color_cfg.get("shadows", 0.0) or 0.0)
    if abs(exp) > 0.005 or abs(con) > 0.005 or abs(sat) > 0.005:
        flt = ET.SubElement(parent, "filter", id=f"{prefix}_eq")
        for k, v in (("mlt_service", "avfilter.eq"), ("av.brightness", f"{max(-0.5, min(0.5, exp * 0.25)):.3f}"), ("av.contrast", f"{max(0.5, min(2.0, 1.0 + con * 0.5)):.3f}"), ("av.saturation", f"{max(0.0, min(2.5, 1.0 + sat)):.3f}")):
            ET.SubElement(flt, "property", name=k).text = v
    if abs(hl) > 0.005 or abs(sh) > 0.005:
        cb = ET.SubElement(parent, "filter", id=f"{prefix}_tonal")
        ET.SubElement(cb, "property", name="mlt_service").text = "avfilter.colorbalance"
        if abs(sh) > 0.005:
            sv = f"{max(-0.5, min(0.5, sh * 0.35)):.3f}"
            for ch in ("av.rs", "av.gs", "av.bs"):
                ET.SubElement(cb, "property", name=ch).text = sv
        if abs(hl) > 0.005:
            hv = f"{max(-0.5, min(0.5, hl * 0.35)):.3f}"
            for ch in ("av.rh", "av.gh", "av.bh"):
                ET.SubElement(cb, "property", name=ch).text = hv
    lut_path = maybe_bake_ocio_lut(color_cfg, out_dir) if out_dir else (Path(str(color_cfg.get("lut_path"))) if color_cfg.get("lut_path") else None)
    if lut_path and lut_path.is_file():
        flt = ET.SubElement(parent, "filter", id=f"{prefix}_lut3d")
        ET.SubElement(flt, "property", name="mlt_service").text = "avfilter.lut3d"
        ET.SubElement(flt, "property", name="av.file").text = str(lut_path)
    out_space = str(color_cfg.get("output_space") or color_cfg.get("color_space") or "").strip().lower()
    if out_space and not (lut_path and lut_path.is_file()) and out_space not in {"rec.709", "rec709", "bt709", "709"}:
        cs = ET.SubElement(parent, "filter", id=f"{prefix}_colorspace")
        ET.SubElement(cs, "property", name="mlt_service").text = "avfilter.colorspace"
        k_cs, v_cs = ("av.primaries", "smpte432") if "p3" in out_space else ("av.all", "bt2020" if "2020" in out_space else ("bt470bg" if "601" in out_space else "bt709"))
        ET.SubElement(cs, "property", name=k_cs).text = v_cs


def attach_dialogue_eq_and_ducking(pl: ET.Element, tid: str, tkind: str, trk_name: str, dialogue_windows: list[tuple[int, int]], duck_db: float = -10.0, *, enable_eq: bool = True, enable_ducking: bool = True) -> tuple[bool, bool]:
    """Attach genuine MLT dialogue voice clarity EQ on A1 and frame-keyframed ducking envelope on A2 music."""
    if tkind != "audio":
        return False, False
    uid = tid.upper()
    is_dialogue, is_music = (uid == "A1" or "对话" in trk_name or "人声" in trk_name), (uid == "A2" or "音乐" in trk_name or "bgm" in trk_name.lower())
    eq_applied, duck_applied = False, False
    if is_dialogue and enable_eq:
        hp = ET.SubElement(pl, "filter", id=f"eq_hp_{tid}")
        ET.SubElement(hp, "property", name="mlt_service").text = "avfilter.highpass"
        ET.SubElement(hp, "property", name="av.f").text = "85"
        comp = ET.SubElement(pl, "filter", id=f"eq_comp_{tid}")
        for k, v in (("mlt_service", "avfilter.acompressor"), ("av.threshold", "0.125"), ("av.ratio", "3")):
            ET.SubElement(comp, "property", name=k).text = v
        eq_applied = True
    if is_music and enable_ducking and dialogue_windows:
        # Keyframed MLT volume envelope dipping music smoothly during dialogue windows
        pts: list[str] = ["0=0"]
        ramp = 6
        for st, en in sorted(dialogue_windows):
            pre = max(0, st - ramp)
            pts.append(f"{pre}=0")
            pts.append(f"{st}={duck_db:.1f}")
            pts.append(f"{en}={duck_db:.1f}")
            pts.append(f"{en + ramp}=0")
        dk = ET.SubElement(pl, "filter", id=f"duck_{tid}")
        ET.SubElement(dk, "property", name="mlt_service").text = "volume"
        ET.SubElement(dk, "property", name="level").text = ";".join(pts)
        duck_applied = True
    return eq_applied, duck_applied
