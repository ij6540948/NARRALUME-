"""按 config/tools.json 直接运行上游自己的命令；安装和版本隔离交给 uv。这里只传参数、报进度、收文件。"""
from __future__ import annotations

import json
import mimetypes
import os
import re
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any, Callable

import httpx
import psutil
from uv import find_uv_bin

from .local_engine import LocalEngine


class ToolError(RuntimeError):
    pass


def load(path: Path) -> dict[str, Any]:
    engines = json.loads((path.parent / "generation_workflows.json").read_text(encoding="utf-8"))["engines"]
    tools = json.loads(path.read_text(encoding="utf-8"))["capabilities"]
    return {task: [{**engines[t["engine"]], "dir": t["engine"], **t} if "engine" in t else t for t in entries] for task, entries in tools.items()}


def ready(catalog: dict[str, Any], path: str) -> list[str]:
    """能跑的任务：uv 管理的随用随装，其余要求程序就在这台电脑上。"""
    return [task for task, tools in catalog.items() if all(bool(LocalEngine(t["dir"], t).python()) if "engine" in t else "uv" in t or "source" in t or shutil.which(t["command"][0], path=path) for t in tools) and all(shutil.which(program, path=path) for t in tools for program in t.get("own", []))]


def models(catalog: dict[str, Any], task: str) -> list[str]:
    """同一件事有几种工具、要用户点名的，按名字登记；不分的就是 default。"""
    return list(dict.fromkeys(t.get("when", {}).get("model", "default") for t in catalog.get(task, [])))


def uses_gpu(catalog: dict[str, Any], task: str) -> bool:
    """带自己模型的工具会占显存；FFmpeg 这类现成程序不会。"""
    return any("uv" in t or "source" in t or "own" in t for t in catalog.get(task, []))


def _choose(catalog: dict[str, Any], task: str, facts: dict[str, Any]) -> dict[str, Any]:
    for tool in sorted(catalog.get(task, []), key=lambda t: len(t.get("when", {})), reverse=True):
        if all(facts.get(k) == v for k, v in tool.get("when", {}).items()):
            return tool
    raise ToolError(f"没有登记做这件事的工具：{task}")


_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}
_EXPAND_WRITE_KEYS = {"out", "home", "vendor", "models_path", "input"}


def _uv_from(spec: str, values: dict[str, Any]) -> str:
    """Expand {vendor} placeholders and resolve local git+file:/// locks directly to offline directories."""
    filled = re.sub(r"\{(\w+)\}", lambda m: str(values.get(m[1], m[0])), spec)
    hit = re.fullmatch(r"[\w.-]+(\[[^\]]+\])?\s*@\s*git\+file:///(.+?)@[0-9a-f]{7,40}", filled)
    if hit and Path(hit[2]).is_dir():
        return f"{hit[2]}{hit[1] or ''}"
    return filled


def _stage_inputs(tool: dict[str, Any], values: dict[str, Any], params: dict[str, Any], inputs: list[Path]) -> None:
    """Copy image inputs into declared stage_inputs_dir and emit matching .txt captions (e.g. ai-toolkit dataset)."""
    target_tpl = tool.get("stage_inputs_dir")
    if not target_tpl:
        return
    stage_dir = Path(re.sub(r"\{(\w+)\}", lambda m: str(values[m[1]]), str(target_tpl)))
    stage_dir.mkdir(parents=True, exist_ok=True)
    manifest = params.get("manifest") if isinstance(params.get("manifest"), dict) else {}
    trig = str(params.get("trigger_word") or manifest.get("trigger_word") or "").strip()
    cap_map = {
        **(manifest.get("sample_captions") or {}),
        **(manifest.get("sample_asset_captions") or {}),
        **(params.get("sample_captions") if isinstance(params.get("sample_captions"), dict) else {}),
    }
    for src in inputs:
        mime = mimetypes.guess_type(src.name)[0] or ""
        if not mime.startswith("image/") and src.suffix.lower() not in _IMAGE_EXTS:
            continue
        dst = stage_dir / src.name
        shutil.copy2(src, dst)
        caption = str(cap_map.get(src.name) or cap_map.get(src.stem) or trig).strip()
        if caption:
            dst.with_suffix(".txt").write_text(caption, encoding="utf-8")


def _command(tool: dict[str, Any], values: dict[str, Any], path: str = "", parts: list[Any] | None = None) -> list[str]:
    def fill(text: str) -> str:
        return re.sub(r"\{(\w+)\}", lambda m: str(values[m[1]]), text)

    def spread(text: str) -> list[str]:
        """整段就是一个参数、给的又是一串的，逐个摊开。"""
        whole = re.fullmatch(r"\{(\w+)\}", text)
        return [str(v) for v in values[whole[1]]] if whole and isinstance(values[whole[1]], list) else [fill(text)]

    args: list[str] = []
    for part in parts or tool["command"]:
        try:
            args += [x for p in part for x in spread(p)] if isinstance(part, list) else spread(part)
        except KeyError as exc:
            if not isinstance(part, list):
                raise ToolError(f"缺少参数 {exc.args[0]}") from exc
    if "uv" not in tool or args[0] in tool.get("own", []):  # own：uv 那套之外、电脑上已经装好的程序。 整套装在自己文件夹里的，用它自带的 Python 跑
        return [str(values["home"] / tool["python"]), *args] if "source" in tool else [shutil.which(args[0], path=path) or args[0], *args[1:]]
    extra = [x for pkg in tool.get("with", []) for x in ("--with", _uv_from(pkg, values))]
    uv_pkg = _uv_from(tool["uv"], values)
    uv_bin = shutil.which("uv", path=path) or find_uv_bin()
    if args[0] == "python":
        return [uv_bin, "run", "--no-project", "--python", tool["python"], "--with", uv_pkg, *extra, *args]
    return [uv_bin, "tool", "run", "--python", tool["python"], "--from", uv_pkg, *extra, *args]


def run(
    catalog: dict[str, Any],
    config_dir: Path,
    task: str,
    params: dict[str, Any],
    inputs: list[Path],
    work_dir: Path,
    path: str,
    on_event: Callable[..., None],
    stop: threading.Event,
) -> tuple[str, list[Path]]:
    tool = _choose(catalog, task, {**params, "input": bool(inputs)})
    out = work_dir / "out"
    for target, source in {".": None, **tool.get("files", {})}.items():
        (out / target).parent.mkdir(parents=True, exist_ok=True)
        if source:
            shutil.copy(config_dir / source, out / target)
    out.mkdir(exist_ok=True)
    values = {k: v for k, v in params.items() if v not in (None, "")} | {"out": out.as_posix(), "vendor": (config_dir.parent / "vendor").as_posix()} | {"input" if i == 0 else f"input{i + 1}": p.as_posix() for i, p in enumerate(inputs)}
    if "hf_token" not in values and (hf_tok := os.environ.get("HF_TOKEN") or os.environ.get("HUGGING_FACE_HUB_TOKEN")):
        values["hf_token"] = hf_tok
    values["pictures"] = "".join(f"{p.as_posix()}," for p in inputs if (mimetypes.guess_type(p.name)[0] or "").startswith("image/"))  # 有的工具一次看好几张，用逗号接着写
    audios = [p for p in inputs if (mimetypes.guess_type(p.name)[0] or "").startswith("audio/")]
    if audios and "{audio_input}" in json.dumps(tool.get("command", [])):
        values.setdefault("audio_input", audios[0].as_posix())
        visuals = [p for p in inputs if p not in audios]
        values["inputs"] = ",".join(p.as_posix() for p in (visuals or inputs))
    else:
        values["inputs"] = ",".join(p.as_posix() for p in inputs)  # 有的工具一次收下全部素材
    if "source" in tool:
        home = LocalEngine(tool["dir"], tool)
        if not home.python():
            home.install(path, on_event, stop)
        values["home"] = home.dir
    _stage_inputs(tool, values, params, inputs)
    for name, key in tool.get("writes", {}).items():  # 有的工具认现成文件，内容从任务参数来
        content = str(values[key]) if key in values else key.format_map(values)
        if tool.get("expand_writes"):
            content = re.sub(r"\{(\w+)\}", lambda m: str(values[m[1]]) if m[1] in _EXPAND_WRITE_KEYS and m[1] in values else m[0], content)
        (out / name.format_map(values)).write_text(content, encoding="utf-8")
    for name, key in tool.get("optional_writes", {}).items():  # 可选侧挂文件（如预写字幕或术语表 glossary.json），缺参时静默跳过绝不落字面量
        if values.get(key) not in (None, ""):
            content = str(values[key])
            if tool.get("expand_writes"):
                content = re.sub(r"\{(\w+)\}", lambda m: str(values[m[1]]) if m[1] in _EXPAND_WRITE_KEYS and m[1] in values else m[0], content)
            (out / name.format_map(values)).write_text(content, encoding="utf-8")
    env = {**os.environ, "PYTHONUTF8": "1", "HF_HUB_DISABLE_SYMLINKS": "1", "PATH": path, **{k: re.sub(r"\{(\w+)\}", lambda m: str(values.get(m[1], "")), v) for k, v in tool.get("env", {}).items()}}
    shown = {p.name for p in home.dir.glob(tool["picture"].format_map(values))} if "picture" in tool else set()
    tail: list[str] = []

    def step(parts: list[Any], halt: threading.Event) -> int:
        """跑上游的一条命令，边跑边把它说的话送出去。"""
        nonlocal tail
        kept = "stdout" in tool and parts is tool["command"]
        stdout = (out / tool["stdout"]).open("wb") if kept else subprocess.PIPE
        proc = subprocess.Popen(
            _command(tool, values, path, parts), cwd=values["home"] if tool.get("at_home") else out, env=env, stdin=subprocess.DEVNULL,
            stdout=stdout, stderr=subprocess.PIPE if kept else subprocess.STDOUT,
            text=True, encoding="utf-8", errors="replace",
        )

        def watch() -> None:
            while proc.poll() is None:
                for p in home.dir.glob(tool["picture"].format_map(values)) if "picture" in tool else []:
                    if p.name not in shown:  # 登录二维码：工具画出来一张，就送到用户眼前一张
                        shown.add(p.name)
                        on_event(None, "用手机扫一扫", p)
                if halt.wait(0.5):
                    root = psutil.Process(proc.pid)
                    for child in [*root.children(recursive=True), root]:
                        child.kill()
                    return

        threading.Thread(target=watch, daemon=True).start()
        last = ""
        for line in (proc.stderr if kept else proc.stdout) or []:
            if not (line := line.strip()):
                continue
            tail = [*tail[-30:], line]
            for name, pattern in tool.get("remember", {}).items():  # 后面的命令要用到的编号
                if hit := re.search(pattern, line):
                    values[name] = hit[1]
            # 分好几步的工具，每一步都从 0 走到 100，当整体进度显示会骗人；只有登记为整体进度的才取
            percent = re.search(r"(\d{1,3})(?:\.\d+)?%", line) if tool.get("progress") == "whole" else None
            mark = percent[1] if percent else line
            if mark != last and not tool.get("quiet"):  # 有的工具往外打的是字符画，不往界面送
                last = mark
                on_event(min(100, int(percent[1])) / 100 if percent else None, line[:300])
        code = proc.wait()
        if kept:
            stdout.close()
        return code

    def beside(spec: dict[str, Any]) -> psutil.Popen:
        """有的工具要靠旁边开着的上游服务：开好了再往下走，做完就关，显存跟着放掉。"""
        said = work_dir / "serve.log"
        with said.open("wb") as log:
            proc = psutil.Popen(_command(tool, values, path, spec["command"]), env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        while proc.poll() is None and not stop.wait(1):
            try:
                if httpx.get(spec["ready"], timeout=5).is_success:
                    return proc
            except httpx.HTTPError:
                continue
        if proc.poll() is None:
            proc.kill()
        raise ToolError("已停止" if stop.is_set() else f"{spec['command'][0]} 没有开起来：{said.read_text(encoding='utf-8', errors='replace')[-800:]}")

    server = None
    try:
        for parts in tool.get("first", []):
            if code := step(parts, stop):
                break
        else:
            server = beside(tool["beside"]) if "beside" in tool else None
            for parts in [tool["command"], *tool.get("then", [])]:
                if code := step(parts, stop):
                    break
    finally:
        if server and server.poll() is None:
            server.kill()
            server.wait()
        for parts in tool.get("finally", []):  # 停下来也要做：把工具自己留在后台的程序关掉
            step(parts, threading.Event())
    if "done" in tool and any(re.search(tool["done"], line) for line in tail):  # 有的工具做完了、退出时才崩，以它自己说的为准
        code = 0
    found = [p for pattern in tool["outputs"] for p in sorted(out.glob(pattern)) if p.stat().st_size]
    if code != 0 or (tool["outputs"] and not found):
        raise ToolError(f"{tool['name']} 没有完成（{code}）：" + "\n".join(tail)[-1200:])
    return tool["name"], found
