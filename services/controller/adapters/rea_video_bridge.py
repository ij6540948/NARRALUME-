"""Thin upstream `vendor/rea-video` (`rea_video.pipeline.decompose`) runtime bridge (zero upstream edits)."""
from __future__ import annotations

import os
import shutil
import sys
from pathlib import Path
from typing import Any

from adapters.media_engine import find_ffmpeg_binary
from adapters.playbook_loader import repo_root


def import_rea_video() -> Any | None:
    try:
        import rea_video  # type: ignore

        return rea_video
    except Exception:
        vend = repo_root() / "vendor" / "rea-video"
        if (vend / "rea_video" / "__init__.py").is_file():
            if str(vend) not in sys.path:
                sys.path.insert(0, str(vend))
            try:
                import rea_video  # type: ignore

                return rea_video
            except Exception:
                return None
    return None


def _pyav_ffprobe_dict(path: str | Path) -> dict[str, Any]:
    import av

    with av.open(str(path)) as c:
        dur = round(float(c.duration) / 1e6, 6) if c.duration else 0.0
        streams: list[dict[str, Any]] = []
        for s in c.streams:
            if s.type == "video":
                fps_r = str(s.average_rate or s.base_rate or "24/1")
                fps_f = float(s.average_rate or s.base_rate or 24.0)
                streams.append({
                    "index": s.index, "codec_type": "video", "codec_name": s.codec_context.name,
                    "width": s.codec_context.width, "height": s.codec_context.height,
                    "avg_frame_rate": fps_r, "r_frame_rate": fps_r,
                    "nb_frames": str(s.frames or int(round(dur * fps_f))), "duration": str(dur), "tags": dict(s.metadata or {}),
                })
            elif s.type == "audio":
                streams.append({"index": s.index, "codec_type": "audio", "codec_name": s.codec_context.name, "sample_rate": str(s.codec_context.sample_rate or 48000), "channels": s.codec_context.channels or 2, "duration": str(dur)})
        return {"format": {"duration": str(dur), "filename": str(path), "format_name": c.format.name}, "streams": streams}


def _ensure_rea_media_tools(bin_dir: Path) -> bool:
    cur_path = os.environ.get("PATH", "")
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool) and (found := find_ffmpeg_binary(tool)):
            found_p = Path(found)
            expected_name = f"{tool}.exe" if os.name == "nt" else tool
            if found_p.name.lower() == expected_name.lower():
                # Keep dynamically-linked binaries (e.g. Shotcut ffmpeg.exe) in their own directory alongside sibling DLLs!
                parent_s = str(found_p.parent)
                if parent_s not in cur_path:
                    cur_path = f"{parent_s}{os.pathsep}{cur_path}"
                    os.environ["PATH"] = cur_path
            else:
                # Static single-file binary (e.g. imageio_ffmpeg ffmpeg-win-x86_64-*.exe): copy under standard name
                bin_dir.mkdir(parents=True, exist_ok=True)
                dst = bin_dir / expected_name
                if not dst.is_file():
                    shutil.copy2(found, dst)
                if str(bin_dir) not in cur_path:
                    cur_path = f"{bin_dir}{os.pathsep}{cur_path}"
                    os.environ["PATH"] = cur_path
    if not shutil.which("ffmpeg"):
        return False
    if not shutil.which("ffprobe"):
        try:
            import rea_video.media as rmedia  # type: ignore

            rmedia.ffprobe = _pyav_ffprobe_dict
            rmedia.duration_s = lambda p: float((_pyav_ffprobe_dict(p).get("format") or {}).get("duration") or 0.0)
            rmedia.require_tools = lambda tools=("ffmpeg", "ffprobe"): None if shutil.which("ffmpeg") else (_ for _ in ()).throw(rmedia.MediaError("ffmpeg not found"))
        except Exception:
            return False
    return True


def vendor_engine_status() -> dict[str, Any]:
    root = repo_root() / "vendor"
    rea_mod = import_rea_video()
    return {
        "rea_video_present": (root / "rea-video" / "rea_video" / "videomd.py").is_file(),
        "rea_video_importable": rea_mod is not None,
        "rea_video_version": getattr(rea_mod, "__version__", None) if rea_mod else None,
        "hypit_present": (root / "hypit" / "packages").is_dir(),
        "screenwriting_skills_present": (root / "screenwriting-skills").is_dir(),
        "openreel_core_present": (root / "openreel-video" / "packages" / "core" / "src" / "index.ts").is_file(),
    }


def run_rea_video_decompose(video_path: Path, rea_dir: Path) -> dict[str, Any] | None:
    rea_mod = import_rea_video()
    if not rea_mod or not _ensure_rea_media_tools(rea_dir / "_bin"):
        return None
    try:
        from rea_video.pipeline import decompose  # type: ignore

        rea_dir.mkdir(parents=True, exist_ok=True)
        res = decompose(video_path, rea_dir, use_vlm=False, whole_vlm=False, ocr=False, asr=False, stems=False, speakers=False, workers=2, lang="zh")
        vmd_path = rea_dir / "VIDEO.md"
        return {
            "engine": f"rea-video/{getattr(rea_mod, '__version__', '0.1.0')}",
            "result": res if isinstance(res, dict) else {},
            "video_md": vmd_path.read_text(encoding="utf-8", errors="ignore") if vmd_path.is_file() else None,
        }
    except Exception as exc:
        return {"engine": "rea-video", "error": str(exc)[:300]}
