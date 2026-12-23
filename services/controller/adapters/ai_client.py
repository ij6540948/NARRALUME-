"""启动用户自己订阅的官方 AI 客户端，把它一边写一边吐出来的内容交出去。客户端不可用就如实报错。"""
from __future__ import annotations

import base64
import json
import mimetypes
import shutil
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Callable

import jmespath
import psutil


class DirectorError(RuntimeError):
    pass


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


def ask(client: dict[str, Any], timeout: float, watch: Callable[[str, str | None], None], prompt: str, cwd: Path, stop: threading.Event | None = None, title: str = "", pictures: list[Path] | None = None) -> str:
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
            return  # 客户端启动时的普通提示，出错时会随原文一起报给用户
        piece, whole = (jmespath.search(client[k], event) if k in client else None for k in ("delta", "final"))
        said += piece if isinstance(piece, str) else ""
        final = whole if isinstance(whole, str) else final
        watch(title, final or said)

    watch(title, "")
    try:
        code, errors = _run([exe, *args], cwd, prompt, timeout, stop, listen)
    finally:
        watch(title, None)
    if code != 0:
        raise DirectorError(f"{client['name']} 没有完成：{(errors or final or raw)[-500:]}。{client['login_help']}")
    return final or said
