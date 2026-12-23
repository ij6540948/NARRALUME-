"""Deterministic Brand Kit, Typography, Title Cards, Dynamic Charts/Diagrams & Product Callout Renderer (A13-01..12).

CRITICAL DESIGN RULE:
- Logos, titles, typography, charts, and product specs are ALWAYS rendered deterministically as crisp RGBA PNG overlays
  composited cleanly onto the timeline — NEVER distorted by diffusion generators!
- All colors, fonts, layouts, and motion templates are fully data-driven & user-extensible (ZERO hardcoded brand lock-in).
"""
from __future__ import annotations

import io
from pathlib import Path
from typing import Any

from PIL import Image, ImageDraw, ImageFont

DEFAULT_MOTION_TEMPLATES: list[dict[str, Any]] = [
    {
        "id": "tpl-title-cinematic",
        "name": "电影极简主标题卡",
        "kind": "title_card",
        "animation": "fade_slide_up",
        "duration_s": 3.0,
        "defaults": {"title": "主标题", "subtitle": "副标题说明", "position": "center", "opacity": 0.96},
    },
    {
        "id": "tpl-lower-third",
        "name": "人物 / 品牌下三分之一名条",
        "kind": "dynamic_text",
        "animation": "slide_left",
        "duration_s": 4.0,
        "defaults": {"title": "角色 / 嘉宾姓名", "subtitle": "身份或地点标注", "position": "bottom_left", "opacity": 0.94},
    },
    {
        "id": "tpl-logo-watermark",
        "name": "精确品牌 Logo 角落浮层",
        "kind": "logo_overlay",
        "animation": "fade_in",
        "duration_s": 6.0,
        "defaults": {"position": "top_right", "scale": 0.16, "opacity": 0.92},
    },
    {
        "id": "tpl-product-callout",
        "name": "商品卖点与价格动效浮窗",
        "kind": "product_showcase",
        "animation": "zoom_in",
        "duration_s": 4.0,
        "defaults": {"title": "核心商品名称", "subtitle": "核心卖点 · 材质 / 工艺", "badge": "新品首发", "position": "bottom_right"},
    },
    {
        "id": "tpl-chart-bar",
        "name": "动态数据柱状图叠层",
        "kind": "dynamic_chart",
        "animation": "fade_in",
        "duration_s": 4.0,
        "defaults": {"title": "核心数据对比", "data": [{"label": "Q1", "value": 42}, {"label": "Q2", "value": 68}, {"label": "Q3", "value": 95}], "position": "center_right"},
    },
    {
        "id": "tpl-diagram-flow",
        "name": "步骤流程示意图叠层",
        "kind": "dynamic_diagram",
        "animation": "fade_in",
        "duration_s": 4.0,
        "defaults": {"title": "核心流程示意", "steps": ["步骤一", "步骤二", "步骤三"], "position": "bottom_center"},
    },
]


def _hex_to_rgba(color: str, alpha: int = 255) -> tuple[int, int, int, int]:
    c = (color or "#5B6BFF").strip().lstrip("#")
    if len(c) == 3:
        c = "".join(ch * 2 for ch in c)
    if len(c) != 6:
        return (91, 107, 255, alpha)
    try:
        return (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16), alpha)
    except ValueError:
        return (91, 107, 255, alpha)


def _load_font(size: int, font_family: str | None = None) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates: list[str] = []
    if font_family and Path(font_family).is_file():
        candidates.append(font_family)
    candidates.extend([
        "C:/Windows/Fonts/msyhbd.ttc",
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simhei.ttf",
        "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ])
    for fp in candidates:
        if Path(fp).is_file():
            try:
                return ImageFont.truetype(fp, size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def render_brand_graphic_png(
    kind: str,
    payload: dict[str, Any],
    *,
    width: int = 1920,
    height: int = 1080,
    primary_color: str = "#5B6BFF",
    secondary_color: str = "#17181B",
    accent_color: str = "#34D399",
    font_family: str | None = None,
) -> bytes:
    """Deterministically render crisp transparent RGBA PNG for title cards, lower-thirds, product cards, charts, or diagrams."""
    canvas = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    p_rgba = _hex_to_rgba(primary_color, 240)
    s_rgba = _hex_to_rgba(secondary_color, 215)
    a_rgba = _hex_to_rgba(accent_color, 240)
    white = (245, 247, 250, 255)
    muted = (195, 202, 216, 235)

    title = str(payload.get("title") or "NARRALUME 叙光")
    subtitle = str(payload.get("subtitle") or "")
    badge = str(payload.get("badge") or "")
    scale = width / 1920.0
    f_title = _load_font(max(24, int(56 * scale)), font_family)
    f_sub = _load_font(max(16, int(28 * scale)), font_family)
    f_small = _load_font(max(14, int(22 * scale)), font_family)

    if kind == "title_card":
        box_w, box_h = int(width * 0.62), int(height * 0.26)
        x0, y0 = (width - box_w) // 2, (height - box_h) // 2
        draw.rounded_rectangle([x0, y0, x0 + box_w, y0 + box_h], radius=int(24 * scale), fill=s_rgba, outline=p_rgba, width=max(2, int(3 * scale)))
        draw.rectangle([x0 + int(36 * scale), y0 + int(36 * scale), x0 + int(44 * scale), y0 + box_h - int(36 * scale)], fill=p_rgba)
        draw.text((x0 + int(72 * scale), y0 + int(48 * scale)), title, fill=white, font=f_title)
        if subtitle:
            draw.text((x0 + int(72 * scale), y0 + int(132 * scale)), subtitle, fill=muted, font=f_sub)
    elif kind == "dynamic_chart":
        data = payload.get("data") or [{"label": "A", "value": 45}, {"label": "B", "value": 72}, {"label": "C", "value": 96}]
        box_w, box_h = int(width * 0.42), int(height * 0.44)
        x0, y0 = width - box_w - int(72 * scale), (height - box_h) // 2
        draw.rounded_rectangle([x0, y0, x0 + box_w, y0 + box_h], radius=int(20 * scale), fill=s_rgba, outline=p_rgba, width=max(2, int(2 * scale)))
        draw.text((x0 + int(32 * scale), y0 + int(28 * scale)), title, fill=white, font=f_sub)
        vals = [max(1.0, float(d.get("value", 0))) for d in data if isinstance(d, dict)]
        max_v = max(vals) if vals else 100.0
        chart_top = y0 + int(92 * scale)
        chart_bot = y0 + box_h - int(64 * scale)
        bar_area_w = box_w - int(80 * scale)
        n = max(1, len(data))
        slot_w = bar_area_w // n
        for idx, item in enumerate(data):
            if not isinstance(item, dict):
                continue
            val = float(item.get("value", 0))
            lbl = str(item.get("label", f"#{idx + 1}"))
            bar_h = int((chart_bot - chart_top) * max(0.05, min(1.0, val / max_v)))
            bx0 = x0 + int(40 * scale) + idx * slot_w + int(12 * scale)
            bx1 = bx0 + max(int(24 * scale), slot_w - int(28 * scale))
            by0 = chart_bot - bar_h
            draw.rounded_rectangle([bx0, by0, bx1, chart_bot], radius=int(8 * scale), fill=a_rgba if idx == n - 1 else p_rgba)
            draw.text((bx0, by0 - int(30 * scale)), f"{val:g}", fill=white, font=f_small)
            draw.text((bx0, chart_bot + int(12 * scale)), lbl, fill=muted, font=f_small)
    elif kind == "dynamic_diagram":
        steps = [str(s) for s in (payload.get("steps") or ["阶段一", "阶段二", "阶段三"])][:5]
        box_w, box_h = int(width * 0.78), int(height * 0.20)
        x0, y0 = (width - box_w) // 2, height - box_h - int(72 * scale)
        draw.rounded_rectangle([x0, y0, x0 + box_w, y0 + box_h], radius=int(18 * scale), fill=s_rgba, outline=p_rgba, width=2)
        draw.text((x0 + int(28 * scale), y0 + int(18 * scale)), title, fill=white, font=f_small)
        n = max(1, len(steps))
        node_w = int((box_w - int(80 * scale) - (n - 1) * int(40 * scale)) / n)
        for i, st in enumerate(steps):
            nx0 = x0 + int(40 * scale) + i * (node_w + int(40 * scale))
            ny0 = y0 + int(68 * scale)
            ny1 = y0 + box_h - int(28 * scale)
            draw.rounded_rectangle([nx0, ny0, nx0 + node_w, ny1], radius=int(12 * scale), fill=p_rgba if i == 0 else (40, 44, 56, 235), outline=a_rgba if i == n - 1 else p_rgba, width=2)
            draw.text((nx0 + int(16 * scale), ny0 + int(20 * scale)), f"{i + 1}. {st}", fill=white, font=f_small)
            if i < n - 1:
                ay = (ny0 + ny1) // 2
                draw.line([nx0 + node_w + 4, ay, nx0 + node_w + int(36 * scale), ay], fill=a_rgba, width=3)
    elif kind == "product_showcase":
        box_w, box_h = int(width * 0.34), int(height * 0.22)
        x0, y0 = width - box_w - int(64 * scale), height - box_h - int(84 * scale)
        draw.rounded_rectangle([x0, y0, x0 + box_w, y0 + box_h], radius=int(20 * scale), fill=s_rgba, outline=a_rgba, width=3)
        if badge:
            draw.rounded_rectangle([x0 + int(24 * scale), y0 + int(20 * scale), x0 + int(170 * scale), y0 + int(56 * scale)], radius=int(14 * scale), fill=a_rgba)
            draw.text((x0 + int(38 * scale), y0 + int(24 * scale)), badge, fill=(18, 20, 24, 255), font=f_small)
        draw.text((x0 + int(24 * scale), y0 + int(74 * scale)), title, fill=white, font=f_sub)
        if subtitle:
            draw.text((x0 + int(24 * scale), y0 + int(124 * scale)), subtitle, fill=muted, font=f_small)
    else:
        # Lower-third / dynamic text banner
        box_w, box_h = int(width * 0.44), int(height * 0.16)
        x0, y0 = int(72 * scale), height - box_h - int(84 * scale)
        draw.rounded_rectangle([x0, y0, x0 + box_w, y0 + box_h], radius=int(16 * scale), fill=s_rgba)
        draw.rectangle([x0, y0 + int(16 * scale), x0 + int(10 * scale), y0 + box_h - int(16 * scale)], fill=p_rgba)
        draw.text((x0 + int(30 * scale), y0 + int(26 * scale)), title, fill=white, font=f_sub)
        if subtitle:
            draw.text((x0 + int(30 * scale), y0 + int(78 * scale)), subtitle, fill=muted, font=f_small)

    buf = io.BytesIO()
    canvas.save(buf, format="PNG")
    return buf.getvalue()
