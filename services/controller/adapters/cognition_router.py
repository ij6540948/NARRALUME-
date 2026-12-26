"""Single-subscription & local LLM/VLM cognition router with scoped per-(vendor, account, session) rate-limit backoff."""
from __future__ import annotations

import base64, json, math, os, re, shutil, socket, subprocess, threading, time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
import httpx, litellm
from adapters.studio_config import load_studio_settings

_LOCAL_LLM_CACHE: dict[str, Any] = {"ts": 0.0, "base": "", "result": None}
_SCOPED_COOLDOWNS: dict[str, float] = {}
_SCOPED_LOCK = threading.Lock()
_ENV_KEY_VARS = ("NARRALUME_SUBSCRIPTION_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY")
_CLI_PREFIXES = frozenset({"anthropic", "claude", "gemini", "google", "openai", "codex"})


class ScopedAccountRateLimitedError(RuntimeError):
    def __init__(self, message: str, *, scope_key: str, vendor: str, account_id: str | None, retry_after_seconds: int, sticky_context: bool = False) -> None:
        super().__init__(message)
        self.scope_key, self.vendor, self.account_id = scope_key, vendor, account_id
        self.retry_after_seconds, self.sticky_context = max(1, int(retry_after_seconds)), bool(sticky_context)


def _router_cfg() -> dict[str, Any]:
    return dict(load_studio_settings().get("cognition_router") or {})


def max_vlm_images() -> int:
    s = load_studio_settings()
    return max(1, min(32, int((s.get("cognition_router") or {}).get("max_vlm_images") or s.get("max_vlm_images") or 8)))


def _is_offline_mode() -> bool:
    try:
        from narralume_controller import config as ctrl_config
        return bool(ctrl_config.settings.offline_mode)
    except Exception:
        return False


def _load_ai_pool_routing() -> dict[str, Any]:
    merged: dict[str, Any] = {}
    try:
        from narralume_controller import config as ctrl_config
        from narralume_controller.paths import find_resource
        for fp in (find_resource("config", "automation_strategies.json"), ctrl_config.settings.resolved_data_dir() / "config" / "automation_strategies.json"):
            if fp and fp.is_file() and isinstance((doc := json.loads(fp.read_text(encoding="utf-8"))), dict) and isinstance(doc.get("ai_pool_routing"), dict):
                merged.update(doc["ai_pool_routing"])
    except Exception:
        pass
    return merged


def _normalize_vendor(hint: str | None) -> str:
    low = (hint or "").strip().lower()
    if low in {"openai_compatible", "ollama"} or "compatible" in low or "ollama" in low:
        return "ollama" if "ollama" in low else "openai_compatible"
    for keys, norm in ((("claude", "anthropic"), "anthropic_claude"), (("gemini", "google"), "google_gemini"), (("codex", "openai"), "openai_codex")):
        if any(k in low for k in keys):
            return norm
    return low or "unknown"


def _build_scope_key(vendor: str, account_id: str | None, session_id: str | None = None) -> str:
    return f"{_normalize_vendor(vendor)}:{account_id or 'default'}:{session_id or 'default'}"


def is_scope_cooling_down(vendor: str, account_id: str | None, session_id: str | None = None) -> int:
    key, now = _build_scope_key(vendor, account_id, session_id), time.monotonic()
    with _SCOPED_LOCK:
        if (until := _SCOPED_COOLDOWNS.get(key, 0.0)) <= now:
            _SCOPED_COOLDOWNS.pop(key, None)
            return 0
        return max(1, int(math.ceil(until - now)))


def _mark_scope_cooldown(vendor: str, account_id: str | None, session_id: str | None, seconds: int) -> str:
    key = _build_scope_key(vendor, account_id, session_id)
    with _SCOPED_LOCK:
        _SCOPED_COOLDOWNS[key] = time.monotonic() + max(1, int(seconds))
    return key


def clear_scoped_cooldown(scope_key: str | None = None) -> None:
    with _SCOPED_LOCK:
        _SCOPED_COOLDOWNS.clear() if scope_key is None else _SCOPED_COOLDOWNS.pop(scope_key, None)


def _match_rate_limit(vendor: str, error_text: str, routing: dict[str, Any]) -> tuple[bool, int]:
    from adapters.account_vault import is_quota_error
    low, pats_map = (error_text or "").lower(), routing.get("cli_rate_limit_patterns") or {}
    pats = list(pats_map.get(_normalize_vendor(vendor)) or []) or [p for pl in pats_map.values() if isinstance(pl, list) for p in pl]
    default_s = int(routing.get("default_quota_cooldown_seconds") or 900)
    if not (any(str(p).lower() in low for p in pats if p) or is_quota_error(error_text)):
        return False, default_s
    m = re.search(r"retry[-_\s]?after[:=\s]+(\d+)", low)
    return True, max(1, int(m.group(1))) if m else default_s


def _local_llm_candidates() -> list[tuple[str, str]]:
    return [(str(x[0]), str(x[1])) for x in (_router_cfg().get("local_llm_candidates") or [("http://127.0.0.1:8080/v1", "llama.cpp")]) if isinstance(x, (list, tuple)) and len(x) >= 2]


def _official_cli_map() -> dict[str, tuple[str, list[str]]]:
    raw = _router_cfg().get("official_cli_map") or {"claude": ["claude", ["-p"]], "codex": ["codex", ["exec"]], "gemini": ["gemini", ["-p"]]}
    return {str(k).lower(): (str(v[0]), list(v[1])) for k, v in raw.items() if isinstance(v, (list, tuple)) and len(v) >= 2}


def _resolve_env_api_key_and_model() -> tuple[str | None, str | None]:
    env_models, explicit_model = _router_cfg().get("env_default_models") or {}, os.getenv("NARRALUME_LITELLM_MODEL", "").strip() or None
    for var in _ENV_KEY_VARS:
        if (val := (os.getenv(var) or "").strip()):
            return val, explicit_model or (str(env_models.get(var) or "").strip() or None if isinstance(env_models, dict) else None)
    return None, explicit_model


def _port_open(url: str, timeout: float = 0.08) -> bool:
    u = urlparse(url)
    try:
        with socket.create_connection((u.hostname or "127.0.0.1", u.port or (443 if u.scheme == "https" else 80)), timeout=timeout):
            return True
    except OSError:
        return False


def _discover_local_openai_server() -> dict[str, Any] | None:
    explicit_base, explicit_model, now = os.getenv("NARRALUME_LITELLM_API_BASE", "").strip(), os.getenv("NARRALUME_LITELLM_MODEL", "").strip(), time.monotonic()
    if now - _LOCAL_LLM_CACHE["ts"] < 20.0 and _LOCAL_LLM_CACHE["base"] == explicit_base:
        return _LOCAL_LLM_CACHE["result"]
    found: dict[str, Any] | None = None
    for base, label in ([(explicit_base.rstrip("/"), "configured_base")] if explicit_base else []) + _local_llm_candidates():
        if not _port_open(base):
            continue
        try:
            if (r := httpx.get(f"{base}/models", timeout=0.6)).status_code == 200:
                models = [m.get("id") for m in (r.json().get("data") or []) if isinstance(m, dict) and m.get("id")]
                sel_model = (explicit_model if (explicit_base and label == "configured_base") else "") or (f"openai/{models[0]}" if models else "openai/local-model")
                found = {"api_base": base, "provider": label, "model": sel_model, "models": models[:12]}
                break
        except Exception:
            continue
    _LOCAL_LLM_CACHE.update({"ts": now, "base": explicit_base, "result": found})
    return found


def _probe_db_vault_api_accounts(db: Any = None) -> list[dict[str, Any]]:
    try:
        from sqlalchemy import select
        from adapters.account_vault import decrypt_api_key, effective_quota_status
        from narralume_controller.models import AccountProfileModel
        def _scan(sess: Any) -> list[dict[str, Any]]:
            return [{"account_id": a.id, "vendor": a.vendor, "label": a.label, "is_active": bool(a.is_active)} for a in sess.scalars(select(AccountProfileModel)).all() if a.vendor != "google_cloud_gpu" and effective_quota_status(a.quota_status, a.cooldown_until) not in {"exhausted", "cooldown"} and decrypt_api_key(a.api_key)]
        if db is not None:
            return _scan(db)
        from narralume_controller.db import SessionLocal
        with SessionLocal() as dbs:
            return _scan(dbs)
    except Exception:
        return []


def probe_provider_capabilities(active_provider_id: str | None = None, db: Any = None) -> dict[str, Any]:
    cli_found = {b: p for b in sorted({s[0] for s in _official_cli_map().values()}) if (p := shutil.which(b) or shutil.which(f"{b}.cmd") or shutil.which(f"{b}.exe"))}
    env_key, env_model = _resolve_env_api_key_and_model()
    local_srv, vault_accts = _discover_local_openai_server(), _probe_db_vault_api_accounts(db=db)
    live = bool(cli_found or (env_model and env_key) or local_srv or vault_accts)
    caps = ["handoff_envelope.v1", "screenwriting_playbooks"] + (["director.plan", "script.generate", "storyboard.plan", "script.adapt", "quality.semantic", "structured_json", "vision.deep", "take.critic", "workflow.architect"] if live else [])
    return {"active_provider_id": active_provider_id, "official_clis": cli_found, "litellm_configured": bool((env_model and env_key) or vault_accts), "litellm_model": env_model, "vault_api_accounts": len(vault_accts), "local_llm": local_srv, "live_llm_available": live, "capabilities": sorted(set(caps)), "probed_at": datetime.now(timezone.utc).isoformat()}


def is_live_cognition_available(ai_prov: dict[str, Any] | None = None, db: Any = None) -> bool:
    return (not _is_offline_mode()) and bool(ai_prov or probe_provider_capabilities(db=db).get("live_llm_available"))


def extract_json_object(raw_text: str) -> dict[str, Any] | None:
    if not (text := (raw_text or "").strip()):
        return None
    for cand in ([m.group(1)] if (m := re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, flags=re.DOTALL)) else []) + ([text[s : e + 1]] if (s := text.find("{")) >= 0 and (e := text.rfind("}")) > s else []):
        try:
            if isinstance((obj := json.loads(cand)), dict):
                return obj
        except Exception:
            continue
    return None


def _resolve_cli_for_provider(provider_id: str | None) -> tuple[str, list[str]] | None:
    if not provider_id or _normalize_vendor(provider_id) in {"openai_compatible", "ollama"}:
        return None
    low = provider_id.lower()
    for key, (binary, flags) in _official_cli_map().items():
        if key in low and (exe := shutil.which(binary) or shutil.which(f"{binary}.cmd") or shutil.which(f"{binary}.exe")):
            return exe, flags
    return None


def _run_official_cli(exe: str, flags: list[str], system_prompt: str, user_prompt: str, timeout_s: float, env: dict[str, str] | None = None, image_paths: list[Path] | None = None, media_paths: list[Path] | None = None, history: list[dict[str, str]] | None = None, model: str | None = None) -> str:
    valid_imgs, valid_media = [p.resolve() for p in (image_paths or [])[: max_vlm_images()] if p.is_file()], [p.resolve() for p in (media_paths or [])[:2] if p.is_file()]
    exe_low, extra_flags, img_note = Path(exe).stem.lower(), [], ""
    if model and isinstance((cli_mflags := _router_cfg().get("cli_model_flags")), dict) and (mflag := next((str(v) for k, v in cli_mflags.items() if str(k).lower() in exe_low and v), "")):
        if (bare_m := (model.split("/", 1)[1] if ("/" in model and model.split("/", 1)[0].lower() in _CLI_PREFIXES) else model).strip()):
            extra_flags.extend([mflag, bare_m])
    if valid_imgs or valid_media:
        if "codex" in exe_low:
            extra_flags.extend(tok for ip in valid_imgs for tok in ("-i", str(ip)))
            img_note = "\n\n已附带关键帧图像输入，请结合画面内容完成分析。" if valid_imgs else ""
        elif "gemini" in exe_low:
            img_note = "\n\n请重点观察并聆听以下音视频与关键帧媒体文件，结合画面与听觉完成分析：" + " ".join(f"@{ip.as_posix()}" for ip in [*valid_imgs, *valid_media])
        else:
            all_m = [*valid_imgs, *valid_media]
            extra_flags.extend(tok for d in sorted({str(ip.parent) for ip in all_m}) for tok in ("--add-dir", d))
            img_note = "\n\n请读取并多模态分析以下本地媒体文件：\n" + "\n".join(f"- {ip}" for ip in all_m)
    hist_lines = [f"{'助手' if t.get('role') in {'director', 'assistant'} else '用户'}：{txt}" for t in (history or [])[-8:] if (txt := str(t.get("text") or t.get("content") or "").strip())]
    combined = f"{system_prompt}" + ("\n\n近期对话历史：\n" + "\n".join(hist_lines) if hist_lines else "") + f"\n\n---\n\n{user_prompt}{img_note}\n\n严格仅输出合法 JSON 对象，不要附加多余解释。"
    if "codex" in exe_low:
        cmd, stdin_payload = [exe, *flags, *extra_flags, "-"], combined
    elif "claude" in exe_low:
        cmd, stdin_payload = [exe, *flags, *extra_flags], combined
    else:
        cmd, stdin_payload = ([exe, *flags, *extra_flags, "请严格按标准输入中的完整指令执行并返回合法 JSON。"], combined) if (os.name == "nt" or len(combined) > 3000) else ([exe, *flags, *extra_flags, combined], None)
    res = subprocess.run(cmd, input=stdin_payload, capture_output=True, text=True, timeout=timeout_s, check=False, encoding="utf-8", errors="replace", env=env)
    if res.returncode != 0:
        raise RuntimeError(f"CLI exited {res.returncode}: {(res.stderr or res.stdout)[-300:]}")
    return res.stdout.strip()


def _encode_image_data_url(path: Path) -> str | None:
    if not path.is_file() or len(raw := path.read_bytes()) > 8 * 1024 * 1024:
        return None
    ext = path.suffix.lower().lstrip(".")
    return f"data:{'image/jpeg' if ext in {'jpg', 'jpeg'} else ('image/webp' if ext == 'webp' else 'image/png')};base64,{base64.b64encode(raw).decode('ascii')}"


def _persist_account_cooldown(account_id: str | None, minutes: int = 30) -> bool:
    if not account_id:
        return False
    try:
        from narralume_controller.db import SessionLocal
        from narralume_controller.models import AccountProfileModel
        with SessionLocal() as dbs:
            if (acct := dbs.get(AccountProfileModel, account_id)) is None:
                return False
            acct.quota_status, acct.cooldown_until = "cooldown", datetime.now(timezone.utc) + timedelta(minutes=max(1, int(minutes)))
            dbs.commit()
            return True
    except Exception:
        return False


def _encode_media_block(path: Path) -> dict[str, Any] | None:
    if not path.is_file():
        return None
    raw, ext = path.read_bytes(), path.suffix.lower().lstrip(".")
    if not ext:
        ext = "wav" if raw[:4] == b"RIFF" and raw[8:12] == b"WAVE" else ("mp3" if raw[:3] == b"ID3" or raw[:2] == b"\xff\xfb" else ("ogg" if raw[:4] == b"OggS" else ("flac" if raw[:4] == b"fLaC" else ("mp4" if raw[4:8] == b"ftyp" else ("webm" if raw[:4] == b"\x1a\x45\xdf\xa3" else "")))))
    if ext in {"wav", "mp3", "m4a", "ogg", "flac"} and len(raw) <= 12 * 1024 * 1024:
        return {"type": "input_audio", "input_audio": {"data": base64.b64encode(raw).decode("ascii"), "format": ext}}
    if ext in {"mp4", "mov", "webm"} and len(raw) <= 16 * 1024 * 1024:
        return {"type": "image_url", "image_url": {"url": f"data:{'video/quicktime' if ext == 'mov' else f'video/{ext}'};base64,{base64.b64encode(raw).decode('ascii')}"}}
    return None


def _invoke_candidate(cand: dict[str, Any], sys_p: str, usr_p: str, active_provider: dict[str, Any] | None, history: list[dict[str, str]] | None, image_paths: list[Path] | None, provider_model: str | None, timeout_s: float, routing: dict[str, Any], media_paths: list[Path] | None = None) -> tuple[dict[str, Any] | None, bool, int, list[str]]:
    from adapters.account_vault import build_isolated_cli_env
    errors, vendor = [], _normalize_vendor(cand.get("vendor") or cand.get("cli_binary") or (active_provider or {}).get("provider_id"))
    cli_hint = str(cand.get("cli_binary") or cand.get("vendor") or (active_provider or {}).get("provider_id") or "")
    use_cli = vendor not in {"openai_compatible", "ollama"} and ((cand.get("auth_mode", "official_cli") != "api_key" and bool(cli_hint)) or bool(active_provider and active_provider.get("official_flow_id") == "official_cli" and not cand.get("api_key")))
    if use_cli and (cli_spec := _resolve_cli_for_provider(cli_hint)):
        exe, flags = cli_spec
        cli_env, cli_model = (build_isolated_cli_env(vendor, cand.get("cli_config_dir"), cand.get("api_key")) if cand else None), (provider_model or cand.get("model"))
        try:
            raw = _run_official_cli(exe, flags, sys_p, usr_p, timeout_s, env=cli_env, image_paths=image_paths, media_paths=media_paths, history=history, model=cli_model)
            if (parsed := extract_json_object(raw)) is None:
                raw = _run_official_cli(exe, flags, sys_p, f"{usr_p}\n\n【上一次输出不是合法 JSON，请立即修复并仅输出完整合法 JSON 对象】：\n{raw[:800]}", timeout_s, env=cli_env, image_paths=image_paths, media_paths=media_paths, history=history, model=cli_model)
                parsed = extract_json_object(raw)
            if parsed is not None:
                return {"ok": True, "data": parsed, "raw_text": raw, "route_source": f"official_cli:{Path(exe).stem}:{cand.get('label', 'default')}", "model": str(cli_model or cand.get("label") or (active_provider or {}).get("provider_id") or Path(exe).stem), "account_id": cand.get("account_id"), "vendor": vendor, "multimodal_cli": bool(image_paths or media_paths), "quota_exhausted": False, "errors": errors}, False, 0, errors
            errors.append("official_cli returned non-JSON output after retry")
        except Exception as exc:
            is_rl, retry_s = _match_rate_limit(vendor, str(exc), routing)
            errors.append(f"official_cli failed: {exc}")
            if is_rl:
                return None, True, retry_s, errors
        if cand.get("auth_mode") == "official_cli" and not cand.get("api_key"):
            return None, False, 0, errors
    cli_only = bool(cand and cand.get("auth_mode") == "official_cli" and not cand.get("api_key") and vendor not in {"openai_compatible", "ollama"})
    vdefs, cand_key = (_router_cfg().get("vendor_default_models") or {}), (str(cand.get("api_key") or "").strip() or None)
    env_key, env_model = (None, None) if (cli_only or vendor == "ollama" or cand_key) else _resolve_env_api_key_and_model()
    vdef_model = str(vdefs.get(vendor) or "").strip() if isinstance(vdefs, dict) and (cand_key or vendor == "ollama") else None
    model = provider_model or cand.get("model") or vdef_model or env_model or None
    api_base = str(cand.get("api_base") or "").strip() or (None if vendor == "ollama" else (os.getenv("NARRALUME_LITELLM_API_BASE", "").strip() or None))
    api_key = cand_key or (None if (cli_only or vendor == "ollama") else env_key)
    if vendor == "ollama":
        api_key, api_base = (cand_key or "local-narralume-llm"), (api_base or next((b for b, lbl in _local_llm_candidates() if "ollama" in lbl.lower()), "http://127.0.0.1:11434/v1"))
    if vendor in {"openai_compatible", "ollama"} and model and "/" not in model:
        model = f"openai/{model}"
    route_tag = f"litellm:{model}" + (f":{cand['label']}" if cand.get("label") else "") if model else "litellm"
    if not (model and api_key) and not cli_only and (local := _discover_local_openai_server()):
        api_base, model, api_key, route_tag = local["api_base"], local["model"], "local-narralume-llm", f"local_llm:{local['provider']}:{local['model']}"
    if model and api_key:
        msgs: list[dict[str, Any]] = [{"role": "system", "content": sys_p}, *[{"role": "assistant" if t.get("role") in {"director", "assistant"} else "user", "content": txt} for t in (history or [])[-8:] if (txt := str(t.get("text") or t.get("content") or "").strip())]]
        mm_blocks = [*[{"type": "image_url", "image_url": {"url": u}} for ip in (image_paths or [])[: max_vlm_images()] if (u := _encode_image_data_url(ip))], *[b for mp in (media_paths or [])[:2] if (b := _encode_media_block(mp))]]
        msgs.append({"role": "user", "content": [{"type": "text", "text": usr_p}, *mm_blocks]} if mm_blocks else {"role": "user", "content": usr_p})
        kw: dict[str, Any] = {"model": model, "messages": msgs, "timeout": timeout_s, "temperature": 0.4, "api_key": api_key, **({"api_base": api_base} if api_base else {})}
        for attempt in range(2):
            try:
                raw = str(litellm.completion(**kw).choices[0].message.content or "").strip()
                if (parsed := extract_json_object(raw)) is not None:
                    return {"ok": True, "data": parsed, "raw_text": raw, "route_source": route_tag, "model": model, "account_id": cand.get("account_id"), "vendor": vendor, "quota_exhausted": False, "errors": errors}, False, 0, errors
                if attempt == 0:
                    msgs.extend([{"role": "assistant", "content": raw[:800]}, {"role": "user", "content": "请严格只输出一个完整合法的 JSON 对象，不要包含解释性文字。"}])
                    kw["messages"] = msgs
                else:
                    errors.append("litellm returned non-JSON after retry")
            except Exception as exc:
                is_rl, retry_s = _match_rate_limit(vendor, str(exc), routing)
                errors.append(f"litellm attempt {attempt + 1} failed: {exc}")
                return None, is_rl, retry_s, errors
    return None, False, 0, errors


def invoke_cognition_json(system_prompt: str, user_prompt: str, *, active_provider: dict[str, Any] | None = None, account_credentials: dict[str, Any] | None = None, history: list[dict[str, str]] | None = None, image_paths: list[Path] | None = None, media_paths: list[Path] | None = None, provider_model: str | None = None, timeout_s: float = 35.0, task_role: str | None = None, session_id: str | None = None, allow_handoff: bool | None = None, raise_on_scoped_rate_limit: bool = False) -> dict[str, Any]:
    if _is_offline_mode():
        return {"ok": False, "data": None, "raw_text": "", "route_source": "offline_mode_blocked", "model": None, "account_id": None, "quota_exhausted": False, "errors": ["offline_mode enabled"], "handoff_available": True}
    routing, role = _load_ai_pool_routing(), (task_role or (active_provider or {}).get("role") or "").strip() or None
    is_sticky = bool(role and role in set(routing.get("sticky_context_tasks") or []))
    can_handoff = bool(allow_handoff) if allow_handoff is not None else (not is_sticky)
    primary, fallbacks = dict(account_credentials or (active_provider or {}).get("account_credentials") or {}), [dict(x) for x in ((active_provider or {}).get("fallback_accounts") or []) if isinstance(x, dict)]
    if (affinity := list((routing.get("role_vendor_affinity") or {}).get(role or "") or [])) and fallbacks:
        fallbacks.sort(key=lambda fb: affinity.index(v) if (v := _normalize_vendor(fb.get("vendor") or fb.get("cli_binary"))) in affinity else len(affinity))
    eligible, all_errors, rl_count, last_rl, primary_id = ([primary, *fallbacks] if can_handoff else [primary]), [], 0, None, primary.get("account_id")
    for idx, cand in enumerate(eligible):
        vendor, acct_id = _normalize_vendor(cand.get("vendor") or cand.get("cli_binary") or (active_provider or {}).get("provider_id")), cand.get("account_id")
        if (rem := is_scope_cooling_down(vendor, acct_id, session_id)) > 0:
            skey = _build_scope_key(vendor, acct_id, session_id)
            rl_count, last_rl = rl_count + 1, (skey, vendor, acct_id, rem)
            all_errors.append(f"scope cooling down: {skey} ({rem}s)")
            continue
        res, is_rl, retry_s, errs = _invoke_candidate(cand, system_prompt, user_prompt, active_provider, history, image_paths, provider_model, timeout_s, routing, media_paths=media_paths)
        all_errors.extend(errs)
        if res is not None:
            res["scope_key"], res["context_handoff_occurred"] = _build_scope_key(vendor, acct_id, session_id), idx > 0
            if idx > 0:
                res["failover_from_account_id"] = primary_id
            return res
        if is_rl:
            rl_count, skey = rl_count + 1, _mark_scope_cooldown(vendor, acct_id, session_id, retry_s)
            if acct_id:
                _persist_account_cooldown(str(acct_id), minutes=max(1, math.ceil(retry_s / 60)))
            last_rl = (skey, vendor, acct_id, retry_s)
    if raise_on_scoped_rate_limit and last_rl is not None and rl_count >= len(eligible):
        raise ScopedAccountRateLimitedError(f"Scoped account rate-limited ({last_rl[0]}, retry_after={last_rl[3]}s, sticky={is_sticky})", scope_key=last_rl[0], vendor=last_rl[1], account_id=last_rl[2], retry_after_seconds=last_rl[3], sticky_context=is_sticky)
    return {"ok": False, "data": None, "raw_text": "", "route_source": "scoped_rate_limited" if last_rl else "offline_playbook_synthesis", "model": None, "account_id": primary_id, "quota_exhausted": bool(last_rl), "context_handoff_occurred": False, "errors": all_errors, "handoff_available": True, **({"rate_limit_scope": last_rl[0], "retry_after_seconds": last_rl[3]} if last_rl else {})}
