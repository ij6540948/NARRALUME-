"""Windows/Desktop One-Click Entrypoint for NarralumeController.exe.

Supports:
- Default LAN-accessible binding (`0.0.0.0:8000`) while opening local browser at `http://127.0.0.1:8000`
- Rotating file logging to `~/.narralume/logs/controller.log` with secret redaction filter
- Built-in `--smoke-check` and `--stop-graceful` modes for CI & installer lifecycle control.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import socket
import sys
import threading
import time
import traceback
import webbrowser
from logging.handlers import RotatingFileHandler
from pathlib import Path

import httpx
import psutil
import uvicorn

from narralume_controller.config import settings
from narralume_controller.helpers import RedactSecretsFilter
from narralume_controller.paths import (
    find_deploy_dir,
    find_spec_file,
    find_static_dir,
    find_vendor_dir,
)


def _setup_logging() -> Path:
    log_dir = settings.resolved_data_dir().parent / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "controller.log"
    redact = RedactSecretsFilter()
    handlers: list[logging.Handler] = [
        RotatingFileHandler(str(log_file), maxBytes=5_000_000, backupCount=3, encoding="utf-8")
    ]
    if sys.stdout is not None:
        handlers.append(logging.StreamHandler(sys.stdout))
    for handler in handlers:
        handler.addFilter(redact)
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=handlers,
        force=True,
    )
    return log_file


def _port_open(port: int) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=0.5):
            return True
    except OSError:
        return False


def _wait_and_open_browser(port: int) -> None:
    deadline = time.time() + 15.0
    while time.time() < deadline:
        if _port_open(port):
            webbrowser.open(f"http://127.0.0.1:{port}")
            return
        time.sleep(0.35)


def reap_child_process_tree(pid: int, timeout_s: float = 5.0) -> list[int]:
    """Terminate and wait cleanly on all descendant processes of `pid` (A19-08)."""
    try:
        root = psutil.Process(pid)
        children = root.children(recursive=True)
    except psutil.Error:
        return []
    reaped: list[int] = []
    for proc in children:
        try:
            proc.terminate()
            reaped.append(proc.pid)
        except psutil.Error:
            continue
    _, alive = psutil.wait_procs(children, timeout=timeout_s)
    for proc in alive:
        try:
            proc.kill()
        except psutil.Error:
            continue
    psutil.wait_procs(alive, timeout=2.0)
    return reaped


def graceful_stop(port: int, timeout_s: float = 10.0) -> dict[str, object]:
    """Send graceful shutdown API request to running controller and verify clean exit (A19-08)."""
    sent = False
    try:
        resp = httpx.post(f"http://127.0.0.1:{port}/api/v1/platform/shutdown", timeout=3.0, trust_env=False)
        sent = resp.is_success
    except httpx.HTTPError:
        sent = False
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline and _port_open(port):
        time.sleep(0.3)
    still_open = _port_open(port)
    reaped: list[int] = []
    if still_open:
        for conn in psutil.net_connections(kind="inet"):
            if conn.laddr and conn.laddr.port == port and conn.status == psutil.CONN_LISTEN and conn.pid:
                reaped.extend(reap_child_process_tree(conn.pid, timeout_s=3.0))
                try:
                    proc = psutil.Process(conn.pid)
                    proc.terminate()
                    proc.wait(timeout=3.0)
                    reaped.append(conn.pid)
                except psutil.Error:
                    break
    return {"shutdown_sent": sent, "stopped": not _port_open(port), "reaped_pids": sorted(set(reaped))}


def run_smoke_check(port: int) -> dict[str, object]:
    """Verify every bundled runtime asset and core API inside the packaged executable."""
    from narralume_controller.main import create_app

    static_dir = find_static_dir()
    if static_dir:
        os.environ["NARRALUME_STATIC_DIR"] = str(static_dir)

    server = uvicorn.Server(uvicorn.Config(create_app(), host="127.0.0.1", port=port, log_config=None))
    threading.Thread(target=server.run, daemon=True).start()
    deadline = time.time() + 60
    while not server.started and time.time() < deadline:
        time.sleep(0.2)
    failures: list[str] = []
    report: dict[str, object] = {
        "frozen": bool(getattr(sys, "frozen", False)),
        "static_dir": str(static_dir) if static_dir else None,
        "deploy_dir": str(find_deploy_dir()) if find_deploy_dir() else None,
        "route_guard": str(find_spec_file("验收基线", "review", "route_guard.py")),
        "route_policy": str(find_spec_file("验收基线", "spec", "route_policy.json")),
        "domain_schema": str(find_spec_file("验收基线", "specialist", "domain.schema.json")),
        "vendor_screenwriting": bool(find_vendor_dir("screenwriting-skills")),
        "vendor_rea_video": bool(find_vendor_dir("rea-video")),
        "vendor_hypit": bool(find_vendor_dir("hypit")),
    }

    with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=60, trust_env=False) as client:
        h = client.get("/api/v1/health")
        if h.status_code != 200:
            failures.append(f"/api/v1/health status={h.status_code}")
        else:
            hb = h.json()
            report["health"] = hb
            if not hb.get("bundled_resources", {}).get("route_guard_ok"):
                failures.append("route_guard.py missing in bundle")
            if not hb.get("bundled_resources", {}).get("route_policy_ok"):
                failures.append("route_policy.json missing in bundle")
            if not hb.get("bundled_resources", {}).get("domain_schema_ok"):
                failures.append("domain.schema.json missing in bundle")
            if "novel-storyboard" not in hb.get("director_skills", []):
                failures.append("安装包里没有导演方法库")

        idx = client.get("/")
        if getattr(sys, "frozen", False) or static_dir is not None:
            if idx.status_code != 200 or "<!doctype html>" not in idx.text.lower():
                failures.append(f"Bundled frontend SPA index.html failed (status={idx.status_code})")

        pools = client.get("/api/v3/cluster/pools")
        if pools.status_code != 200 or len(pools.json().get("pools", [])) < 3:
            failures.append(f"/api/v3/cluster/pools empty or failed: {pools.text[:200]}")

        proj = client.post("/api/v1/projects", json={"title": "打包实装验包测试", "prompt": "海边灯塔"}).json()
        pid = proj["id"]

        deadline = time.time() + 60
        while not client.get("/api/v1/health").json()["orchestrator"]["connected"] and time.time() < deadline:
            time.sleep(1)
        job = client.post("/api/v1/jobs", json={"project_id": pid, "capability": "video.generate", "params": {"prompt": "test"}})
        if job.status_code != 200:
            failures.append(f"任务没有交给 Temporal: {job.status_code} {job.text[:300]}")
        elif client.post(f"/api/v1/jobs/{job.json()['id']}/cancel", json={}).status_code != 200:
            failures.append("任务取消失败")

        otio = client.post(f"/api/v1/projects/{pid}/exports", json={"format": "otio"})
        if otio.status_code != 200 or "OTIO_SCHEMA" not in client.get(otio.json()["download_url"]).text:
            failures.append(f"OTIO export failed in frozen bundle: {otio.status_code} {otio.text[:200]}")

        ref = client.post("/api/v3/references", json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": {"title": "smoke", "url": "https://example.com/smoke.mp4"}})
        if ref.status_code != 200:
            failures.append(f"POST /api/v3/references failed: {ref.status_code}")
        else:
            anl = client.post(f"/api/v3/references/{ref.json()['reference_id']}/analyze", json={})
            if anl.status_code != 200:
                failures.append(f"Reference analyze schema validation failed: {anl.status_code} {anl.text[:200]}")
            else:
                client.post(f"/api/v1/jobs/{anl.json()['run_id']}/cancel", json={})

    server.should_exit = True
    report["failures"] = failures
    report["ok"] = len(failures) == 0
    return report


def main() -> None:
    ap = argparse.ArgumentParser(description="NARRALUME Master Controller")
    ap.add_argument("--host", default=os.getenv("NARRALUME_HOST", "0.0.0.0"))
    ap.add_argument("--port", type=int, default=int(os.getenv("NARRALUME_PORT", "8000")))
    ap.add_argument("--no-browser", action="store_true", default=os.getenv("NARRALUME_NO_BROWSER") == "1")
    ap.add_argument("--smoke-check", action="store_true", help="Verify bundled assets & APIs and exit")
    ap.add_argument("--stop-graceful", action="store_true", help="Send graceful shutdown signal and reap child tree")
    ap.add_argument("--database", choices=["up", "down", "install", "uninstall"], help="准备、起停本机数据库，或装成系统服务")
    args, _ = ap.parse_known_args()

    if args.database:
        database = settings.database()
        {"up": database.up, "down": database.stop, "install": database.install, "uninstall": database.uninstall}[args.database]()
        return

    if args.stop_graceful:
        res = graceful_stop(args.port)
        print(json.dumps(res, ensure_ascii=False))
        sys.exit(0 if res["stopped"] else 1)

    log_file = _setup_logging()
    logger = logging.getLogger("narralume.desktop")

    static_dir = find_static_dir()
    if static_dir:
        os.environ["NARRALUME_STATIC_DIR"] = str(static_dir)

    if args.smoke_check:
        try:
            report = run_smoke_check(args.port)
        except Exception:
            report = {"ok": False, "failures": [traceback.format_exc()]}
        text = json.dumps(report, ensure_ascii=False, indent=2, default=str)
        (log_file.parent / "smoke-report.json").write_text(text, encoding="utf-8")
        logger.info("smoke-check %s", text)
        sys.exit(0 if report["ok"] else 1)

    logger.info("Starting NARRALUME Controller on %s:%s (static=%s, log=%s)", args.host, args.port, static_dir, log_file)

    if not args.no_browser:
        threading.Thread(target=_wait_and_open_browser, args=(args.port,), daemon=True).start()

    try:
        from narralume_controller.main import create_app

        app = create_app()
        uvicorn.run(app, host=args.host, port=args.port, log_level="info", log_config=None, timeout_graceful_shutdown=3)
    except Exception:
        logger.exception("NARRALUME Controller crashed on startup")
        raise


if __name__ == "__main__":
    main()
