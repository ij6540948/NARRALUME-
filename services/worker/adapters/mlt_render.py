"""用 MLT 官方 melt 渲染主控给的工程，进度取自 melt 自己的输出。"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any, Callable


def find_melt() -> str | None:
    root = os.getenv("NARRALUME_SHOTCUT_DIR")
    return shutil.which("melt", path=root) if root else shutil.which("melt")


def render(plan: dict[str, Any], inputs: list[Path], work_dir: Path, on_progress: Callable[[float], None], stop: threading.Event) -> list[Path]:
    melt = find_melt()
    if not melt:
        raise RuntimeError("这台电脑没有装 MLT（melt）")
    xml = plan["mlt"]
    for path in inputs:
        xml = xml.replace(f"{{{{asset:{path.stem}}}}}", path.as_posix())
    srt = work_dir / "subtitles.srt"
    srt.write_text(plan["srt"], encoding="utf-8")
    project, out = work_dir / "project.mlt", work_dir / "final.mp4"
    project.write_text(xml.replace("{{subtitles}}", srt.as_posix()), encoding="utf-8")
    args = [melt, "-progress2", str(project), "-consumer", f"avformat:{out.as_posix()}", *[f"{k}={v}" for k, v in plan["consumer"].items()]]
    proc = subprocess.Popen(args, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True, encoding="utf-8", errors="replace")
    tail: list[str] = []
    last = -1
    for line in proc.stderr or []:
        if stop.is_set():
            proc.kill()
        found = re.search(r"percentage:\s*(\d+)", line)
        if found and int(found[1]) != last:
            last = int(found[1])
            on_progress(last / 100)
        elif not found:
            tail = [*tail[-20:], line]
    if proc.wait() != 0 or not out.is_file():
        raise RuntimeError("melt 渲染失败：" + "".join(tail)[-1200:])
    return [out, project, *([srt] if plan["srt"] else [])]
