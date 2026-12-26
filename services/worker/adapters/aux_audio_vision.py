"""Extended RTX 3050 8GB auxiliary audio/vision execution bridges using REAL checked-in engine_runners/.

Covers the complete locked audio/ASR/OCR/lip-sync/SFX suite:
- Qwen3-TTS (`audio.tts` -> `engine_runners/run_qwen3_tts.py`)
- OpenMOSS MOSS-TTS (`audio.tts` engine=moss -> `engine_runners/run_moss_tts.py`)
- ACE-Step 1.5 (`audio.music`, <4GB VRAM -> `engine_runners/run_acestep.py`)
- MMAudio (`audio.sfx`, video-synchronized foley -> `mmaudio/demo.py`)
- MuseTalk (`audio.lip`, character lip-sync -> `engine_runners/run_musetalk.py`)
- adefossez/demucs & python-audio-separator BS-RoFormer/MDX (`audio.mix` mode=separate/roformer)
- DeepFilterNet (`audio.mix` mode=denoise)
- faster-whisper / WhisperX (`asr.transcribe`, `asr.diarize`)
- PaddleOCR (`ocr.extract`)
"""
from __future__ import annotations

import hashlib
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

from .pluggable_executor import execute_pluggable_engine
from .workflow_loader import load_worker_studio_settings

_DEFAULT_TTS_SPEAKERS = ("Vivian", "Serena", "Uncle_Fu", "Dylan", "Eric", "Ryan", "Aiden", "Ono_Anna", "Sohee")
_RUNNER_FLAG_CACHE: dict[tuple[str, str, str], bool] = {}


def _runner_supports_flag(py: str, script: Path, flag: str) -> bool:
    key = (py, str(script), flag)
    if key in _RUNNER_FLAG_CACHE:
        return _RUNNER_FLAG_CACHE[key]
    supported = False
    try:
        if script.is_file() and flag in script.read_text(encoding="utf-8", errors="ignore"):
            supported = True
    except Exception:
        pass
    if not supported:
        try:
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
            r = subprocess.run([py, str(script), "--help"], capture_output=True, text=True, timeout=5, check=False, creationflags=creationflags)
            supported = flag in ((r.stdout or "") + "\n" + (r.stderr or ""))
        except Exception:
            supported = False
    _RUNNER_FLAG_CACHE[key] = supported
    return supported


def _resolve_tts_speaker(params: dict[str, Any]) -> tuple[str | None, str, str]:
    raw_allowed = load_worker_studio_settings().get("tts_allowed_speakers")
    allowed = [str(s).strip() for s in raw_allowed if str(s).strip()] if isinstance(raw_allowed, list) and raw_allowed else list(_DEFAULT_TTS_SPEAKERS)
    allowed_by_low = {s.lower(): s for s in allowed}
    vp = params.get("voice_profile")
    cands: list[str] = []
    if isinstance(vp, dict):
        for k in ("speaker", "voice_id", "voice", "timbre", "note"):
            if (v := str(vp.get(k) or "").strip()):
                cands.append(v)
    elif isinstance(vp, str) and vp.strip():
        cands.append(vp.strip())
    for k in ("voice_hint", "speaker"):
        if (v := str(params.get(k) or "").strip()):
            cands.append(v)
    chosen: str | None = None
    for raw in cands:
        parts = [raw, raw.split(":", 1)[1].strip()] if ":" in raw else [raw]
        for tok in parts:
            if tok.lower() in allowed_by_low:
                chosen = allowed_by_low[tok.lower()]
                break
        if chosen:
            break
    if not chosen:
        for raw in cands:
            low = raw.lower()
            for spk_low, spk in allowed_by_low.items():
                if spk_low in low:
                    chosen = spk
                    break
            if chosen:
                break
    if not chosen and allowed:
        seed = next((c for c in cands if c.lower() not in {"narrator", "narrator_default", "auto", "default"}), "")
        if seed:
            chosen = allowed[int(hashlib.sha256(seed.encode("utf-8")).hexdigest()[:8], 16) % len(allowed)]
    emotion = str(params.get("emotion") or (vp.get("emotion") if isinstance(vp, dict) else "") or "").strip()
    instruct = str(params.get("instruct") or ((vp.get("instruct") or vp.get("style") or vp.get("note")) if isinstance(vp, dict) else "") or "").strip()
    return chosen, emotion, instruct


def _engines_root() -> Path:
    if (env := os.getenv("NARRALUME_ENGINES_DIR")):
        return Path(env)
    return (Path(la) / "Narralume" / "engines") if (la := os.getenv("LOCALAPPDATA")) else (Path.home() / ".narralume" / "engines")


def _runner_script(name: str) -> Path:
    """Resolve checked-in runner script both from source tree and inside PyInstaller frozen bundle."""
    if (mp := getattr(sys, "_MEIPASS", None)) and (cand := Path(mp) / "engine_runners" / name).is_file():
        return cand
    return Path(__file__).resolve().parents[1] / "engine_runners" / name


def _venv_python(folder: str, env_key: str) -> str | None:
    if (raw := os.getenv(env_key)) and Path(raw).is_file():
        return raw
    return next((str(c) for rel in (".venv/Scripts/python.exe", ".venv/bin/python") if (c := _engines_root() / folder / rel).is_file()), None)


def discover_extended_aux_engines() -> dict[str, str | None]:
    import importlib.util

    whisper_py = _venv_python("asr", "NARRALUME_ASR_PYTHON")
    if not whisper_py and importlib.util.find_spec("faster_whisper") is not None:
        whisper_py = sys.executable
    return {
        "whisper_python": whisper_py,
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
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    res = subprocess.run(cmd, cwd=str(cwd) if cwd else None, capture_output=True, text=True, timeout=timeout_s, check=False, creationflags=creationflags)
    if res.returncode != 0:
        raise RuntimeError(f"Aux engine command failed ({res.returncode}): {(res.stderr or res.stdout)[-400:]}")
    return res


def execute_audio_vision_aux(kind: str, params: dict[str, Any], input_files: list[Path], work_dir: Path) -> list[dict[str, Any]]:
    # 0. Universal pluggable engine execution (cli_template / http_api / comfyui_workflow) — ZERO tool hardcoding!
    spec = params.get("engine_spec") if isinstance(params.get("engine_spec"), dict) else None
    if spec and str(spec.get("runner_kind") or "builtin_runner").lower() != "builtin_runner":
        plugged = execute_pluggable_engine(spec, kind, params, input_files, work_dir)
        if plugged is not None:
            return plugged[0]

    eng = discover_extended_aux_engines()
    eroot = _engines_root()

    if kind in {"asr.transcribe", "asr.diarize"}:
        py = eng["whisper_python"]
        if not py or not input_files:
            raise RuntimeError("尚未在辅助节点安装 faster-whisper/WhisperX，请运行 scripts/install_aux_3050_engines.ps1")
        out_json = work_dir / f"{input_files[0].stem}_asr.json"
        out_srt = work_dir / f"{input_files[0].stem}.srt"
        w_model = str(params.get("whisper_model") or "base")
        w_compute = str(params.get("compute_type") or "int8")
        w_dev = "cpu" if os.getenv("NARRALUME_FORCE_CPU") == "1" else str(params.get("device") or "cpu")
        want_diarize = "1" if kind == "asr.diarize" else "0"
        code = (
            "import json, os, subprocess, sys; import numpy as np; from faster_whisper import WhisperModel\n"
            "src = sys.argv[1]\n"
            "try:\n"
            "  import imageio_ffmpeg\n"
            "  ff = imageio_ffmpeg.get_ffmpeg_exe()\n"
            "  cf = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if os.name == 'nt' else 0\n"
            "  p = subprocess.run([ff, '-nostdin', '-i', src, '-f', 'f32le', '-ac', '1', '-acodec', 'pcm_f32le', '-ar', '16000', 'pipe:1'], capture_output=True, timeout=60, creationflags=cf)\n"
            "  audio_in = np.frombuffer(p.stdout, dtype=np.float32) if (p.returncode == 0 and p.stdout) else src\n"
            "except Exception:\n"
            "  audio_in = src\n"
            "m = WhisperModel(sys.argv[4], device=sys.argv[7], compute_type=sys.argv[5])\n"
            "segs, info = m.transcribe(audio_in, word_timestamps=True)\n"
            "rows = [{'start': s.start, 'end': s.end, 'text': s.text.strip(), 'words': [{'word': w.word, 'start': w.start, 'end': w.end} for w in (s.words or [])]} for s in segs]\n"
            "diar_status = 'NOT_REQUESTED'\n"
            "if sys.argv[6] == '1':\n"
            "  try:\n"
            "    import whisperx; dev = 'cuda' if os.getenv('NARRALUME_FORCE_CPU') != '1' else 'cpu'\n"
            "    dp = whisperx.DiarizationPipeline(use_auth_token=os.getenv('HF_TOKEN') or None, device=dev)\n"
            "    diar_df = dp(src); res = whisperx.assign_word_speakers(diar_df, {'segments': rows})\n"
            "    rows = res.get('segments', rows); diar_status = 'WHISPERX_PYANNOTE_EXECUTED'\n"
            "  except Exception as exc:\n"
            "    diar_status = f'WHISPERX_PYANNOTE_UNAVAILABLE:{type(exc).__name__}'\n"
            "open(sys.argv[2], 'w', encoding='utf-8').write(json.dumps({'language': info.language, 'diarization_status': diar_status, 'segments': rows}, ensure_ascii=False, indent=2))\n"
            "fmt = lambda t: f'{int(t//3600):02d}:{int((t%3600)//60):02d}:{int(t%60):02d},{int((t%1)*1000):03d}'\n"
            "open(sys.argv[3], 'w', encoding='utf-8').write('\\n'.join(f'{i}\\n{fmt(r[\"start\"])} --> {fmt(r[\"end\"])}\\n{r[\"text\"]}\\n' for i, r in enumerate(rows, 1)))\n"
        )
        _run([py, "-c", code, str(input_files[0]), str(out_json), str(out_srt), w_model, w_compute, want_diarize, w_dev])
        return [_pack(out_json, "application/json"), _pack(out_srt, "text/plain;charset=utf-8")]

    if kind == "ocr.extract":
        py = eng["ocr_python"]
        if not py or not input_files:
            raise RuntimeError("尚未在辅助节点安装 PaddleOCR，请运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / f"{input_files[0].stem}_ocr.json"
        ocr_lang = str(params.get("ocr_lang") or "ch")
        code = (
            "import json, sys; from paddleocr import PaddleOCR; "
            "ocr = PaddleOCR(use_angle_cls=True, lang=sys.argv[3]); res = ocr.ocr(sys.argv[1]); "
            "open(sys.argv[2], 'w', encoding='utf-8').write(json.dumps({'results': res}, ensure_ascii=False, default=str))"
        )
        _run([py, "-c", code, str(input_files[0]), str(out), ocr_lang])
        return [_pack(out, "application/json")]

    if kind == "audio.tts":
        engine_choice = str(params.get("engine", "qwen3-tts")).lower()
        text = str(params.get("text") or params.get("prompt") or "").strip()
        if not text:
            raise RuntimeError("audio.tts 缺少配音文本 text")
        chosen_spk, emotion, instruct = _resolve_tts_speaker(params)
        ref_wav = next((p for p in input_files if p.suffix.lower() in {".wav", ".mp3", ".flac", ".ogg", ".m4a"}), None)
        if "moss" in engine_choice and eng["moss_tts_python"]:
            out = work_dir / "moss_tts_output.wav"
            moss_script = _runner_script("run_moss_tts.py")
            m_cmd = [eng["moss_tts_python"], str(moss_script), "--repo-dir", str(eroot / "moss_tts"), "--text", text, "--out", str(out)]
            if chosen_spk and _runner_supports_flag(eng["moss_tts_python"], moss_script, "--speaker"):
                m_cmd.extend(["--speaker", chosen_spk])
            if emotion and _runner_supports_flag(eng["moss_tts_python"], moss_script, "--emotion"):
                m_cmd.extend(["--emotion", emotion])
            if (instruct or emotion) and _runner_supports_flag(eng["moss_tts_python"], moss_script, "--instruct"):
                m_cmd.extend(["--instruct", instruct or emotion])
            if ref_wav and _runner_supports_flag(eng["moss_tts_python"], moss_script, "--ref-audio"):
                m_cmd.extend(["--ref-audio", str(ref_wav)])
            _run(m_cmd)
            return [_pack(out, "audio/wav")]
        py = eng["tts_python"]
        if not py:
            raise RuntimeError("尚未在辅助节点安装 Qwen3-TTS / MOSS-TTS，请运行 scripts/install_aux_3050_engines.ps1")
        out = work_dir / "qwen3_tts_output.wav"
        lang_map = {"zh": "Chinese", "en": "English", "ja": "Japanese", "ko": "Korean", "es": "Spanish", "fr": "French", "de": "German", "ru": "Russian", "pt": "Portuguese", "it": "Italian"}
        raw_lang = str(params.get("language_name") or params.get("language") or "zh").strip()
        lang_name = lang_map.get(raw_lang.split("-")[0].lower(), raw_lang if raw_lang.isalpha() else "Chinese")
        qwen_script = _runner_script("run_qwen3_tts.py")
        cmd = [py, str(qwen_script), "--text", text, "--out", str(out), "--language", lang_name]
        if chosen_spk:
            cmd.extend(["--speaker", chosen_spk])
        if ref_wav:
            cmd.extend(["--ref-audio", str(ref_wav)])
        if emotion and _runner_supports_flag(py, qwen_script, "--emotion"):
            cmd.extend(["--emotion", emotion])
        if (instruct or emotion) and _runner_supports_flag(py, qwen_script, "--instruct"):
            cmd.extend(["--instruct", instruct or emotion])
        _run(cmd)
        return [_pack(out, "audio/wav")]

    if kind == "audio.music":
        py, prompt = eng["music_python"], str(params.get("prompt") or "cinematic ambient score").strip()
        if not py:
            raise RuntimeError("尚未在辅助节点安装 ACE-Step 1.5，请运行 scripts/install_aux_3050_engines.ps1 -AllOptional")
        out, ace_script = work_dir / "acestep_music.wav", _runner_script("run_acestep.py")
        m_cmd = [py, str(ace_script), "--prompt", prompt, "--out", str(out), "--duration", str(float(params.get("duration_seconds", 30.0)))]
        if (lyrics := str(params.get("lyrics") or "").strip()):
            m_cmd.extend(["--lyrics", lyrics])
        if params.get("seed") is not None and _runner_supports_flag(py, ace_script, "--seed"):
            m_cmd.extend(["--seed", str(int(params["seed"]))])
        _run(m_cmd)
        return [_pack(out, "audio/wav")]

    if kind == "audio.sfx":
        py = eng["mmaudio_python"]
        prompt = str(params.get("prompt") or "natural ambient foley sound").strip()
        if not py:
            raise RuntimeError("尚未在辅助节点安装 MMAudio，请运行 scripts/install_aux_3050_engines.ps1 -AllOptional")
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
        vid_p = next((p for p in input_files if p.suffix.lower() in {".mp4", ".mov", ".webm", ".mkv", ".avi"}), None)
        aud_p = next((p for p in input_files if p.suffix.lower() in {".wav", ".mp3", ".m4a", ".flac", ".ogg", ".aac"}), None)
        if not py or not vid_p or not aud_p:
            raise RuntimeError("MuseTalk 口型同步需要辅助节点安装 MuseTalk 并提供视频与配音两个输入文件")
        out = work_dir / "musetalk_synced.mp4"
        _run([py, str(_runner_script("run_musetalk.py")), "--repo-dir", str(eroot / "musetalk"), "--video", str(vid_p), "--audio", str(aud_p), "--out", str(out)])
        return [_pack(out, "video/mp4")]

    if kind == "audio.mix":
        py, mode = eng["audio_sep_python"], str(params.get("mode", "loudnorm")).lower()
        if py and input_files:
            src0 = input_files[0]
            if mode == "denoise_separate":
                den_dir, sep_src, den_wavs, errs = work_dir / "denoised", src0, [], []
                den_dir.mkdir(parents=True, exist_ok=True)
                try:
                    _run([py, "-m", "df.enhance", str(src0), "-o", str(den_dir)])
                    if (den_wavs := sorted(den_dir.rglob("*.wav"))):
                        sep_src = den_wavs[0]
                except Exception as exc:
                    errs.append(f"denoise:{exc}")
                for sub_name, sub_cmd, sub_dir in (
                    ("roformer", [py, "-m", "audio_separator.utils.cli", str(sep_src), "--output_dir", str(work_dir / "roformer")], work_dir / "roformer"),
                    ("demucs", [py, "-m", "demucs", "-o", str(work_dir / "stems"), str(sep_src)], work_dir / "stems"),
                ):
                    try:
                        _run(sub_cmd)
                        if (found := sorted(sub_dir.rglob("*.wav"))):
                            return [_pack(p, "audio/wav") for p in found[:4]]
                    except Exception as exc:
                        errs.append(f"{sub_name}:{exc}")
                if den_wavs:
                    return [_pack(p, "audio/wav") for p in den_wavs[:4]]
                raise RuntimeError(f"audio.mix denoise_separate 执行失败: {'; '.join(errs)}")
            if mode == "roformer":
                _run([py, "-m", "audio_separator.utils.cli", str(src0), "--output_dir", str(work_dir / "roformer")])
                if (wavs := list((work_dir / "roformer").rglob("*.wav"))):
                    return [_pack(p, "audio/wav") for p in wavs[:4]]
            if mode in {"separate", "demucs"}:
                _run([py, "-m", "demucs", "-o", str(work_dir / "stems"), str(src0)])
                if (stems := list((work_dir / "stems").rglob("*.wav"))):
                    return [_pack(p, "audio/wav") for p in stems[:4]]
            if mode == "denoise":
                _run([py, "-m", "df.enhance", str(src0), "-o", str(work_dir)])
                if (wavs := list(work_dir.glob("*.wav"))):
                    return [_pack(wavs[0], "audio/wav")]

    raise RuntimeError(f"未找到可用辅助引擎处理 `{kind}`")
