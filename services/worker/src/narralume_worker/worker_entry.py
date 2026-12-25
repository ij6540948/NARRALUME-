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
import re
import shutil
import socket
import sys
import tempfile
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import diskcache
import httpx
import keyring
from adapters import comfy_cli_bridge as comfy
from adapters import mlt_render, model_cache, model_trust, tool_runner
from adapters.gpu_discovery import config_path, probe_local_hardware, vitals
from adapters.local_engine import EngineError, LocalEngine, engines_root
from adapters.temporal_worker import connect, serve
from adapters.wangp.bridge import WanGP
from zeroconf import ServiceBrowser, Zeroconf

VERSION = "1.4.0"
log = logging.getLogger(__name__)
_SECRET_RE = re.compile(r"(Bearer\s+\S+|nrlm_[A-Za-z0-9_\-]+|(?:pairing_code|password|token|cookie)[\"']?\s*[:=]\s*[\"']?[^\s\"',}]+)", re.IGNORECASE)


class DiskQuotaWaitError(RuntimeError):
    """Raised when controller defers lease due to WAITING_DISK_QUOTA without consuming retries."""


class RedactSecretsFilter(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = _SECRET_RE.sub("***REDACTED***", record.msg)
        if record.args:
            record.args = tuple(_SECRET_RE.sub("***REDACTED***", a) if isinstance(a, str) else a for a in record.args)
        return True


def discover_controller(timeout_s: float = 5.0) -> str | None:
    """Discover a LAN NARRALUME controller via mDNS `_narralume._tcp.local.` (A22-01)."""
    found: list[str] = []
    ready = threading.Event()

    class _Listener:
        def add_service(self, zc: Zeroconf, svc_type: str, name: str) -> None:
            info = zc.get_service_info(svc_type, name)
            if info and info.addresses:
                found.append(f"http://{socket.inet_ntoa(info.addresses[0])}:{info.port}")
                ready.set()

        def update_service(self, zc: Zeroconf, svc_type: str, name: str) -> None:
            return None

        def remove_service(self, zc: Zeroconf, svc_type: str, name: str) -> None:
            return None

    zc = Zeroconf()
    try:
        ServiceBrowser(zc, "_narralume._tcp.local.", _Listener())
        ready.wait(timeout_s)
    finally:
        zc.close()
    return found[0] if found else None


def _scrub_service_xml_pairing_code(xml_path: Path | None = None) -> bool:
    """Erase plaintext NARRALUME_PAIRING_CODE from service XML via ElementTree once token is stored in keyring (A26-08)."""
    target = xml_path or (Path(p) if (p := os.getenv("NARRALUME_SERVICE_XML")) else None)
    if target is None or not target.is_file():
        return False
    tree = ET.parse(target)
    changed = False
    for elem in tree.getroot().iter("env"):
        if elem.attrib.get("name") == "NARRALUME_PAIRING_CODE" and elem.attrib.get("value") != "PAIRED_IN_KEYRING":
            elem.attrib["value"] = "PAIRED_IN_KEYRING"
            changed = True
    if changed:
        tree.write(target, encoding="utf-8", xml_declaration=False)
    return changed


def is_task_permitted_on_hardware(hardware: dict[str, Any], task_kind: str) -> bool:
    for pat in hardware.get("deny_tasks", []):
        if fnmatch.fnmatchcase(task_kind, pat):
            return False
    return any(fnmatch.fnmatchcase(task_kind, pat) for pat in hardware.get("allow_tasks", []))


def _pairing_code_file() -> str:
    """和主控装在同一台电脑时，直接读主控生成的配对码。"""
    file = os.getenv("NARRALUME_PAIRING_FILE")
    return Path(file).read_text(encoding="utf-8").strip() if file else ""


def _parse_checkpoint_step(filename: str, fallback: int) -> int:
    """Extract numeric training step from LoRA checkpoint filename (e.g. `_000500` -> 500)."""
    stem = Path(filename).stem
    for pat in (r"(?:step|steps|iter)[_-]?(\d+)", r"[_-](\d{2,})$", r"(\d{3,})"):
        m = re.search(pat, stem, re.IGNORECASE)
        if m:
            return int(m.group(1))
    return fallback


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
        self.resting: threading.Timer | None = None  # 主引擎与第二引擎统一闲置卸显存计时器
        self._resident_key: tuple[str, str] | None = None
        self._last_model_dirs: list[str] = []
        self._idle_power = json.loads(config_path("device_pools.json").read_text(encoding="utf-8")).get("idle_power") or {"unload_after_minutes": 10, "action": "unload_models", "sleep_enabled": False}
        self._cache_scan: tuple[float, dict[str, Any]] = (0.0, {})
        self._input_cache_dir = engines_root() / "asset-cache"
        self._input_cache_dir.mkdir(parents=True, exist_ok=True)
        self._input_cache = diskcache.Cache(str(self._input_cache_dir / "index"), size_limit=int(float(os.getenv("NARRALUME_ASSET_CACHE_GB", "20")) * (1024**3)), eviction_policy="least-recently-used")
        storage_cfg_path = config_path("storage.json")
        prefetch_cfg = (json.loads(storage_cfg_path.read_text(encoding="utf-8")).get("prefetch") or {}) if storage_cfg_path.is_file() else {}
        self._prefetch_concurrency = max(1, int(prefetch_cfg.get("concurrency") or 2))
        self._prefetch_pool = ThreadPoolExecutor(max_workers=self._prefetch_concurrency, thread_name_prefix="nrlm-prefetch")
        self._prefetch_lock = threading.Lock()
        self._cache_lock = threading.Lock()
        self._prefetch_inflight: set[str] = set()
        os.environ["UV_TORCH_BACKEND"] = self.hardware["acceleration"]["torch_backend"]
        bundled = getattr(sys, "_MEIPASS", None)  # 安装包里自带 uv
        self.path = os.pathsep.join(filter(None, [bundled and str(Path(bundled) / "bin"), os.getenv("NARRALUME_SHOTCUT_DIR"), os.environ["PATH"]]))
        self.http = httpx.Client(base_url=self.controller_url, timeout=120.0)

    def _post(self, path: str, payload: dict[str, Any]) -> dict[str, Any] | None:
        r = self.http.post(path, json=payload)
        if r.is_error:
            if r.status_code == 409:
                try:
                    detail = r.json().get("detail")
                except ValueError:
                    detail = None
                if isinstance(detail, dict) and detail.get("code") == "waiting_disk_quota":
                    raise DiskQuotaWaitError(str(detail.get("message") or "waiting_disk_quota"))
            raise RuntimeError(f"{path} -> {r.status_code} {r.text[:400]}")
        return r.json()

    def _unload(self) -> None:
        """统一卸载 ComfyUI 与 WanGP 显存（切换引擎、运行训练/GPU工具或闲置超时时触发）。"""
        self._resident_key = None
        if self.resting:
            self.resting.cancel()
            self.resting = None
            comfy.release_memory(comfy.comfy_url())
        if self.second and self.second.proc is not None:
            self.second.close()

    def _keep(self) -> None:
        """按 device_pools.json idle_power 配置延迟统一释放显存，连着做同模型不重装。"""
        if self.resting:
            self.resting.cancel()
        minutes = float(self._idle_power.get("unload_after_minutes") or self.catalog["engines"]["comfyui"]["keep_minutes"])
        self.resting = threading.Timer(minutes * 60, self._unload)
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
                    gated = model_trust.diagnose_missing_checkpoints(entry)
                    if not gated["ok"]:
                        missing[name] = gated["missing"]
                        continue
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
            log.exception("主引擎没有开起来")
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
            pairs.add(("model.cache_evict", "default"))
        return sorted(p for p in pairs if self._allowed(p[0]))

    def register(self) -> dict[str, Any]:
        keep = os.getenv("NARRALUME_KEEP_PAIRING") == "1"  # 装成服务时，令牌存进 Windows 凭据库，配对码换了也不用重配
        place = (f"narralume {self.controller_url}", self.worker_id)
        saved = keyring.get_password(*place) if keep else None
        if saved:
            self.http.headers["Authorization"] = f"Bearer {saved}"
            if self.http.post(f"/api/v1/workers/{self.worker_id}/heartbeat", json={}).status_code != 401:
                _scrub_service_xml_pairing_code()
                return self.report()
        paired = self._post("/api/v1/pairing/redeem", {"pairing_code": self.pairing_code, "worker_public_id": self.worker_id, "nonce": str(time.time())})
        if keep:
            keyring.set_password(*place, paired["worker_token"])
            _scrub_service_xml_pairing_code()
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
        manifest: dict[str, Any] = {"pool": self.hardware["pool"], "role": self.hardware["role"], "live_engines": engines}
        for key in ("amd_tier", "light_tasks_only", "amd_opt_in_enabled", "amd_admitted", "amd_probe"):
            if key in self.hardware:
                manifest[key] = self.hardware[key]
        reg = self._post(
            "/api/v1/workers/register",
            {
                "worker_id": self.worker_id,
                "version": VERSION,
                "capability_manifest": manifest,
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

    def sync_model_dirs(self, model_dirs: list[str] | None) -> Path | None:
        """Write ComfyUI extra_model_paths.yaml into the exact directory read by local_engine.py when model_dirs change."""
        cleaned = [str(d).strip() for d in (model_dirs or []) if str(d).strip()]
        if not cleaned or cleaned == self._last_model_dirs:
            return None
        comfy_eng = self.engines.get("comfyui")
        base_dir = comfy_eng.dir if comfy_eng is not None else (engines_root() / "comfyui")
        yaml_path = model_trust.sync_extra_model_paths([Path(d) for d in cleaned], base_dir / "extra_model_paths.yaml")
        self._last_model_dirs = cleaned
        return yaml_path

    def heartbeat(self) -> dict[str, Any]:
        now = time.monotonic()
        if now - self._cache_scan[0] > 60:
            try:
                self._cache_scan = (now, model_cache.scan_all(comfy.comfy_url(), self.second))
            except Exception as exc:
                log.warning("model_cache.scan_all failed during heartbeat: %s", exc)
                self._cache_scan = (now, {"total_bytes": 0, "error": str(exc)[:300]})
        metrics = {**vitals(), "cache": self._cache_scan[1]}
        resp = self._post(f"/api/v1/workers/{self.worker_id}/heartbeat", {"version": VERSION, "metrics": metrics, "available_models": [], "cache_keys": self._cached_asset_ids()})
        if isinstance(resp, dict):
            if resp.get("model_dirs"):
                self.sync_model_dirs(resp.get("model_dirs"))
            if resp.get("prefetch_asset_ids"):
                self.schedule_prefetch(resp.get("prefetch_asset_ids"), concurrency=(resp.get("prefetch") or {}).get("concurrency"))
        return resp

    def ask_queue(self, slot: int, now: str | None) -> str | None:
        return self._post(f"/api/v1/workers/{self.worker_id}/watch", {"slot": slot, "now": now})["queue"]

    def _prune_evicted_blobs(self, keep_shas: set[str] | None = None) -> int:
        """Delete blob files evicted from diskcache and enforce total blob byte quota (prevents blobs/ disk leak)."""
        with self._cache_lock:
            blobs = self._input_cache_dir / "blobs"
            if not blobs.is_dir():
                return 0
            pinned = set(keep_shas or ())
            live: dict[str, list[str]] = {}
            for key in list(self._input_cache.iterkeys()):
                meta = self._input_cache.get(key)
                if isinstance(meta, dict) and (sha := meta.get("sha256")):
                    live.setdefault(str(sha), []).append(str(key))
            removed = 0
            surviving: list[tuple[float, int, str, Path]] = []
            for fp in list(blobs.rglob("*")):
                if not fp.is_file() or fp.suffix == ".part":
                    continue
                sha = fp.name
                if sha not in live and sha not in pinned:
                    fp.unlink(missing_ok=True)
                    removed += 1
                else:
                    try:
                        st = fp.stat()
                        surviving.append((float(st.st_atime or st.st_mtime or 0.0), int(st.st_size), sha, fp))
                    except OSError:
                        continue
            limit = int(self._input_cache.size_limit or 0)
            total = sum(sz for _, sz, _, _ in surviving)
            if limit > 0 and total > limit:
                for _, sz, sha, fp in sorted(surviving, key=lambda row: row[0]):
                    if total <= limit:
                        break
                    if sha in pinned:
                        continue
                    fp.unlink(missing_ok=True)
                    for ref_key in live.get(sha, ()):
                        self._input_cache.delete(ref_key)
                    total -= sz
                    removed += 1
            return removed

    def _cached_asset_ids(self) -> list[str]:
        cache = getattr(self, "_input_cache", None)
        if cache is None:
            return []
        ids: list[str] = []
        for key in list(cache.iterkeys()):
            if isinstance(key, str) and "/assets/" in key:
                aid = key.split("/assets/", 1)[1].split("/", 1)[0]
                if aid and aid not in ids:
                    ids.append(aid)
        return ids

    def _cache_blob_for_ref(self, ref: str) -> tuple[Path, str, str] | None:
        cached_meta = self._input_cache.get(ref)
        if isinstance(cached_meta, dict) and (sha := cached_meta.get("sha256")):
            blob = self._input_cache_dir / "blobs" / sha[:2] / sha
            if blob.is_file():
                with blob.open("rb") as fh:
                    if hashlib.file_digest(fh, "sha256").hexdigest() == sha:
                        return blob, str(sha), str(cached_meta.get("ext") or ".bin")
        return None

    def _fetch_ref_to_cache(self, ref: str) -> tuple[Path, str, str]:
        if hit := self._cache_blob_for_ref(ref):
            return hit
        blobs = self._input_cache_dir / "blobs"
        r = self.http.get(ref)
        r.raise_for_status()
        ext = mimetypes.guess_extension(r.headers.get("content-type", "").split(";")[0]) or ".bin"
        sha = (r.headers.get("x-asset-sha256") or hashlib.sha256(r.content).hexdigest()).lower()
        blob = blobs / sha[:2] / sha
        blob.parent.mkdir(parents=True, exist_ok=True)
        tmp = blob.with_suffix(f".{threading.get_ident()}.part")
        tmp.write_bytes(r.content)
        with self._cache_lock:
            if not blob.is_file():
                tmp.replace(blob)
            else:
                tmp.unlink(missing_ok=True)
            self._input_cache.set(ref, {"sha256": sha, "ext": ext, "size": len(r.content)})
        return blob, sha, ext

    def _prefetch_one(self, asset_id: str) -> bool:
        ref = f"/api/v1/assets/{asset_id}/content"
        try:
            if self._cache_blob_for_ref(ref) is not None:
                return False
            _, sha, _ = self._fetch_ref_to_cache(ref)
            self._prune_evicted_blobs(keep_shas={sha})
            return True
        except (httpx.HTTPError, OSError) as exc:
            log.debug("Background prefetch skipped for %s: %s", asset_id, exc)
            return False
        finally:
            with self._prefetch_lock:
                self._prefetch_inflight.discard(asset_id)

    def schedule_prefetch(self, asset_ids: list[str] | None, *, concurrency: int | None = None) -> list[Any]:
        """Non-blocking background warm-cache of upcoming queued assets bounded by storage.json prefetch.concurrency (X01-03)."""
        pool = getattr(self, "_prefetch_pool", None)
        if pool is None or getattr(self, "_input_cache", None) is None:
            return []
        cap = max(1, int(concurrency or self._prefetch_concurrency))
        futures: list[Any] = []
        for raw in asset_ids or []:
            aid = str(raw or "").strip()
            if not aid or self._cache_blob_for_ref(f"/api/v1/assets/{aid}/content") is not None:
                continue
            with self._prefetch_lock:
                if aid in self._prefetch_inflight or len(self._prefetch_inflight) >= cap:
                    continue
                self._prefetch_inflight.add(aid)
            futures.append(pool.submit(self._prefetch_one, aid))
        return futures

    def _download_inputs(self, refs: list[str], work_dir: Path) -> list[Path]:
        """Content-addressed node-local input cache backed by diskcache LRU with synchronized blob eviction (A22-04 / X01-06)."""
        files, active_shas = [], set()
        (self._input_cache_dir / "blobs").mkdir(parents=True, exist_ok=True)
        for ref in refs:
            blob, sha, ext = self._fetch_ref_to_cache(ref)
            active_shas.add(sha)
            path = work_dir / f"{ref.split('/')[-2]}{ext}"
            shutil.copy2(blob, path)
            files.append(path)
        self._prune_evicted_blobs(keep_shas=active_shas)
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
        try:
            lease = self._post(f"/api/v1/workers/{self.worker_id}/lease", {"job_id": job_id, "cache_keys": self._cached_asset_ids()})
        except DiskQuotaWaitError as exc:
            log.info("Job %s deferred by controller disk quota gate (no retry consumed): %s", job_id, exc)
            return {"deferred": True, "state": "WAITING_DISK_QUOTA", "consume_retry": False, "detail": str(exc)}
        if lease is None:
            raise RuntimeError(f"主控未放行任务 {job_id}")
        if lease.get("prefetch_asset_ids"):
            self.schedule_prefetch(lease.get("prefetch_asset_ids"), concurrency=(lease.get("prefetch") or {}).get("concurrency"))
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
                    self._unload()
                    comfy.remove_models(comfy.comfy_url(), params["files"], lambda p, name: emit("running", p, name))
                elif kind == "model.cache_evict":
                    engine, outputs = "model-cache", []
                    self._unload()
                    extra["eviction"] = model_cache.evict_to_quota(
                        comfy_url=comfy.comfy_url(),
                        quota_gb=float(params.get("quota_gb") or 0),
                        protected_models=set(params.get("protected_models") or []),
                        dry_run=bool(params.get("dry_run")),
                    )
                elif kind == "engine.install":
                    engine, outputs = params["engine"], []
                    self.engines[engine].install(self.path, lambda p, line: emit("running", p, line), stop)
                elif kind in self.catalog["capabilities"] and (lease.get("workflow") or (kind, model) in self.flows or model not in tool_runner.models(self.tools, kind)):
                    url = comfy.comfy_url()
                    media: dict[str, list[Path]] = {}
                    for f in inputs:
                        media.setdefault(comfy.media_kind(f), []).append(f)
                    entry = lease.get("workflow") or comfy.choose(self.catalog, kind, model, media, self._ready_now(), params.get("not_models"))
                    eng_name = entry.get("engine", "comfyui")
                    engine = f"{eng_name}:{entry['template']}"
                    res_key = (eng_name, entry["template"])
                    vram_hit = self._resident_key == res_key
                    if "graph" not in entry:
                        extra["model_used"] = f"{entry['model']}@{eng_name}"
                    if "engine" in entry:
                        if self.resting:
                            self.resting.cancel()
                            self.resting = None
                            comfy.release_memory(url)
                        outputs = self.second.run(entry, params, media, work_dir, lease["attempt_id"], lambda p, line: emit("running", p, line), stop, bring=self._bring)
                        self._resident_key = res_key
                        extra |= {"engine_revision": self.catalog["engines"]["wangp"]["source"]["revision"], "cache": {"vram_cache_hit": vram_hit, "disk_cache_hit": True}}
                    else:
                        gated = model_trust.diagnose_missing_checkpoints(entry)
                        if not gated["ok"]:
                            emit("failed", None, f"[{gated['code']}] {gated['message']}"[:1500])
                            raise RuntimeError(f"{gated['code']}: {gated['message']}")
                        if self.second:
                            self.second.close()
                        if self.resting:
                            self.resting.cancel()
                        if req_vram := float(params.get("min_vram_gb") or 0):
                            vinfo = comfy.system_vram(url)
                            if vinfo.get("vram_total") and vinfo["vram_total"] < int(req_vram * (1024**3) * 0.95):
                                emit("failed", None, f"[hardware_vram_exceeded] 需要 {req_vram} GB 显存，本机仅 {vinfo['vram_total'] / (1024**3):.1f} GB")
                                raise RuntimeError("hardware_vram_exceeded: 显存不足，已拒绝执行")
                        resolved_hashes: dict[str, str] = {}
                        wf_sha_holder: list[str] = []

                        def _verify_expected(wf_path: Path) -> None:
                            wf_sha = hashlib.sha256(wf_path.read_bytes()).hexdigest()
                            wf_sha_holder.append(wf_sha)
                            if (exp_wf := params.get("expected_workflow_sha")) and wf_sha != exp_wf:
                                raise RuntimeError(f"workflow_drift: 工作流哈希漂移（期望 {exp_wf}，实际 {wf_sha}）")
                            resolved_hashes.update(comfy.resolved_model_hashes(url, wf_path))
                            for mname, exp_h in (params.get("expected_models") or {}).items():
                                if exp_h and resolved_hashes.get(mname) != exp_h:
                                    raise RuntimeError(f"model_drift: 模型 {mname} 校验值已变化（期望 {exp_h}，实际 {resolved_hashes.get(mname)}）")

                        try:
                            if params.get("loras") and "graph" not in entry:
                                comfy.fetch_loras(url, params["loras"], self._bring, lambda p, name: emit("running", p, name), stop)
                            outputs = comfy.run_template(url, self.catalog, entry, params, media, work_dir, on_comfy, stop, before_run=_verify_expected)
                            self._resident_key = res_key
                            wf_sha = wf_sha_holder[0] if wf_sha_holder else hashlib.sha256((work_dir / "workflow.json").read_bytes()).hexdigest()
                            extra |= {"workflow_sha": wf_sha, "models": resolved_hashes, "engine_revision": self.catalog["engines"]["comfyui"]["source"]["revision"], "loras": params.get("loras") or [], "cache": {"vram_cache_hit": vram_hit, "disk_cache_hit": True}}
                            self._keep()
                        except Exception as exc:
                            self._resident_key = None
                            comfy.release_memory(url)
                            if comfy.is_oom_error(str(exc)):
                                emit("failed", None, f"[hardware_vram_exceeded] {exc}"[:1500])
                                raise RuntimeError(f"hardware_vram_exceeded: {exc}") from exc
                            raise
                else:
                    if kind == "lora.train" or tool_runner.uses_gpu(self.tools, kind):
                        self._unload()
                    prev_tok = os.environ.get("NARRALUME_WORKER_TOKEN")
                    os.environ["NARRALUME_WORKER_TOKEN"] = self.http.headers.get("Authorization", "").removeprefix("Bearer ")
                    safe_params = {**params, "model": model, "gpu": self.hardware.get("vulkan_index", 0), "job_id": job_id, "controller": self.controller_url}
                    if kind == "lora.train":
                        safe_params.setdefault("models_path", str(engines_root() / "comfyui" / "ComfyUI_windows_portable" / "ComfyUI" / "models"))
                        manifest = params.get("manifest") if isinstance(params.get("manifest"), dict) else {}
                        if manifest.get("trigger_word"):
                            safe_params.setdefault("trigger_word", manifest["trigger_word"])
                        caps = {**(manifest.get("sample_captions") or {}), **(manifest.get("sample_asset_captions") or {})}
                        if caps:
                            safe_params.setdefault("sample_captions", caps)
                        resume_cp = manifest.get("resume_checkpoint") if isinstance(manifest.get("resume_checkpoint"), dict) else None
                        if resume_cp and resume_cp.get("asset_id") and resume_cp.get("filename"):
                            safe_name = str(manifest.get("safe_name") or "character_lora")
                            cp_dir = work_dir / "out" / "output" / safe_name
                            cp_dir.mkdir(parents=True, exist_ok=True)
                            cp_dst = cp_dir / Path(str(resume_cp["filename"])).name
                            self._bring(str(resume_cp["asset_id"]), cp_dst)
                            model_trust.verify_model_trust(cp_dst, expected_sha256=str(resume_cp.get("sha256") or ""), allowed_roots=[cp_dir])
                    try:
                        engine, outputs = tool_runner.run(self.tools, config_path("tools.json").parent, kind, safe_params, inputs, work_dir, self.path, lambda p, line, picture=None: emit("running", p, line, picture), stop)
                        if kind == "lora.train":
                            cps = []
                            for idx, p in enumerate((x for x in outputs if x.suffix.lower() == ".safetensors"), start=1):
                                model_trust.validate_safetensors_header(p)
                                with p.open("rb") as fh:
                                    cps.append({"filename": p.name, "step": _parse_checkpoint_step(p.name, idx), "sha256": hashlib.file_digest(fh, "sha256").hexdigest()})
                            extra |= {"checkpoints": cps, "base_model_hash": str(params.get("base_model_hash") or "")}
                    except Exception:
                        if kind == "lora.train":
                            for tmp_f in work_dir.rglob("*.tmp"):
                                tmp_f.unlink(missing_ok=True)
                        raise
                    finally:
                        if prev_tok is None:
                            os.environ.pop("NARRALUME_WORKER_TOKEN", None)
                        else:
                            os.environ["NARRALUME_WORKER_TOKEN"] = prev_tok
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
            if kind in {"model.download", "model.remove", "model.cache_evict", "engine.install"}:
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
                    hb = await asyncio.to_thread(self.heartbeat)
                    if isinstance(hb, dict):
                        if hb.get("model_dirs"):
                            await asyncio.to_thread(self.sync_model_dirs, hb["model_dirs"])
                        if token := hb.get("temporal_token"):
                            for client in clients:
                                client.api_key = token
                except Exception:
                    log.exception("心跳没送到主控，稍后再试")
                await asyncio.sleep(10)

        beating = asyncio.create_task(beat())
        try:
            await serve(clients, t["own_queue"], self.ask_queue, self.run_job)
        finally:
            beating.cancel()
            self._prefetch_pool.shutdown(wait=False, cancel_futures=True)
            for engine in self.engines.values():
                engine.close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(message)s")
    for handler in logging.getLogger().handlers:
        handler.addFilter(RedactSecretsFilter())
    ap = argparse.ArgumentParser(description="叙光 显卡机/杂活机")
    ap.add_argument("--controller-url", default=os.getenv("NARRALUME_CONTROLLER_URL", "http://127.0.0.1:8000"))
    ap.add_argument("--discover", action="store_true", help="通过局域网 mDNS 自动发现主控地址")
    ap.add_argument("--worker-id", default=None)
    ap.add_argument("--pairing-code", default=None)
    ap.add_argument("--probe-only", action="store_true", help="只检测硬件和引擎")
    ap.add_argument("--register-only", action="store_true", help="登记后退出")
    args = ap.parse_args()

    controller_url = (args.controller_url or "").strip()
    unconfigured = not controller_url or controller_url.startswith("@")
    if (args.discover or unconfigured) and (discovered := discover_controller()):
        log.info("mDNS 发现局域网主控：%s", discovered)
        controller_url = discovered
    elif unconfigured:
        controller_url = "http://127.0.0.1:8000"
    agent = NarralumeWorkerAgent(controller_url, worker_id=args.worker_id, pairing_code=args.pairing_code)
    if args.probe_only:
        print(json.dumps({"hardware": agent.hardware, "live_engines": agent.probe_live_engines()}, ensure_ascii=False, indent=2))
        return
    reg = agent.register()
    log.info("已登记 %s", reg)
    if not args.register_only:
        if os.getenv("NARRALUME_AUTO_ENGINES") == "1":
            agent.ask_for_engines()
        asyncio.run(agent.serve(reg))


if __name__ == "__main__":
    main()
