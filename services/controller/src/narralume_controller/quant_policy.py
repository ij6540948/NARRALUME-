"""Quantization format/loader validation, recursive secret redaction & offline model bundle planning."""
from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Any

from .helpers import canonical_sha256, load_config, redact_text

REDACTED = "***REDACTED***"
_KEY_TOKENS = (
    "token", "authorization", "cookie", "api_key", "apikey", "api-key", "secret",
    "password", "passwd", "bearer", "credential", "pairing_code", "x-narralume-key",
    "private_key", "access_key",
)
_PATTERNS: tuple[tuple[str, re.Pattern[str], str], ...] = (
    ("bearer_token", re.compile(r"(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}", re.I), rf"\1{REDACTED}"),
    ("basic_auth", re.compile(r"(Basic\s+)[A-Za-z0-9+/=]{6,}", re.I), rf"\1{REDACTED}"),
    ("narralume_token", re.compile(r"\bnrlm_[A-Za-z0-9_-]{8,}\b"), REDACTED),
    ("provider_api_key", re.compile(r"\b(?:sk-[A-Za-z0-9_-]{8,}|sk_(?:live|test)_[A-Za-z0-9_-]{8,}|ghp_[A-Za-z0-9]{12,}|AIza[0-9A-Za-z_-]{16,})\b"), REDACTED),
    (
        "kv_secret",
        re.compile(r"((?:authorization|token|access_token|refresh_token|worker_token|password|passwd|secret|api[_-]?key|cookie|cookies|pairing[_-]?code|x-narralume-key)\s*[:=]\s*['\"]?)([^\s'\",;}{]+)", re.I),
        rf"\1{REDACTED}",
    ),
)
_SM_RE = re.compile(r"sm[_-]?(\d{2,3})", re.I)
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$", re.I)


def load_quant_policy() -> dict[str, Any]:
    """Load externalized quantization/loader compatibility & OOM recovery policy."""
    return load_config("quant_loaders.json")


def _arch_ok(gpu_arch: str, spec: dict[str, Any]) -> bool:
    norm = gpu_arch.strip().lower()
    if not norm:
        return True
    allowed = {a.lower() for a in (spec.get("allowed_gpu_arches") or [])}
    min_sm = int(spec.get("min_sm_version") or 0)
    if norm in allowed or ("blackwell" in norm and ("sm_120_blackwell" in allowed or min_sm <= 120)):
        return True
    m = _SM_RE.search(norm)
    return bool(m and int(m.group(1)) >= min_sm)


def _fallbacks(spec: dict[str, Any], formats: dict[str, Any], backend: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for key in spec.get("explicit_fallback_formats") or []:
        cand = formats.get(key)
        if not cand:
            continue
        backends = list(cand.get("backends") or [])
        tgt = backend if backend in backends else (backends[0] if backends else "")
        loaders = list((cand.get("loaders") or {}).get(tgt) or [])
        out.append({
            "quant_format": cand.get("canonical", key.upper()), "backend": tgt,
            "recommended_loader": loaders[0] if loaders else "", "min_compute_capability": cand.get("min_compute_capability", ""),
            "min_vram_gb": cand.get("min_vram_gb", 0), "requires_explicit_approval": True,
        })
    return out


def validate_quant_loader(
    quant_format: str, backend: str, loader: str,
    gpu_arch: str | None = None, vram_gb: float | None = None, policy: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Validate quantization format against backend, loader, GPU arch & VRAM; never silently downgrade."""
    cfg = policy if policy is not None else load_quant_policy()
    formats = cfg.get("formats") or {}
    q_key, b_key, l_key = (quant_format or "").strip().lower(), (backend or "").strip().lower(), (loader or "").strip()
    actions = list((cfg.get("no_silent_degradation") or {}).get("on_capability_shortfall") or [])
    oom = dict(cfg.get("oom_recovery_policy") or {})
    if q_key not in formats:
        return {
            "valid": False, "code": "unknown_quant_format", "quant_format": quant_format,
            "backend": backend, "loader": loader, "gpu_arch": gpu_arch, "vram_gb": vram_gb,
            "reasons": [f"未登记的量化格式 `{quant_format}`，拒绝隐式降级；支持：{sorted(formats.keys())}"],
            "silent_downgrade": False, "allowed_backends": [], "allowed_loaders": [],
            "min_compute_capability": "", "min_vram_gb": 0, "safe_fallback_suggestions": [],
            "on_shortfall_actions": actions, "oom_recovery_policy": oom,
        }
    spec = formats[q_key]
    canonical = str(spec.get("canonical") or q_key.upper())
    allowed_backends = [b.lower() for b in (spec.get("backends") or [])]
    allowed_loaders = list((spec.get("loaders") or {}).get(b_key) or [])
    min_cc, min_vram = str(spec.get("min_compute_capability") or ""), float(spec.get("min_vram_gb") or 0)
    reasons: list[str] = []
    code = "ok"
    if b_key not in allowed_backends:
        code = "backend_quant_mismatch"
        reasons.append(f"量化格式 {canonical} 不兼容执行后端 `{backend}`；兼容后端为 {allowed_backends}")
    elif l_key not in allowed_loaders:
        code = "loader_quant_mismatch"
        reasons.append(f"量化格式 {canonical} 在 `{b_key}` 上不兼容 loader `{loader}`；允许 loader 为 {allowed_loaders}")
    if gpu_arch and gpu_arch.strip() and not _arch_ok(gpu_arch, spec):
        code = "gpu_arch_incompatible" if code == "ok" else code
        reasons.append(f"{canonical} 需要计算能力 >= {min_cc}（允许 {spec.get('allowed_gpu_arches')}），当前架构 `{gpu_arch}` 不满足，禁止静默降质")
    if vram_gb is not None and float(vram_gb) < min_vram:
        code = "insufficient_vram" if code == "ok" else code
        reasons.append(f"{canonical} 至少需要 {min_vram:g} GB 显存，当前仅 {float(vram_gb):g} GB，禁止静默降质")
    valid = not reasons
    return {
        "valid": valid, "code": code, "quant_format": canonical, "backend": b_key, "loader": l_key,
        "gpu_arch": gpu_arch, "vram_gb": vram_gb, "reasons": reasons, "silent_downgrade": False,
        "allowed_backends": allowed_backends, "allowed_loaders": allowed_loaders,
        "min_compute_capability": min_cc, "min_vram_gb": min_vram,
        "safe_fallback_suggestions": [] if valid else _fallbacks(spec, formats, b_key),
        "on_shortfall_actions": actions, "oom_recovery_policy": oom,
    }


def _sensitive_key(key: str) -> bool:
    low = key.strip().lower()
    return any(tok in low for tok in _KEY_TOKENS)


def _scrub(text: str) -> str:
    out = redact_text(text)
    for _, pat, repl in _PATTERNS:
        out = pat.sub(repl, out)
    return out


def redact_sensitive(obj: Any) -> Any:
    """Recursively mask tokens, cookies, API keys, passwords and Bearer values (A14-24 / A24-10)."""
    if isinstance(obj, dict):
        return {str(k): REDACTED if _sensitive_key(str(k)) else redact_sensitive(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [redact_sensitive(x) for x in obj]
    return _scrub(obj) if isinstance(obj, str) else obj


def detect_unredacted_secrets(obj: Any, path: str = "$") -> list[dict[str, str]]:
    """Scan a payload for any unredacted secret key value or token pattern."""
    leaks: list[dict[str, str]] = []
    if isinstance(obj, dict):
        for k, v in obj.items():
            ks, child = str(k), f"{path}.{k}"
            if _sensitive_key(ks) and isinstance(v, str) and v.strip() and v.strip() != REDACTED:
                leaks.append({"path": child, "rule": "sensitive_key_value"})
            else:
                leaks.extend(detect_unredacted_secrets(v, child))
    elif isinstance(obj, (list, tuple)):
        for idx, item in enumerate(obj):
            leaks.extend(detect_unredacted_secrets(item, f"{path}[{idx}]"))
    elif isinstance(obj, str):
        for name, pat, _ in _PATTERNS:
            if any(REDACTED not in m.group(0) for m in pat.finditer(obj)):
                leaks.append({"path": path, "rule": name})
    return leaks


def audit_redaction_leak(records: list[Any]) -> dict[str, Any]:
    """Verify redaction rules eliminate all sensitive patterns across records."""
    raw_hits = sum(1 for i, r in enumerate(records) if detect_unredacted_secrets(r, f"records[{i}]"))
    leaks = [lk for i, r in enumerate(records) for lk in detect_unredacted_secrets(redact_sensitive(r), f"records[{i}]")]
    return {
        "ok": not leaks, "checked_events": len(records), "raw_sensitive_detected": raw_hits,
        "redacted_leaks": len(leaks), "leaks": leaks,
        "rules_verified": ["sensitive_key_value", *(n for n, _, _ in _PATTERNS)],
    }


def plan_offline_model_bundle(manifest_cfg: dict[str, Any], worker_caches: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    """Build an offline model distribution manifest with SHA-256 digests and deployment steps (A23-08)."""
    caches = worker_caches or []
    worker_ids = [str(w.get("worker_id") or "") for w in caches if w.get("worker_id")]
    lookup: dict[str, dict[str, Any]] = {}
    for w in caches:
        wid, files = str(w.get("worker_id") or ""), w.get("files") or {}
        pairs = files.items() if isinstance(files, dict) else ((f, {}) for f in files)
        for fname, meta in pairs:
            slot = lookup.setdefault(str(fname), {"workers": [], "sha256": "", "size_bytes": 0})
            if wid and wid not in slot["workers"]:
                slot["workers"].append(wid)
            if isinstance(meta, dict):
                sha = str(meta.get("sha256") or "").strip().lower()
                if _SHA256_RE.fullmatch(sha) and not slot["sha256"]:
                    slot["sha256"] = sha
                if meta.get("size_bytes") and not slot["size_bytes"]:
                    slot["size_bytes"] = int(meta["size_bytes"])
    items: list[dict[str, Any]] = []
    verified = 0
    for m in manifest_cfg.get("models") or []:
        fname, folder = str(m.get("filename") or ""), str(m.get("folder") or "checkpoints")
        hit = lookup.get(fname) or {}
        m_sha = str(m.get("sha256") or "").strip().lower()
        file_sha = m_sha if _SHA256_RE.fullmatch(m_sha) else str(hit.get("sha256") or "")
        is_verified = bool(_SHA256_RE.fullmatch(file_sha))
        verified += int(is_verified)
        present = list(hit.get("workers") or [])
        item: dict[str, Any] = {
            "id": str(m.get("id") or fname), "model_key": str(m.get("model_key") or ""),
            "role": str(m.get("role") or ""), "filename": fname, "folder": folder,
            "target_relpath": f"{folder}/{fname}", "format": str(m.get("format") or ""),
            "quant": str(m.get("quant") or ""), "backend": str(m.get("backend") or ""),
            "min_vram_gb": int(m.get("min_vram_gb") or 0), "trust_remote_code": bool(m.get("trust_remote_code", False)),
            "file_sha256": file_sha, "sha256_verified": is_verified,
            "sha256_status": "verified" if is_verified else "pending_online_seed",
            "size_bytes": int(hit.get("size_bytes") or 0),
            "present_on_workers": present, "missing_on_workers": [w for w in worker_ids if w not in present],
        }
        desc_sha = canonical_sha256(item)
        item["sha256"], item["descriptor_sha256"] = file_sha or desc_sha, desc_sha
        items.append(item)
    return {
        "bundle_version": str(manifest_cfg.get("manifest_version", "1.0.0")),
        "generated_at": datetime.now(UTC).isoformat(),
        "bundle_sha256": canonical_sha256({"manifest_version": manifest_cfg.get("manifest_version", "1.0.0"), "items": items}),
        "trust_policy": dict(manifest_cfg.get("trust_policy") or {}),
        "total_models": len(items), "verified_hash_count": verified, "pending_hash_count": len(items) - verified,
        "items": items,
        "verification_steps": [
            "1. 在联网种子节点首次下载并锁定每个权重文件的 SHA-256。",
            "2. 按 target_relpath (<folder>/<filename>) 将权重与本清单复制到目标节点模型目录。",
            "3. 运行 verify_model_trust 校验 SHA-256、符号链接阻断与 ModelScan 安全扫描。",
            "4. 调用 PUT /api/v1/workers/{worker_id}/model-dirs 同步 extra_model_paths.yaml 并在离线模式启用。",
        ],
    }
