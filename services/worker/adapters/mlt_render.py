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


def _coding(plan: dict[str, Any]) -> dict[str, Any]:
    """要快就试这台显卡的编码器，真能编出来才用；都不行就用原来的处理器编码。"""
    ffmpeg = shutil.which("ffmpeg", path=os.getenv("NARRALUME_SHOTCUT_DIR")) or shutil.which("ffmpeg")
    for fast in plan.get("faster", []) if ffmpeg else []:
        trial = [ffmpeg, "-v", "error", "-f", "lavfi", "-i", "nullsrc=s=640x360", "-frames:v", "3", "-c:v", fast["vcodec"], "-f", "null", "-"]
        if subprocess.run(trial, capture_output=True, timeout=60).returncode == 0:
            return {**{k: v for k, v in plan["consumer"].items() if k not in {"crf", "preset"}}, **fast}
    return plan["consumer"]


def render(plan: dict[str, Any], inputs: list[Path], work_dir: Path, on_progress: Callable[[float], None], stop: threading.Event) -> list[Path]:
    melt = find_melt()
    if not melt:
        raise RuntimeError("这台电脑没有装 MLT（melt）")
    xml = plan["mlt"]
    for path in inputs:
        xml = xml.replace(f"{{{{asset:{path.stem}}}}}", path.as_posix())
    srt = work_dir / "subtitles.srt"
    srt.write_text(plan["srt"], encoding="utf-8")
    project, out = work_dir / "project.mlt", work_dir / f"final.{plan.get('ext', 'mp4')}"
    project.write_text(xml.replace("{{subtitles}}", srt.as_posix()), encoding="utf-8")
    if "frame" in plan:
        one = [f"in={plan['frame']}", f"out={plan['frame']}"]
    elif rf := plan.get("range_frames"):
        one = [f"in={rf['in']}", f"out={rf['out']}"]
    else:
        one = []
    args = [melt, "-progress2", str(project), *one, "-consumer", f"avformat:{out.as_posix()}", *[f"{k}={v}" for k, v in _coding(plan).items()]]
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
