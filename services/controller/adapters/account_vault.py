"""Multi-account subscription vault & instant failover adapter for NARRALUME.

Manages multiple named accounts across Google/Gemini (AI Pro/Ultra + Flow + Colab GPU),
Anthropic/Claude, and OpenAI/Codex with:
- Isolated CLI credential directories (`GEMINI_CLI_HOME`, `CLOUDSDK_CONFIG`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`)
- Masked secret serialization (never exposes plaintext API keys over REST)
- Automatic HTTP 429 / quota-exhaustion detection & healthy sibling failover
"""
from __future__ import annotations

import json
import os
from datetime import datetime, timezone
from typing import Any

from adapters.dpapi_vault import protect_secret, unprotect_secret

_DPAPI_PREFIX = "dpapi:"


def encrypt_api_key(raw_key: str | None) -> str:
    """Encrypt an API key at rest via Windows DPAPI (or Linux HMAC fallback)."""
    raw = (raw_key or "").strip()
    if not raw:
        return ""
    if raw.startswith(_DPAPI_PREFIX):
        return raw
    env = protect_secret(raw)
    return _DPAPI_PREFIX + json.dumps(env, separators=(",", ":"), ensure_ascii=True)


def decrypt_api_key(stored_key: str | None) -> str:
    """Decrypt a stored DPAPI-protected API key (transparently reads legacy plaintext rows)."""
    raw = (stored_key or "").strip()
    if not raw:
        return ""
    if raw.startswith(_DPAPI_PREFIX):
        try:
            env = json.loads(raw[len(_DPAPI_PREFIX):])
            if isinstance(env, dict):
                return unprotect_secret(env).strip()
        except Exception:
            return ""
    return raw


def is_encrypted_api_key(stored_key: str | None) -> bool:
    raw = (stored_key or "").strip()
    return (not raw) or raw.startswith(_DPAPI_PREFIX)

SUPPORTED_VENDORS: dict[str, dict[str, str]] = {
    "google_gemini": {
        "name": "Google / Gemini & Flow",
        "cli_binary": "gemini",
        "cli_env_var": "GEMINI_CLI_HOME",
        "default_model": "gemini/gemini-2.5-pro",
        "default_veo_model": "veo-3.1-fast-generate-preview",
    },
    "anthropic_claude": {
        "name": "Anthropic / Claude",
        "cli_binary": "claude",
        "cli_env_var": "CLAUDE_CONFIG_DIR",
        "default_model": "anthropic/claude-sonnet-4-5",
        "default_veo_model": "",
    },
    "openai_codex": {
        "name": "OpenAI / Codex",
        "cli_binary": "codex",
        "cli_env_var": "CODEX_HOME",
        "default_model": "openai/gpt-4.1",
        "default_veo_model": "",
    },
    "google_cloud_gpu": {
        "name": "Google Cloud / Colab GPU 福利",
        "cli_binary": "gcloud",
        "cli_env_var": "CLOUDSDK_CONFIG",
        "default_model": "",
        "default_veo_model": "veo-3.1-fast-generate-preview",
    },
}

QUOTA_ERROR_MARKERS = (
    "429",
    "resource_exhausted",
    "quota",
    "rate_limit",
    "rate limit",
    "insufficient_quota",
    "too many requests",
    "credit balance",
    "billing",
)


def mask_secret(secret: str | None) -> str:
    """Mask an API key for safe display in UI and logs."""
    raw = (secret or "").strip()
    if not raw:
        return ""
    if len(raw) <= 8:
        return "****"
    return f"{raw[:4]}****{raw[-4:]}"


def is_quota_error(error_text: str | None) -> bool:
    """Detect rate-limit / quota exhaustion responses eligible for account failover."""
    low = (error_text or "").lower()
    return any(m in low for m in QUOTA_ERROR_MARKERS)


def build_isolated_cli_env(vendor: str, cli_config_dir: str | None = None, api_key: str | None = None) -> dict[str, str]:
    """Build subprocess env isolating CLI login sessions across multiple accounts of the same vendor."""
    env = dict(os.environ)
    cfg = (cli_config_dir or "").strip()
    meta = SUPPORTED_VENDORS.get(vendor) or {}
    env_var = meta.get("cli_env_var")
    if cfg and env_var:
        env[env_var] = cfg
        if vendor == "google_gemini":
            env["CLOUDSDK_CONFIG"] = cfg
    key = (api_key or "").strip()
    if key:
        if vendor in {"google_gemini", "google_cloud_gpu"}:
            env["GEMINI_API_KEY"] = key
            env["GOOGLE_API_KEY"] = key
        elif vendor == "anthropic_claude":
            env["ANTHROPIC_API_KEY"] = key
        elif vendor == "openai_codex":
            env["OPENAI_API_KEY"] = key
    return env


def effective_quota_status(quota_status: str, cooldown_until: datetime | None) -> str:
    """Auto-recover accounts whose cooldown window has elapsed."""
    now = datetime.now(timezone.utc)
    if quota_status in {"cooldown", "exhausted"} and cooldown_until is not None:
        cd = cooldown_until if cooldown_until.tzinfo else cooldown_until.replace(tzinfo=timezone.utc)
        if cd <= now:
            return "active"
    return quota_status or "active"


def serialize_account(acct: Any) -> dict[str, Any]:
    """Serialize AccountProfileModel safely without leaking plaintext secrets."""
    eff_status = effective_quota_status(acct.quota_status, acct.cooldown_until)
    vendor_meta = SUPPORTED_VENDORS.get(acct.vendor, {})
    plain_key = decrypt_api_key(acct.api_key)
    return {
        "id": acct.id,
        "vendor": acct.vendor,
        "vendor_name": vendor_meta.get("name", acct.vendor),
        "label": acct.label,
        "account_email": acct.account_email,
        "tier": acct.tier,
        "auth_mode": acct.auth_mode,
        "has_api_key": bool(plain_key),
        "api_key_masked": mask_secret(plain_key),
        "api_key_encrypted": is_encrypted_api_key(acct.api_key),
        "cli_config_dir": acct.cli_config_dir,
        "cli_env_var": vendor_meta.get("cli_env_var", ""),
        "browser_profile": acct.browser_profile,
        "gcp_project_id": acct.gcp_project_id,
        "default_model": acct.default_model or vendor_meta.get("default_model", ""),
        "veo_model": acct.veo_model or vendor_meta.get("default_veo_model", ""),
        "is_active": bool(acct.is_active),
        "quota_status": eff_status,
        "requests_used": int(acct.requests_used or 0),
        "cooldown_until": acct.cooldown_until.isoformat() if acct.cooldown_until else None,
        "auto_failover": bool(acct.auto_failover),
        "notes": acct.notes,
        "updated_at": acct.updated_at.isoformat() if acct.updated_at else None,
    }


def select_next_healthy_account(accounts: list[Any], exclude_id: str | None = None) -> Any | None:
    """Pick the best next healthy account for failover/rotation (prefers active, then quota_low, lowest usage)."""
    candidates: list[tuple[int, int, Any]] = []
    for a in accounts:
        if exclude_id and a.id == exclude_id:
            continue
        status = effective_quota_status(a.quota_status, a.cooldown_until)
        if status in {"exhausted", "cooldown"}:
            continue
        rank = 0 if status == "active" else 1
        candidates.append((rank, int(a.requests_used or 0), a))
    if not candidates:
        return None
    candidates.sort(key=lambda item: (item[0], item[1]))
    return candidates[0][2]


def to_runtime_credentials(acct: Any | None) -> dict[str, Any] | None:
    """Convert an AccountProfileModel into internal runtime credentials for cognition_router / cloud bridge."""
    if acct is None:
        return None
    meta = SUPPORTED_VENDORS.get(acct.vendor, {})
    return {
        "account_id": acct.id,
        "vendor": acct.vendor,
        "label": acct.label,
        "auth_mode": acct.auth_mode,
        "api_key": decrypt_api_key(acct.api_key) or None,
        "cli_config_dir": (acct.cli_config_dir or "").strip() or None,
        "cli_binary": meta.get("cli_binary"),
        "model": (acct.default_model or meta.get("default_model") or "").strip() or None,
        "veo_model": (acct.veo_model or meta.get("default_veo_model") or "").strip() or None,
        "gcp_project_id": (acct.gcp_project_id or "").strip() or None,
        "browser_profile": (acct.browser_profile or "").strip() or None,
    }
