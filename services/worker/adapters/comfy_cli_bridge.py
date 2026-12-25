"""调用 ComfyUI 官方命令行 comfy-cli：取官方模板、填参数、运行、取消。流程全部来自 ComfyUI 自带的官方模板包。"""
from __future__ import annotations

import json
import mimetypes
import os
import shutil
import subprocess
import threading
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
from uv import find_uv_bin

from . import model_trust

sync_extra_model_paths = model_trust.sync_extra_model_paths
system_vram = model_trust.system_vram
is_oom_error = model_trust.is_oom_error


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
    return model_trust.offline_env({**os.environ, "PYTHONUTF8": "1", "NO_COLOR": "1", "DO_NOT_TRACK": "1"})


def call(*args: str) -> dict[str, Any]:
    res = subprocess.run(_command("--json", *args), capture_output=True, text=True, encoding="utf-8", env=_env(), timeout=300, check=False)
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


def model_files(url: str, template: Path) -> list[dict[str, Any]]:
    """一份配方要用的全部模型文件，以及这台电脑有没有。"""
    return call("workflow", "models", str(template), *_server_args(url))["models"]


def _folders(url: str) -> dict[str, list[Path]]:
    r = httpx.get(f"{url}/experiment/models", timeout=30)
    r.raise_for_status()
    return {m["name"]: [Path(f) for f in m["folders"]] for m in r.json()}


def remove_models(url: str, files: list[dict[str, str]], on_event: Callable[[float | None, str], None]) -> None:
    """用官方命令行从这台电脑删掉模型文件。"""
    folders = _folders(url)
    for i, f in enumerate(files):
        on_event(i / len(files), f["filename"])
        for home in (h for h in folders.get(f["folder"], []) if (h / f["filename"]).is_file()):
            # 这条官方命令只打印一行字，不给结构化结果，所以看文件还在不在
            res = subprocess.run(_command("--workspace", str(home.parent), "model", "remove", "--relative-path", home.name, "--model-names", f["filename"], "--confirm"), capture_output=True, text=True, encoding="utf-8", env=_env(), timeout=300, check=False)
            if (home / f["filename"]).is_file():
                raise ComfyCliError(f"{f['filename']} 没有删掉，可能正在用。{(res.stderr or res.stdout)[-300:]}")


def resolved_model_hashes(url: str, final_workflow: Path) -> dict[str, str]:
    """Resolve real model hashes of final workflow via `comfy workflow models` + ComfyUI `/api/assets`."""
    return model_trust.resolve_comfy_asset_hashes(url, model_files(url, final_workflow))


def recognize(url: str, workflow: Path, work_dir: Path) -> dict[str, Any]:
    """用官方命令行认一份工作流：哪些位置能填内容、这台电脑还缺哪些模型。"""
    slots = call("workflow", "slots", str(workflow), *_catalog_args(url, work_dir))["slots"]
    files = [({k: m.get(k) for k in ("filename", "folder", "url")}, m["status"] == "present") for m in model_files(url, workflow)]
    return {"graph": json.loads(workflow.read_text(encoding="utf-8")), "slots": slots, "models": [f for f, _ in files], "missing": [f for f, here in files if not here]}


def download_models(url: str, files: list[dict[str, str]], on_event: Callable[[float | None, str], None], stop: threading.Event) -> list[dict[str, Any]]:
    """HF 链接走 huggingface_hub LFS SHA-256 校验与去重；其余走 comfy-cli 并验信任。"""
    if model_trust.is_offline_mode():
        raise ComfyCliError("offline_mode_enabled: 当前处于完全离线模式，禁止从外网下载模型")
    folders, results = _folders(url), []
    for i, f in enumerate(files):
        roots = folders.get(f["folder"], [])
        if model_trust.parse_hf_url(f["url"]) is not None and roots:
            on_event(i / len(files), f"{f['filename']}（{i + 1}/{len(files)}）")
            try:
                results.append(model_trust.download_hf_file(f["url"], roots[0] / Path(f["filename"]).name, expected_sha256=f.get("sha256", ""), allowed_roots=roots))
            except model_trust.ModelTrustError as exc:
                raise ComfyCliError(str(exc)) from exc
            continue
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
                return results
        if found := next((h / Path(f["filename"]).name for h in roots if (h / Path(f["filename"]).name).is_file()), None):
            try:
                results.append(model_trust.verify_model_trust(found, expected_sha256=f.get("sha256", ""), allowed_roots=roots))
            except model_trust.ModelTrustError as exc:
                found.unlink(missing_ok=True)
                raise ComfyCliError(str(exc)) from exc
    return results


def fetch_loras(url: str, loras: list[dict[str, Any]], bring: Callable[[str, Path], None], on_event: Callable[[float | None, str], None], stop: threading.Event) -> None:
    """用户自己的画风、人物模型：缺的先下到 ComfyUI 的文件夹里，信任与 SHA-256 校验不过立即删除拒用。"""
    folders = _folders(url)["loras"]
    for lora in loras:
        name = Path(lora["filename"]).name

        def _locate(fname: str = name) -> Path | None:
            return next((f / fname for f in folders if (f / fname).is_file()), None)

        if _locate() is None:
            if lora.get("asset_id"):
                bring(lora["asset_id"], folders[0] / name)
            else:
                download_models(url, [{"url": lora["url"], "folder": "loras", "filename": name, "sha256": lora["sha256"]}], on_event, stop)
        file = _locate()
        if file is None:
            raise ComfyCliError(f"{name} 没有下完")
        try:
            model_trust.verify_model_trust(file, expected_sha256=lora["sha256"], allowed_roots=folders)
        except model_trust.ModelTrustError as exc:
            file.unlink(missing_ok=True)
            raise ComfyCliError(f"{name} 校验未通过，已经删掉，没有使用：{exc}") from exc


def _places(doc: dict[str, Any]) -> Iterator[tuple[list[str], list[dict[str, Any]], list[tuple[Any, Any, Any]]]]:
    """工作流的每一层：怎么走到这层、有哪些节点、模型那条线从谁到谁的第几个口。"""
    inside = {s["id"]: s for s in doc.get("definitions", {}).get("subgraphs", [])}

    def walk(path: list[str], layer: dict[str, Any]) -> Iterator[Any]:
        rows = [(k["origin_id"], k["target_id"], k["target_slot"], k["type"]) if isinstance(k, dict) else (k[1], k[3], k[4], k[5]) for k in layer.get("links", [])]
        yield path, layer["nodes"], [r[:3] for r in rows if r[3] == "MODEL"]
        for node in layer["nodes"]:
            if node["type"] in inside:
                yield from walk([*path, str(node["id"])], inside[node["type"]])

    yield from walk([], doc)


def wear_loras(workflow: Path, rules: dict[str, Any], loras: list[dict[str, Any]], nodes: list[str]) -> None:
    """接在底子模型后面，原来用底子模型的地方都改用接好的。节点和连线都由官方命令行加。"""
    worn = 0
    for lora in loras:
        halves = [h for h in rules["halves"] if h in lora["filename"].lower()]
        doc = json.loads(workflow.read_text(encoding="utf-8"))
        loaders = [(path, n["id"]) for path, layer, _ in _places(doc) for n in layer if n["type"] in rules["loaders"] and (not halves or any(h in str(n.get("widgets_values")).lower() for h in halves))]
        for path, loader in loaders:
            added = call("workflow", "add-node", str(workflow), "LoraLoaderModelOnly", *nodes)["op"]["node_id"]
            doc = json.loads(workflow.read_text(encoding="utf-8"))
            layer, links = next((layer, links) for p, layer, links in _places(doc) if p == path)
            if path:  # 官方命令只能加在最外层，挪到底子模型所在的那层
                node = next(n for n in doc["nodes"] if n["id"] == added)
                doc["nodes"].remove(node)
                layer.append(node)
                workflow.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
            known = {n["id"]: n for n in layer}
            at = "/".join([*path, ""])
            for origin, target, slot in links:
                if origin == loader:
                    call("workflow", "connect", str(workflow), f"{at}{added}.MODEL", f"{at}{target}.{known[target]['inputs'][slot]['name']}", *nodes)
            call("workflow", "connect", str(workflow), f"{at}{loader}.MODEL", f"{at}{added}.model", *nodes)
            call("workflow", "set-slot", str(workflow), f"{at}{added}.lora_name={lora['filename']}", f"{at}{added}.strength_model={lora['strength']}", *nodes)
            worn += 1
    if not worn:
        raise ComfyCliError("这份工作流里没有能接画风、人物模型的地方")


def choose(catalog: dict[str, Any], capability: str, model: str, media: dict[str, list[Path]], ready: set[str] | None = None, off: list[str] | None = None) -> dict[str, Any]:
    """按要的模型、给的素材和这台电脑装了什么，挑一份官方配方。model 可以带 @引擎，指明用哪个本地引擎。"""
    name, _, engine = model.partition("@")
    for entry in catalog["capabilities"].get(capability, []):
        fits = all(media.get(kind) for kind in entry["inputs"]) and engine in {"", entry.get("engine", "comfyui")}
        if fits and (ready is None or entry["template"] in ready) and name in {"default", entry["model"]} and entry["model"] not in (off or []) and all(len(media.get(k, [])) >= n for k, n in entry.get("min_inputs", {}).items()):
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
    before_run: Callable[[Path], None] | None = None,
) -> list[Path]:
    workflow = work_dir / "workflow.json"
    if "graph" in entry:  # 用户自己的工作流随任务一起发来
        workflow.write_text(json.dumps(entry["graph"], ensure_ascii=False), encoding="utf-8")
    else:
        fetch_template(url, entry["template"], workflow)
    nodes = _catalog_args(url, work_dir)
    values, gone = [f"{address}={json.dumps(value)}" for address, value in entry.get("set", {}).items()], set()
    for name, address in entry["slots"].items():
        if params.get(name) not in (None, ""):
            value = catalog["value_maps"].get(name, {}).get(params[name], params[name])
            value = json.dumps(value, ensure_ascii=False)  # 官方命令行按 JSON 认值，文字要标明是文字，不然写个数字或坐标会认错
            values += [f"{a}={value}" for a in (address, *entry.get("also", {}).get(address, []))]  # 同一个内容要填好几处的，一起填
    for kind, addresses in entry["inputs"].items():
        files, more = media[kind], entry.get("more_inputs", {}).get(kind)
        for src in files:
            call("upload", str(src), *_server_args(url))
        for address, src in zip(addresses, files):
            values.append(f"{address}={src.name}")
        for address in addresses[len(files) :]:  # 模板预留的图比实际多，把空位节点删掉，免得混进示例图
            for node in (address.split(".")[0], *entry.get("drop_with", {}).get(address, [])):  # 只给这张图用的步骤一起拿掉
                call("workflow", "delete-node", str(workflow), node, *nodes)
                gone.add(node)
        if len(files) > len(addresses) and not more or more and len(files) > more["max"]:
            raise ComfyCliError(f"这个模板最多接受 {more['max'] if more else len(addresses)} 个{kind}素材，现在有 {len(files)} 个")
        for i, src in enumerate(files[len(addresses) :], len(addresses)):
            node = call("workflow", "add-node", str(workflow), more["class_type"], *nodes)["op"]["node_id"]
            values.append(f"{node}.{more['widget']}={src.name}")
            ready = f"{node}.{more['output']}"
            if then := more.get("then"):  # 载入以后还要过一步的，比如视频先拆成画面
                step = call("workflow", "add-node", str(workflow), then["class_type"], *nodes)["op"]["node_id"]
                call("workflow", "connect", str(workflow), ready, f"{step}.{then['input']}", *nodes)
                ready = f"{step}.{then['output']}"
            call("workflow", "connect", str(workflow), ready, more["target"].replace("{i}", str(i)).replace("{n}", str(i + 1)), *nodes)
    values = [v for v in values if v.partition(".")[0] not in gone]
    if values:
        call("workflow", "set-slot", str(workflow), *values, *nodes)
    if params.get("loras") and "graph" not in entry:
        wear_loras(workflow, catalog["loras"], params["loras"], nodes)
    if before_run is not None:
        before_run(workflow)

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
