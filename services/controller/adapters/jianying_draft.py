"""把时间线写成剪映草稿：草稿格式全由 pyJianYingDraft 负责，这里只换算片段的时间、位置和音量。"""
from __future__ import annotations

import mimetypes
import os
import re
import shutil
import subprocess
from pathlib import Path
from typing import Any

import pyJianYingDraft as jy
import pysubs2

from .media_engine import find_ffmpeg_binary
from .timeline_exchange import Media, build_subtitles, media_name


def drafts_folder(cfg: dict[str, Any]) -> Path | None:
    """剪映的草稿放在哪：先看用户在剪映里改过没有，没改过就是默认位置。"""
    settings = Path(os.path.expandvars(cfg["settings"]))
    if settings.is_file() and (moved := re.search(cfg["moved_to"], settings.read_text(encoding="utf-8", errors="replace"), re.M)):
        return Path(moved[1].strip().replace("\\\\", "\\"))
    default = Path(os.path.expandvars(cfg["default"]))
    return default if default.is_dir() else None


def export_jianying(title: str, timeline: dict[str, Any], media: Media, folder: Path, size: tuple[int, int]) -> dict[str, Any]:
    if not media:
        raise ValueError("时间线上还没有画面或声音，没有可以转过去的内容")
    fps = timeline["fps"]["num"] / timeline["fps"]["den"]
    us = lambda frames: round(frames / fps * 1_000_000)  # noqa: E731
    name = base = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", title).strip() or "叙光"
    number = 1
    while (folder / name).exists():  # 不盖掉用户在剪映里改过的
        number += 1
        name = f"{base} {number}"
    script = jy.DraftFolder(str(folder)).create_draft(name, *size, fps=round(fps), maintrack_adsorb=False)
    home = folder / name / "media"
    home.mkdir()
    files = {k: home / media_name(k, original) for k, (original, _) in media.items()}
    for k, (_, source) in media.items():
        shutil.copyfile(source, files[k])
    materials: dict[tuple[str, str], Any] = {}
    try:
        for i, track in enumerate(sorted((t for t in timeline["tracks"] if t["kind"] != "subtitle" and t["clips"]), key=lambda t: t["order"], reverse=True)):
            sound = track["kind"] == "audio"
            ref = script.append_track(jy.TrackSpec(jy.TrackType.audio if sound else jy.TrackType.video, f"{track['name']} {i + 1}", mute=track["muted"]))
            clips = sorted((c for c in track["clips"] if c.get("asset_id") in files), key=lambda c: c["timeline_start_frame"])
            for clip, after in zip(clips, [*clips[1:], None]):
                begin, end = clip["timeline_start_frame"], clip["timeline_start_frame"] + clip["timeline_duration_frames"]
                overlap = max(0, end - after["timeline_start_frame"]) if after else 0  # 叠在一起的部分就是叠化
                key = (clip["asset_id"], track["kind"])
                if key not in materials:
                    file = files[clip["asset_id"]]
                    if sound and (mimetypes.guess_type(file.name)[0] or "").startswith("video/"):  # 声音轨上放的是片子：剪映只收纯声音
                        subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-i", str(file), "-vn", str(file.with_suffix(".wav"))], check=True, timeout=600)
                        file = file.with_suffix(".wav")
                    materials[key] = (jy.AudioMaterial if sound else jy.VideoMaterial)(str(file))
                made, speed = materials[key], (clip.get("speed") or {}).get("num", 1) / (clip.get("speed") or {}).get("den", 1)
                base_time = clip.get("source_time_base") or {"num": timeline["fps"]["den"], "den": timeline["fps"]["num"]}
                start = 0 if not sound and made.material_type == "photo" else round((clip.get("source_pts") or 0) * base_time["num"] / base_time["den"] * 1_000_000)
                length = min(us(end - overlap) - us(begin), int((made.duration - start) / speed))
                if length <= 0:
                    continue
                common = {"source_timerange": jy.Timerange(start, round(length * speed)), "volume": 10 ** ((clip.get("volume_db") or 0) / 20)}
                span = jy.Timerange(us(begin), length)
                if sound:
                    segment = jy.AudioSegment(made, span, **common)
                else:
                    move = clip.get("transform") or {}
                    grow = max(size[0] / made.width, size[1] / made.height) / min(size[0] / made.width, size[1] / made.height) if move.get("fill") else 1  # 剪映默认整张放进画面，铺满要自己放大
                    scale = move.get("scale", 1) * grow
                    place = jy.ClipSettings(scale_x=scale, scale_y=scale, rotation=move.get("rotation", 0), transform_x=2 * move.get("x", 0), transform_y=-2 * move.get("y", 0))
                    segment = jy.VideoSegment(made, span, clip_settings=place, **common)
                    if overlap:
                        segment.add_transition(jy.TransitionType.叠化, duration=us(overlap))
                if clip.get("fade_in") or clip.get("fade_out"):
                    segment.add_fade(us(clip.get("fade_in") or 0), us(clip.get("fade_out") or 0))
                script.add_segment(segment, ref)
        subs = build_subtitles(timeline)
        lanes: list[pysubs2.SSAFile] = []
        for line in sorted(subs, key=lambda e: e.start):  # 剪映一条字幕轨里不许重叠，叠着的放到另一条
            lane = next((x for x in lanes if x[-1].end <= line.start), None)
            if lane is None:
                lanes.append(lane := pysubs2.SSAFile())
            lane.append(line)
        for i, lane in enumerate(lanes, 1):
            srt = folder / name / f"subtitles{i}.srt"
            lane.save(str(srt), format_="srt")
            script.import_srt(str(srt), f"字幕 {i}")
        script.save()
    except Exception:
        shutil.rmtree(folder / name)  # 刚建的半截草稿，不留给剪映
        raise
    return {"draft": name, "folder": str(folder), "subtitle_count": len(subs)}
