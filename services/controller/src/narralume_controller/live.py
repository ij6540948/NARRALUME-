"""AI 正在写的内容：写到哪就给界面看到哪。"""
from __future__ import annotations

import threading
from contextlib import contextmanager
from datetime import datetime, timezone
from functools import partial
from typing import Any, Callable, Iterator

import json_repair

_WRITING: dict[str, dict[str, Any]] = {}
_STOPS: dict[str, threading.Event] = {}


def _write(key: str, title: str, text: str | None) -> None:
    if text is None:
        _WRITING.pop(key, None)
        return
    now = _WRITING.get(key)
    since = now["since"] if now and now["title"] == title else datetime.now(timezone.utc).isoformat()
    _WRITING[key] = {"title": title, "text": text, "since": since}


def watcher(key: str) -> Callable[[str, str | None], None]:
    return partial(_write, key)


@contextmanager
def stoppable(key: str) -> Iterator[threading.Event]:
    """这段时间里用户能叫停 key 这一处正在写的内容。"""
    _STOPS[key] = stop = threading.Event()
    try:
        yield stop
    finally:
        if _STOPS.get(key) is stop:
            del _STOPS[key]


def stop(key: str) -> bool:
    if key in _STOPS:
        _STOPS[key].set()
    return key in _STOPS


def _sentences(node: Any) -> Iterator[str]:
    if isinstance(node, dict):
        node = node.values()
    if isinstance(node, str):
        if " " in node or not node.isascii():  # 编号、类型这类代号不给用户看
            yield node
    elif not isinstance(node, (int, float, type(None))):
        for child in node:
            yield from _sentences(child)


def writing(key: str) -> dict[str, Any] | None:
    """AI 交的是结构化文稿，没写完也能读成一句一句的话。"""
    now = _WRITING.get(key)
    if now is None:
        return None
    text = now["text"]
    lines = list(_sentences(json_repair.loads(text[text.index("{") :], stream_stable=True))) if "{" in text else [ln for ln in text.splitlines() if ln.strip()]
    return {"title": now["title"], "since": now["since"], "count": sum(map(len, lines)), "lines": lines[-60:]}
