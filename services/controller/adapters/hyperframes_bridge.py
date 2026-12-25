"""Hyperframes structured motion-graphics bridge (title_card, lower_third, data_chart).

Generates a canonical heygen-com/hyperframes HTML/CSS/JSON composition package so text and charts
are never hallucinated by diffusion models. Uses the `hyperframes` CLI when installed, and renders
crisp vector-typography PNG + playable H.264 MP4 via Pillow + FFmpeg when CLI is absent locally.
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import uuid
from pathlib import Path
from typing import Any

from jinja2 import Environment
from PIL import Image, ImageDraw, ImageFont

from adapters.media_engine import find_ffmpeg_binary, probe_media

_JINJA = Environment(autoescape=True)

_HTML_TEMPLATE = _JINJA.from_string(
    """<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width={{ width }}, height={{ height }}" />
  <title>{{ title }}</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main data-hf-root data-engine="hyperframes" data-kind="{{ kind }}" data-duration="{{ duration_s }}" data-fps="{{ fps }}" style="width:{{ width }}px;height:{{ height }}px;">
    {% if kind == 'lower_third' %}
    <section class="hf-lower-third">
      <div class="hf-accent"></div>
      <div class="hf-copy">
        <h1>{{ title }}</h1>
        {% if subtitle %}<p>{{ subtitle }}</p>{% endif %}
      </div>
    </section>
    {% elif kind == 'data_chart' %}
    <section class="hf-chart-wrap">
      <header class="hf-chart-head"><h1>{{ title }}</h1>{% if subtitle %}<p>{{ subtitle }}</p>{% endif %}</header>
      <div class="hf-bars">
        {% for dp in chart_points %}
        <div class="hf-bar-col">
          <span class="hf-val">{{ dp.display_value }}</span>
          <div class="hf-bar" style="height:{{ dp.pct }}%;"></div>
          <span class="hf-lbl">{{ dp.label }}</span>
        </div>
        {% endfor %}
      </div>
    </section>
    {% else %}
    <section class="hf-title-card">
      <div class="hf-rule"></div>
      <h1>{{ title }}</h1>
      {% if subtitle %}<p>{{ subtitle }}</p>{% endif %}
    </section>
    {% endif %}
  </main>
</body>
</html>
"""
)

_CSS_TEXT = """*{box-sizing:border-box;margin:0;padding:0}
body{background:#0f172a;color:#f8fafc;font-family:"Microsoft YaHei","PingFang SC",sans-serif;overflow:hidden}
main{position:relative;display:flex;align-items:center;justify-content:center;background:linear-gradient(135deg,#0f172a 0%,#1e293b 55%,#0b1120 100%)}
.hf-title-card{text-align:center;padding:64px;max-width:82%;animation:hfFadeIn .45s ease-out both}
.hf-rule{width:96px;height:6px;margin:0 auto 28px;border-radius:99px;background:#38bdf8}
.hf-title-card h1{font-size:72px;font-weight:700;letter-spacing:1px;line-height:1.2}
.hf-title-card p{margin-top:22px;font-size:34px;color:#cbd5e1;line-height:1.45}
.hf-lower-third{position:absolute;left:72px;bottom:84px;display:flex;align-items:stretch;background:rgba(15,23,42,.88);border:1px solid rgba(148,163,184,.35);border-radius:14px;padding:24px 36px 24px 20px}
.hf-accent{width:8px;border-radius:8px;background:#38bdf8;margin-right:22px}
.hf-copy h1{font-size:46px;font-weight:700} .hf-copy p{margin-top:8px;font-size:26px;color:#94a3b8}
.hf-chart-wrap{width:86%;height:82%;display:flex;flex-direction:column;justify-content:space-between}
.hf-chart-head h1{font-size:52px;font-weight:700} .hf-chart-head p{margin-top:10px;font-size:26px;color:#94a3b8}
.hf-bars{flex:1;display:flex;align-items:flex-end;gap:28px;padding-top:36px;border-bottom:2px solid #334155}
.hf-bar-col{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:10px}
.hf-bar{width:68%;background:linear-gradient(180deg,#38bdf8,#2563eb);border-radius:10px 10px 0 0;min-height:10px}
.hf-val{font-size:24px;color:#e2e8f0} .hf-lbl{font-size:22px;color:#94a3b8;padding-bottom:8px}
@keyframes hfFadeIn{from{opacity:0;transform:translateY(18px)}to{opacity:1;transform:translateY(0)}}"""


def _load_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    font_names = ("msyhbd.ttc", "msyh.ttc", "simhei.ttf", "arial.ttf", "DejaVuSans-Bold.ttf")
    sys_root = os.environ.get("WINDIR") or os.environ.get("SystemRoot") or ""
    candidates: list[str] = []
    if sys_root:
        fonts_dir = Path(sys_root) / "Fonts"
        candidates.extend(str(fonts_dir / fn) for fn in font_names if (fonts_dir / fn).is_file())
    candidates.extend(font_names)
    for fp in candidates:
        try:
            return ImageFont.truetype(fp, size=size)
        except OSError:
            continue
    return ImageFont.load_default()


def _normalize_points(data_points: list[dict[str, Any]]) -> list[dict[str, Any]]:
    raw = data_points or [{"label": "项 1", "value": 40}, {"label": "项 2", "value": 85}, {"label": "项 3", "value": 62}]
    parsed: list[tuple[str, float]] = []
    for idx, pt in enumerate(raw[:16], 1):
        lbl = str(pt.get("label") or pt.get("name") or f"P{idx}")[:24]
        try:
            val = float(pt.get("value", 0))
        except (TypeError, ValueError):
            val = 0.0
        parsed.append((lbl, val))
    peak = max((abs(v) for _, v in parsed), default=1.0) or 1.0
    return [
        {
            "label": lbl,
            "value": val,
            "display_value": f"{val:g}",
            "pct": max(6, min(100, round((max(0.0, val) / peak) * 100))),
        }
        for lbl, val in parsed
    ]


def _render_poster_png(
    out_png: Path,
    *,
    kind: str,
    title: str,
    subtitle: str,
    chart_points: list[dict[str, Any]],
    width: int,
    height: int,
) -> None:
    img = Image.new("RGB", (width, height), (15, 23, 42))
    draw = ImageDraw.Draw(img)
    scale = min(width, height) / 1080.0
    title_font = _load_font(max(20, int(58 * scale)))
    sub_font = _load_font(max(16, int(30 * scale)))
    small_font = _load_font(max(14, int(22 * scale)))

    # Clean studio gradient accent bands (non-gold neutral slate/cyan palette)
    draw.rectangle([0, 0, width, int(height * 0.45)], fill=(20, 30, 52))
    draw.rectangle([0, int(height * 0.85), width, height], fill=(11, 17, 32))

    if kind == "lower_third":
        box_h = int(height * 0.20)
        box_w = int(width * 0.72)
        x0, y0 = int(width * 0.06), int(height * 0.72)
        draw.rounded_rectangle([x0, y0, x0 + box_w, y0 + box_h], radius=16, fill=(18, 28, 48), outline=(56, 189, 248), width=3)
        draw.rectangle([x0 + 18, y0 + 20, x0 + 28, y0 + box_h - 20], fill=(56, 189, 248))
        draw.text((x0 + 48, y0 + int(box_h * 0.18)), title, fill=(248, 250, 252), font=title_font)
        if subtitle:
            draw.text((x0 + 48, y0 + int(box_h * 0.58)), subtitle, fill=(148, 163, 184), font=sub_font)
    elif kind == "data_chart":
        pad_x, pad_top = int(width * 0.08), int(height * 0.08)
        draw.text((pad_x, pad_top), title, fill=(248, 250, 252), font=title_font)
        if subtitle:
            draw.text((pad_x, pad_top + int(76 * scale)), subtitle, fill=(148, 163, 184), font=sub_font)
        base_y = int(height * 0.84)
        top_y = int(height * 0.28)
        chart_h = max(40, base_y - top_y)
        draw.line([(pad_x, base_y), (width - pad_x, base_y)], fill=(71, 85, 105), width=3)
        n = max(1, len(chart_points))
        slot_w = (width - 2 * pad_x) / n
        for idx, pt in enumerate(chart_points):
            bar_w = max(16, int(slot_w * 0.56))
            cx = int(pad_x + slot_w * (idx + 0.5))
            bh = max(12, int(chart_h * (pt["pct"] / 100.0)))
            x1, x2 = cx - bar_w // 2, cx + bar_w // 2
            y1 = base_y - bh
            draw.rounded_rectangle([x1, y1, x2, base_y], radius=8, fill=(56, 189, 248))
            draw.text((x1, max(top_y - 28, y1 - int(32 * scale))), pt["display_value"], fill=(226, 232, 240), font=small_font)
            draw.text((x1, base_y + 12), pt["label"], fill=(148, 163, 184), font=small_font)
    else:
        bar_w = int(width * 0.12)
        bar_y = int(height * 0.36)
        draw.rounded_rectangle([(width - bar_w) // 2, bar_y, (width + bar_w) // 2, bar_y + 8], radius=4, fill=(56, 189, 248))
        tb = draw.textbbox((0, 0), title, font=title_font)
        tw = tb[2] - tb[0]
        draw.text(((width - tw) // 2, int(height * 0.43)), title, fill=(248, 250, 252), font=title_font)
        if subtitle:
            sb = draw.textbbox((0, 0), subtitle, font=sub_font)
            sw = sb[2] - sb[0]
            draw.text(((width - sw) // 2, int(height * 0.56)), subtitle, fill=(203, 213, 225), font=sub_font)

    out_png.parent.mkdir(parents=True, exist_ok=True)
    img.save(out_png, format="PNG")


def build_motion_graphic(
    work_root: Path,
    *,
    kind: str,
    title: str,
    subtitle: str = "",
    data_points: list[dict[str, Any]] | None = None,
    duration_s: float = 3.0,
    width: int = 1920,
    height: int = 1080,
    fps: int = 24,
) -> dict[str, Any]:
    """Build a Hyperframes HTML/CSS composition and render a real playable H.264 MP4 + PNG."""
    comp_id = f"hf-{uuid.uuid4().hex[:12]}"
    comp_dir = work_root / comp_id
    comp_dir.mkdir(parents=True, exist_ok=True)
    chart_points = _normalize_points(data_points or [])
    width, height = max(64, int(width) // 2 * 2), max(64, int(height) // 2 * 2)
    duration_s = max(0.3, min(60.0, float(duration_s)))
    fps = max(12, min(60, int(fps)))

    composition_meta = {
        "engine": "hyperframes",
        "upstream": "heygen-com/hyperframes",
        "commit": "018e93a9156955fb7d081748b811a2be6ee30016",
        "composition_id": comp_id,
        "kind": kind,
        "title": title,
        "subtitle": subtitle,
        "data_points": chart_points,
        "width": width,
        "height": height,
        "fps": fps,
        "duration_s": duration_s,
    }
    html = _HTML_TEMPLATE.render(**composition_meta)
    index_html = comp_dir / "index.html"
    index_html.write_text(html, encoding="utf-8")
    (comp_dir / "styles.css").write_text(_CSS_TEXT, encoding="utf-8")
    (comp_dir / "composition.json").write_text(json.dumps(composition_meta, ensure_ascii=False, indent=2), encoding="utf-8")

    out_png = comp_dir / "poster.png"
    out_mp4 = comp_dir / "motion.mp4"
    _render_poster_png(out_png, kind=kind, title=title, subtitle=subtitle, chart_points=chart_points, width=width, height=height)

    render_backend = "pillow_ffmpeg"
    if hf_cli := shutil.which("hyperframes"):
        res = subprocess.run([hf_cli, "render", str(comp_dir), "-o", str(out_mp4)], capture_output=True, text=True, check=False, timeout=120)
        if res.returncode == 0 and out_mp4.is_file() and out_mp4.stat().st_size > 0:
            render_backend = "hyperframes_cli"

    if not out_mp4.is_file() or out_mp4.stat().st_size == 0:
        ffmpeg = find_ffmpeg_binary("ffmpeg")
        if not ffmpeg:
            raise RuntimeError("未找到可用的 FFmpeg 二进制，无法渲染动效视频")
        fade_d = min(0.25, duration_s / 4.0)
        fade_out_st = max(0.0, duration_s - fade_d)
        vf = f"fade=t=in:st=0:d={fade_d:.3f},fade=t=out:st={fade_out_st:.3f}:d={fade_d:.3f}"
        cmd = [
            ffmpeg, "-y", "-v", "error",
            "-loop", "1", "-framerate", str(fps), "-i", str(out_png),
            "-t", f"{duration_s:.3f}", "-vf", vf,
            "-c:v", "libx264", "-preset", "veryfast", "-crf", "18",
            "-pix_fmt", "yuv420p", "-movflags", "+faststart", str(out_mp4),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, check=False, timeout=120)
        if proc.returncode != 0 or not out_mp4.is_file():
            raise RuntimeError(f"动效视频编码失败：{(proc.stderr or proc.stdout).strip()[-400:]}")

    return {
        "composition_id": comp_id, "composition_path": str(comp_dir), "index_html": str(index_html),
        "mp4_path": out_mp4, "png_path": out_png, "engine": "hyperframes", "render_backend": render_backend,
        "media_info": probe_media(out_mp4), "width": width, "height": height, "fps": fps, "duration_s": duration_s,
    }
