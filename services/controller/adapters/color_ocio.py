"""OpenColorIO (ASWF OCIO 2.6) color pipeline adapter & FFmpeg/MLT filter generator."""
from __future__ import annotations

from pathlib import Path
from typing import Any

import PyOpenColorIO as ocio

BUILTIN_OCIO_CONFIG = "cg-config-latest"

COLOR_SPACES: dict[str, dict[str, Any]] = {
    "Rec.709": {
        "id": "Rec.709",
        "ocio_name": "Rec.1886 Rec.709 - Display",
        "ocio_display": "Rec.1886 Rec.709 - Display",
        "ffmpeg_primaries": "bt709",
        "ffmpeg_trc": "bt709",
        "ffmpeg_space": "bt709",
        "mlt_colorspace": "709",
        "label": "Rec.709 (SDR 电视/网络标准)",
    },
    "ACEScg": {
        "id": "ACEScg",
        "ocio_name": "ACEScg",
        "ocio_display": "sRGB - Display",
        "ffmpeg_primaries": "bt709",
        "ffmpeg_trc": "linear",
        "ffmpeg_space": "bt709",
        "mlt_colorspace": "709",
        "label": "ACEScg (场景线性影视工作空间)",
    },
    "sRGB": {
        "id": "sRGB",
        "ocio_name": "sRGB Encoded Rec.709 (sRGB)",
        "ocio_display": "sRGB - Display",
        "ffmpeg_primaries": "bt709",
        "ffmpeg_trc": "iec61966-2-1",
        "ffmpeg_space": "bt709",
        "mlt_colorspace": "709",
        "label": "sRGB (桌面与网页标准)",
    },
    "Rec.2020": {
        "id": "Rec.2020",
        "ocio_name": "Linear Rec.2020",
        "ocio_display": "Rec.2100-PQ - Display",
        "ffmpeg_primaries": "bt2020",
        "ffmpeg_trc": "bt2020-10",
        "ffmpeg_space": "bt2020nc",
        "mlt_colorspace": "2020",
        "label": "Rec.2020 (超高清广色域)",
    },
}

_ALLOWED_LUT_EXTS = {".cube", ".3dl", ".clf", ".ctf", ".spi1d", ".spi3d", ".lut"}


def default_pipeline() -> dict[str, Any]:
    return {
        "working_space": "ACEScg",
        "input_space": "sRGB",
        "display_space": "Rec.709",
        "view_transform": "ACES 2.0 - SDR 100 nits (Rec.709)",
        "lut_path": "",
        "lut_intensity": 1.0,
        "ocio_config_path": "",
    }


def load_ocio_config(ocio_config_path: str = "") -> tuple[ocio.Config, str]:
    """Load and validate an Academy Software Foundation OpenColorIO v2 configuration."""
    raw = (ocio_config_path or "").strip()
    if raw:
        p = Path(raw)
        if not p.is_file():
            raise ValueError(f"OCIO 配置文件不存在：{raw}")
        cfg = ocio.Config.CreateFromFile(str(p))
        cfg.validate()
        return cfg, str(p)
    cfg = ocio.Config.CreateFromBuiltinConfig(BUILTIN_OCIO_CONFIG)
    cfg.validate()
    return cfg, f"ocio://{BUILTIN_OCIO_CONFIG}"


def _resolve_space_name(cfg: ocio.Config, space_id: str) -> str:
    if space_id not in COLOR_SPACES:
        raise ValueError(f"不支持的色彩空间：{space_id}（可选：{', '.join(COLOR_SPACES)}）")
    canonical = COLOR_SPACES[space_id]["ocio_name"]
    if cfg.getColorSpace(canonical) is not None:
        return canonical
    if cfg.getColorSpace(space_id) is not None:
        return space_id
    raise ValueError(f"当前 OCIO 配置中未定义色彩空间：{space_id}")


def build_ffmpeg_filters(pipeline: dict[str, Any]) -> list[str]:
    """Build Shotcut/FFmpeg colorspace, zscale and lut3d filter expressions."""
    src = COLOR_SPACES[pipeline["input_space"]]
    dst = COLOR_SPACES[pipeline["display_space"]]
    filters: list[str] = []
    if src["id"] != dst["id"] or pipeline["working_space"] != dst["id"]:
        filters.append(
            f"zscale=pin={src['ffmpeg_primaries']}:tin={src['ffmpeg_trc']}:min={src['ffmpeg_space']}:"
            f"p={dst['ffmpeg_primaries']}:t={dst['ffmpeg_trc']}:m={dst['ffmpeg_space']}"
        )
        filters.append(
            f"colorspace=all={dst['ffmpeg_space']}:iall={src['ffmpeg_space']}:fast=0"
        )
    lut_path = str(pipeline.get("lut_path") or "").strip()
    if lut_path:
        escaped = lut_path.replace("\\", "/").replace(":", "\\:")
        filters.append(f"lut3d=file='{escaped}':interp=tetrahedral")
    return filters


def mlt_color_params(pipeline: dict[str, Any] | None) -> dict[str, Any]:
    """Build MLT profile colorspace & avfilter specs from a validated color pipeline."""
    if not pipeline:
        return {"colorspace": "709", "filters": []}
    merged = {**default_pipeline(), **pipeline}
    src_id = merged.get("input_space", "sRGB")
    dst_id = merged.get("display_space", "Rec.709")
    work_id = merged.get("working_space", "ACEScg")
    if src_id not in COLOR_SPACES or dst_id not in COLOR_SPACES or work_id not in COLOR_SPACES:
        return {"colorspace": "709", "filters": []}
    src, dst = COLOR_SPACES[src_id], COLOR_SPACES[dst_id]
    filters: list[dict[str, Any]] = []
    if src_id != dst_id or work_id != dst_id:
        filters.append(
            {
                "mlt_service": "avfilter.colorspace",
                "av.all": dst["ffmpeg_space"],
                "av.iall": src["ffmpeg_space"],
                "av.primaries": dst["ffmpeg_primaries"],
                "av.trc": dst["ffmpeg_trc"],
            }
        )
    lut_path = str(merged.get("lut_path") or "").strip()
    if lut_path:
        filters.append(
            {
                "mlt_service": "avfilter.lut3d",
                "av.file": lut_path.replace("\\", "/"),
                "av.interp": "tetrahedral",
            }
        )
    return {
        "colorspace": dst["mlt_colorspace"],
        "working_space": work_id,
        "input_space": src_id,
        "display_space": dst_id,
        "lut_path": lut_path,
        "filters": filters,
    }


def validate_color_pipeline(spec: dict[str, Any], *, require_lut_file: bool = False) -> dict[str, Any]:
    """Validate pipeline via real PyOpenColorIO transforms and compute FFmpeg/MLT export params."""
    merged = {**default_pipeline(), **(spec or {})}
    cfg, config_source = load_ocio_config(str(merged.get("ocio_config_path") or ""))
    in_name = _resolve_space_name(cfg, str(merged["input_space"]))
    work_name = _resolve_space_name(cfg, str(merged["working_space"]))
    disp_name = _resolve_space_name(cfg, str(merged["display_space"]))

    # Construct real OpenColorIO processors to verify mathematical transform validity
    in_to_work = cfg.getProcessor(in_name, work_name)
    work_to_disp = cfg.getProcessor(work_name, disp_name)
    sample_rgb = [0.18, 0.18, 0.18]
    cpu_in = in_to_work.getDefaultCPUProcessor()
    cpu_out = work_to_disp.getDefaultCPUProcessor()
    mid_rgb = list(cpu_in.applyRGB(sample_rgb))
    out_rgb = list(cpu_out.applyRGB(mid_rgb))

    lut_path = str(merged.get("lut_path") or "").strip()
    lut_valid = True
    if lut_path:
        lp = Path(lut_path)
        if lp.suffix.lower() not in _ALLOWED_LUT_EXTS:
            raise ValueError(f"不支持的 LUT 文件格式：{lp.suffix or '无后缀'}（支持 {', '.join(sorted(_ALLOWED_LUT_EXTS))}）")
        if require_lut_file and not lp.is_file():
            raise ValueError(f"LUT 文件不存在：{lut_path}")
        if lp.is_file():
            ft = ocio.FileTransform(src=str(lp))
            ft.validate()
            cfg.getProcessor(ft)
    intensity = max(0.0, min(1.0, float(merged.get("lut_intensity", 1.0))))
    merged["lut_intensity"] = intensity

    return {
        **merged,
        "engine": "OpenColorIO",
        "ocio_version": ocio.GetVersion(),
        "ocio_config_source": config_source,
        "ocio_config_valid": True,
        "ocio_resolved_spaces": {"input": in_name, "working": work_name, "display": disp_name},
        "lut_valid": lut_valid,
        "sample_midgray_check": [round(float(v), 5) for v in out_rgb],
        "ffmpeg_filters": build_ffmpeg_filters(merged),
        "mlt_params": mlt_color_params(merged),
    }


def serialize_ocio_config(spec: dict[str, Any]) -> str:
    """Serialize a validated OCIO v2 configuration string with updated scene_linear role."""
    validated = validate_color_pipeline(spec)
    cfg, _ = load_ocio_config(str(validated.get("ocio_config_path") or ""))
    cfg.setRole(ocio.ROLE_SCENE_LINEAR, validated["ocio_resolved_spaces"]["working"])
    cfg.setRole(ocio.ROLE_DEFAULT, validated["ocio_resolved_spaces"]["input"])
    cfg.validate()
    return cfg.serialize()
