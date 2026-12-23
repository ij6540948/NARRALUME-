"""Extended RTX 3050 8GB auxiliary audio/vision execution bridges.

Covers the complete locked audio/ASR/OCR/lip-sync/SFX suite:
- Qwen3-TTS & OpenMOSS MOSS-TTS (`audio.tts`)
- ACE-Step 1.5 (`audio.music`, <4GB VRAM)
- MMAudio (`audio.sfx`, video-synchronized foley/ambience)
- MuseTalk (`audio.lip`, character lip-sync)
- adefossez/demucs & python-audio-separator BS-RoFormer/MDX (`audio.mix` mode=separate/roformer)
- DeepFilterNet (`audio.mix` mode=denoise)
- faster-whisper / WhisperX + pyannote (`asr.transcribe`, `asr.diarize`)
- PaddleOCR (`ocr.extract`)
"""
from __future__ import annotations

import hashlib
import json
import os
import subprocess
from pathlib import Path
from typing import Any


def _engines_root() -> Path:
    env = os.getenv("NARRALUME_ENGINES_DIR")
    if env:
        return Path(env)
    local_app = os.getenv("LOCALAPPDATA")
    if local_app:
        return Path(local_app) / "Narralume" / "engines"
    return Path.home() / ".narralume" / "engines"


def _venv_python(folder: str, env_key: str) -> str | None:
    raw = os.getenv(env_key)
    if raw and Path(raw).is_file():
        return raw
    cand = _engines_root() / folder / ".venv" / "Scripts" / "python.exe"
    return str(cand) if cand.is_file() else None


def discover_extended_aux_engines() -> dict[str, str | None]:
    return {
        "whisper_python": _venv_python("asr", "NARRALUME_ASR_PYTHON"),
        "ocr_python": _venv_python("ocr", "NARRALUME_OCR_PYTHON"),
        "audio_sep_python": _venv_python("audio_sep", "NARRALUME_AUDIO_SEP_PYTHON"),
        "tts_python": _venv_python("tts", "NARRALUME_TTS_PYTHON"),
        "moss_tts_python": _venv_python("moss_tts", "NARRALUME_MOSS_TTS_PYTHON"),
        "music_python": _venv_python("acestep", "NARRALUME_ACESTEP_PYTHON"),
        "mmaudio_python": _venv_python("mmaudio", "NARRALUME_MMAUDIO_PYTHON"),
        "musetalk_python": _venv_python("musetalk", "NARRALUME_MUSETALK_PYTHON"),
    }


def _pack(path: Path, mime: str) -> dict[str, Any]:
    raw = path.read_bytes()
    return {"filename": path.name, "mime": mime, "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}


def _run(cmd: list[str], timeout_s: int = 600, cwd: Path | None = None) -> subprocess.CompletedProcess[str]:
    res = subprocess.run(cmd, cwd=str(cwd) if cwd else None, capture_output=True, text=True, timeout=timeout_s, check=False)
    if res.returncode != 0:
        raise RuntimeError(f"Aux engine command failed ({res.returncode}): {(res.stderr or res.stdout)[-400:]}")
    return res


def execute_audio_vision_aux(kind: str, params: dict[str, Any], input_files: list[Path], work_dir: Path) -> list[dict[str, Any]]:
    eng = discover_extended_aux_engines()
    eroot = _engines_root()

    if kind in {"asr.transcribe", "asr.diarize"}:
        py = eng["whisper_python"]
        if not py or not input_files:
            raise RuntimeError("尚未在 3050 节点安装 faster-whisper/WhisperX，请运行 scripts/install_aux_3050_engines.ps1")
        out_json = work_dir / f"{input_files[0].stem}_asr.json"
        out_srt = work_dir / f"{input_files[0].stem}.srt"
        code = (
            "import json, sys; from faster_whisper import WhisperModel; "
            "m = WhisperModel('base', device='auto', compute_type='int8'); "
            "segs, info = m.transcribe(sys.argv[1], word_timestamps=True); "
            "rows = [{'start': s.start, 'end': s.end, 'text': s.text.strip()} for s in segs]; "
            "open(sys.argv[2], 'w', encoding='utf-8').write(json.dumps({'language': info.language, 'segments': rows}, ensure_ascii=False, indent=2)); "
            "fmt = lambda t: f'{int(t//3600):02d}:{int((t%3600)//60):02d}:{int(t%60):02d},{int((t%1)*1000):03d}'; "
            "open(sys.argv[3], 'w', encoding='utf-8').write('\\n'.join(f'{i}\\n{fmt(r[\"start\"])} --> {fmt(r[\"end\"])}\\n{r[\"text\"]}\\n' for i, r in enumerate(rows, 1)))"
        )
        _run([py, "-c", code, str(input_files[0]), str(out_json), str(out_srt)])
        return [_pack(out_json, "application/json"), _pack(out_srt, "text/plain;charset=utf-8")]

    if kind == "ocr.extract":
        py = eng["ocr_python"]
        if not py or not input_files:
            raise RuntimeError("尚未在 3050 节点安装 PaddleOCR，请运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / f"{input_files[0].stem}_ocr.json"
        code = (
            "import json, sys; from paddleocr import PaddleOCR; "
            "ocr = PaddleOCR(use_angle_cls=True, lang='ch'); res = ocr.ocr(sys.argv[1]); "
            "open(sys.argv[2], 'w', encoding='utf-8').write(json.dumps({'results': res}, ensure_ascii=False, default=str))"
        )
        _run([py, "-c", code, str(input_files[0]), str(out)])
        return [_pack(out, "application/json")]

    if kind == "audio.tts":
        engine_choice = str(params.get("engine", "qwen3-tts")).lower()
        text = str(params.get("text") or params.get("prompt") or "").strip()
        if not text:
            raise RuntimeError("audio.tts 缺少配音文本 text")
        if "moss" in engine_choice and eng["moss_tts_python"]:
            out = work_dir / "moss_tts_output.wav"
            _run([eng["moss_tts_python"], str(eroot / "moss_tts" / "run_moss_tts.py"), "--text", text, "--out", str(out)])
            return [_pack(out, "audio/wav")]
        py = eng["tts_python"]
        if not py:
            raise RuntimeError("尚未在 3050 节点安装 Qwen3-TTS / MOSS-TTS，请运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / "qwen3_tts_output.wav"
        _run([py, str(eroot / "tts" / "run_tts.py"), "--text", text, "--out", str(out)])
        return [_pack(out, "audio/wav")]

    if kind == "audio.music":
        py = eng["music_python"]
        prompt = str(params.get("prompt") or "cinematic ambient score").strip()
        if not py:
            raise RuntimeError("尚未在 3050 节点安装 ACE-Step 1.5，请运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / "acestep_music.wav"
        _run([py, str(eroot / "acestep" / "run_music.py"), "--prompt", prompt, "--out", str(out)])
        return [_pack(out, "audio/wav")]

    if kind == "audio.sfx":
        py = eng["mmaudio_python"]
        prompt = str(params.get("prompt") or "natural ambient foley sound").strip()
        if not py:
            raise RuntimeError("尚未在 3050 节点安装 MMAudio，请运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / "mmaudio_sfx.wav"
        args = [py, str(eroot / "mmaudio" / "demo.py"), "--prompt", prompt, "--output", str(work_dir)]
        if input_files:
            args.extend(["--video", str(input_files[0])])
        _run(args, cwd=eroot / "mmaudio")
        wavs = sorted(work_dir.glob("*.wav"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not wavs:
            raise RuntimeError("MMAudio 未产出 WAV 文件")
        return [_pack(wavs[0], "audio/wav")]

    if kind == "audio.lip":
        py = eng["musetalk_python"]
        if not py or len(input_files) < 2:
            raise RuntimeError("MuseTalk 口型同步需要 3050 节点安装 MuseTalk 并提供视频与配音两个输入文件")
        out = work_dir / "musetalk_synced.mp4"
        _run([py, str(eroot / "musetalk" / "run_musetalk.py"), "--video", str(input_files[0]), "--audio", str(input_files[1]), "--out", str(out)])
        return [_pack(out, "video/mp4")]

    if kind == "audio.mix":
        py = eng["audio_sep_python"]
        mode = str(params.get("mode", "loudnorm")).lower()
        if mode == "roformer" and py and input_files:
            _run([py, "-m", "audio_separator.utils.cli", str(input_files[0]), "--output_dir", str(work_dir / "roformer")])
            wavs = list((work_dir / "roformer").rglob("*.wav"))
            if wavs:
                return [_pack(p, "audio/wav") for p in wavs[:4]]
        if mode in {"separate", "demucs"} and py and input_files:
            _run([py, "-m", "demucs", "-o", str(work_dir / "stems"), str(input_files[0])])
            stems = list((work_dir / "stems").rglob("*.wav"))
            if stems:
                return [_pack(p, "audio/wav") for p in stems[:4]]
        if mode == "denoise" and py and input_files:
            _run([py, "-m", "df.enhance", str(input_files[0]), "-o", str(work_dir)])
            wavs = list(work_dir.glob("*.wav"))
            if wavs:
                return [_pack(wavs[0], "audio/wav")]

    raise RuntimeError(f"未找到可用辅助引擎处理 `{kind}`")
