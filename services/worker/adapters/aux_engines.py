"""Real local execution bridge for RTX 3050 8GB (`aux_cuda`) & CPU auxiliary engines.

Strictly enforces hardware isolation: NEVER executes video.generate / video.extend / video.retake.
Handles core FFmpeg/MLT/PySceneDetect/ffprobe tasks directly and delegates specialized neural
audio/ASR/OCR/lip-sync/SFX tasks to `adapters.aux_audio_vision`.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

from .aux_audio_vision import discover_extended_aux_engines, execute_audio_vision_aux

FORBIDDEN_VIDEO_TASKS = {"video.generate", "video.extend", "video.retake", "video.condition"}


def _is_real_mlt_melt(exe_path: str) -> bool:
    """Confirm `melt` binary is Shotcut/MLT rather than unrelated WiX Toolset melt.exe."""
    try:
        res = subprocess.run([exe_path, "-version"], capture_output=True, text=True, timeout=3, check=False)
        out = (res.stdout + "\n" + res.stderr).lower()
        return "mlt" in out and "wix" not in out
    except Exception:
        return False


def _find_binary(name: str, extra_candidates: list[Path] | None = None) -> str | None:
    found = shutil.which(name) or shutil.which(f"{name}.exe")
    if found and (name != "melt" or _is_real_mlt_melt(found)):
        return found
    for cand in extra_candidates or []:
        if cand.is_file() and (name != "melt" or _is_real_mlt_melt(str(cand))):
            return str(cand)
    if name == "ffmpeg":
        try:
            import imageio_ffmpeg

            exe = imageio_ffmpeg.get_ffmpeg_exe()
            if exe and Path(exe).is_file():
                return exe
        except Exception:
            pass
    return None


def _engines_root() -> Path:
    env = os.getenv("NARRALUME_ENGINES_DIR")
    if env:
        return Path(env)
    local_app = os.getenv("LOCALAPPDATA")
    if local_app:
        return Path(local_app) / "Narralume" / "engines"
    return Path.home() / ".narralume" / "engines"


_AMF_ENCODER_CACHE: dict[str, bool] = {}


def _ffmpeg_supports_amf(ffmpeg: str | None) -> bool:
    if not ffmpeg:
        return False
    if ffmpeg in _AMF_ENCODER_CACHE:
        return _AMF_ENCODER_CACHE[ffmpeg]
    try:
        res = subprocess.run([ffmpeg, "-hide_banner", "-encoders"], capture_output=True, text=True, timeout=4, check=False)
        ok = "h264_amf" in (res.stdout or "")
    except Exception:
        ok = False
    _AMF_ENCODER_CACHE[ffmpeg] = ok
    return ok


def discover_aux_engines() -> dict[str, Any]:
    """Probe real installed auxiliary tools and isolated engine venvs on this host (incl. AMD AMF & Vulkan tools)."""
    eroot = _engines_root()
    ffmpeg = _find_binary(
        "ffmpeg",
        [eroot / "ffmpeg" / "ffmpeg.exe", Path(r"C:\Program Files\Shotcut\ffmpeg.exe")],
    )
    base = {
        "ffmpeg": ffmpeg,
        "ffprobe": _find_binary(
            "ffprobe",
            [eroot / "ffmpeg" / "ffprobe.exe", Path(r"C:\Program Files\Shotcut\ffprobe.exe")],
        ),
        "melt": _find_binary("melt", [Path(r"C:\Program Files\Shotcut\melt.exe"), eroot / "shotcut" / "melt.exe"]),
        "scenedetect": _find_binary(
            "scenedetect",
            [eroot / "scenedetect" / ".venv" / "Scripts" / "scenedetect.exe", eroot / "scenedetect" / ".venv" / "bin" / "scenedetect"],
        ),
        "amf_h264": _ffmpeg_supports_amf(ffmpeg),
        "upscayl_vulkan": _find_binary("upscayl-bin", [eroot / "vulkan" / "upscayl-bin.exe"]),
        "rife_vulkan": _find_binary("rife-ncnn-vulkan", [eroot / "vulkan" / "rife-ncnn-vulkan.exe"]),
    }
    base.update(discover_extended_aux_engines())
    return base


def _run_ffmpeg_video_encode(
    ffmpeg: str,
    base_args: list[str],
    out: Path,
    *,
    prefer_amf: bool = False,
    extra_args: list[str] | None = None,
    container: str | None = None,
) -> None:
    """Encode VP9/Opus for WebM, or AMD AMF GPU hardware encoder when requested & available with libx264 fallback."""
    if (container or "").lower() == "webm" or out.suffix.lower() == ".webm":
        tail = [*(extra_args or []), "-pix_fmt", "yuv420p", "-c:a", "libopus", "-ar", "48000", str(out)]
        _run_checked([ffmpeg, "-y", *base_args, "-c:v", "libvpx-vp9", "-crf", "30", "-b:v", "0", *tail])
        return
    tail = [*(extra_args or []), "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", str(out)]
    if prefer_amf and _ffmpeg_supports_amf(ffmpeg):
        res = subprocess.run([ffmpeg, "-y", *base_args, "-c:v", "h264_amf", "-quality", "balanced", *tail], capture_output=True, text=True, timeout=600, check=False)
        if res.returncode == 0 and out.is_file() and out.stat().st_size > 0:
            return
    _run_checked([ffmpeg, "-y", *base_args, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", *tail])


def _pack_artifact(path: Path, mime: str) -> dict[str, Any]:
    raw = path.read_bytes()
    return {"filename": path.name, "mime": mime, "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}


def _run_checked(cmd: list[str], timeout_s: int = 600) -> subprocess.CompletedProcess[str]:
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd[:4])} -> {(res.stderr or res.stdout)[-400:]}")
    return res


def execute_aux_task(kind: str, params: dict[str, Any], input_files: list[Path], work_dir: Path) -> list[dict[str, Any]]:
    """Execute one real auxiliary job and return real generated output artifacts."""
    if kind in FORBIDDEN_VIDEO_TASKS or kind.startswith("video."):
        raise PermissionError(f"Aux engine strictly refuses video generation task `{kind}`")

    work_dir.mkdir(parents=True, exist_ok=True)
    engines = discover_aux_engines()
    ffmpeg = engines["ffmpeg"]
    ffprobe = engines["ffprobe"]

    if kind == "quality.technical":
        if not ffprobe or not input_files:
            raise RuntimeError("quality.technical 需要 ffprobe 与输入媒体文件")
        res = _run_checked([ffprobe, "-v", "quiet", "-print_format", "json", "-show_format", "-show_streams", str(input_files[0])])
        out = work_dir / f"{input_files[0].stem}_qc.json"
        out.write_text(res.stdout, encoding="utf-8")
        return [_pack_artifact(out, "application/json")]

    if kind == "media.proxy":
        if not ffmpeg or not input_files:
            raise RuntimeError("media.proxy 需要 ffmpeg 与输入媒体文件")
        preset = str(params.get("preset", "720p_h264"))
        scale = "scale=-2:720" if "720" in preset else "scale=-2:540"
        out = work_dir / f"{input_files[0].stem}_proxy.mp4"
        _run_ffmpeg_video_encode(ffmpeg, ["-i", str(input_files[0]), "-vf", scale], out, prefer_amf=bool(params.get("_prefer_amf")))
        return [_pack_artifact(out, "video/mp4")]

    if kind in {"render.final", "color.grade"}:
        if not input_files:
            raise RuntimeError(f"{kind} 需要至少一个真实媒体输入文件")
        ext = str(params.get("container", "mp4")).lower()
        ext = ext if ext in {"mp4", "mov", "webm"} else "mp4"
        mime_map = {"mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm"}
        out = work_dir / f"rendered_output.{ext}"
        if kind == "render.final" and isinstance(params.get("render_plan"), dict):
            if not ffmpeg:
                raise RuntimeError("render.final 多轨合成需要 ffmpeg，拒绝丢弃 render_plan 退化执行")
            id_order = list(params.get("asset_id_order") or [])
            resolver = {aid: input_files[idx] for idx, aid in enumerate(id_order) if idx < len(input_files)}
            # Try frozen/bundled `adapters.timeline_compositor` first (PyInstaller NarralumeWorker.exe), then frozen `controller_adapters` / source tree fallback
            mod = None
            try:
                import adapters.timeline_compositor as _bundled_comp  # type: ignore[import-not-found]

                mod = _bundled_comp
            except Exception:
                import importlib.util
                import sys
                import adapters as _adapters_pkg

                cand_dirs = [Path(__file__).resolve().parents[2] / "controller" / "adapters"]
                if getattr(sys, "frozen", False) and hasattr(sys, "_MEIPASS"):
                    cand_dirs.insert(0, Path(getattr(sys, "_MEIPASS")) / "controller_adapters")
                for ad_dir in cand_dirs:
                    comp_file = ad_dir / "timeline_compositor.py"
                    if comp_file.is_file():
                        try:
                            if str(ad_dir) not in _adapters_pkg.__path__:
                                _adapters_pkg.__path__.append(str(ad_dir))
                            spec = importlib.util.spec_from_file_location("adapters.timeline_compositor", str(comp_file))
                            if spec and spec.loader:
                                _loaded = importlib.util.module_from_spec(spec)
                                sys.modules["adapters.timeline_compositor"] = _loaded
                                spec.loader.exec_module(_loaded)
                                mod = _loaded
                                break
                        except Exception:
                            mod = None
            if mod is None:
                raise RuntimeError("render.final 多轨合成失败：未加载到 adapters.timeline_compositor，拒绝丢弃 render_plan 退化为原始素材拼接")
            try:
                prefer_amf = bool(params.get("_prefer_amf"))
                mod.composite_multitrack_mlt(
                    ffmpeg,
                    params["render_plan"],
                    [],
                    resolver,
                    out,
                    preset=str(params.get("preset", "1080p_h264")),
                    loudness_lufs=float(params.get("loudness_lufs", -14.0)),
                    burn_subtitles=bool(params.get("burn_subtitles", False)),
                    prefer_nvenc=not prefer_amf,
                    prefer_amf=prefer_amf,
                    melt_bin=engines.get("melt"),
                )
                return [_pack_artifact(out, mime_map[ext])]
            except Exception as exc:
                raise RuntimeError(f"render.final 多轨合成失败（已保留 render_plan 语义并拒绝静默丢弃退化）: {exc}") from exc
        if engines["melt"] and kind == "render.final":
            prefer_amf = bool(params.get("_prefer_amf"))
            if ext == "webm":
                _run_checked([engines["melt"], *[str(p) for p in input_files], "-consumer", f"avformat:{out}", "vcodec=libvpx-vp9", "crf=30", "b=0", "acodec=libopus", "ar=48000"])
                return [_pack_artifact(out, mime_map[ext])]
            if prefer_amf and _ffmpeg_supports_amf(ffmpeg):
                res_amf = subprocess.run([engines["melt"], *[str(p) for p in input_files], "-consumer", f"avformat:{out}", "vcodec=h264_amf", "acodec=aac", "ar=48000"], capture_output=True, text=True, timeout=600, check=False)
                if res_amf.returncode == 0 and out.is_file() and out.stat().st_size > 100:
                    return [_pack_artifact(out, mime_map[ext])]
            _run_checked([engines["melt"], *[str(p) for p in input_files], "-consumer", f"avformat:{out}", "vcodec=libx264", "acodec=aac", "ar=48000"])
            return [_pack_artifact(out, mime_map[ext])]
        if not ffmpeg:
            raise RuntimeError("未找到 melt.exe 或 ffmpeg")
        if len(input_files) == 1:
            lut_path = params.get("lut_path")
            vf = f"lut3d='{Path(lut_path).as_posix()}'" if (lut_path and Path(lut_path).is_file()) else ("eq=contrast=1.05:saturation=1.06" if kind == "color.grade" else "null")
            _run_ffmpeg_video_encode(ffmpeg, ["-i", str(input_files[0]), "-vf", vf], out, prefer_amf=bool(params.get("_prefer_amf")), container=ext)
        else:
            concat = work_dir / "concat.txt"
            concat.write_text("\n".join(f"file '{p.as_posix()}'" for p in input_files), encoding="utf-8")
            _run_ffmpeg_video_encode(ffmpeg, ["-f", "concat", "-safe", "0", "-i", str(concat)], out, prefer_amf=bool(params.get("_prefer_amf")), container=ext)
        return [_pack_artifact(out, mime_map[ext])]

    if kind == "scene.detect":
        if not input_files:
            raise RuntimeError("scene.detect 需要输入视频文件")
        out = work_dir / f"{input_files[0].stem}_scenes.json"
        if engines["scenedetect"]:
            _run_checked([engines["scenedetect"], "-i", str(input_files[0]), "detect-content", "list-scenes", "-o", str(work_dir)])
            csvs = list(work_dir.glob("*.csv"))
            payload = {"engine": "pyscenedetect", "csv": csvs[0].read_text(encoding="utf-8") if csvs else ""}
            out.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
            return [_pack_artifact(out, "application/json")]
        if not ffmpeg:
            raise RuntimeError("未找到 scenedetect 或 ffmpeg")
        res = subprocess.run([ffmpeg, "-i", str(input_files[0]), "-vf", "select='gt(scene,0.3)',showinfo", "-f", "null", "-"], capture_output=True, text=True, check=False)
        cuts = [ln for ln in res.stderr.splitlines() if "pts_time:" in ln]
        out.write_text(json.dumps({"engine": "ffmpeg-scene", "cuts_count": len(cuts), "raw_lines": cuts[:100]}, ensure_ascii=False, indent=2), encoding="utf-8")
        return [_pack_artifact(out, "application/json")]

    if kind == "audio.mix" and str(params.get("mode", "loudnorm")).lower() == "loudnorm":
        if not ffmpeg or not input_files:
            raise RuntimeError("audio.mix 需要 ffmpeg 与输入音频/视频文件")
        out = work_dir / f"{input_files[0].stem}_mix_48k.wav"
        _run_checked([ffmpeg, "-y", "-i", str(input_files[0]), "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "2", str(out)])
        return [_pack_artifact(out, "audio/wav")]

    return execute_audio_vision_aux(kind, params, input_files, work_dir)
