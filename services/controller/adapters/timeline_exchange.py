"""剪辑工程和字幕的导出：OpenTimelineIO 写工程，pysubs2 写字幕。这里只做数据对应。"""
from __future__ import annotations

import zipfile
from functools import partial, reduce
from pathlib import Path
from typing import Any

import opentimelineio as otio
import pysubs2

Media = dict[str, tuple[str, Path]]


def timeline_length(timeline: dict[str, Any]) -> int:
    """整条时间线多少格，由 OpenTimelineIO 合并各段的范围得出：转场重叠只算一次，声音拖尾也在内。"""
    at = partial(otio.opentime.RationalTime, rate=timeline["fps"]["num"] / timeline["fps"]["den"])
    spans = [otio.opentime.TimeRange(at(c["timeline_start_frame"]), at(c["timeline_duration_frames"])) for t in timeline["tracks"] if t["kind"] != "subtitle" for c in t["clips"]]
    return reduce(otio.opentime.TimeRange.extended_by, spans, otio.opentime.TimeRange(at(0), at(0))).duration.to_frames()


def build_otio_timeline(title: str, timeline: dict[str, Any], media: Media | None = None) -> otio.schema.Timeline:
    """时间线转成标准工程。素材用相对路径，和工程文件放在一起就能打开。"""
    rate = timeline["fps"]["num"] / timeline["fps"]["den"]
    span = lambda start, frames: otio.opentime.TimeRange(otio.opentime.RationalTime(start, rate), otio.opentime.RationalTime(frames, rate))  # noqa: E731
    out = otio.schema.Timeline(name=title, metadata={"narralume": {k: timeline.get(k) for k in ("id", "revision_id", "audio_sample_rate", "color_config")}})
    for track in sorted(timeline["tracks"], key=lambda t: t["order"], reverse=True):
        if track["kind"] == "subtitle":
            continue  # 字幕另出 srt
        kind = otio.schema.TrackKind.Audio if track["kind"] == "audio" else otio.schema.TrackKind.Video
        target = otio.schema.Track(name=track["name"], kind=kind, metadata={"narralume": {"id": track["id"], "locked": track["locked"], "muted": track["muted"]}})
        cursor = 0
        for clip in sorted(track["clips"], key=lambda c: c["timeline_start_frame"]):
            if clip["timeline_start_frame"] > cursor:
                target.append(otio.schema.Gap(source_range=span(0, clip["timeline_start_frame"] - cursor)))
            source = span(clip.get("source_pts", 0), clip["timeline_duration_frames"])
            known = (media or {}).get(clip.get("asset_id"))
            ref = otio.schema.ExternalReference(target_url=f"media/{media_name(clip['asset_id'], known[0])}") if known else otio.schema.MissingReference()
            extra = {k: clip.get(k) for k in ("id", "asset_id", "shot_id", "speed", "effects", "transitions", "keyframes")}
            target.append(otio.schema.Clip(name=clip.get("label") or clip["id"], media_reference=ref, source_range=source, metadata={"narralume": extra}))
            cursor = clip["timeline_start_frame"] + clip["timeline_duration_frames"]
        out.tracks.append(target)
    return out


def media_name(asset_id: str, name: str) -> str:
    return f"{asset_id[:8]}_{Path(name).name}"


def build_subtitles(timeline: dict[str, Any]) -> pysubs2.SSAFile:
    subs, ms = pysubs2.SSAFile(), 1000 * timeline["fps"]["den"] / timeline["fps"]["num"]
    for track in timeline["tracks"]:
        if track["kind"] == "subtitle" and not track["muted"]:
            for c in sorted(track["clips"], key=lambda c: c["timeline_start_frame"]):
                start = c["timeline_start_frame"]
                subs.append(pysubs2.SSAEvent(start=round(start * ms), end=round((start + c["timeline_duration_frames"]) * ms), text=(c.get("text") or c["label"]).replace("\n", "\\N")))
    return subs


def export_subtitles(title: str, timeline: dict[str, Any], media: Media, out: Path) -> dict[str, Any]:
    subs = build_subtitles(timeline)
    if not len(subs):
        raise ValueError("时间线上还没有字幕，没有可以导出的内容")
    out.parent.mkdir(parents=True, exist_ok=True)
    subs.save(str(out), format_=out.suffix[1:])
    return {"subtitle_count": len(subs)}


def export_otio(title: str, timeline: dict[str, Any], media: Media, out: Path) -> dict[str, Any]:
    out.parent.mkdir(parents=True, exist_ok=True)
    tl = build_otio_timeline(title, timeline, media)
    otio.adapters.write_to_file(tl, str(out))
    return {"track_count": len(tl.tracks)}


def export_package(title: str, timeline: dict[str, Any], media: Media, out: Path) -> dict[str, Any]:
    """工程、字幕、素材一个包带走，解开后用 Premiere 或达芬奇直接打开 timeline.otio。"""
    if not media:
        raise ValueError("时间线上还没有画面或声音，没有可以打包的内容")
    out.parent.mkdir(parents=True, exist_ok=True)
    subs = build_subtitles(timeline)
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        z.writestr("timeline.otio", otio.adapters.write_to_string(build_otio_timeline(title, timeline, media), "otio_json"))
        if len(subs):
            z.writestr("subtitles.srt", subs.to_string("srt"))
        for asset_id, (name, path) in media.items():
            z.write(path, f"media/{media_name(asset_id, name)}")
    return {"media_count": len(media)}


EXPORTERS = {"otio": (".otio", export_otio), "package": (".zip", export_package), "srt": (".srt", export_subtitles), "vtt": (".vtt", export_subtitles)}
