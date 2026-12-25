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


def media_frames(duration_s: float, fps: dict[str, int]) -> int:
    """Convert probed media duration in seconds to integer frames via OpenTimelineIO RationalTime."""
    return otio.opentime.RationalTime.from_seconds(float(duration_s), fps["num"] / fps["den"]).to_frames()


def timeline_timing_deltas(timeline: dict[str, Any]) -> dict[str, int]:
    """Report video shot sum, transition overlaps, audio tail, and OTIO total frames."""
    video_sum = 0
    overlap_frames = 0
    video_end = 0
    for track in timeline.get("tracks", []):
        if track.get("kind") != "video":
            continue
        clips = sorted(track.get("clips", []), key=lambda c: int(c["timeline_start_frame"]))
        prev_end: int | None = None
        for clip in clips:
            start = int(clip["timeline_start_frame"])
            dur = int(clip["timeline_duration_frames"])
            video_sum += dur
            if prev_end is not None and start < prev_end:
                overlap_frames += prev_end - start
            end = start + dur
            prev_end = max(prev_end or 0, end)
            video_end = max(video_end, end)
    total = timeline_length(timeline)
    return {
        "video_sum_frames": video_sum,
        "overlap_frames": overlap_frames,
        "audio_tail_frames": max(0, total - video_end),
        "timeline_frames": total,
    }


def simulated_timeline_length(timeline: dict[str, Any], shot_frames: dict[str, int]) -> int:
    """Project total OTIO timeline frames after applying proposed shot durations while preserving overlaps and audio tails."""
    orig_video_end = max(
        (int(c["timeline_start_frame"]) + int(c["timeline_duration_frames"]) for t in timeline.get("tracks", []) if t.get("kind") == "video" for c in t.get("clips", [])),
        default=0,
    )
    new_tracks: list[dict[str, Any]] = []
    new_video_end = 0
    for track in timeline.get("tracks", []):
        if track.get("kind") != "video":
            continue
        clips = sorted(track.get("clips", []), key=lambda c: int(c["timeline_start_frame"]))
        rebuilt: list[dict[str, Any]] = []
        cursor = 0
        prev_orig_end: int | None = None
        for clip in clips:
            orig_start = int(clip["timeline_start_frame"])
            orig_dur = int(clip["timeline_duration_frames"])
            dur = int(shot_frames.get(clip.get("shot_id", ""), orig_dur))
            if prev_orig_end is None:
                start = orig_start
            else:
                delta = orig_start - prev_orig_end
                if delta < 0:
                    max_overlap = max(0, min(rebuilt[-1]["timeline_duration_frames"], dur) - 1)
                    start = max(0, cursor - min(-delta, max_overlap))
                else:
                    start = cursor + delta
            rebuilt.append({**clip, "timeline_start_frame": start, "timeline_duration_frames": dur})
            cursor = start + dur
            prev_orig_end = orig_start + orig_dur
            new_video_end = max(new_video_end, cursor)
        new_tracks.append({**track, "clips": rebuilt})

    shift = new_video_end - orig_video_end
    for track in timeline.get("tracks", []):
        if track.get("kind") == "video":
            continue
        adjusted = []
        for clip in track.get("clips", []):
            start = int(clip["timeline_start_frame"])
            dur = int(clip["timeline_duration_frames"])
            if track.get("kind") != "subtitle" and start + dur > orig_video_end > 0:
                start = max(0, start + shift)
            adjusted.append({**clip, "timeline_start_frame": start, "timeline_duration_frames": dur})
        new_tracks.append({**track, "clips": adjusted})
    return timeline_length({**timeline, "tracks": new_tracks})


def chapter_frame_range(timeline: dict[str, Any], chapters: list[dict[str, Any]], chapter_shot_id: str) -> tuple[int, int]:
    """Compute [start_frame, end_frame) of a chapter using OpenTimelineIO track.range_of_child."""
    idx = next((i for i, ch in enumerate(chapters) if ch.get("shot_id") == chapter_shot_id), None)
    if idx is None:
        raise ValueError(f"Chapter not found for shot: {chapter_shot_id}")
    otio_tl = build_otio_timeline("chapter", timeline)

    def _start_frame(shot_id: str) -> int | None:
        for track in otio_tl.tracks:
            if track.kind != otio.schema.TrackKind.Video:
                continue
            for item in track:
                meta = item.metadata.get("narralume") if isinstance(item, otio.schema.Clip) else None
                if meta is not None and meta.get("shot_id") == shot_id:
                    return track.range_of_child(item).start_time.to_frames()
        return None

    start = _start_frame(chapter_shot_id)
    if start is None:
        raise ValueError(f"Chapter start shot is not placed on timeline: {chapter_shot_id}")
    total = timeline_length(timeline)
    end = total
    if idx + 1 < len(chapters):
        next_start = _start_frame(chapters[idx + 1]["shot_id"])
        if next_start is not None and next_start > start:
            end = next_start
    if end <= start:
        raise ValueError("Resolved chapter frame range is empty")
    return start, end


def build_otio_timeline(title: str, timeline: dict[str, Any], media: Media | None = None) -> otio.schema.Timeline:
    """时间线转成标准工程。素材用相对路径，和工程文件放在一起就能打开。"""
    rate = timeline["fps"]["num"] / timeline["fps"]["den"]

    def span(start: int, frames: int) -> otio.opentime.TimeRange:
        return otio.opentime.TimeRange(otio.opentime.RationalTime(start, rate), otio.opentime.RationalTime(frames, rate))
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
