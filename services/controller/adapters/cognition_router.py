"""Single-subscription & local LLM/VLM cognition router for NARRALUME.

Supports four compliant execution routes in strict priority:
1. Authorized official single-subscription CLI (`claude`, `codex`, `gemini`) when installed & selected.
2. Authorized LiteLLM provider SDK (`litellm.completion`) with user-configured key/model.
3. Local OpenAI-compatible LLM/VLM server (`llama.cpp :8080`, `Ollama :11434`, `LM Studio :1234`, `vLLM :8001`).
4. Honest `handoff_envelope.v1` / local structured fallback when no live model endpoint is reachable.
Never scrapes cookies, never spoofs private OAuth, and never silently spends paid API credits.
"""
from __future__ import annotations

import base64
import json
import os
import re
import shutil
import socket
import subprocess
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

import httpx
import litellm

LOCAL_LLM_CANDIDATES = (
    ("http://127.0.0.1:8080/v1", "llama.cpp"),
    ("http://127.0.0.1:11434/v1", "ollama"),
    ("http://127.0.0.1:1234/v1", "lmstudio"),
    ("http://127.0.0.1:8001/v1", "vllm"),
)
_LOCAL_LLM_CACHE: dict[str, Any] = {"ts": 0.0, "base": "", "result": None}

OFFICIAL_CLI_MAP: dict[str, tuple[str, list[str]]] = {
    "claude": ("claude", ["-p"]),
    "anthropic": ("claude", ["-p"]),
    "codex": ("codex", ["exec"]),
    "openai": ("codex", ["exec"]),
    "gemini": ("gemini", ["-p"]),
    "google": ("gemini", ["-p"]),
}


def _port_open(url: str, timeout: float = 0.08) -> bool:
    u = urlparse(url)
    host = u.hostname or "127.0.0.1"
    port = u.port or (443 if u.scheme == "https" else 80)
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def _discover_local_openai_server() -> dict[str, Any] | None:
    explicit_base = os.getenv("NARRALUME_LITELLM_API_BASE", "").strip()
    explicit_model = os.getenv("NARRALUME_LITELLM_MODEL", "").strip()
    now = time.monotonic()
    if now - _LOCAL_LLM_CACHE["ts"] < 20.0 and _LOCAL_LLM_CACHE["base"] == explicit_base:
        return _LOCAL_LLM_CACHE["result"]
    candidates = ([(explicit_base.rstrip("/"), "configured_base")] if explicit_base else []) + list(LOCAL_LLM_CANDIDATES)
    found: dict[str, Any] | None = None
    for base, label in candidates:
        if not _port_open(base):
            continue
        try:
            r = httpx.get(f"{base}/models", timeout=0.6)
            if r.status_code != 200:
                continue
            models = [m.get("id") for m in (r.json().get("data") or []) if isinstance(m, dict) and m.get("id")]
            found = {"api_base": base, "provider": label, "model": explicit_model or (f"openai/{models[0]}" if models else "openai/local-model"), "models": models[:12]}
            break
        except Exception:
            continue
    _LOCAL_LLM_CACHE.update({"ts": now, "base": explicit_base, "result": found})
    return found


def probe_provider_capabilities(active_provider_id: str | None = None) -> dict[str, Any]:
    """Real capability discovery across official CLIs, LiteLLM env keys, and local LLM/VLM servers."""
    cli_found: dict[str, str] = {}
    for bin_name in ("claude", "codex", "gemini"):
        path = shutil.which(bin_name) or shutil.which(f"{bin_name}.cmd") or shutil.which(f"{bin_name}.exe")
        if path:
            cli_found[bin_name] = path

    env_model = os.getenv("NARRALUME_LITELLM_MODEL", "").strip() or None
    has_key = bool(
        os.getenv("NARRALUME_SUBSCRIPTION_API_KEY")
        or os.getenv("OPENAI_API_KEY")
        or os.getenv("ANTHROPIC_API_KEY")
        or os.getenv("GEMINI_API_KEY")
        or os.getenv("DEEPSEEK_API_KEY")
    )
    local_srv = _discover_local_openai_server()
    caps = ["handoff_envelope.v1", "screenwriting_playbooks"]
    if cli_found or (env_model and has_key) or local_srv:
        caps.extend(["director.plan", "script.generate", "storyboard.plan", "script.adapt", "quality.semantic", "structured_json", "vision.deep", "take.critic", "workflow.architect"])

    return {
        "active_provider_id": active_provider_id,
        "official_clis": cli_found,
        "litellm_configured": bool(env_model and has_key),
        "litellm_model": env_model,
        "local_llm": local_srv,
        "live_llm_available": bool(cli_found or (env_model and has_key) or local_srv),
        "capabilities": sorted(set(caps)),
        "probed_at": datetime.now(timezone.utc).isoformat(),
    }


def extract_json_object(raw_text: str) -> dict[str, Any] | None:
    """Robustly parse a JSON object from raw LLM output (supports markdown fenced blocks)."""
    text = (raw_text or "").strip()
    if not text:
        return None
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.DOTALL)
    if fenced:
        try:
            obj = json.loads(fenced.group(1))
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    start = text.find("{")
    end = text.rfind("}")
    if start >= 0 and end > start:
        try:
            obj = json.loads(text[start : end + 1])
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
    return None


def _resolve_cli_for_provider(provider_id: str | None) -> tuple[str, list[str]] | None:
    if not provider_id:
        return None
    low = provider_id.lower()
    for key, (binary, flags) in OFFICIAL_CLI_MAP.items():
        if key in low:
            exe = shutil.which(binary) or shutil.which(f"{binary}.cmd") or shutil.which(f"{binary}.exe")
            if exe:
                return exe, flags
    return None


def _run_official_cli(
    exe: str,
    flags: list[str],
    system_prompt: str,
    user_prompt: str,
    timeout_s: float,
    env: dict[str, str] | None = None,
    image_paths: list[Path] | None = None,
) -> str:
    valid_imgs = [p.resolve() for p in (image_paths or [])[:4] if p.is_file()]
    exe_low = Path(exe).stem.lower()
    extra_flags: list[str] = []
    img_note = ""
    if valid_imgs:
        if "codex" in exe_low:
            for ip in valid_imgs:
                extra_flags.extend(["-i", str(ip)])
            img_note = "\n\n已附带关键帧图像输入，请结合画面内容完成分析。"
        elif "gemini" in exe_low:
            refs = " ".join(f"@{ip.as_posix()}" for ip in valid_imgs)
            img_note = f"\n\n请重点观察以下关键帧画面文件并结合视觉内容分析：{refs}"
        else:
            # Claude Code CLI supports reading local files via --add-dir
            dirs = sorted({str(ip.parent) for ip in valid_imgs})
            for d in dirs:
                extra_flags.extend(["--add-dir", d])
            refs = "\n".join(f"- {ip}" for ip in valid_imgs)
            img_note = f"\n\n请读取并视觉分析以下本地关键帧图片：\n{refs}"
    combined = f"{system_prompt}\n\n---\n\n{user_prompt}{img_note}\n\n严格仅输出合法 JSON 对象，不要附加多余解释。"
    # Pipe long prompts via stdin (avoids Windows cmd.exe 8,191-char command-line limit on .cmd shims!)
    if "codex" in exe_low:
        cmd = [exe, *flags, *extra_flags, "-"]
        stdin_payload = combined
    elif "claude" in exe_low:
        cmd = [exe, *flags, *extra_flags]
        stdin_payload = combined
    else:
        # Gemini CLI accepts stdin when prompt flag is omitted or paired with short trigger
        cmd = [exe, *flags, *extra_flags, "请严格按标准输入中的完整指令执行并返回合法 JSON。"] if len(combined) > 3000 else [exe, *flags, *extra_flags, combined]
        stdin_payload = combined if len(combined) > 3000 else None
    res = subprocess.run(
        cmd,
        input=stdin_payload,
        capture_output=True,
        text=True,
        timeout=timeout_s,
        check=False,
        encoding="utf-8",
        errors="replace",
        env=env,
    )
    if res.returncode != 0:
        raise RuntimeError(f"CLI exited {res.returncode}: {(res.stderr or res.stdout)[-300:]}")
    return res.stdout.strip()


def _encode_image_data_url(path: Path) -> str | None:
    if not path.is_file():
        return None
    raw = path.read_bytes()
    if len(raw) > 8 * 1024 * 1024:
        return None
    ext = path.suffix.lower().lstrip(".")
    mime = "image/jpeg" if ext in {"jpg", "jpeg"} else ("image/webp" if ext == "webp" else "image/png")
    return f"data:{mime};base64,{base64.b64encode(raw).decode('ascii')}"


def _persist_account_cooldown(account_id: str | None, minutes: int = 30) -> bool:
    """Persist quota cooldown to SQLite so subsequent calls immediately skip an exhausted account."""
    if not account_id:
        return False
    try:
        from datetime import timedelta
        from narralume_controller.db import SessionLocal
        from narralume_controller.models import AccountProfileModel

        with SessionLocal() as dbs:
            acct = dbs.get(AccountProfileModel, account_id)
            if not acct:
                return False
            acct.quota_status = "cooldown"
            acct.cooldown_until = datetime.now(timezone.utc) + timedelta(minutes=max(1, int(minutes)))
            dbs.commit()
            return True
    except Exception:
        return False


def invoke_cognition_json(
    system_prompt: str,
    user_prompt: str,
    *,
    active_provider: dict[str, Any] | None = None,
    account_credentials: dict[str, Any] | None = None,
    history: list[dict[str, str]] | None = None,
    image_paths: list[Path] | None = None,
    provider_model: str | None = None,
    timeout_s: float = 35.0,
) -> dict[str, Any]:
    """Execute a structured JSON cognition request via active multi-account CLI, LiteLLM, or local LLM/VLM."""
    from adapters.account_vault import build_isolated_cli_env, is_quota_error

    try:
        from narralume_controller import config as ctrl_config

        if ctrl_config.settings.offline_mode:
            return {"ok": False, "data": None, "raw_text": "", "route_source": "offline_mode_blocked", "model": None, "account_id": None, "quota_exhausted": False, "errors": ["offline_mode enabled"], "handoff_available": True}
    except Exception:
        pass

    errors: list[str] = []
    quota_exhausted = False
    acct = account_credentials or (active_provider or {}).get("account_credentials") or {}

    # 1. PRIMARY: Authorized subscription official CLI (supports BOTH text & multimodal vision; API key is backup only!)
    cli_provider_hint = str(acct.get("cli_binary") or (active_provider or {}).get("provider_id") or "")
    use_cli = (
        (acct.get("auth_mode", "official_cli") != "api_key" and bool(cli_provider_hint))
        or (active_provider and active_provider.get("official_flow_id") == "official_cli")
    )
    if use_cli:
        cli_spec = _resolve_cli_for_provider(cli_provider_hint)
        if cli_spec:
            exe, flags = cli_spec
            cli_env = build_isolated_cli_env(str(acct.get("vendor") or ""), acct.get("cli_config_dir"), acct.get("api_key")) if acct else None
            try:
                raw = _run_official_cli(exe, flags, system_prompt, user_prompt, timeout_s, env=cli_env, image_paths=image_paths)
                parsed = extract_json_object(raw)
                if parsed is not None:
                    return {
                        "ok": True,
                        "data": parsed,
                        "raw_text": raw,
                        "route_source": f"official_cli:{Path(exe).stem}:{acct.get('label', 'default')}",
                        "model": str(acct.get("label") or (active_provider or {}).get("provider_id") or Path(exe).stem),
                        "account_id": acct.get("account_id"),
                        "multimodal_cli": bool(image_paths),
                        "quota_exhausted": False,
                        "errors": errors,
                    }
                errors.append("official_cli returned non-JSON output")
            except Exception as exc:
                if is_quota_error(str(exc)):
                    quota_exhausted = True
                errors.append(f"official_cli failed: {exc}")

    # 2. LiteLLM with active account vault key / env key OR auto-discovered local OpenAI-compatible server
    model = provider_model or acct.get("model") or os.getenv("NARRALUME_LITELLM_MODEL", "").strip() or None
    api_base = os.getenv("NARRALUME_LITELLM_API_BASE", "").strip() or None
    api_key = (
        acct.get("api_key")
        or os.getenv("NARRALUME_SUBSCRIPTION_API_KEY")
        or os.getenv("OPENAI_API_KEY")
        or os.getenv("ANTHROPIC_API_KEY")
        or os.getenv("GEMINI_API_KEY")
        or os.getenv("DEEPSEEK_API_KEY")
    )
    route_tag = f"litellm:{model}" + (f":{acct['label']}" if acct.get("label") else "") if model else "litellm"

    if not api_key:
        local = _discover_local_openai_server()
        if local:
            api_base = local["api_base"]
            model = model or local["model"]
            api_key = "local-narralume-llm"
            route_tag = f"local_llm:{local['provider']}:{model}"

    if model and api_key:
        messages: list[dict[str, Any]] = [{"role": "system", "content": system_prompt}]
        for turn in (history or [])[-8:]:
            role = "assistant" if turn.get("role") in {"director", "assistant"} else "user"
            txt = str(turn.get("text") or turn.get("content") or "").strip()
            if txt:
                messages.append({"role": role, "content": txt})

        if image_paths:
            parts: list[dict[str, Any]] = [{"type": "text", "text": user_prompt}]
            for img_p in image_paths[:4]:
                url = _encode_image_data_url(img_p)
                if url:
                    parts.append({"type": "image_url", "image_url": {"url": url}})
            messages.append({"role": "user", "content": parts})
        else:
            messages.append({"role": "user", "content": user_prompt})

        kwargs: dict[str, Any] = {"model": model, "messages": messages, "timeout": timeout_s, "temperature": 0.4, "api_key": api_key}
        if api_base:
            kwargs["api_base"] = api_base

        for attempt in range(2):
            try:
                resp = litellm.completion(**kwargs)
                raw = str(resp.choices[0].message.content or "").strip()
                parsed = extract_json_object(raw)
                if parsed is not None:
                    return {"ok": True, "data": parsed, "raw_text": raw, "route_source": route_tag, "model": model, "account_id": acct.get("account_id"), "quota_exhausted": False, "errors": errors}
                if attempt == 0:
                    messages.extend([{"role": "assistant", "content": raw[:800]}, {"role": "user", "content": "请严格只输出一个完整合法的 JSON 对象，不要包含解释性文字。"}])
                    kwargs["messages"] = messages
                else:
                    errors.append("litellm returned non-JSON after retry")
            except Exception as exc:
                if is_quota_error(str(exc)):
                    quota_exhausted = True
                errors.append(f"litellm attempt {attempt + 1} failed: {exc}")
                break

    if quota_exhausted and acct.get("account_id"):
        _persist_account_cooldown(str(acct["account_id"]))

    fallbacks = list((active_provider or {}).get("fallback_accounts") or [])
    if quota_exhausted and fallbacks:
        next_acct, rest = fallbacks[0], fallbacks[1:]
        retry_prov = {**(active_provider or {}), "account_credentials": next_acct, "fallback_accounts": rest}
        retry_res = invoke_cognition_json(system_prompt, user_prompt, active_provider=retry_prov, history=history, image_paths=image_paths, provider_model=provider_model, timeout_s=timeout_s)
        retry_res["failover_from_account_id"] = acct.get("account_id")
        return retry_res

    return {"ok": False, "data": None, "raw_text": "", "route_source": "offline_playbook_synthesis", "model": None, "account_id": acct.get("account_id"), "quota_exhausted": quota_exhausted, "errors": errors, "handoff_available": True}
