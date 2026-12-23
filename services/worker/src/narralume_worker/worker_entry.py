"""显卡机/杂活机程序：识别硬件、登记能力、从 Temporal 领任务、交给本机引擎、回传产物。"""
from __future__ import annotations

import argparse
import asyncio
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

from adapters.aux_engines import discover_aux_engines, execute_aux_task
from adapters import comfy_cli_bridge as comfy
from adapters import mlt_render
from adapters.gpu_discovery import probe_local_hardware
from adapters.temporal_worker import serve

VERSION = "1.4.0"


def _catalog_path() -> Path:
    env = os.getenv("NARRALUME_WORKFLOW_CONFIG")
    if env:
        return Path(env)
    here = Path(getattr(sys, "_MEIPASS", "") or Path(__file__).resolve().parents[4])
    return here / "config" / "generation_workflows.json"


def is_task_permitted_on_hardware(hardware: dict[str, Any], task_kind: str) -> bool:
    for pat in hardware.get("deny_tasks", []):
        if fnmatch.fnmatchcase(task_kind, pat):
            return False
    return any(fnmatch.fnmatchcase(task_kind, pat) for pat in hardware.get("allow_tasks", []))


class NarralumeWorkerAgent:
    def __init__(self, controller_url: str, worker_id: str | None = None, pairing_code: str | None = None) -> None:
        self.controller_url = controller_url.rstrip("/")
        self.hardware = probe_local_hardware()
        self.worker_id = worker_id or f"worker-{self.hardware['pool']}-{self.hardware['hostname']}"
        self.pairing_code = pairing_code or os.getenv("NARRALUME_PAIRING_CODE", "")
        self.catalog = comfy.load_catalog(_catalog_path())
        self.http = httpx.Client(base_url=self.controller_url, timeout=120.0)

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any] | None:
        r = self.http.post(path, json=payload)
        if r.is_error:
            raise RuntimeError(f"{path} -> {r.status_code} {r.text[:400]}")
        return r.json()

    def probe_live_engines(self) -> dict[str, Any]:
        """只把真能跑的能力报给主控：官方模板所需的模型齐了才算。"""
        if self.hardware["pool"] != "video":
            return {"aux": {**discover_aux_engines(), "melt": mlt_render.find_melt()}}
        url, ready, missing = comfy.comfy_url(), [], {}
        with tempfile.TemporaryDirectory(prefix="nrlm_probe_") as tmp:
            for task, entries in self.catalog["capabilities"].items():
                for entry in entries:
                    name = entry["template"]
                    if name not in missing:
                        try:
                            tpl = comfy.fetch_template(url, name, Path(tmp) / f"{name}.json")
                            missing[name] = [{k: m.get(k) for k in ("filename", "folder", "url")} for m in comfy.missing_models(url, tpl)]
                        except (httpx.HTTPError, comfy.ComfyCliError) as exc:
                            missing[name] = [{"error": str(exc)[:300]}]
                    if not missing[name]:
                        ready.append([task, entry["model"]])
        return {"comfyui": {"url": url, "ready": ready, "missing": {k: v for k, v in missing.items() if v}}}

    def qualified_pairs(self, engines: dict[str, Any]) -> list[tuple[str, str]]:
        if "comfyui" in engines:
            pairs = {(t, m) for t, m in engines["comfyui"]["ready"]} | {(t, "default") for t, _ in engines["comfyui"]["ready"]}
        else:
            aux = engines["aux"]
            needs = {
                "ffmpeg": ("media.proxy", "scene.detect"),
                "melt": ("render.final",),
                "ffprobe": ("quality.technical",),
                "whisper_python": ("asr.transcribe",),
                "ocr_python": ("ocr.extract",),
                "tts_python": ("audio.tts",),
                "music_python": ("audio.music",),
            }
            pairs = {(task, "default") for engine, tasks in needs.items() if aux.get(engine) for task in tasks}
        return sorted(p for p in pairs if is_task_permitted_on_hardware(self.hardware, p[0]))

    def register(self) -> dict[str, Any]:
        engines = self.probe_live_engines()
        self._post("/api/v1/pairing/redeem", {"pairing_code": self.pairing_code, "worker_public_id": self.worker_id, "nonce": str(time.time())})
        reg = self._post(
            "/api/v1/workers/register",
            {
                "worker_id": self.worker_id,
                "version": VERSION,
                "capability_manifest": {"pool": self.hardware["pool"], "live_engines": engines},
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

    def heartbeat(self) -> None:
        self._post(f"/api/v1/workers/{self.worker_id}/heartbeat", {"version": VERSION, "metrics": {}, "available_models": []})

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
        kind, params = job["kind"], job.get("params") or {}
        seq = 0

        def emit(state: str, progress: float | None, detail: str) -> None:
            nonlocal seq
            seq += 1
            self._post(
                f"/api/v1/workers/{self.worker_id}/jobs/{job_id}/events",
                {"attempt_id": lease["attempt_id"], "fence": lease["fence"], "seq": seq, "state": state, "progress": progress, "log_delta": detail},
            )

        def on_comfy(event: dict[str, Any]) -> None:
            if event["type"] == "progress" and event.get("total"):
                emit("running", event["completed"] / event["total"], str(event.get("node")))
            elif event["type"] == "executing":
                emit("running", None, str(event.get("title") or event.get("class_type") or event.get("node")))

        if not is_task_permitted_on_hardware(self.hardware, kind):
            raise PermissionError(f"本机不承担 {kind}")
        emit("running", None, f"{self.worker_id} 开始执行 {kind}")
        try:
            with tempfile.TemporaryDirectory(prefix="nrlm_job_", ignore_cleanup_errors=True) as tmp:
                work_dir = Path(tmp)
                inputs = self._download_inputs(lease.get("download_refs") or [], work_dir)
                if self.hardware["pool"] == "video":
                    url = comfy.comfy_url()
                    media: dict[str, list[Path]] = {}
                    for f in inputs:
                        media.setdefault(comfy.media_kind(f), []).append(f)
                    entry = comfy.choose(self.catalog, kind, (job.get("model_ids") or ["default"])[0], media)
                    engine = f"comfyui:{entry['template']}"
                    try:
                        outputs = comfy.run_template(url, self.catalog, entry, params, media, work_dir, on_comfy, stop)
                    finally:
                        comfy.release_memory(url)
                elif kind == "render.final":
                    engine = "mlt"
                    outputs = mlt_render.render(params["plan"], inputs, work_dir, lambda p: emit("running", p, "合成中"), stop)
                else:
                    engine = self.hardware["pool"]
                    outputs = [Path(a["path"]) for a in execute_aux_task(kind, params, inputs, work_dir)]
                saved = [self._upload(job["project_id"], p) for p in outputs]
                return self._post(
                    f"/api/v1/workers/{self.worker_id}/jobs/{job_id}/commit",
                    {
                        "attempt_id": lease["attempt_id"],
                        "fence": lease["fence"],
                        "output_asset_ids": [a["id"] for a in saved],
                        "output_hashes": [a["sha256"] for a in saved],
                        "metrics": {"engine": engine, "worker_id": self.worker_id},
                    },
                )
        except Exception as exc:
            if not stop.is_set():
                emit("retry_wait", None, f"{type(exc).__name__}: {exc}"[:1500])
            raise

    async def serve(self, reg: dict[str, Any]) -> None:
        async def beat() -> None:
            while True:
                try:
                    await asyncio.to_thread(self.heartbeat)
                except Exception:
                    logging.exception("心跳没送到主控，稍后再试")
                await asyncio.sleep(10)

        host = httpx.URL(self.controller_url).host
        t = reg["temporal"]
        beating = asyncio.create_task(beat())
        try:
            await serve(f"{host}:{t['port']}", t["namespace"], t["task_queue"], self.run_job)
        finally:
            beating.cancel()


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
        asyncio.run(agent.serve(reg))


if __name__ == "__main__":
    main()
