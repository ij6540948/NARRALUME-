"""Platform conflict diagnostics, non-destructive repair, 5-service health probe & model-dir sync."""
from __future__ import annotations

import json
import os
import socket
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import httpx
import psutil
import yaml
from adapters.route_admission import REPO_ROOT
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from .config import settings
from .helpers import load_config, save_preference
from .storage_gc import check_disk_quota

DEFAULT_PORTS = (8000, 8010, 8011, 17233, 17432, 8188)
_OUR_PROC_HINTS = ("narralume", "python", "uvicorn", "temporal", "postgres", "bun", "node", "n8n", "comfy")


def _probe_port(port: int) -> dict[str, Any]:
    for conn in psutil.net_connections(kind="inet"):
        if conn.laddr and conn.laddr.port == port and conn.status == psutil.CONN_LISTEN:
            pid = conn.pid
            pname = ""
            if pid:
                try:
                    pname = psutil.Process(pid).name()
                except psutil.Error:
                    pname = "unknown"
            ours = any(h in pname.lower() for h in _OUR_PROC_HINTS)
            return {"port": port, "in_use": True, "pid": pid, "process": pname, "conflict": not ours}
    return {"port": port, "in_use": False, "pid": None, "process": None, "conflict": False}


def _find_free_port(start: int) -> int:
    for candidate in range(start + 1, start + 200):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", candidate)) != 0:
                return candidate
    return start + 1000


def _check_json_dir(folder: Path, kind: str) -> list[dict[str, Any]]:
    issues: list[dict[str, Any]] = []
    if not folder.is_dir():
        return issues
    for fp in sorted(folder.glob("*.json")):
        try:
            json.loads(fp.read_text(encoding="utf-8"))
        except (OSError, ValueError) as exc:
            issues.append({"kind": kind, "file": str(fp), "name": fp.name, "error": str(exc)})
    return issues


def _check_runtime_binaries() -> dict[str, Any]:
    lock_file = REPO_ROOT / "locks" / "runtime-binaries.json"
    if not lock_file.is_file():
        return {"ok": False, "missing": ["locks/runtime-binaries.json"], "mismatched": []}
    catalog = json.loads(lock_file.read_text(encoding="utf-8"))
    missing, mismatched, present = [], [], []
    sys_key = "windows" if psutil.WINDOWS else "linux"
    for name, spec in catalog.items():
        if sys_key not in spec:
            continue
        sha_file = REPO_ROOT / "runtime" / name / ".sha256"
        expected = str(spec[sys_key].get("sha256") or "").lower()
        if not sha_file.is_file():
            missing.append(name)
        elif sha_file.read_text(encoding="ascii").strip().lower() != expected:
            mismatched.append(name)
        else:
            present.append(name)
    return {"ok": not mismatched, "present": present, "missing": missing, "mismatched": mismatched}


def _check_gated_checkpoints(cfg_root: Path) -> list[dict[str, Any]]:
    """Honest diagnostic for HF-gated checkpoints (e.g. SAM3) reporting exact missing target path without fallback."""
    wf_file = cfg_root / "generation_workflows.json"
    if not wf_file.is_file():
        return []
    try:
        caps = (json.loads(wf_file.read_text(encoding="utf-8")).get("capabilities") or {})
    except (OSError, ValueError):
        return []
    roots: list[Path] = []
    if env_dir := os.getenv("NARRALUME_MODELS_DIR"):
        roots.append(Path(env_dir))
    eng_root = Path(os.getenv("NARRALUME_ENGINES_DIR") or os.path.expandvars("%ProgramData%/Narralume/engines"))
    roots.append(eng_root / "comfyui" / "ComfyUI_windows_portable" / "ComfyUI" / "models")
    items: list[dict[str, Any]] = []
    for cap, entries in caps.items():
        for entry in entries or []:
            for req in entry.get("gated_checkpoints") or []:
                folder, fname = str(req.get("folder") or "checkpoints"), str(req.get("filename") or "")
                if not fname:
                    continue
                found = next((r / folder / fname for r in roots if (r / folder / fname).is_file() and (r / folder / fname).stat().st_size > 0), None)
                target = str(roots[0] / folder / fname)
                is_gated = bool(req.get("hf_gated"))
                repo_id = str(req.get("repo_id") or "")
                items.append({
                    "capability": cap, "model": str(entry.get("model") or ""), "hf_gated": is_gated,
                    "repo_id": repo_id, "mirror_repo_id": str(req.get("mirror_repo_id") or ""),
                    "filename": fname, "folder": folder, "target_path": target, "present": found is not None,
                    "code": "ok" if found else ("hf_gated_checkpoint_missing" if is_gated else "checkpoint_missing"),
                    "silent_fallback": False,
                    "message": "" if found else f"缺少 HF 受限权重 {fname}（{repo_id}），请获批授权后放置到目标路径：{target}",
                })
    return items


def run_diagnostics(
    db: Session | None = None,
    *,
    ports: tuple[int, ...] = DEFAULT_PORTS,
    config_dir: Path | None = None,
    prefs_dir: Path | None = None,
) -> dict[str, Any]:
    """Inspect ports, config/preference JSON, runtime binaries, disk quota & DB health (A19-14)."""
    cfg_root = config_dir or (REPO_ROOT / "config")
    pref_root = prefs_dir or (settings.resolved_data_dir() / "preferences")
    port_checks = [_probe_port(p) for p in ports]
    port_conflicts = [c for c in port_checks if c["conflict"]]
    config_issues = _check_json_dir(cfg_root, "config") + _check_json_dir(pref_root, "preference")
    binaries = _check_runtime_binaries()
    gated_models = _check_gated_checkpoints(cfg_root)
    disk_ok, disk_detail = check_disk_quota()
    db_ok = False
    if db is not None:
        try:
            db.execute(text("select 1"))
            db_ok = True
        except SQLAlchemyError:
            db_ok = False
    return {
        "checked_at": datetime.now(UTC).isoformat(),
        "ok": not port_conflicts and not config_issues and binaries["ok"] and disk_ok,
        "ports": port_checks,
        "port_conflicts": port_conflicts,
        "config_issues": config_issues,
        "binaries": binaries,
        "gated_models": gated_models,
        "disk_quota": {"ok": disk_ok, **disk_detail},
        "database_ok": db_ok,
        "offline_mode": settings.is_offline_mode(),
    }


def repair_diagnostics(
    *,
    dry_run: bool = True,
    ports: tuple[int, ...] = DEFAULT_PORTS,
    config_dir: Path | None = None,
    prefs_dir: Path | None = None,
) -> dict[str, Any]:
    """Non-destructive repair: backup & reset broken preference JSON, propose alternate ports (A19-14)."""
    report = run_diagnostics(ports=ports, config_dir=config_dir, prefs_dir=prefs_dir)
    actions: list[dict[str, Any]] = []
    ts = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    for issue in report["config_issues"]:
        if issue["kind"] != "preference":
            actions.append({"action": "manual_review", "target": issue["file"], "reason": "安装包自带配置损坏，建议重新覆盖安装"})
            continue
        fp = Path(issue["file"])
        backup_path = fp.with_name(f"{fp.name}.bak.{ts}")
        actions.append({"action": "backup_and_reset_preference", "target": str(fp), "backup": str(backup_path), "applied": not dry_run})
        if not dry_run and fp.is_file():
            fp.replace(backup_path)
            fp.write_text("{}\n", encoding="utf-8")
    for conflict in report["port_conflicts"]:
        alt = _find_free_port(conflict["port"])
        actions.append({"action": "suggest_alternate_port", "port": conflict["port"], "alternate_port": alt, "occupied_by": conflict["process"], "applied": not dry_run})
        if not dry_run:
            save_preference("platform.json", {"port_overrides": {str(conflict["port"]): alt}})
    return {"dry_run": dry_run, "actions": actions, "before_ok": report["ok"]}


def _probe_http(url: str, timeout_s: float = 1.5) -> dict[str, Any]:
    t0 = time.monotonic()
    try:
        resp = httpx.get(url, timeout=timeout_s, trust_env=False)
        return {"up": resp.status_code < 500, "status_code": resp.status_code, "latency_ms": round((time.monotonic() - t0) * 1000, 1)}
    except httpx.HTTPError as exc:
        return {"up": False, "error": str(exc)[:180], "latency_ms": round((time.monotonic() - t0) * 1000, 1)}


def _probe_tcp(address: str, timeout_s: float = 1.0) -> dict[str, Any]:
    host, _, raw_port = address.rpartition(":")
    port = int(raw_port) if raw_port.isdigit() else 0
    t0 = time.monotonic()
    try:
        with socket.create_connection((host or "127.0.0.1", port), timeout=timeout_s):
            return {"up": True, "latency_ms": round((time.monotonic() - t0) * 1000, 1)}
    except OSError as exc:
        return {"up": False, "error": str(exc)[:180], "latency_ms": round((time.monotonic() - t0) * 1000, 1)}


def check_services_health(db: Session | None = None) -> dict[str, Any]:
    """Aggregate health probes & log locations for all 5 platform services (A19-09)."""
    log_dir = settings.resolved_data_dir().parent / "logs"
    pg_t0 = time.monotonic()
    pg_up, pg_err = False, ""
    if db is not None:
        try:
            db.execute(text("select 1"))
            pg_up = True
        except SQLAlchemyError as exc:
            pg_err = str(exc)[:180]
    else:
        tcp = _probe_tcp(f"127.0.0.1:{settings.database_port}")
        pg_up, pg_err = tcp["up"], tcp.get("error", "")
    services = {
        "postgres": {"up": pg_up, "port": settings.database_port, "latency_ms": round((time.monotonic() - pg_t0) * 1000, 1), **({"error": pg_err} if pg_err else {}), "log": str(settings.database().root / "start.log")},
        "temporal": {**_probe_tcp(settings.temporal_address), "endpoint": settings.temporal_address, "log": str(log_dir / "narralume-temporal.out.log")},
        "canvas": {**_probe_http(settings.canvas_url), "endpoint": settings.canvas_url, "log": str(log_dir / "narralume-canvas.out.log")},
        "flows": {**_probe_http(settings.flows_url), "endpoint": settings.flows_url, "log": str(log_dir / "narralume-flows.out.log")},
        "local_worker": {"up": any("narralumeworker" in (p.info.get("name") or "").lower() for p in psutil.process_iter(["name"])), "log": str(log_dir / "narralume-worker.out.log")},
    }
    return {"all_up": all(s["up"] for s in services.values()), "services": services, "controller_log": str(log_dir / "controller.log"), "offline_mode": settings.is_offline_mode()}


def sync_extra_model_paths(models_dirs: list[str], yaml_path: Path) -> Path:
    """Write ComfyUI native extra_model_paths.yaml so relocated model folders skip redownload (A19-12)."""
    cleaned = [str(Path(d)) for d in models_dirs if str(d).strip()]
    doc: dict[str, Any] = {}
    for idx, base in enumerate(cleaned, start=1):
        doc[f"narralume_models_{idx}"] = {
            "base_path": base,
            "checkpoints": "checkpoints",
            "diffusion_models": "diffusion_models",
            "text_encoders": "text_encoders",
            "vae": "vae",
            "loras": "loras",
            "clip": "clip",
            "controlnet": "controlnet",
            "upscale_models": "upscale_models",
        }
    yaml_path.parent.mkdir(parents=True, exist_ok=True)
    yaml_path.write_text(yaml.safe_dump(doc, sort_keys=False, allow_unicode=True), encoding="utf-8")
    load_config("storage.json")
    return yaml_path
