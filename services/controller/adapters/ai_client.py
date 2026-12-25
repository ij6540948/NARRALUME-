"""启动用户自己订阅的官方 AI 客户端，支持按 (provider, slot) 限并发与局部 WAITING_AI_QUOTA 退避。"""
from __future__ import annotations

import base64
import json
import mimetypes
import re
import shutil
import subprocess
import tempfile
import threading
import time
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Callable

import jmespath
import psutil


class DirectorError(RuntimeError):
    pass


class AIQuotaError(DirectorError):
    """Recoverable per-provider/slot rate-limit or quota error (triggers localized WAITING_AI_QUOTA)."""

    def __init__(
        self,
        message: str,
        *,
        provider_id: str = "",
        account_slot: str = "default",
        session_id: str = "",
        retry_after_s: float = 60.0,
        stickiness: str = "independent",
    ) -> None:
        super().__init__(message)
        self.provider_id = provider_id
        self.account_slot = account_slot
        self.session_id = session_id
        self.retry_after_s = max(1.0, float(retry_after_s))
        self.stickiness = stickiness
        self.state = "WAITING_AI_QUOTA"


_POOL_LOCK = threading.Lock()
_SEMAPHORES: dict[tuple[str, str], tuple[int, threading.BoundedSemaphore]] = {}
_COOLDOWNS: dict[tuple[str, str, str], dict[str, Any]] = {}
_RETRY_AFTER_RE = re.compile(r"(?:retry[-_\s]*after|try again in|wait)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*(s|sec|seconds|m|min|minutes)?", re.I)


def _semaphore_for(provider_id: str, account_slot: str, max_concurrency: int) -> threading.BoundedSemaphore:
    limit = max(1, int(max_concurrency or 1))
    key = (provider_id or "default", account_slot or "default")
    with _POOL_LOCK:
        cur = _SEMAPHORES.get(key)
        if cur is None or cur[0] != limit:
            sem = threading.BoundedSemaphore(limit)
            _SEMAPHORES[key] = (limit, sem)
            return sem
        return cur[1]


def match_quota_error(provider_id: str, text: str, patterns_cfg: dict[str, list[str]] | None = None, default_cooldown_s: float = 60.0) -> tuple[bool, float]:
    low = (text or "").lower()
    if not low:
        return False, default_cooldown_s
    cfg = patterns_cfg or {}
    pats = [*(cfg.get(provider_id) or []), *(cfg.get("default") or ["429", "rate limit", "rate_limit", "quota exceeded", "resource_exhausted", "too many requests"])]
    if not any(p.lower() in low for p in pats if p):
        return False, default_cooldown_s
    retry_s = float(default_cooldown_s)
    if m := _RETRY_AFTER_RE.search(low):
        val = float(m.group(1))
        unit = (m.group(2) or "s").lower()
        retry_s = val * 60.0 if unit.startswith("m") else val
    return True, max(1.0, min(retry_s, 3600.0))


def record_quota_cooldown(provider_id: str, account_slot: str = "default", session_id: str = "", *, retry_after_s: float = 60.0, reason: str = "") -> dict[str, Any]:
    now_m = time.monotonic()
    slot = account_slot or "default"
    secs = max(1.0, float(retry_after_s))
    until_dt = datetime.now(UTC) + timedelta(seconds=secs)
    entry = {
        "provider_id": provider_id, "account_slot": slot, "session_id": session_id or "",
        "state": "WAITING_AI_QUOTA", "retry_after_s": round(secs, 2),
        "until_monotonic": now_m + secs, "until": until_dt.isoformat(),
        "reason": (reason or "")[:300],
    }
    with _POOL_LOCK:
        _COOLDOWNS[(provider_id, slot, "")] = {**entry, "session_id": ""}
        if session_id:
            _COOLDOWNS[(provider_id, slot, session_id)] = entry
    return entry


def cooldown_for(provider_id: str, account_slot: str = "default", session_id: str = "") -> dict[str, Any] | None:
    now_m = time.monotonic()
    slot = account_slot or "default"
    with _POOL_LOCK:
        for key in ((provider_id, slot, session_id or ""), (provider_id, slot, "")):
            entry = _COOLDOWNS.get(key)
            if entry is not None:
                if entry["until_monotonic"] > now_m:
                    rem = round(entry["until_monotonic"] - now_m, 2)
                    return {**entry, "remaining_s": rem}
                _COOLDOWNS.pop(key, None)
    return None


def clear_cooldown(provider_id: str | None = None, account_slot: str | None = None, session_id: str | None = None) -> None:
    with _POOL_LOCK:
        if provider_id is None:
            _COOLDOWNS.clear()
            return
        for k in [k for k in _COOLDOWNS if k[0] == provider_id and (account_slot is None or k[1] == account_slot) and (session_id is None or k[2] == session_id)]:
            _COOLDOWNS.pop(k, None)


def quota_pool_snapshot() -> list[dict[str, Any]]:
    now_m = time.monotonic()
    out: list[dict[str, Any]] = []
    with _POOL_LOCK:
        for k in list(_COOLDOWNS):
            e = _COOLDOWNS[k]
            if e["until_monotonic"] <= now_m:
                _COOLDOWNS.pop(k, None)
                continue
            out.append({**{fk: fv for fk, fv in e.items() if fk != "until_monotonic"}, "remaining_s": round(e["until_monotonic"] - now_m, 2)})
    return out


def resolve_provider_slot(
    cfg: dict[str, Any],
    role: str = "",
    *,
    stickiness: str | None = None,
    session_id: str = "",
    requires_pictures: bool = False,
    installed_check: Callable[[dict[str, Any]], bool] | None = None,
) -> tuple[str, str, str, dict[str, Any]]:
    """Resolve provider & slot for a role; context_sticky never silently downgrades; never switches to paid API."""
    binding = ((cfg.get("role_bindings") or {}).get(role) or {}) if role else {}
    raw_pid = str(binding.get("provider") or "active")
    provider_id = str(cfg.get("active") or "claude") if raw_pid == "active" else raw_pid
    account_slot = str(binding.get("account_slot") or "default")
    eff_stickiness = stickiness or str(binding.get("stickiness") or "independent")
    clients = cfg.get("clients") or {}
    if provider_id not in clients:
        provider_id = str(cfg.get("active") or next(iter(clients)))
    cool = cooldown_for(provider_id, account_slot, session_id)
    if cool is None and (not requires_pictures or bool(clients[provider_id].get("pictures"))):
        return provider_id, account_slot, eff_stickiness, clients[provider_id]
    if cool is not None and eff_stickiness == "context_sticky":
        raise AIQuotaError(
            f"{clients[provider_id]['name']}（槽位 {account_slot}）命中限流冷却，context_sticky 任务禁止静默切换模型降质，等待配额恢复",
            provider_id=provider_id, account_slot=account_slot, session_id=session_id,
            retry_after_s=float(cool.get("remaining_s") or 60.0), stickiness=eff_stickiness,
        )
    # independent task: check other authorized, installed, non-cooldown CLI clients (NEVER paid API fallback)
    checker = installed_check or (lambda c: shutil.which(c["command"][0]) is not None)
    for alt_id, alt_client in clients.items():
        if alt_id == provider_id:
            continue
        if cooldown_for(alt_id, "default", "") is None and (not requires_pictures or bool(alt_client.get("pictures"))) and checker(alt_client):
            return alt_id, "default", eff_stickiness, alt_client
    if cool is None:
        return provider_id, account_slot, eff_stickiness, clients[provider_id]
    raise AIQuotaError(
        f"所有已授权客户端均处于限流冷却（主槽 {provider_id}/{account_slot} 剩余 {cool.get('remaining_s', 0):.0f}s），严禁擅自切换付费 API，等待配额恢复",
        provider_id=provider_id, account_slot=account_slot, session_id=session_id,
        retry_after_s=float(cool.get("remaining_s") or 60.0), stickiness=eff_stickiness,
    )


def _run(cmd: list[str], cwd: Path, prompt: str, timeout: float, stop: threading.Event | None, on_line: Callable[[str], None]) -> tuple[int, str]:
    """跑官方客户端，它每吐出一行就交给 on_line。用户停下或超时就连同它的子进程一起结束。"""
    with tempfile.TemporaryFile("w+", encoding="utf-8") as given, tempfile.TemporaryFile("w+", encoding="utf-8", errors="replace") as errors:
        given.write(prompt)
        given.seek(0)
        proc = psutil.Popen(cmd, cwd=cwd, stdin=given, stdout=subprocess.PIPE, stderr=errors, text=True, encoding="utf-8", errors="replace")
        ended, why = threading.Event(), []

        def guard() -> None:
            left = timeout
            while not ended.wait(0.5):
                left -= 0.5
                stopped = stop is not None and stop.is_set()
                if stopped or left <= 0:
                    why.append("已停止" if stopped else f"超过 {timeout:.0f} 秒没有完成")
                    for p in [*proc.children(recursive=True), proc]:
                        p.kill()
                    return

        watcher = threading.Thread(target=guard, daemon=True)
        watcher.start()
        try:
            for line in proc.stdout:
                on_line(line)
            code = proc.wait()
        finally:
            ended.set()
            watcher.join()
        if why:
            raise DirectorError(why[0])
        errors.seek(0)
        return code, errors.read()


def ask(
    client: dict[str, Any],
    timeout: float,
    watch: Callable[[str, str | None], None],
    prompt: str,
    cwd: Path,
    stop: threading.Event | None = None,
    title: str = "",
    pictures: list[Path] | None = None,
    *,
    provider_id: str = "",
    account_slot: str = "default",
    session_id: str = "",
    max_concurrency: int = 2,
    quota_patterns: dict[str, list[str]] | None = None,
    cooldown_seconds: float = 60.0,
    stickiness: str = "independent",
) -> str:
    pid = provider_id or str(client.get("command", ["default"])[0])
    if cool := cooldown_for(pid, account_slot, session_id):
        raise AIQuotaError(
            f"{client['name']} 处于局部限流冷却（剩余 {cool['remaining_s']:.0f} 秒），等待配额恢复",
            provider_id=pid, account_slot=account_slot, session_id=session_id,
            retry_after_s=float(cool["remaining_s"]), stickiness=stickiness,
        )
    exe = shutil.which(client["command"][0])
    if not exe:
        raise DirectorError(f"主控电脑还没有装好 {client['name']}。{client['login_help']}")
    model = [*([client["model_flag"], client["model"]] if client.get("model") else []), *client.get("extra", [])]
    if pictures:  # 画面直接附在问题里，不用给客户端读文件的权限
        how = client.get("pictures")
        if not how:
            raise DirectorError(f"{client['name']} 的客户端不能附图片，换一个能看图的，或者改用本机看图")
        if "{picture}" in how:
            model += [part.replace("{picture}", str(p)) for p in pictures for part in how]
        else:
            model += how
            blocks = [{"type": "image", "source": {"type": "base64", "media_type": mimetypes.guess_type(p)[0], "data": base64.b64encode(p.read_bytes()).decode()}} for p in pictures]
            prompt = json.dumps({"type": "user", "message": {"role": "user", "content": [*blocks, {"type": "text", "text": prompt}]}}, ensure_ascii=False) + "\n"
    first, *rest = client["command"][1:]
    args = [first, *model, *rest] if first == "exec" else [*model, first, *rest]
    said, final, raw = "", "", ""

    def listen(line: str) -> None:
        nonlocal said, final, raw
        raw = (raw + line)[-2000:]
        try:
            event = json.loads(line)
        except json.JSONDecodeError:
            return
        piece, whole = (jmespath.search(client[k], event) if k in client else None for k in ("delta", "final"))
        said += piece if isinstance(piece, str) else ""
        final = whole if isinstance(whole, str) else final
        watch(title, final or said)

    sem = _semaphore_for(pid, account_slot, max_concurrency)
    with sem:
        watch(title, "")
        try:
            code, errors = _run([exe, *args], cwd, prompt, timeout, stop, listen)
        finally:
            watch(title, None)
    if code != 0:
        detail = (errors or final or raw)[-500:]
        is_quota, retry_s = match_quota_error(pid, detail, quota_patterns, cooldown_seconds)
        if is_quota:
            record_quota_cooldown(pid, account_slot, session_id, retry_after_s=retry_s, reason=detail)
            raise AIQuotaError(
                f"{client['name']} 命中限流/配额限制（等待 {retry_s:.0f} 秒重试）：{detail}",
                provider_id=pid, account_slot=account_slot, session_id=session_id,
                retry_after_s=retry_s, stickiness=stickiness,
            )
        raise DirectorError(f"{client['name']} 没有完成：{detail}。{client['login_help']}")
    return final or said
