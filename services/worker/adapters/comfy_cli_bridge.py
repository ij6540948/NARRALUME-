"""调用 ComfyUI 官方命令行 comfy-cli：取官方模板、填参数、运行、取消。流程全部来自 ComfyUI 自带的官方模板包。"""
from __future__ import annotations

import json
import mimetypes
import os
import shutil
import subprocess
import threading
from pathlib import Path
from typing import Any, Callable
from urllib.parse import parse_qs, urlparse

import httpx
from uv import find_uv_bin


class ComfyCliError(RuntimeError):
    pass


_cli: dict[str, str] = {}


def load_catalog(path: Path) -> dict[str, Any]:
    catalog = json.loads(path.read_text(encoding="utf-8"))
    _cli.update(catalog["cli"])
    return catalog


def comfy_url() -> str:
    return os.getenv("NARRALUME_COMFYUI_URL", "http://127.0.0.1:8188").rstrip("/")


def _command(*args: str) -> list[str]:
    """官方命令行由 uv 按锁定版本取用，第一次用时自动装好；NARRALUME_COMFY_CLI 可以指定现成的。"""
    own = os.getenv("NARRALUME_COMFY_CLI")
    start = [own] if own else [shutil.which("uv") or find_uv_bin(), "tool", "run", "--python", _cli["python"], "--from", _cli["uv"], "comfy"]
    return [*start, "--skip-prompt", "--no-enable-telemetry", *args]


def _server_args(url: str) -> list[str]:
    u = urlparse(url)
    return ["--host", str(u.hostname), "--port", str(u.port or 80)]


def _env() -> dict[str, str]:
    return {**os.environ, "PYTHONUTF8": "1", "NO_COLOR": "1", "DO_NOT_TRACK": "1"}


def call(*args: str) -> dict[str, Any]:
    res = subprocess.run(_command("--json", *args), capture_output=True, text=True, encoding="utf-8", env=_env(), timeout=300)
    lines = [ln for ln in res.stdout.splitlines() if ln.startswith("{")]
    if not lines:
        raise ComfyCliError(res.stderr[-800:] or f"comfy-cli 无输出（{res.returncode}）")
    envelope = json.loads(lines[-1])
    if not envelope.get("ok"):
        raise ComfyCliError(json.dumps(envelope.get("error"), ensure_ascii=False))
    return envelope["data"]


def fetch_template(url: str, name: str, dest: Path) -> Path:
    r = httpx.get(f"{url}/templates/{name}.json", timeout=30)
    r.raise_for_status()
    dest.write_bytes(r.content)
    return dest


def _catalog_args(url: str, work_dir: Path) -> list[str]:
    """改流程要用的节点目录。comfy-cli 不直接读非本机地址，按它的提示先存成文件再传入。"""
    dest = work_dir / "object_info.json"
    r = httpx.get(f"{url}/object_info", timeout=120)
    r.raise_for_status()
    dest.write_bytes(r.content)
    return ["--input", str(dest)]


def missing_models(url: str, template: Path) -> list[dict[str, Any]]:
    data = call("workflow", "models", str(template), *_server_args(url))
    return [m for m in data["models"] if m["status"] != "present"]


def recognize(url: str, workflow: Path, work_dir: Path) -> dict[str, Any]:
    """用官方命令行认一份工作流：哪些位置能填内容、这台电脑还缺哪些模型。"""
    slots = call("workflow", "slots", str(workflow), *_catalog_args(url, work_dir))["slots"]
    missing = [{k: m.get(k) for k in ("filename", "folder", "url")} for m in missing_models(url, workflow)]
    return {"graph": json.loads(workflow.read_text(encoding="utf-8")), "slots": slots, "missing": missing}


def download_models(url: str, files: list[dict[str, str]], on_event: Callable[[float | None, str], None], stop: threading.Event) -> None:
    """用官方命令行把缺的模型下到这台 ComfyUI 会扫描的文件夹；断线重试、去重、清理半截文件都由它负责。"""
    for i, f in enumerate(files):
        number = call("model", "download", "--url", f["url"], "--type", f["folder"], "--filename", f["filename"], "--background", *_server_args(url))["download_id"]
        while True:
            row = call("model", "download-status", number)
            on_event((i + (row["percent"] or 0) / 100) / len(files), f"{f['filename']}（{i + 1}/{len(files)}）")
            if row["status"] == "completed":
                break
            if row["status"] in {"failed", "cancelled"}:
                raise ComfyCliError(f"{f['filename']} 没有下完：{row['error']}")
            if stop.wait(3):
                call("model", "download-cancel", number)
                return


def choose(catalog: dict[str, Any], capability: str, model: str, media: dict[str, list[Path]], ready: set[str] | None = None) -> dict[str, Any]:
    """按要的模型、给的素材和这台电脑装了什么，挑一份官方配方。model 可以带 @引擎，指明用哪个本地引擎。"""
    name, _, engine = model.partition("@")
    for entry in catalog["capabilities"].get(capability, []):
        fits = all(media.get(kind) for kind in entry["inputs"]) and engine in {"", entry.get("engine", "comfyui")}
        if fits and (ready is None or entry["template"] in ready) and name in {"default", entry["model"]}:
            return entry
    raise ComfyCliError(f"没有适用于 {capability}（模型 {model}）的官方模板，或缺少所需素材")


def alive(url: str) -> bool:
    try:
        return httpx.get(f"{url}/system_stats", timeout=10).is_success
    except httpx.TransportError:
        return False


def run_template(
    url: str,
    catalog: dict[str, Any],
    entry: dict[str, Any],
    params: dict[str, Any],
    media: dict[str, list[Path]],
    work_dir: Path,
    on_event: Callable[[dict[str, Any]], None],
    stop: threading.Event,
) -> list[Path]:
    workflow = work_dir / "workflow.json"
    if "graph" in entry:  # 用户自己的工作流随任务一起发来
        workflow.write_text(json.dumps(entry["graph"], ensure_ascii=False), encoding="utf-8")
    else:
        fetch_template(url, entry["template"], workflow)
    nodes = _catalog_args(url, work_dir)
    values = [f"{address}={json.dumps(value)}" for address, value in entry.get("set", {}).items()]
    for name, address in entry["slots"].items():
        if params.get(name) not in (None, ""):
            value = catalog["value_maps"].get(name, {}).get(params[name], params[name])
            values.append(f"{address}={value}")
    for kind, addresses in entry["inputs"].items():
        files, more = media[kind], entry.get("more_inputs", {}).get(kind)
        for src in files:
            call("upload", str(src), *_server_args(url))
        for address, src in zip(addresses, files):
            values.append(f"{address}={src.name}")
        for address in addresses[len(files) :]:  # 模板预留的图比实际多，把空位节点删掉，免得混进示例图
            call("workflow", "delete-node", str(workflow), address.split(".")[0], *nodes)
        if len(files) > len(addresses) and not more or more and len(files) > more["max"]:
            raise ComfyCliError(f"这个模板最多接受 {more['max'] if more else len(addresses)} 个{kind}素材，现在有 {len(files)} 个")
        for i, src in enumerate(files[len(addresses) :], len(addresses)):
            node = call("workflow", "add-node", str(workflow), more["class_type"], *nodes)["op"]["node_id"]
            call("workflow", "connect", str(workflow), f"{node}.{more['output']}", more["target"].replace("{i}", str(i)).replace("{n}", str(i + 1)), *nodes)
            values.append(f"{node}.{more['widget']}={src.name}")
    if values:
        call("workflow", "set-slot", str(workflow), *values, *nodes)

    cmd = _command("run", "--workflow", str(workflow), "--wait", "--json", "--timeout", "900", *_server_args(url))
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding="utf-8", env=_env())
    prompt: dict[str, str] = {}
    finished = threading.Event()

    def _cancel_on_stop() -> None:
        while not finished.is_set():
            if stop.wait(0.5) and prompt:
                call("jobs", "cancel", prompt["id"], *_server_args(url))
                return

    watcher = threading.Thread(target=_cancel_on_stop, daemon=True)
    watcher.start()
    envelope: dict[str, Any] = {}
    urls: list[str] = []
    try:
        for line in proc.stdout or []:
            event = json.loads(line)
            if event["type"] == "envelope":
                envelope = event
            elif event["type"] == "queued":
                prompt["id"] = event["prompt_id"]
            elif event["type"] == "output":
                urls.append(event["url"])
            if event["type"] != "prompt_preview":
                on_event(event)
    finally:
        proc.wait()
        finished.set()
        watcher.join()
    if not envelope.get("ok"):
        raise ComfyCliError(json.dumps(envelope.get("error"), ensure_ascii=False))

    outputs: list[Path] = []
    for i, link in enumerate(urls):
        query = parse_qs(urlparse(link).query)
        if query.get("type", ["output"])[0] != "output":
            continue
        dest = work_dir / f"out_{i}_{Path(query['filename'][0]).name}"
        with httpx.stream("GET", link, timeout=120) as r:
            r.raise_for_status()
            with dest.open("wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
        outputs.append(dest)
    if not outputs:
        raise ComfyCliError("ComfyUI 运行完成但没有输出文件")
    return outputs


def release_memory(url: str) -> None:
    httpx.post(f"{url}/free", json={"unload_models": True, "free_memory": True}, timeout=30).raise_for_status()


def media_kind(path: Path) -> str:
    return (mimetypes.guess_type(path.name)[0] or "application/octet-stream").split("/")[0]
