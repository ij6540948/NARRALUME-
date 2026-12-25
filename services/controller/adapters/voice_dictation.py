"""Thin voice-dictation transcription adapter for NARRALUME Studio.

Delegates strictly to locked mature upstream ASR / AI engines (zero self-reinvention):
1. Local SYSTRAN/faster-whisper (CPU int8, never competes with 50-series video GPU VRAM)
2. Connected OpenAI Whisper or Google Gemini multimodal audio via locked openai/litellm SDKs
3. Honest structured status when neither local Whisper nor cloud AI credentials are configured
"""
from __future__ import annotations

import base64
import importlib.util
import json
import os
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from adapters.account_vault import decrypt_api_key

_CACHED_WHISPER_MODEL: Any = None
_CACHED_WHISPER_KEY: tuple[str, str, str] | None = None


def _project_root() -> Path:
    here = Path(__file__).resolve()
    for p in (here.parents[3], here.parents[2], Path.cwd()):
        if (p / "config" / "voice_dictation.json").is_file():
            return p
    return here.parents[3]


def load_voice_dictation_config() -> dict[str, Any]:
    cfg_path = _project_root() / "config" / "voice_dictation.json"
    defaults = {
        "whisper_model_size": "base",
        "whisper_compute_type": "int8",
        "whisper_device": "cpu",
        "openai_whisper_model": "",
        "gemini_audio_model": "",
        "default_language": "zh",
        "max_audio_mb": 20,
        "hf_mirror_fallback": "https://hf-mirror.com",
        "external_whisper_venvs": [],
    }
    if cfg_path.is_file():
        try:
            loaded = json.loads(cfg_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                defaults.update(loaded)
        except Exception:
            pass
    return defaults


def _find_external_whisper_python(cfg: dict[str, Any]) -> Path | None:
    for raw in cfg.get("external_whisper_venvs") or []:
        p = Path(str(raw))
        if p.is_file():
            return p
    return None


def _extract_account_base_url(acct: Any) -> str:
    direct = str(getattr(acct, "base_url", "") or "").strip()
    if direct:
        return direct
    notes = str(getattr(acct, "notes", "") or "").strip()
    if notes.startswith("{"):
        try:
            parsed = json.loads(notes)
            if isinstance(parsed, dict) and parsed.get("base_url"):
                return str(parsed["base_url"]).strip()
        except Exception:
            pass
    for tok in notes.replace(";", "\n").splitlines():
        if "base_url" in tok.lower() and ("=" in tok or ":" in tok):
            val = tok.split("=" if "=" in tok else ":", 1)[1].strip()
            if val.startswith(("http://", "https://")):
                return val
    return ""


def _resolve_cloud_credentials(db: Any = None) -> tuple[str, str, str]:
    """Return (provider, api_key, base_url) using ProviderConnectionModel, AccountProfileModel & env."""
    prov_order: list[str] = []
    conn_base_urls: dict[str, str] = {}
    if db is not None:
        try:
            from narralume_controller.models import AccountProfileModel, ProviderConnectionModel
            from sqlalchemy import select

            conns = db.scalars(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True))).all()
            for conn in conns:
                pid_low = str(getattr(conn, "provider_id", "") or "").lower()
                mapped = "openai" if ("openai" in pid_low or "codex" in pid_low) else ("gemini" if ("gemini" in pid_low or "google" in pid_low) else "")
                if not mapped:
                    continue
                if mapped not in prov_order:
                    prov_order.append(mapped)
                c_base = str(getattr(conn, "base_url", "") or "").strip()
                if c_base:
                    conn_base_urls[mapped] = c_base
                c_key = decrypt_api_key(getattr(conn, "api_key", "") or "")
                if c_key:
                    return mapped, c_key, c_base

            for p in ("openai", "gemini"):
                if p not in prov_order:
                    prov_order.append(p)
            vendor_for = {"openai": "openai_codex", "gemini": "google_gemini"}
            all_rows = db.scalars(select(AccountProfileModel)).all()
            active_rows = [r for r in all_rows if r.is_active]
            for pool_rows in (active_rows, [r for r in all_rows if not r.is_active]):
                for prov in prov_order:
                    vkey = vendor_for[prov]
                    for r in pool_rows:
                        if r.vendor == vkey and r.api_key:
                            k = decrypt_api_key(r.api_key)
                            if k:
                                b_url = _extract_account_base_url(r) or conn_base_urls.get(prov, "")
                                if not b_url and prov == "openai":
                                    b_url = os.getenv("OPENAI_BASE_URL", "").strip()
                                elif not b_url and prov == "gemini":
                                    b_url = os.getenv("GEMINI_API_BASE", "").strip()
                                return prov, k, b_url
        except Exception:
            pass
    for p in ("openai", "gemini"):
        if p not in prov_order:
            prov_order.append(p)
    env_map = {"openai": (("OPENAI_API_KEY",), "OPENAI_BASE_URL"), "gemini": (("GEMINI_API_KEY", "GOOGLE_API_KEY"), "GEMINI_API_BASE")}
    for prov in prov_order:
        key_vars, base_var = env_map[prov]
        for env_name in key_vars:
            val = os.getenv(env_name, "").strip()
            if val:
                return prov, val, conn_base_urls.get(prov) or os.getenv(base_var, "").strip()
    return "", "", ""


def get_dictation_capabilities(db: Any = None) -> dict[str, Any]:
    cfg = load_voice_dictation_config()
    has_inproc_fw = bool(importlib.util.find_spec("faster_whisper"))
    ext_py = _find_external_whisper_python(cfg)
    cloud_prov, _, _ = _resolve_cloud_credentials(db)
    return {
        "faster_whisper_local": has_inproc_fw or bool(ext_py),
        "cloud_ai_provider": cloud_prov or None,
        "server_asr_ready": bool(has_inproc_fw or ext_py or cloud_prov),
        "browser_web_speech_supported": True,
        "default_language": cfg.get("default_language", "zh"),
        "max_audio_mb": int(cfg.get("max_audio_mb", 20)),
    }


def _decode_audio_to_f32_16k(audio_path: Path):
    """Decode any browser/mobile audio container (webm/opus/m4a/wav) to 16kHz mono float32 via bundled ffmpeg."""
    import imageio_ffmpeg
    import numpy as np

    ff = imageio_ffmpeg.get_ffmpeg_exe()
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.run(
        [ff, "-nostdin", "-threads", "0", "-i", str(audio_path), "-f", "f32le", "-ac", "1", "-acodec", "pcm_f32le", "-ar", "16000", "pipe:1"],
        capture_output=True,
        timeout=30,
        creationflags=creationflags,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError(proc.stderr.decode("utf-8", errors="ignore").strip()[-240:] or "ffmpeg audio decode failed")
    return np.frombuffer(proc.stdout, dtype=np.float32)


def _transcribe_with_faster_whisper(audio_path: Path, language: str, cfg: dict[str, Any]) -> str:
    global _CACHED_WHISPER_MODEL, _CACHED_WHISPER_KEY
    from faster_whisper import WhisperModel

    model_size = str(cfg.get("whisper_model_size") or "base")
    device = str(cfg.get("whisper_device") or "cpu")
    compute_type = str(cfg.get("whisper_compute_type") or "int8")
    key = (model_size, device, compute_type)
    if _CACHED_WHISPER_MODEL is None or _CACHED_WHISPER_KEY != key:
        try:
            _CACHED_WHISPER_MODEL = WhisperModel(model_size, device=device, compute_type=compute_type)
        except Exception:
            mirror = str(cfg.get("hf_mirror_fallback") or "").strip()
            if mirror and not os.getenv("HF_ENDPOINT"):
                os.environ["HF_ENDPOINT"] = mirror
                _CACHED_WHISPER_MODEL = WhisperModel(model_size, device=device, compute_type=compute_type)
            else:
                raise
        _CACHED_WHISPER_KEY = key
    lang_code = (language or "zh").split("-")[0].strip().lower() or None
    pcm = _decode_audio_to_f32_16k(audio_path)
    segments, _info = _CACHED_WHISPER_MODEL.transcribe(pcm, language=lang_code, vad_filter=True)
    return "".join(seg.text for seg in segments).strip()


def _transcribe_with_external_venv(ext_py: Path, audio_path: Path, language: str, cfg: dict[str, Any]) -> str:
    lang_code = (language or "zh").split("-")[0].strip().lower() or None
    model_size = str(cfg.get("whisper_model_size") or "base")
    device = str(cfg.get("whisper_device") or "cpu")
    compute_type = str(cfg.get("whisper_compute_type") or "int8")
    script = (
        "import json, sys; from faster_whisper import WhisperModel; "
        f"m = WhisperModel({model_size!r}, device={device!r}, compute_type={compute_type!r}); "
        f"segs, _ = m.transcribe(sys.argv[1], language={lang_code!r}, vad_filter=True); "
        "print(json.dumps({'text': ''.join(s.text for s in segs).strip()}, ensure_ascii=False))"
    )
    env = dict(os.environ)
    mirror = str(cfg.get("hf_mirror_fallback") or "").strip()
    if mirror and not env.get("HF_ENDPOINT"):
        env["HF_ENDPOINT"] = mirror
    creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    res = subprocess.run(
        [str(ext_py), "-c", script, str(audio_path)],
        capture_output=True, text=True, timeout=90, env=env, creationflags=creationflags,
    )
    if res.returncode != 0:
        raise RuntimeError(res.stderr.strip() or "external faster-whisper failed")
    payload = json.loads(res.stdout.strip().splitlines()[-1])
    return str(payload.get("text") or "").strip()


def _transcribe_with_cloud(
    provider: str, api_key: str, audio_path: Path, mime: str, language: str, cfg: dict[str, Any] | None = None, base_url: str = "",
) -> str:
    cfg_d = cfg if isinstance(cfg, dict) else load_voice_dictation_config()
    if provider == "openai":
        from openai import OpenAI

        model_name = str(cfg_d.get("openai_whisper_model") or "").strip()
        if not model_name:
            raise RuntimeError("config/voice_dictation.json 缺少 openai_whisper_model 配置")
        client_kw: dict[str, Any] = {"api_key": api_key, "timeout": 45.0}
        if base_url:
            client_kw["base_url"] = base_url
        client = OpenAI(**client_kw)
        with audio_path.open("rb") as fh:
            resp = client.audio.transcriptions.create(model=model_name, file=fh, language=(language or "zh").split("-")[0])
        return str(getattr(resp, "text", "") or "").strip()

    if provider == "gemini":
        import litellm

        model_name = str(cfg_d.get("gemini_audio_model") or "").strip()
        if not model_name:
            raise RuntimeError("config/voice_dictation.json 缺少 gemini_audio_model 配置")
        b64 = base64.b64encode(audio_path.read_bytes()).decode("ascii")
        prompt = "请将这段语音精确转写为自然标点文字，仅输出转写内容，不要额外解释。"
        comp_kw: dict[str, Any] = {
            "model": model_name, "api_key": api_key, "timeout": 45,
            "messages": [{"role": "user", "content": [{"type": "text", "text": prompt}, {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}}]}],
        }
        if base_url:
            comp_kw["api_base"] = base_url
        resp = litellm.completion(**comp_kw)
        return str(resp.choices[0].message.content or "").strip()
    return ""


def transcribe_voice_audio(
    audio_bytes: bytes,
    filename: str = "dictation.webm",
    mime: str = "audio/webm",
    language: str = "zh",
    db: Any = None,
) -> dict[str, Any]:
    cfg = load_voice_dictation_config()
    max_bytes = int(cfg.get("max_audio_mb", 20)) * 1024 * 1024
    if not audio_bytes:
        return {"ok": False, "status": "EMPTY_AUDIO", "text": "", "engine": None, "message": "未检测到有效语音录音"}
    if len(audio_bytes) > max_bytes:
        return {"ok": False, "status": "AUDIO_TOO_LARGE", "text": "", "engine": None, "message": "单次语音录音过长，请分段口述"}

    suffix = Path(filename or "dictation.webm").suffix or ".webm"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(audio_bytes)
        tmp_path = Path(tmp.name)

    errors: list[str] = []
    try:
        if importlib.util.find_spec("faster_whisper"):
            try:
                text = _transcribe_with_faster_whisper(tmp_path, language, cfg)
                return {"ok": True, "status": "OK", "text": text, "engine": "faster-whisper-local"}
            except Exception as exc:
                errors.append(f"local_whisper: {exc}")

        ext_py = _find_external_whisper_python(cfg)
        if ext_py:
            try:
                text = _transcribe_with_external_venv(ext_py, tmp_path, language, cfg)
                return {"ok": True, "status": "OK", "text": text, "engine": "faster-whisper-venv"}
            except Exception as exc:
                errors.append(f"venv_whisper: {exc}")

        cloud_prov, cloud_key, cloud_base = _resolve_cloud_credentials(db)
        if cloud_prov and cloud_key:
            try:
                text = _transcribe_with_cloud(cloud_prov, cloud_key, tmp_path, mime or "audio/webm", language, cfg=cfg, base_url=cloud_base)
                return {"ok": True, "status": "OK", "text": text, "engine": f"cloud-{cloud_prov}"}
            except Exception as exc:
                errors.append(f"cloud_{cloud_prov}: {exc}")

        return {
            "ok": False,
            "status": "ASR_BACKEND_NOT_CONFIGURED",
            "text": "",
            "engine": None,
            "message": "本机离线语音模型尚未下载且未配置云端 AI 密钥。您可直接使用 Chrome/Edge 实时麦克风听写，或在「设置 → AI 大脑与账号」接入账号以启用离线/云端录音转写。",
            "errors": errors,
        }
    finally:
        tmp_path.unlink(missing_ok=True)
