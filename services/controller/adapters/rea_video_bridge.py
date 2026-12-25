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


def _ensure_rea_media_tools(bin_dir: Path) -> bool:
    """Resolve real ffmpeg & ffprobe binaries into PATH cleanly without runtime monkey-patching upstream rea_video."""
    cur_path = os.environ.get("PATH", "")
    for tool in ("ffmpeg", "ffprobe"):
        if not shutil.which(tool) and (found := find_ffmpeg_binary(tool)):
            found_p = Path(found)
            expected_name = f"{tool}.exe" if os.name == "nt" else tool
            if found_p.name.lower() == expected_name.lower():
                parent_s = str(found_p.parent)
                if parent_s not in cur_path:
                    cur_path = f"{parent_s}{os.pathsep}{cur_path}"
                    os.environ["PATH"] = cur_path
            else:
                bin_dir.mkdir(parents=True, exist_ok=True)
                dst = bin_dir / expected_name
                if not dst.is_file():
                    shutil.copy2(found, dst)
                if str(bin_dir) not in cur_path:
                    cur_path = f"{bin_dir}{os.pathsep}{cur_path}"
                    os.environ["PATH"] = cur_path
    return bool(shutil.which("ffmpeg") and shutil.which("ffprobe"))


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


def _validate_videomd_with_upstream(vmd_text: str | None, rea_dir: Path | None = None) -> dict[str, Any]:
    """Validate emitted VIDEO.md package strictly via unmodified upstream `rea_video.videomd.check(root)`."""
    if not vmd_text or not vmd_text.strip():
        return {"validated": False, "reason": "empty_videomd"}
    try:
        from rea_video import videomd as upstream_vmd  # type: ignore

        check_fn = getattr(upstream_vmd, "check", None)
        if callable(check_fn) and rea_dir is not None and rea_dir.is_dir():
            problems = check_fn(rea_dir)
            probs = list(problems or [])
            return {
                "validated": len(probs) == 0,
                "validator": "rea_video.videomd.check",
                "problems": probs[:10],
                "summary": "conforms" if not probs else f"{len(probs)} schema issues",
            }
        return {"validated": False, "validator": "rea_video.videomd.check", "reason": "missing_package_dir_or_checker"}
    except ImportError:
        return {"validated": False, "validator": "rea_video.videomd.check", "reason": "videomd_reference_package_not_installed"}
    except Exception as exc:
        return {"validated": False, "validator": "rea_video.videomd.check", "reason": str(exc)[:180]}


def run_rea_video_decompose(
    video_path: Path,
    rea_dir: Path,
    *,
    lang: str = "zh",
    requested_tracks: list[str] | None = None,
    use_vlm: bool = False,
) -> dict[str, Any] | None:
    rea_mod = import_rea_video()
    if not rea_mod or not _ensure_rea_media_tools(rea_dir / "_bin"):
        return None
    tracks = set(requested_tracks or ["shots", "audio", "semantics"])
    import importlib.util as _ilu

    has_asr = bool(_ilu.find_spec("faster_whisper") or _ilu.find_spec("whisper"))
    has_ocr = bool(_ilu.find_spec("rapidocr_onnxruntime") or _ilu.find_spec("paddleocr") or _ilu.find_spec("easyocr"))
    has_stems = bool(_ilu.find_spec("demucs") or _ilu.find_spec("audio_separator"))
    has_speakers = bool(_ilu.find_spec("pyannote"))
    want_asr = has_asr and ("asr" in tracks or "audio" in tracks)
    want_ocr = has_ocr and ("ocr" in tracks or "semantics" in tracks)
    want_stems = has_stems and ("stems" in tracks or "audio" in tracks)
    want_speakers = has_speakers and ("speakers" in tracks or "asr" in tracks)
    norm_lang = (lang or "zh").split("-")[0].lower() or "zh"
    try:
        from rea_video.pipeline import decompose  # type: ignore

        rea_dir.mkdir(parents=True, exist_ok=True)
        res = decompose(
            video_path,
            rea_dir,
            use_vlm=use_vlm,
            whole_vlm=use_vlm,
            ocr=want_ocr,
            asr=want_asr,
            stems=want_stems,
            speakers=want_speakers,
            workers=2,
            lang=norm_lang,
        )
        vmd_path = rea_dir / "VIDEO.md"
        vmd_text = vmd_path.read_text(encoding="utf-8", errors="ignore") if vmd_path.is_file() else None
        return {
            "engine": f"rea-video/{getattr(rea_mod, '__version__', '0.1.0')}",
            "result": res if isinstance(res, dict) else {},
            "video_md": vmd_text,
            "videomd_validation": _validate_videomd_with_upstream(vmd_text, rea_dir),
            "enabled_passes": {"asr": want_asr, "ocr": want_ocr, "stems": want_stems, "speakers": want_speakers, "vlm": use_vlm, "lang": norm_lang},
        }
    except Exception as exc:
        return {"engine": "rea-video", "error": str(exc)[:300]}
