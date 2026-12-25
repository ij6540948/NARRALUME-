"""把项目时间线原样映射成 MLT 工程（XML）。裁切、变速、叠加、转场、混音、字幕、调色都由 MLT 自带功能执行。

素材写成 {{asset:编号}}，由渲染的那台机器换成本地路径；生成的工程可直接用 Shotcut 打开继续编辑。
"""
from __future__ import annotations

import re
import unicodedata
import xml.etree.ElementTree as ET
from fractions import Fraction
from math import gcd
from typing import Any

import budoux
import pysubs2

from adapters.color_ocio import mlt_color_params


class TimelineNotReady(ValueError):
    pass


def _props(parent: ET.Element, values: dict[str, Any]) -> None:
    for name, value in values.items():
        ET.SubElement(parent, "property", name=name).text = str(value)


def _filter(parent: ET.Element, values: dict[str, Any]) -> None:
    _props(ET.SubElement(parent, "filter"), values)


def _ratio(value: dict[str, Any] | None, default: Fraction) -> Fraction:
    return Fraction(int(value["num"]), int(value["den"])) if value else default


def _zh_parser() -> Any:
    return budoux.load_default_simplified_chinese_parser()


def _display_units(text: str) -> float:
    return sum(1.0 if unicodedata.east_asian_width(ch) in {"W", "F"} else 0.55 for ch in text)


def _wrap_burnin_text(text: str, max_units: float) -> str:
    """Wrap subtitle text semantically via BudouX so MLT qtext never shrinks long CJK lines."""
    wrapped: list[str] = []
    for raw_line in text.splitlines():
        if not raw_line.strip() or _display_units(raw_line) <= max_units:
            wrapped.append(raw_line)
            continue
        current = ""
        current_units = 0.0
        for chunk in _zh_parser().parse(raw_line):
            chunk_units = _display_units(chunk)
            if current and current_units + chunk_units > max_units:
                wrapped.append(current.strip())
                current, current_units = "", 0.0
            if chunk_units > max_units:
                for ch in chunk:
                    ch_u = _display_units(ch)
                    if current and current_units + ch_u > max_units:
                        wrapped.append(current.strip())
                        current, current_units = "", 0.0
                    current += ch
                    current_units += ch_u
            else:
                current += chunk
                current_units += chunk_units
        if current:
            wrapped.append(current.strip())
    return "\n".join(wrapped)


class MltProject:
    def __init__(self, timeline: dict[str, Any], config: dict[str, Any], preset: str, assets: dict[str, str]) -> None:
        self.tl, self.cfg, self.assets = timeline, config, assets
        self.preset = config["presets"][preset]
        self.fps = _ratio(timeline.get("fps"), Fraction(24))
        self.used: list[str] = []
        self.root = ET.Element("mlt", LC_NUMERIC="C", producer="main")
        w, h = self.preset["width"], self.preset["height"]
        g = gcd(w, h)
        self.color_pipeline = mlt_color_params((timeline.get("color_config") or {}).get("color_pipeline") or config.get("color_pipeline"))
        ET.SubElement(
            self.root, "profile", width=str(w), height=str(h), progressive="1", sample_aspect_num="1", sample_aspect_den="1",
            display_aspect_num=str(w // g), display_aspect_den=str(h // g), frame_rate_num=str(self.fps.numerator), frame_rate_den=str(self.fps.denominator), colorspace=self.color_pipeline["colorspace"],
        )

    def _producer(self, clip: dict[str, Any], index: str) -> dict[str, Any]:
        asset = clip["asset_id"]
        if asset not in self.used:
            self.used.append(asset)
        still = self.assets[asset].startswith("image/")
        speed = _ratio(clip.get("speed"), Fraction(1))
        signed = -speed if (clip.get("speed") or {}).get("reverse") else speed
        pid = f"p{index}"
        node = ET.SubElement(self.root, "producer", id=pid)
        path = f"{{{{asset:{asset}}}}}"
        if still:
            _props(node, {"mlt_service": "qimage", "resource": path, "length": 10_000_000, "ttl": 1})
        elif signed != 1:
            _props(node, {"mlt_service": "timewarp", "resource": f"{float(signed)}:{path}", "warp_speed": float(signed), "warp_resource": path, "warp_pitch": 1})
        else:
            _props(node, {"mlt_service": "avformat", "resource": path})
        start = 0 if still else round(int(clip.get("source_pts") or 0) * _ratio(clip.get("source_time_base"), 1 / self.fps) * self.fps / speed)
        begin, length = int(clip["timeline_start_frame"]), int(clip["timeline_duration_frames"])
        first, last = start, start + length - 1
        for effect in clip.get("effects") or []:
            spec = {k: str(v).replace("{first}", str(first)).replace("{last}", str(last)) for k, v in self.cfg["effects"][effect].items()}
            if "frames" in spec:  # 渐变从片段真正用到的第一帧、最后一帧算起
                n = int(spec.pop("frames"))
                spec["level"] = f"{first}=0;{first + n}=1" if effect == "fade_in" else f"{last - n}=1;{last}=0"
            _filter(node, spec)
        move = clip.get("transform")
        if move:
            w, h = self.preset["width"], self.preset["height"]
            crop = move.get("crop") or {}
            if crop or move.get("fill"):
                edges = {side: round(crop.get(side, 0) * (w if side in {"left", "right"} else h)) for side in ("left", "right", "top", "bottom")}
                _filter(node, {"mlt_service": "crop", "use_profile": 1, "center": int(bool(move.get("fill"))), **edges})
            scale = move.get("scale", 1)
            rect = [w * ((1 - scale) / 2 + move.get("x", 0)), h * ((1 - scale) / 2 + move.get("y", 0)), w * scale, h * scale]
            _filter(node, {"mlt_service": "qtblend", "rect": " ".join(f"{v:.2f}" for v in rect) + " 1", "rotation": move.get("rotation", 0), "rotate_center": 1, "compositing": 0})
        gain, fade_in, fade_out = float(clip.get("volume_db") or 0), int(clip.get("fade_in") or 0), int(clip.get("fade_out") or 0)
        if gain or fade_in or fade_out or clip.get("duck"):
            keys = [(first, -70), (first + fade_in, gain)] if fade_in else [(first, gain)]
            for a, b in self._talking() if clip.get("duck") else []:  # 有人说话时音乐让一让
                soft, low = round(self.cfg["duck_fade_s"] * self.fps), gain + self.cfg["duck_db"]
                a, b = first + a - begin, first + b - begin
                keys += [(f, db) for f, db in ((a - soft, gain), (a, low), (b, low), (b + soft, gain)) if first + fade_in < f < last - fade_out]
            keys += [(last - fade_out, gain), (last, -70)] if fade_out else []
            _filter(node, {"mlt_service": "volume", "level": ";".join(f"{f}={db}" for f, db in keys)})
        return {"producer": pid, "in": start, "begin": begin, "end": begin + length}

    def _playlist(self, track: dict[str, Any], number: int) -> str:
        items = [self._producer(c, f"{number}_{i}") for i, c in enumerate(sorted(track["clips"], key=lambda c: c["timeline_start_frame"]))]
        pieces: list[tuple[str, int, int]] = []  # 编号、入点、长度；编号为空即空白
        cursor = 0
        for i, it in enumerate(items):
            following = items[i + 1] if i + 1 < len(items) else None
            if it["begin"] > cursor:
                pieces.append(("", 0, it["begin"] - cursor))
                cursor = it["begin"]
            solo_end = min(it["end"], following["begin"]) if following else it["end"]
            if solo_end > cursor:
                pieces.append((it["producer"], it["in"] + cursor - it["begin"], solo_end - cursor))
                cursor = solo_end
            if following and following["begin"] < it["end"]:  # 相邻片段重叠的部分就是溶接转场
                overlap = min(it["end"], following["end"]) - following["begin"]
                pieces.append((self._dissolve(it, following, overlap, f"x{number}_{i}"), 0, overlap))
                cursor += overlap
        playlist = ET.SubElement(self.root, "playlist", id=f"track{number}")
        for pid, start, length in pieces:
            if pid:
                ET.SubElement(playlist, "entry", {"producer": pid, "in": str(start), "out": str(start + length - 1)})
            else:
                ET.SubElement(playlist, "blank", length=str(length))
        return f"track{number}"

    def _dissolve(self, a: dict[str, Any], b: dict[str, Any], length: int, tid: str) -> str:
        node = ET.SubElement(self.root, "tractor", {"id": tid, "in": "0", "out": str(length - 1)})
        a_in = a["in"] + b["begin"] - a["begin"]
        ET.SubElement(node, "track", {"producer": a["producer"], "in": str(a_in), "out": str(a_in + length - 1)})
        ET.SubElement(node, "track", {"producer": b["producer"], "in": str(b["in"]), "out": str(b["in"] + length - 1)})
        for service, extra in (("luma", {}), ("mix", {"start": -1, "accepts_blanks": 1})):
            tr = ET.SubElement(node, "transition", {"in": "0", "out": str(length - 1)})
            _props(tr, {"mlt_service": service, "a_track": 0, "b_track": 1, **extra})
        return tid

    def _talking(self) -> list[tuple[int, int]]:
        """有人说话的时间段，按字幕算；隔得很近的连成一段，音乐不来回跳。"""
        spans: list[tuple[int, int]] = []
        for a, b in sorted((int(c["timeline_start_frame"]), int(c["timeline_start_frame"]) + int(c["timeline_duration_frames"])) for t in self.tl["tracks"] if t["kind"] == "subtitle" for c in t["clips"] if c.get("text")):
            if spans and a - spans[-1][1] <= 3 * self.cfg["duck_fade_s"] * self.fps:
                spans[-1] = (spans[-1][0], max(b, spans[-1][1]))
            else:
                spans.append((a, b))
        return spans

    def _subtitle_capacity(self) -> float:
        sub = self.cfg["subtitle"]
        width = float(self.preset["width"])
        geom = str(sub.get("geometry", ""))
        match = re.search(r":([\d.]+)(%?)x", geom)
        if match:
            val = float(match.group(1))
            box_px = width * val / 100.0 if match.group(2) == "%" else val
        else:
            box_px = width * max(0.2, 1.0 - 2.0 * float(self.cfg.get("subtitle_safe", 0.0)))
        font_px = max(1.0, float(sub.get("size") or 48))
        scale = float(self.cfg.get("subtitle_wrap_scale", 1.0))
        return max(4.0, (box_px / font_px) * scale)

    def _srt(self, clips: list[dict[str, Any]]) -> str:
        capacity = self._subtitle_capacity()
        subs = pysubs2.SSAFile()
        for c in clips:
            begin = int(c["timeline_start_frame"])
            end = begin + int(c["timeline_duration_frames"])
            start_ms = round(begin * 1000 / self.fps)
            end_ms = round(end * 1000 / self.fps)
            body = _wrap_burnin_text(str(c["text"]), capacity)
            subs.append(pysubs2.SSAEvent(start=start_ms, end=end_ms, text=body.replace("\n", r"\N")))
        return subs.to_string("srt") if subs else ""

    def build(self) -> dict[str, Any]:
        tracks = [t for t in sorted(self.tl["tracks"], key=lambda t: t.get("order", 0), reverse=True) if not t.get("muted")]
        missing = [c.get("label") or c["id"] for t in tracks if t["kind"] != "subtitle" for c in t["clips"] if c.get("asset_id") not in self.assets]
        if missing:
            raise TimelineNotReady("这些片段还没有画面或声音：" + "、".join(missing))
        media = [t for t in tracks if t["kind"] != "subtitle" and t["clips"]]
        if not any(t["kind"] != "audio" for t in media):
            raise TimelineNotReady("时间线上还没有画面")
        total = max(int(c["timeline_start_frame"]) + int(c["timeline_duration_frames"]) for t in media for c in t["clips"])

        black = ET.SubElement(self.root, "producer", id="black")
        _props(black, {"mlt_service": "color", "resource": "black", "length": total, "mlt_image_format": "rgba"})
        ids = [(self._playlist(t, i), t) for i, t in enumerate(media, 1)]
        main = ET.SubElement(self.root, "tractor", {"id": "main", "in": "0", "out": str(total - 1)})
        ET.SubElement(main, "track", {"producer": "black", "in": "0", "out": str(total - 1)})
        for pid, t in ids:
            ET.SubElement(main, "track", {"producer": pid, **({"hide": "video"} if t["kind"] == "audio" else {})})
        for i, (_, t) in enumerate(ids, 1):
            _props(ET.SubElement(main, "transition"), {"mlt_service": "mix", "a_track": 0, "b_track": i, "always_active": 1, "sum": 1})
            if t["kind"] != "audio":
                _props(ET.SubElement(main, "transition"), {"mlt_service": "qtblend", "a_track": 0, "b_track": i, "always_active": 1, "compositing": 0})

        color = self.tl.get("color_config") or {}
        for spec in (self.cfg["color"], self.cfg["color_balance"]):
            values = {}
            for key, targets in spec["map"].items():
                if color.get(key):
                    for target in [targets] if isinstance(targets, str) else targets:
                        values[target] = float(color[key]) + spec.get("offset", {}).get(target, 0)
            if values:
                _filter(main, {"mlt_service": spec["mlt_service"], **values})
        for ocio_filter in self.color_pipeline.get("filters") or []:
            _filter(main, ocio_filter)
        lines = [c for t in tracks if t["kind"] == "subtitle" for c in t["clips"] if c.get("text")]
        srt = self._srt(sorted(lines, key=lambda c: c["timeline_start_frame"]))
        if lines:
            _filter(main, {**self.cfg["subtitle"], "resource": "{{subtitles}}"})
        _filter(main, self.cfg["loudness"])
        return {"mlt": ET.tostring(self.root, encoding="unicode"), "srt": srt, "asset_ids": self.used, "total_frames": total, "consumer": self.preset["consumer"], "ext": self.preset.get("ext", "mp4"), "color_pipeline": self.color_pipeline}
