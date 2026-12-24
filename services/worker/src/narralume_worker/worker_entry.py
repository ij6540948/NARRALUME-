"""显卡机/杂活机程序：识别硬件、登记能力、从 Temporal 领任务、交给本机引擎、回传产物。"""
from __future__ import annotations

import argparse
import asyncio
import base64
import fnmatch
import hashlib
import json
import logging
import mimetypes
import os
import sys
import tempfile
import threading
import time
from pathlib import Path
from typing import Any

import httpx
import keyring

from adapters import comfy_cli_bridge as comfy
from adapters import mlt_render, tool_runner
from adapters.gpu_discovery import config_path, probe_local_hardware, vitals
from adapters.temporal_worker import connect, serve
from adapters.local_engine import EngineError, LocalEngine, engines_root
from adapters.wangp.bridge import WanGP

VERSION = "1.4.0"


def is_task_permitted_on_hardware(hardware: dict[str, Any], task_kind: str) -> bool:
    for pat in hardware.get("deny_tasks", []):
        if fnmatch.fnmatchcase(task_kind, pat):
            return False
    return any(fnmatch.fnmatchcase(task_kind, pat) for pat in hardware.get("allow_tasks", []))


def _pairing_code_file() -> str:
    """和主控装在同一台电脑时，直接读主控生成的配对码。"""
    file = os.getenv("NARRALUME_PAIRING_FILE")
    return Path(file).read_text(encoding="utf-8").strip() if file else ""


class NarralumeWorkerAgent:
    def __init__(self, controller_url: str, worker_id: str | None = None, pairing_code: str | None = None) -> None:
        self.controller_url = controller_url.rstrip("/")
        self.hardware = probe_local_hardware()
        self.worker_id = worker_id or f"worker-{self.hardware['pool']}-{self.hardware['hostname']}"
        self.pairing_code = pairing_code or os.getenv("NARRALUME_PAIRING_CODE") or _pairing_code_file()
        self.catalog = comfy.load_catalog(config_path("generation_workflows.json"))
        self.tools = tool_runner.load(config_path("tools.json"))
        self.templates: set[str] = set()
        self.files: dict[str, list[dict[str, str]]] = {}
        self.flows: set[tuple[str, str]] = set()  # 主引擎、第二引擎真能做的；它们做不了的才找别的工具
        kinds = {"comfyui": LocalEngine, "wangp": WanGP}
        self.engines = {k: kinds[k](k, spec) for k, spec in self.catalog["engines"].items() if k in self.hardware["engines"]}
        self.second = self.engines.get("wangp")
        self.resting: threading.Timer | None = None  # 主引擎的模型还留在显存里，到点就卸
        os.environ["UV_TORCH_BACKEND"] = self.hardware["acceleration"]["torch_backend"]  # 老显卡跑不了新版 CUDA，按配置用 CPU
        bundled = getattr(sys, "_MEIPASS", None)  # 安装包里自带 uv
        self.path = os.pathsep.join(filter(None, [bundled and str(Path(bundled) / "bin"), os.getenv("NARRALUME_SHOTCUT_DIR"), os.environ["PATH"]]))
        self.http = httpx.Client(base_url=self.controller_url, timeout=120.0)

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any] | None:
        r = self.http.post(path, json=payload)
        if r.is_error:
            raise RuntimeError(f"{path} -> {r.status_code} {r.text[:400]}")
        return r.json()

    def _unload(self) -> None:
        """主引擎把显存还回来：别的引擎或工具要用显卡，或者闲够了。"""
        if self.resting:
            self.resting.cancel()
            self.resting = None
            comfy.release_memory(comfy.comfy_url())

    def _keep(self) -> None:
        """刚用过的模型先留着，连着做同一种活不用重新装。"""
        self.resting = threading.Timer(self.catalog["engines"]["comfyui"]["keep_minutes"] * 60, self._unload)
        self.resting.daemon = True
        self.resting.start()

    def _allowed(self, task: str) -> bool:
        return is_task_permitted_on_hardware(self.hardware, task)

    def probe_live_engines(self) -> dict[str, Any]:
        """只把真能跑的能力报给主控：官方模板所需的模型齐了、程序在才算。"""
        engines: dict[str, Any] = {"tools": [t for t in tool_runner.ready(self.tools, self.path) if self._allowed(t)], "melt": mlt_render.find_melt()}
        wanted = {task: entries for task, entries in self.catalog["capabilities"].items() if self._allowed(task)}
        if not wanted:
            return engines
        url, up, ready, missing, files = comfy.comfy_url(), self._main_up(), [], {}, {}
        with tempfile.TemporaryDirectory(prefix="nrlm_probe_") as tmp:
            for task, entries in wanted.items():
                for entry in entries:
                    if "engine" in entry:
                        continue
                    name = entry["template"]
                    if name not in missing and up:
                        try:
                            tpl = comfy.fetch_template(url, name, Path(tmp) / f"{name}.json")
                            needed = comfy.model_files(url, tpl)
                            missing[name] = [{k: m.get(k) for k in ("filename", "folder", "url")} for m in needed if m["status"] != "present"]
                            files[name] = [{k: m.get(k) for k in ("filename", "folder")} for m in needed if m["status"] == "present"]
                        except (httpx.HTTPError, comfy.ComfyCliError) as exc:
                            missing[name] = [{"error": str(exc)[:300]}]
                    if up and not missing[name]:
                        ready.append([task, entry["model"]])
        self.templates, self.files = {name for name, lack in missing.items() if not lack}, files
        engines["comfyui"] = {"url": url, "installed": up, "ready": ready, "missing": {k: v for k, v in missing.items() if v}, "files": files}
        if "comfyui" in self.engines:
            engines["comfyui"]["problem"] = self.engines["comfyui"].problem
        if self.second:  # 它的模型第一次用时自己下，装好就能接活
            engines["wangp"] = {"installed": bool(self.second.python()), "problem": self.second.problem, "ready": [[task, e["model"]] for task, entries in wanted.items() for e in entries if e.get("engine") == "wangp"] if self.second.python() else []}
        return engines

    def _main_up(self) -> bool:
        """主引擎开着没有；是这里装的又没开着，就把它开起来。用户自己装好开着的直接用。"""
        if comfy.alive(comfy.comfy_url()):
            return True
        main = self.engines.get("comfyui")
        if not main or not main.python() or main.problem:
            return False
        try:
            main.start(threading.Event())
            return True
        except EngineError:
            logging.exception("主引擎没有开起来")
            return False

    def _ready_now(self) -> set[str]:
        """这会儿真能用的配方：主引擎没开着，就只算第二引擎的。"""
        second = {e["template"] for entries in self.catalog["capabilities"].values() for e in entries if e.get("engine") == "wangp"} if self.second and self.second.python() else set()
        return second | (self.templates if self._main_up() else set())

    def qualified_pairs(self, engines: dict[str, Any]) -> list[tuple[str, str]]:
        pairs = {(task, model) for task in engines["tools"] for model in tool_runner.models(self.tools, task)} | ({("render.final", "default")} if engines["melt"] else set())
        self.flows = {(task, name) for engine in ("comfyui", "wangp") for task, model in engines.get(engine, {}).get("ready", []) for name in (model, "default")}
        for engine in ("comfyui", "wangp"):
            for task, model in engines.get(engine, {}).get("ready", []):
                pairs |= {(task, m) for name in (model, "default") for m in (name, f"{name}@{engine}")}
        if self.engines:
            pairs.add(("engine.install", "default"))
        if any("url" in f for files in engines.get("comfyui", {}).get("missing", {}).values() for f in files):
            pairs.add(("model.download", "default"))
        if any(engines.get("comfyui", {}).get("files", {}).values()):
            pairs.add(("model.remove", "default"))
        if "comfyui" in engines:
            pairs.add(("workflow.check", "default"))
        return sorted(p for p in pairs if self._allowed(p[0]))

    def register(self) -> dict[str, Any]:
        keep = os.getenv("NARRALUME_KEEP_PAIRING") == "1"  # 装成服务时，令牌存进 Windows 凭据库，配对码换了也不用重配
        place = (f"narralume {self.controller_url}", self.worker_id)
        saved = keyring.get_password(*place) if keep else None
        if saved:
            self.http.headers["Authorization"] = f"Bearer {saved}"
            if self.http.post(f"/api/v1/workers/{self.worker_id}/heartbeat", json={}).status_code != 401:
                return self.report()
        paired = self._post("/api/v1/pairing/redeem", {"pairing_code": self.pairing_code, "worker_public_id": self.worker_id, "nonce": str(time.time())})
        if keep:
            keyring.set_password(*place, paired["worker_token"])
        self.http.headers["Authorization"] = f"Bearer {paired['worker_token']}"
        return self.report()

    def ask_for_engines(self) -> None:
        """安装时勾了“自动装引擎”：没装的交给主控排队，进度在主控的设置页看。"""
        for name, engine in self.engines.items():
            if not engine.python() and not (name == "comfyui" and comfy.alive(comfy.comfy_url())):
                self._post(f"/api/v1/workers/{self.worker_id}/engines/{name}/install", {})

    def report(self) -> dict[str, Any]:
        """把这台电脑现在真能做的事报给主控；模型下完后会再报一次。"""
        engines = self.probe_live_engines()
        reg = self._post(
            "/api/v1/workers/register",
            {
                "worker_id": self.worker_id,
                "version": VERSION,
                "capability_manifest": {"pool": self.hardware["pool"], "role": self.hardware["role"], "live_engines": engines},
                "hardware": self.hardware,
            },
        )
        evidence = hashlib.sha256(json.dumps(engines, sort_keys=True, default=str).encode()).hexdigest()
        for task, model in self.qualified_pairs(engines):
            self._post(
                "/api/v3/cluster/qualifications",
                {
                    "device_uuid": self.hardware["gpu_uuid"],
                    "pool": self.hardware["pool"],
                    "task_type": task,
                    "model_lock": model,
                    "workflow_sha": "default",
                    "evidence_hash": evidence,
                    "metrics": {"hostname": self.hardware["hostname"]},
                },
            )
        return reg

    def heartbeat(self) -> dict[str, Any]:
        return self._post(f"/api/v1/workers/{self.worker_id}/heartbeat", {"version": VERSION, "metrics": vitals(), "available_models": []})

    def ask_queue(self, slot: int, now: str | None) -> str | None:
        return self._post(f"/api/v1/workers/{self.worker_id}/watch", {"slot": slot, "now": now})["queue"]

    def _download_inputs(self, refs: list[str], work_dir: Path) -> list[Path]:
        files = []
        for ref in refs:
            r = self.http.get(ref)
            r.raise_for_status()
            ext = mimetypes.guess_extension(r.headers.get("content-type", "").split(";")[0]) or ".bin"
            path = work_dir / f"{ref.split('/')[-2]}{ext}"
            path.write_bytes(r.content)
            files.append(path)
        return files

    def _bring(self, asset_id: str, dest: Path) -> None:
        """用户从自己电脑传上来的模型，边收边写，不占内存。"""
        half = dest.with_suffix(".part")
        with self.http.stream("GET", f"/api/v1/assets/{asset_id}/content") as r:
            r.raise_for_status()
            with half.open("wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
        half.replace(dest)

    def _upload(self, project_id: str, path: Path) -> dict[str, Any]:
        raw = path.read_bytes()
        sha = hashlib.sha256(raw).hexdigest()
        mime = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        up = self._post("/api/v1/assets/uploads", {"sha256": sha, "size": len(raw), "media_type": mime, "filename": path.name})
        base = f"/api/v1/assets/uploads/{up['upload_id']}"
        size = int(up.get("chunk_size") or 4_194_304)
        for i in range(0, len(raw), size):
            chunk = raw[i : i + size]
            self.http.put(f"{base}/chunks/{i // size}", content=chunk, headers={"x-chunk-sha256": hashlib.sha256(chunk).hexdigest()}).raise_for_status()
        return self._post(f"{base}/commit", {"sha256": sha, "project_id": project_id})

    def run_job(self, job_id: str, stop: threading.Event) -> dict[str, Any]:
        lease = self._post(f"/api/v1/workers/{self.worker_id}/lease", {"job_id": job_id})
        if lease is None:
            raise RuntimeError(f"主控未放行任务 {job_id}")
        job = lease["job_snapshot"]
        kind, params, model = job["kind"], job.get("params") or {}, (job.get("model_ids") or ["default"])[0]
        seq = 0

        def emit(state: str, progress: float | None, detail: str, picture: Path | None = None) -> None:
            nonlocal seq
            seq += 1
            self._post(
                f"/api/v1/workers/{self.worker_id}/jobs/{job_id}/events",
                {"attempt_id": lease["attempt_id"], "fence": lease["fence"], "seq": seq, "state": state, "progress": progress, "log_delta": detail, "picture": f"data:image/png;base64,{base64.b64encode(picture.read_bytes()).decode()}" if picture else None},
            )

        doing, shown = "", -1

        def on_comfy(event: dict[str, Any]) -> None:
            nonlocal doing, shown
            if event["type"] == "progress" and event.get("total"):
                percent = 100 * event["completed"] // event["total"]
                if percent != shown:
                    shown = percent
                    emit("running", percent / 100, doing)
            elif event["type"] == "executing":
                doing, shown = str(event.get("title") or event.get("class_type") or event.get("node")), -1
                emit("running", None, doing)

        if not is_task_permitted_on_hardware(self.hardware, kind):
            raise PermissionError(f"本机不承担 {kind}")
        emit("running", None, f"{self.worker_id} 开始执行 {kind}")
        try:
            with tempfile.TemporaryDirectory(prefix="nrlm_job_", ignore_cleanup_errors=True) as tmp:
                work_dir, extra = Path(tmp), {"model_used": model}
                inputs = self._download_inputs(lease.get("download_refs") or [], work_dir)
                if kind == "render.final":
                    engine = "mlt"
                    outputs = mlt_render.render(params["plan"], inputs, work_dir, lambda p: emit("running", p, "合成中"), stop)
                elif kind == "workflow.check":
                    engine, outputs, url = "comfy-cli", [], comfy.comfy_url()
                    flow = work_dir / "mine.json"
                    if params["template"]:
                        comfy.fetch_template(url, params["template"], flow)
                    else:
                        flow.write_text(json.dumps(lease["workflow"]["graph"], ensure_ascii=False), encoding="utf-8")
                    extra = {"found": comfy.recognize(url, flow, work_dir)}
                elif kind == "model.download":
                    engine, outputs = "comfy-cli", []
                    comfy.download_models(comfy.comfy_url(), params["files"], lambda p, name: emit("running", p, name), stop)
                elif kind == "model.remove":
                    engine, outputs = "comfy-cli", []
                    comfy.release_memory(comfy.comfy_url())
                    comfy.remove_models(comfy.comfy_url(), params["files"], lambda p, name: emit("running", p, name))
                elif kind == "engine.install":
                    engine, outputs = params["engine"], []
                    self.engines[engine].install(self.path, lambda p, line: emit("running", p, line), stop)
                elif kind in self.catalog["capabilities"] and (lease.get("workflow") or (kind, model) in self.flows or model not in tool_runner.models(self.tools, kind)):
                    url = comfy.comfy_url()
                    media: dict[str, list[Path]] = {}
                    for f in inputs:
                        media.setdefault(comfy.media_kind(f), []).append(f)
                    entry = lease.get("workflow") or comfy.choose(self.catalog, kind, model, media, self._ready_now(), params.get("not_models"))
                    engine = f"{entry.get('engine', 'comfyui')}:{entry['template']}"
                    if "graph" not in entry:  # 自己的工作流里有什么模型看不出来，只报任务要的那个
                        extra["model_used"] = f"{entry['model']}@{engine.partition(':')[0]}"
                    if "engine" in entry:
                        self._unload()
                        outputs = self.second.run(entry, params, media, work_dir, lease["attempt_id"], lambda p, line: emit("running", p, line), stop)
                    else:
                        if self.second:  # 两个引擎轮流用一块显卡，先让第二引擎把显存还回来
                            self.second.close()
                        if self.resting:
                            self.resting.cancel()
                        try:
                            if params.get("loras") and "graph" not in entry:
                                comfy.fetch_loras(url, params["loras"], self._bring, lambda p, name: emit("running", p, name), stop)
                            outputs = comfy.run_template(url, self.catalog, entry, params, media, work_dir, on_comfy, stop)
                            extra |= {"workflow_sha": hashlib.sha256((work_dir / "workflow.json").read_bytes()).hexdigest(), "models": comfy.digests(url, self.files.get(entry["template"], []), engines_root() / "model-digests.json")}
                            self._keep()
                        except Exception:  # 没做成多半是显存不够，全部还回去再来
                            comfy.release_memory(url)
                            raise
                else:
                    if tool_runner.uses_gpu(self.tools, kind):
                        self._unload()
                    engine, outputs = tool_runner.run(self.tools, config_path("tools.json").parent, kind, {**params, "model": model, "gpu": self.hardware.get("vulkan_index", 0), "job_id": job_id, "controller": self.controller_url, "token": self.http.headers["Authorization"].removeprefix("Bearer ")}, inputs, work_dir, self.path, lambda p, line, picture=None: emit("running", p, line, picture), stop)
                saved = [self._upload(job["project_id"], p) for p in outputs]
                done = self._post(
                    f"/api/v1/workers/{self.worker_id}/jobs/{job_id}/commit",
                    {
                        "attempt_id": lease["attempt_id"],
                        "fence": lease["fence"],
                        "output_asset_ids": [a["id"] for a in saved],
                        "output_hashes": [a["sha256"] for a in saved],
                        "metrics": {"engine": engine, "worker_id": self.worker_id, **extra},
                    },
                )
            if kind in {"model.download", "model.remove", "engine.install"}:
                self.report()
            return done
        except Exception as exc:
            if not stop.is_set():
                emit("retry_wait", None, f"{type(exc).__name__}: {exc}"[:1500])
            raise

    async def serve(self, reg: dict[str, Any]) -> None:
        host = httpx.URL(self.controller_url).host
        t = reg["temporal"]
        clients = [await connect(f"{host}:{t['port']}", t["namespace"], t["token"]) for _ in range(self.hardware.get("together", 1))]

        async def beat() -> None:
            while True:
                try:
                    token = (await asyncio.to_thread(self.heartbeat))["temporal_token"]
                    for client in clients:
                        client.api_key = token
                except Exception:
                    logging.exception("心跳没送到主控，稍后再试")
                await asyncio.sleep(10)

        beating = asyncio.create_task(beat())
        try:
            await serve(clients, t["own_queue"], self.ask_queue, self.run_job)
        finally:
            beating.cancel()
            for engine in self.engines.values():
                engine.close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    ap = argparse.ArgumentParser(description="叙光 显卡机/杂活机")
    ap.add_argument("--controller-url", default=os.getenv("NARRALUME_CONTROLLER_URL", "http://127.0.0.1:8000"))
    ap.add_argument("--worker-id", default=None)
    ap.add_argument("--pairing-code", default=None)
    ap.add_argument("--probe-only", action="store_true", help="只检测硬件和引擎")
    ap.add_argument("--register-only", action="store_true", help="登记后退出")
    args = ap.parse_args()

    agent = NarralumeWorkerAgent(args.controller_url, worker_id=args.worker_id, pairing_code=args.pairing_code)
    if args.probe_only:
        print(json.dumps({"hardware": agent.hardware, "live_engines": agent.probe_live_engines()}, ensure_ascii=False, indent=2))
        return
    reg = agent.register()
    logging.info("已登记 %s", reg)
    if not args.register_only:
        if os.getenv("NARRALUME_AUTO_ENGINES") == "1":
            agent.ask_for_engines()
        asyncio.run(agent.serve(reg))


if __name__ == "__main__":
    main()
