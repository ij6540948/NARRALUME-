"""Inbox file watcher using watchfiles native Rust debounce + Windows write-complete check (A27-12)."""
from __future__ import annotations

import asyncio
import hashlib
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from watchfiles import Change, awatch

_TEMP_SUFFIXES = {".tmp", ".part", ".crdownload", ".partial"}


def deterministic_event_id(path: Path) -> str:
    """Compute stable event ID from canonical path, size & mtime so replays deduplicate cleanly."""
    st = path.stat()
    raw = f"{path.resolve()}|{st.st_size}|{st.st_mtime_ns}".encode()
    return f"inbox-{hashlib.sha256(raw).hexdigest()[:24]}"


async def wait_file_stable(
    path: Path,
    *,
    checks: int = 2,
    interval_s: float = 0.2,
    timeout_s: float = 5.0,
) -> bool:
    """Wait until file exists, read lock is released on Windows, and size/mtime stabilize."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout_s
    last_sig: tuple[int, int] | None = None
    stable_hits = 0
    while loop.time() < deadline:
        if not path.is_file():
            return False
        try:
            with path.open("rb"):
                st = path.stat()
        except OSError:
            stable_hits = 0
            await asyncio.sleep(interval_s)
            continue
        sig = (st.st_size, st.st_mtime_ns)
        if sig == last_sig and st.st_size > 0:
            stable_hits += 1
            if stable_hits >= checks:
                return True
        else:
            last_sig = sig
            stable_hits = 1
        await asyncio.sleep(interval_s)
    return False


async def collect_stable_inbox_events(
    inbox_dir: Path,
    *,
    debounce_ms: int = 1500,
    step_ms: int = 100,
    stop_event: asyncio.Event | None = None,
    on_event: Callable[[str, Path], Awaitable[Any]] | None = None,
    allowed_suffixes: set[str] | None = None,
    force_polling: bool = False,
) -> list[dict[str, Any]]:
    """Watch inbox_dir with watchfiles native debounce and emit each completed file once."""
    inbox_dir.mkdir(parents=True, exist_ok=True)
    seen_event_ids: set[str] = set()
    emitted: list[dict[str, Any]] = []
    async for changes in awatch(
        inbox_dir,
        debounce=debounce_ms,
        step=step_ms,
        stop_event=stop_event,
        force_polling=force_polling,
    ):
        for change_type, raw_path in changes:
            if change_type not in (Change.added, Change.modified):
                continue
            fp = Path(raw_path)
            if fp.suffix.lower() in _TEMP_SUFFIXES:
                continue
            if allowed_suffixes and fp.suffix.lower() not in allowed_suffixes:
                continue
            if not await wait_file_stable(fp):
                continue
            event_id = deterministic_event_id(fp)
            if event_id in seen_event_ids:
                continue
            seen_event_ids.add(event_id)
            rec = {"event_id": event_id, "path": str(fp), "size": fp.stat().st_size}
            if on_event is not None:
                rec["result"] = await on_event(event_id, fp)
            emitted.append(rec)
    return emitted
