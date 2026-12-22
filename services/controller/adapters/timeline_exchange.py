"""OpenTimelineIO (OTIO) multi-track interchange & OpenColorIO color metadata adapter."""
from __future__ import annotations

from pathlib import Path
from typing import Any

import opentimelineio as otio


def _fps_value(fps_obj: Any) -> float:
    if isinstance(fps_obj, dict):
        num = int(fps_obj.get("num", 24))
        den = max(1, int(fps_obj.get("den", 1)))
        return num / den
    if isinstance(fps_obj, (int, float)) and fps_obj > 0:
        return float(fps_obj)
    return 24.0


def build_otio_timeline(project_title: str, timeline_data: dict[str, Any]) -> otio.schema.Timeline:
    """Convert NARRALUME single-source timeline JSON into an official OpenTimelineIO Timeline."""
    rate = _fps_value(timeline_data.get("fps", {"num": 24, "den": 1}))
    tl = otio.schema.Timeline(
        name=project_title,
        metadata={
            "narralume": {
                "timeline_id": timeline_data.get("id"),
                "revision_id": timeline_data.get("revision_id"),
                "audio_sample_rate": timeline_data.get("audio_sample_rate", 48000),
                "color_config": timeline_data.get("color_config", {"ocio_profile": "ACEScg-Rec709"}),
            }
        },
    )

    kind_map = {
        "video": otio.schema.TrackKind.Video,
        "graphic": otio.schema.TrackKind.Video,
        "subtitle": otio.schema.TrackKind.Video,
        "audio": otio.schema.TrackKind.Audio,
    }
    for trk in sorted(timeline_data.get("tracks", []), key=lambda t: t.get("order", 0)):
        otio_track = otio.schema.Track(
            name=trk.get("name") or trk.get("id") or "Track",
            kind=kind_map.get(trk.get("kind", "video"), otio.schema.TrackKind.Video),
            metadata={"narralume_track_id": trk.get("id"), "locked": bool(trk.get("locked")), "muted": bool(trk.get("muted"))},
        )
        for clip in sorted(trk.get("clips", []), key=lambda c: c.get("timeline_start_frame", 0)):
            dur = max(1, int(clip.get("timeline_duration_frames", 24)))
            start_pts = max(0, int(clip.get("source_pts", 0)))
            src_range = otio.opentime.TimeRange(
                start_time=otio.opentime.RationalTime(start_pts, rate),
                duration=otio.opentime.RationalTime(dur, rate),
            )
            media_ref = otio.schema.ExternalReference(
                target_url=f"narralume://assets/{clip.get('asset_id', 'unassigned')}",
                available_range=src_range,
            )
            otio_clip = otio.schema.Clip(
                name=clip.get("label") or clip.get("id") or "Clip",
                media_reference=media_ref,
                source_range=src_range,
                metadata={
                    "narralume_clip_id": clip.get("id"),
                    "timeline_start_frame": clip.get("timeline_start_frame", 0),
                    "effects": clip.get("effects", []),
                    "transitions": clip.get("transitions", []),
                    "keyframes": clip.get("keyframes", []),
                },
            )
            otio_track.append(otio_clip)
        tl.tracks.append(otio_track)
    return tl


def export_otio_file(project_title: str, timeline_data: dict[str, Any], out_path: Path) -> dict[str, Any]:
    """Serialize timeline to standard `.otio` interchange file (Premiere/Resolve/FCP ready)."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    tl = build_otio_timeline(project_title, timeline_data)
    otio.adapters.write_to_file(tl, str(out_path))
    return {
        "engine": f"opentimelineio-{otio.__version__}",
        "format": "otio",
        "path": str(out_path),
        "track_count": len(tl.tracks),
        "bytes": out_path.stat().st_size,
    }


def import_otio_file(in_path: Path) -> dict[str, Any]:
    """Read an `.otio` file back into NARRALUME timeline structure for round-trip verification."""
    tl = otio.adapters.read_from_file(str(in_path))
    tracks: list[dict[str, Any]] = []
    for idx, trk in enumerate(tl.tracks):
        clips: list[dict[str, Any]] = []
        cursor = 0
        for item in trk:
            if isinstance(item, otio.schema.Clip):
                dur = int(item.duration().value) if item.source_range else 24
                clips.append(
                    {
                        "id": item.metadata.get("narralume_clip_id") or f"clip_{idx}_{len(clips)}",
                        "label": item.name,
                        "asset_id": str(getattr(item.media_reference, "target_url", "")).replace("narralume://assets/", ""),
                        "timeline_start_frame": item.metadata.get("timeline_start_frame", cursor),
                        "timeline_duration_frames": dur,
                        "source_pts": int(item.source_range.start_time.value) if item.source_range else 0,
                        "effects": item.metadata.get("effects", []),
                        "transitions": item.metadata.get("transitions", []),
                        "keyframes": item.metadata.get("keyframes", []),
                    }
                )
                cursor += dur
        tracks.append(
            {
                "id": trk.metadata.get("narralume_track_id") or f"trk_{idx}",
                "name": trk.name,
                "kind": "audio" if trk.kind == otio.schema.TrackKind.Audio else "video",
                "order": idx,
                "locked": bool(trk.metadata.get("locked", False)),
                "muted": bool(trk.metadata.get("muted", False)),
                "clips": clips,
            }
        )
    return {"name": tl.name, "tracks": tracks, "engine": f"opentimelineio-{otio.__version__}"}
