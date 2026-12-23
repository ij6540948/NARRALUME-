"""把项目时间线原样映射成 MLT 工程（XML）。裁切、变速、叠加、转场、混音、字幕、调色都由 MLT 自带功能执行。

素材写成 {{asset:编号}}，由渲染的那台机器换成本地路径；生成的工程可直接用 Shotcut 打开继续编辑。
"""
from __future__ import annotations

import xml.etree.ElementTree as ET
from fractions import Fraction
from math import gcd
from typing import Any


class TimelineNotReady(ValueError):
    pass


def _props(parent: ET.Element, values: dict[str, Any]) -> None:
    for name, value in values.items():
        ET.SubElement(parent, "property", name=name).text = str(value)


def _filter(parent: ET.Element, values: dict[str, Any]) -> None:
    _props(ET.SubElement(parent, "filter"), values)


def _ratio(value: dict[str, Any] | None, default: Fraction) -> Fraction:
    return Fraction(int(value["num"]), int(value["den"])) if value else default


class MltProject:
    def __init__(self, timeline: dict[str, Any], config: dict[str, Any], preset: str, assets: dict[str, str]) -> None:
        self.tl, self.cfg, self.assets = timeline, config, assets
        self.preset = config["presets"][preset]
        self.fps = _ratio(timeline.get("fps"), Fraction(24))
        self.used: list[str] = []
        self.root = ET.Element("mlt", LC_NUMERIC="C", producer="main")
        w, h = self.preset["width"], self.preset["height"]
        g = gcd(w, h)
        ET.SubElement(
            self.root, "profile", width=str(w), height=str(h), progressive="1", sample_aspect_num="1", sample_aspect_den="1",
            display_aspect_num=str(w // g), display_aspect_den=str(h // g), frame_rate_num=str(self.fps.numerator), frame_rate_den=str(self.fps.denominator), colorspace="709",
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
        for effect in clip.get("effects") or []:
            _filter(node, self.cfg["effects"][effect])
        if clip.get("volume_db") is not None:
            _filter(node, {"mlt_service": "volume", "level": clip["volume_db"]})
        start = 0 if still else round(int(clip.get("source_pts") or 0) * _ratio(clip.get("source_time_base"), 1 / self.fps) * self.fps / speed)
        begin, length = int(clip["timeline_start_frame"]), int(clip["timeline_duration_frames"])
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

    def _srt(self, clips: list[dict[str, Any]]) -> str:
        def stamp(frames: int) -> str:
            ms = round(frames * 1000 / self.fps)
            return f"{ms // 3600000:02d}:{ms // 60000 % 60:02d}:{ms // 1000 % 60:02d},{ms % 1000:03d}"

        rows = []
        for i, c in enumerate(clips, 1):
            begin = int(c["timeline_start_frame"])
            rows.append(f"{i}\n{stamp(begin)} --> {stamp(begin + int(c['timeline_duration_frames']))}\n{c['text']}\n")
        return "\n".join(rows)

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
        lines = [c for t in tracks if t["kind"] == "subtitle" for c in t["clips"] if c.get("text")]
        srt = self._srt(sorted(lines, key=lambda c: c["timeline_start_frame"]))
        if lines:
            _filter(main, {**self.cfg["subtitle"], "resource": "{{subtitles}}"})
        _filter(main, self.cfg["loudness"])
        return {"mlt": ET.tostring(self.root, encoding="unicode"), "srt": srt, "asset_ids": self.used, "total_frames": total, "consumer": self.preset["consumer"]}
