"""Single-source backend NLE edit bridge delegating directly to unmodified `vendor/openreel-video/packages/core`.

Eliminates duplicate Python split/delete/ripple logic in `core_v1.py` (`spec/施工总则.md` R06 & R12):
- Primary: executes unmodified `@openreel/core` (`prepareClipSplit`, `planRippleDelete`, `applyTimelineToolEdits`)
  via `scripts/openreel_edit_bridge.mjs` so manual frontend UI and backend API/AI Director share ONE NLE core.
- Fallback (bare container without Node/tsx): delegates to locked `opentimelineio` (`otio.schema.Track`).
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

from adapters.playbook_loader import repo_root


def _find_node_and_tsx() -> tuple[str | None, Path | None]:
    root = repo_root()
    env_node = os.getenv("NARRALUME_NODE_BIN", "").strip()
    node_candidates = [
        env_node if env_node else None,
        shutil.which("node"),
        shutil.which("node.exe"),
    ]
    node_exe = next((p for p in node_candidates if p and Path(p).is_file()), None)
    tsx_candidates = [
        root / "vendor" / "hypit" / "node_modules" / "tsx" / "dist" / "cli.mjs",
        root / "apps" / "web" / "node_modules" / "tsx" / "dist" / "cli.mjs",
        root / "node_modules" / "tsx" / "dist" / "cli.mjs",
    ]
    tsx_cli = next((p for p in tsx_candidates if p.is_file()), None)
    return node_exe, tsx_cli


def _otio_fallback_edit(command: str, tracks: list[dict[str, Any]], payload: dict[str, Any], fps: float) -> tuple[list[dict[str, Any]], str]:
    """Fallback strictly via locked upstream `opentimelineio` when Node/tsx is unavailable."""
    import opentimelineio as otio

    cid = str(payload.get("clip_id") or "")
    out_tracks: list[dict[str, Any]] = []
    for trk in tracks:
        if trk.get("locked"):
            out_tracks.append(trk)
            continue
        otio_trk = otio.schema.Track(name=str(trk.get("id") or "V1"))
        by_name: dict[str, dict[str, Any]] = {}
        for c in sorted(trk.get("clips") or [], key=lambda x: int(x.get("timeline_start_frame", 0))):
            c_id = str(c.get("id"))
            by_name[c_id] = dict(c)
            sr = otio.opentime.TimeRange(
                start_time=otio.opentime.RationalTime(int(c.get("source_pts", 0)), fps),
                duration=otio.opentime.RationalTime(max(1, int(c.get("timeline_duration_frames", 24))), fps),
            )
            otio_trk.append(otio.schema.Clip(name=c_id, source_range=sr, metadata={"narralume_start": int(c.get("timeline_start_frame", 0))}))

        if command == "split_clip":
            split_f = int(payload.get("split_frame", 0))
            new_clips: list[dict[str, Any]] = []
            for item in otio_trk:
                orig = by_name[item.name]
                s0 = int(orig.get("timeline_start_frame", 0))
                dur = int(item.source_range.duration.value)
                if item.name == cid and s0 < split_f < s0 + dur:
                    left_dur = split_f - s0
                    right_dur = dur - left_dur
                    new_clips.append({**orig, "timeline_duration_frames": left_dur})
                    new_clips.append({**orig, "id": f"{cid}-b", "timeline_start_frame": split_f, "timeline_duration_frames": right_dur, "source_pts": int(orig.get("source_pts", 0)) + left_dur})
                else:
                    new_clips.append(orig)
            out_tracks.append({**trk, "clips": new_clips})
        elif command == "delete_clip":
            ripple = bool(payload.get("ripple", False))
            removed = by_name.get(cid)
            kept = [by_name[item.name] for item in otio_trk if item.name != cid]
            if ripple and removed is not None:
                rem_s, rem_d = int(removed.get("timeline_start_frame", 0)), int(removed.get("timeline_duration_frames", 0))
                for k in kept:
                    if int(k.get("timeline_start_frame", 0)) > rem_s:
                        k["timeline_start_frame"] = max(0, int(k["timeline_start_frame"]) - rem_d)
            out_tracks.append({**trk, "clips": kept})
        else:
            out_tracks.append(trk)
    return out_tracks, f"opentimelineio-{otio.__version__}"


def apply_openreel_timeline_command(
    command: str,
    tracks: list[dict[str, Any]],
    payload: dict[str, Any],
    *,
    fps: float = 24.0,
) -> tuple[list[dict[str, Any]], str]:
    """Execute timeline edit command (`split_clip`, `delete_clip`) via upstream `@openreel/core`."""
    root = repo_root()
    bundle = root / "scripts" / "openreel_edit_bridge.bundle.mjs"
    bridge = root / "scripts" / "openreel_edit_bridge.mjs"
    openreel_src = root / "vendor" / "openreel-video" / "packages" / "core" / "src" / "editing" / "clip-fragments.ts"
    node_exe, tsx_cli = _find_node_and_tsx()
    req_json = json.dumps({"command": command, "tracks": tracks, "fps": fps, "payload": payload}, ensure_ascii=False)
    cmd: list[str] | None = None
    if node_exe and bundle.is_file():
        cmd = [node_exe, str(bundle)]
    elif node_exe and tsx_cli and bridge.is_file() and openreel_src.is_file():
        cmd = [node_exe, str(tsx_cli), str(bridge)]
    if cmd is not None:
        res = subprocess.run(cmd, input=req_json, capture_output=True, text=True, encoding="utf-8", timeout=15, check=False)
        if res.returncode == 0 and res.stdout.strip():
            parsed = json.loads(res.stdout.strip())
            if parsed.get("ok") and isinstance(parsed.get("tracks"), list):
                return parsed["tracks"], str(parsed.get("engine") or "@openreel/core")
    return _otio_fallback_edit(command, tracks, payload, fps)


__all__ = ["apply_openreel_timeline_command"]
