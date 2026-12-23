"""Real local execution bridge for RTX 3050 8GB (`aux_cuda`) & CPU auxiliary engines.

Strictly enforces hardware isolation: NEVER executes video.generate / video.extend / video.retake.
Executes real local binaries/venvs for FFmpeg/Shotcut melt, PySceneDetect, ffprobe QC,
faster-whisper/WhisperX, PaddleOCR, adefossez-demucs/audio-separator, DeepFilterNet,
Qwen3-TTS/MOSS-TTS, and ACE-Step 1.5.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

FORBIDDEN_VIDEO_TASKS = {"video.generate", "video.extend", "video.retake"}


def _find_binary(name: str, extra_candidates: list[Path] | None = None) -> str | None:
    found = shutil.which(name) or shutil.which(f"{name}.exe")
    if found:
        return found
    for cand in extra_candidates or []:
        if cand.is_file():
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


def discover_aux_engines() -> dict[str, Any]:
    """Probe real installed auxiliary tools and isolated engine venvs on this host."""
    eroot = _engines_root()
    ffmpeg = _find_binary(
        "ffmpeg",
        [
            eroot / "ffmpeg" / "ffmpeg.exe",
            Path(r"C:\FilmForge\platform\runtime\ffmpeg\ffmpeg.exe"),
            Path(r"C:\Program Files\Shotcut\ffmpeg.exe"),
        ],
    )
    ffprobe = _find_binary(
        "ffprobe",
        [
            eroot / "ffmpeg" / "ffprobe.exe",
            Path(r"C:\FilmForge\platform\runtime\ffmpeg\ffprobe.exe"),
            Path(r"C:\Program Files\Shotcut\ffprobe.exe"),
        ],
    )
    melt = _find_binary("melt", [Path(r"C:\Program Files\Shotcut\melt.exe"), eroot / "shotcut" / "melt.exe"])

    def _venv_py(folder: str, env_key: str) -> str | None:
        raw = os.getenv(env_key)
        if raw and Path(raw).is_file():
            return raw
        cand = eroot / folder / ".venv" / "Scripts" / "python.exe"
        return str(cand) if cand.is_file() else None

    return {
        "ffmpeg": ffmpeg,
        "ffprobe": ffprobe,
        "melt": melt,
        "scenedetect": _find_binary("scenedetect"),
        "whisper_python": _venv_py("asr", "NARRALUME_ASR_PYTHON"),
        "ocr_python": _venv_py("ocr", "NARRALUME_OCR_PYTHON"),
        "audio_sep_python": _venv_py("audio_sep", "NARRALUME_AUDIO_SEP_PYTHON"),
        "tts_python": _venv_py("tts", "NARRALUME_TTS_PYTHON"),
        "music_python": _venv_py("acestep", "NARRALUME_ACESTEP_PYTHON"),
    }


def _pack_artifact(path: Path, mime: str) -> dict[str, Any]:
    raw = path.read_bytes()
    return {
        "filename": path.name,
        "mime": mime,
        "bytes": raw,
        "sha256": hashlib.sha256(raw).hexdigest(),
        "size": len(raw),
    }


def _run_checked(cmd: list[str], timeout_s: int = 600) -> subprocess.CompletedProcess[str]:
    res = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout_s, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Command failed ({res.returncode}): {' '.join(cmd[:4])} -> {(res.stderr or res.stdout)[-400:]}")
    return res


def execute_aux_task(
    kind: str,
    params: dict[str, Any],
    input_files: list[Path],
    work_dir: Path,
) -> list[dict[str, Any]]:
    """Execute one real auxiliary job and return real generated output artifacts."""
    if kind in FORBIDDEN_VIDEO_TASKS:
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
            raise RuntimeError("media.proxy 需要 ffmpeg 与输入媒体文件（请运行 scripts/install_aux_3050_engines.ps1）")
        preset = str(params.get("preset", "720p_h264"))
        scale = "scale=-2:720" if "720" in preset else "scale=-2:540"
        out = work_dir / f"{input_files[0].stem}_proxy.mp4"
        _run_checked([ffmpeg, "-y", "-i", str(input_files[0]), "-vf", scale, "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-c:a", "aac", "-ar", "48000", str(out)])
        return [_pack_artifact(out, "video/mp4")]

    if kind in {"render.final", "color.grade"}:
        if not input_files:
            raise RuntimeError(f"{kind} 需要至少一个真实媒体输入文件")
        out = work_dir / "rendered_output.mp4"
        if engines["melt"] and kind == "render.final":
            _run_checked([engines["melt"], *[str(p) for p in input_files], "-consumer", f"avformat:{out}", "vcodec=libx264", "acodec=aac", "ar=48000"])
            return [_pack_artifact(out, "video/mp4")]
        if not ffmpeg:
            raise RuntimeError("未找到 melt.exe 或 ffmpeg，请运行 scripts/install_aux_3050_engines.ps1")
        if len(input_files) == 1:
            vf = "eq=contrast=1.05:saturation=1.06" if kind == "color.grade" else "null"
            _run_checked([ffmpeg, "-y", "-i", str(input_files[0]), "-vf", vf, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", str(out)])
        else:
            concat = work_dir / "concat.txt"
            concat.write_text("\n".join(f"file '{p.as_posix()}'" for p in input_files), encoding="utf-8")
            _run_checked([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(concat), "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", str(out)])
        return [_pack_artifact(out, "video/mp4")]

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

    if kind == "audio.mix":
        if not input_files:
            raise RuntimeError("audio.mix 需要输入音频或视频文件")
        mode = str(params.get("mode", "loudnorm"))
        if mode in {"separate", "demucs"} and engines["audio_sep_python"]:
            _run_checked([engines["audio_sep_python"], "-m", "demucs", "-o", str(work_dir / "stems"), str(input_files[0])])
            stems = list((work_dir / "stems").rglob("*.wav"))
            if stems:
                return [_pack_artifact(p, "audio/wav") for p in stems[:4]]
        if mode == "denoise" and engines["audio_sep_python"]:
            _run_checked([engines["audio_sep_python"], "-m", "df.enhance", str(input_files[0]), "-o", str(work_dir)])
            wavs = list(work_dir.glob("*.wav"))
            if wavs:
                return [_pack_artifact(wavs[0], "audio/wav")]
        if not ffmpeg:
            raise RuntimeError("audio.mix 需要 ffmpeg 或 demucs/deepfilternet（请运行 scripts/install_aux_3050_engines.ps1）")
        out = work_dir / f"{input_files[0].stem}_mix_48k.wav"
        _run_checked([ffmpeg, "-y", "-i", str(input_files[0]), "-af", "loudnorm=I=-14:TP=-1.5:LRA=11", "-ar", "48000", "-ac", "2", str(out)])
        return [_pack_artifact(out, "audio/wav")]

    if kind in {"asr.transcribe", "asr.diarize"}:
        py = engines["whisper_python"]
        if not py or not input_files:
            raise RuntimeError("尚未安装 faster-whisper/WhisperX 辅助环境，请在 3050 电脑运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / f"{input_files[0].stem}_asr.json"
        code = (
            "import json, sys; from faster_whisper import WhisperModel; "
            "m = WhisperModel('base', device='auto', compute_type='int8'); "
            "segs, info = m.transcribe(sys.argv[1]); "
            "rows = [{'start': s.start, 'end': s.end, 'text': s.text.strip()} for s in segs]; "
            "open(sys.argv[2], 'w', encoding='utf-8').write(json.dumps({'language': info.language, 'segments': rows}, ensure_ascii=False, indent=2))"
        )
        _run_checked([py, "-c", code, str(input_files[0]), str(out)])
        return [_pack_artifact(out, "application/json")]

    if kind == "ocr.extract":
        py = engines["ocr_python"]
        if not py or not input_files:
            raise RuntimeError("尚未安装 PaddleOCR 辅助环境，请在 3050 电脑运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / f"{input_files[0].stem}_ocr.json"
        code = (
            "import json, sys; from paddleocr import PaddleOCR; "
            "ocr = PaddleOCR(use_angle_cls=True, lang='ch'); res = ocr.ocr(sys.argv[1]); "
            "open(sys.argv[2], 'w', encoding='utf-8').write(json.dumps({'results': res}, ensure_ascii=False, default=str))"
        )
        _run_checked([py, "-c", code, str(input_files[0]), str(out)])
        return [_pack_artifact(out, "application/json")]

    if kind == "audio.tts":
        py = engines["tts_python"]
        text = str(params.get("text") or params.get("prompt") or "").strip()
        if not py:
            raise RuntimeError("尚未安装 Qwen3-TTS / MOSS-TTS 辅助环境，请在 3050 电脑运行 scripts/install_aux_3050_engines.ps1")
        if not text:
            raise RuntimeError("audio.tts 缺少配音文本 text")
        out = work_dir / "tts_output.wav"
        _run_checked([py, str(_engines_root() / "tts" / "run_tts.py"), "--text", text, "--out", str(out)])
        return [_pack_artifact(out, "audio/wav")]

    if kind == "audio.music":
        py = engines["music_python"]
        prompt = str(params.get("prompt") or "cinematic ambient score").strip()
        if not py:
            raise RuntimeError("尚未安装 ACE-Step 1.5 辅助环境，请在 3050 电脑运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / "music_output.wav"
        _run_checked([py, str(_engines_root() / "acestep" / "run_music.py"), "--prompt", prompt, "--out", str(out)])
        return [_pack_artifact(out, "audio/wav")]

    raise RuntimeError(f"暂未实现辅助任务类型: {kind}")
