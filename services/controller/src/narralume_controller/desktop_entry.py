"""Windows/Desktop One-Click Entrypoint for NarralumeController.exe (PyInstaller + Velopack).

Supports:
- Default LAN-accessible binding (`0.0.0.0:8000`) while opening local browser at `http://127.0.0.1:8000`
- Rotating file logging to `~/.narralume/logs/controller.log` so `console=False` never fails silently
- Built-in `--smoke-check` mode for mandatory post-packaging `.exe` verification in CI and on-site.
"""
from __future__ import annotations

import argparse
import json
import logging
import os
import socket
import subprocess
import sys

if os.name == "nt" and not getattr(subprocess.Popen.__init__, "_narralume_hidden", False):
    _CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    _orig_popen_init = subprocess.Popen.__init__

    def _hidden_popen_init(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        kwargs.setdefault("creationflags", 0)
        kwargs["creationflags"] |= _CREATE_NO_WINDOW
        return _orig_popen_init(self, *args, **kwargs)

    _hidden_popen_init._narralume_hidden = True  # type: ignore[attr-defined]
    subprocess.Popen.__init__ = _hidden_popen_init  # type: ignore[method-assign]
import tempfile
import threading
import time
import webbrowser
from logging.handlers import RotatingFileHandler
from pathlib import Path

import uvicorn

from narralume_controller.config import settings
from narralume_controller.paths import find_deploy_dir, find_spec_file, find_static_dir, find_vendor_dir


def _setup_logging() -> Path:
    for stream in (sys.stdout, sys.stderr):
        if stream is not None and hasattr(stream, "reconfigure"):
            try:
                stream.reconfigure(encoding="utf-8", errors="replace")
            except Exception:
                pass
    log_dir = settings.resolved_data_dir().parent / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / "controller.log"
    handlers: list[logging.Handler] = [
        RotatingFileHandler(str(log_file), maxBytes=5_000_000, backupCount=3, encoding="utf-8")
    ]
    if sys.stdout is not None:
        handlers.append(logging.StreamHandler(sys.stdout))
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
        handlers=handlers,
        force=True,
    )
    return log_file


def _init_velopack() -> None:
    try:
        import velopack  # type: ignore

        velopack.App().run()
    except Exception:
        pass


def _wait_and_open_browser(port: int) -> None:
    deadline = time.time() + 15.0
    while time.time() < deadline:
        try:
            with socket.create_connection(("127.0.0.1", port), timeout=0.5):
                webbrowser.open(f"http://127.0.0.1:{port}")
                return
        except OSError:
            time.sleep(0.35)


def run_smoke_check() -> int:
    """Verify every bundled runtime asset and core API inside the packaged executable (always isolated from user DB!)."""
    logger = logging.getLogger("narralume.smoke")
    orig_data_dir = os.environ.get("NARRALUME_DATA_DIR")
    orig_allow_temporal_dev = os.environ.get("NARRALUME_ALLOW_TEMPORAL_DEV")
    smoke_tmpdir: tempfile.TemporaryDirectory[str] | None = None
    if not orig_data_dir:
        smoke_tmpdir = tempfile.TemporaryDirectory(prefix="narralume_smoke_")
        os.environ["NARRALUME_DATA_DIR"] = str(Path(smoke_tmpdir.name) / "data")
        settings.data_dir = Path(os.environ["NARRALUME_DATA_DIR"])
    try:
        from adapters.studio_config import load_studio_settings

        _orch_cfg = dict(load_studio_settings().get("orchestrator") or {})
        prod_fallback_policy: dict[str, object] = {
            "allow_embedded_dev_fallback": bool(_orch_cfg.get("allow_embedded_dev_fallback", False)),
            "fail_loud_when_production_offline": not bool(_orch_cfg.get("allow_embedded_dev_fallback", False)),
            "temporal_address": str(_orch_cfg.get("temporal_address") or "127.0.0.1:7233"),
            "backend": str(_orch_cfg.get("backend") or "temporal"),
            "smoke_check_ephemeral_dev_override": True,
        }
    except Exception:
        prod_fallback_policy = {"allow_embedded_dev_fallback": False, "fail_loud_when_production_offline": True}
    report_path = Path(os.getenv("NARRALUME_SMOKE_REPORT") or (Path.home() / ".narralume" / "logs" / "smoke_report.json"))
    report_path.parent.mkdir(parents=True, exist_ok=True)
    failures: list[str] = []
    report: dict[str, object] = {
        "frozen": bool(getattr(sys, "frozen", False)),
        "production_fallback_policy": prod_fallback_policy,
        "ok": False,
        "failures": failures,
    }
    try:
        os.environ["NARRALUME_ALLOW_TEMPORAL_DEV"] = "1"
        from fastapi.testclient import TestClient

        from narralume_controller.main import create_app

        static_dir = find_static_dir()
        if static_dir:
            os.environ["NARRALUME_STATIC_DIR"] = str(static_dir)

        report.update(
            {
                "static_dir": str(static_dir) if static_dir else None,
                "deploy_dir": str(find_deploy_dir()) if find_deploy_dir() else None,
                "route_guard": str(find_spec_file("验收基线", "review", "route_guard.py")),
                "route_policy": str(find_spec_file("验收基线", "spec", "route_policy.json")),
                "domain_schema": str(find_spec_file("验收基线", "specialist", "domain.schema.json")),
                "vendor_screenwriting": bool(find_vendor_dir("screenwriting-skills")),
                "vendor_rea_video": bool(find_vendor_dir("rea-video")),
                "vendor_hypit": bool(find_vendor_dir("hypit")),
            }
        )

        app = create_app()
        with TestClient(app) as client:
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
                if hb.get("screenwriting_skills_count", 0) <= 0:
                    failures.append("vendor/screenwriting-skills missing in bundle")

            idx = client.get("/")
            if getattr(sys, "frozen", False) or static_dir is not None:
                if idx.status_code != 200 or "<!doctype html>" not in idx.text.lower():
                    failures.append(f"Bundled frontend SPA index.html failed (status={idx.status_code})")

            pools = client.get("/api/v3/cluster/pools")
            if pools.status_code != 200 or len(pools.json().get("pools", [])) < 3:
                failures.append(f"/api/v3/cluster/pools empty or failed: {pools.text[:200]}")

            proj = client.post("/api/v1/projects", json={"title": "打包实装验包测试", "prompt": "海边灯塔"}).json()
            pid = proj["id"]

            job = client.post("/api/v1/jobs", json={"project_id": pid, "capability": "video.generate", "params": {"prompt": "test"}})
            if job.status_code != 200:
                failures.append(f"POST /api/v1/jobs failed: {job.status_code} {job.text[:200]}")

            otio = client.post(f"/api/v1/projects/{pid}/exports", json={"format": "otio"})
            if otio.status_code != 200 or "OTIO_SCHEMA" not in otio.json().get("download_content", ""):
                failures.append(f"OTIO export failed in frozen bundle: {otio.status_code} {otio.text[:200]}")

            ref = client.post("/api/v3/references", json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": {"title": "smoke"}})
            if ref.status_code != 200:
                failures.append(f"POST /api/v3/references failed: {ref.status_code}")
            else:
                anl = client.post(f"/api/v3/references/{ref.json()['reference_id']}/analyze", json={})
                if anl.status_code != 200:
                    failures.append(f"Reference analyze schema validation failed: {anl.status_code} {anl.text[:200]}")

            # v2.0.0 Deep Frozen-Binary Verification (AI Ideate + Multi-Account + Auto-Film DAG)
            ideate = client.post(f"/api/v1/projects/{pid}/ai/ideate", json={"genre": "short_drama", "market": "CN"})
            if ideate.status_code != 200 or len(ideate.json().get("concepts", [])) < 3:
                failures.append(f"v2 AI ideate failed in frozen bundle: {ideate.status_code}")

            accts = client.get("/api/v2/accounts")
            if accts.status_code != 200 or "google_gemini" not in accts.json().get("vendors", {}):
                failures.append(f"v2 Multi-Account vault failed in frozen bundle: {accts.status_code}")

            af = client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": pid})
            if af.status_code != 200 or af.json().get("state") not in {"WAITING_APPROVAL", "RUNNING", "WAITING_DEVICE"}:
                failures.append(f"v3 Auto-Film DAG start failed in frozen bundle: {af.status_code} {af.text[:200]}")

            # v3.8.0 Deep Frozen-Binary Verification (Sole Temporal Durable DAG + Bundled @openreel/core + Disk SHA-256 Model Guard)
            dag_wf = client.post("/api/v1/workflows", json={"schema": {"nodes": [{"id": "n1", "kind": "condition", "title": "Native Temporal Smoke", "config": {"expression": "inputs.ok == True"}}]}, "version": "3.8.0"})
            if dag_wf.status_code != 200:
                failures.append(f"v3 DAG create failed in frozen bundle: {dag_wf.status_code}")
            else:
                dag_run = client.post(f"/api/v1/workflows/{dag_wf.json()['id']}/runs", json={"project_id": pid, "inputs": {"ok": True}})
                dag_body = dag_run.json() if dag_run.status_code == 200 else {}
                dag_run_id = dag_body.get("id")
                if dag_run.status_code == 200 and dag_run_id and dag_body.get("state") == "RUNNING":
                    import time as _time

                    for _ in range(40):
                        _time.sleep(0.25)
                        polled = client.get(f"/api/v1/runs/{dag_run_id}")
                        if polled.status_code == 200:
                            dag_body = polled.json()
                            if dag_body.get("state") in {"SUCCEEDED", "FAILED", "CANCELLED"}:
                                break
                n1_orch = ((dag_body.get("outputs") or {}).get("node_outputs") or {}).get("n1", {}).get("orchestrator") or {}
                wf_orch = dag_body.get("orchestrator") or dag_body.get("orchestrator_meta") or {}
                has_temporal_id = bool(n1_orch.get("temporal_run_id") or wf_orch.get("dag_temporal_run_id") or wf_orch.get("temporal_run_id"))
                if dag_run.status_code != 200 or dag_body.get("state") != "SUCCEEDED" or not has_temporal_id:
                    failures.append(f"v3 Native Temporal DAG run failed in frozen bundle: status={dag_run.status_code} orch={wf_orch or n1_orch} body={str(dag_body)[:220]}")
            mod_chk = client.post("/api/v1/models/import", json={"registered_source_id": "smoke", "revision": "v3", "sha256": "0" * 64, "files": []})
            if mod_chk.status_code != 200 or mod_chk.json().get("offline_ready") is not False:
                failures.append(f"v3 Model SHA-256 honesty guard failed in frozen bundle: {mod_chk.text[:200]}")
    except Exception as exc:
        logger.exception("Smoke check raised unhandled exception")
        failures.append(f"Unhandled exception: {type(exc).__name__}: {exc}")
    finally:
        try:
            from adapters.orchestrator_bridge import shutdown_temporal_runtime

            shutdown_temporal_runtime()
        except Exception:
            pass
        if orig_allow_temporal_dev is None:
            os.environ.pop("NARRALUME_ALLOW_TEMPORAL_DEV", None)
        else:
            os.environ["NARRALUME_ALLOW_TEMPORAL_DEV"] = orig_allow_temporal_dev
        if smoke_tmpdir is not None:
            try:
                from narralume_controller.db import engine as _db_engine

                _db_engine.dispose()
            except Exception:
                pass
            try:
                smoke_tmpdir.cleanup()
            except Exception:
                pass
            if orig_data_dir is None:
                os.environ.pop("NARRALUME_DATA_DIR", None)
                settings.data_dir = None

    report["failures"] = failures
    report["ok"] = len(failures) == 0
    payload_str = json.dumps(report, ensure_ascii=False, indent=2)
    report_path.write_text(payload_str, encoding="utf-8")
    logger.info("Smoke check finished ok=%s failures=%s", report["ok"], failures)
    if sys.stdout is not None:
        try:
            print(payload_str, flush=True)
        except Exception:
            pass
    return 0 if not failures else 1


def _resolve_default_bind_host() -> str:
    env_host = os.getenv("NARRALUME_HOST", "").strip()
    if env_host:
        return env_host
    sec_path = settings.resolved_data_dir() / "system_security.json"
    if sec_path.is_file():
        try:
            sec = json.loads(sec_path.read_text(encoding="utf-8"))
            if bool(sec.get("lan_enabled", False)):
                return "0.0.0.0"
        except Exception:
            pass
    return "127.0.0.1"


def main() -> None:
    ap = argparse.ArgumentParser(description="NARRALUME Master Controller")
    ap.add_argument("--host", default=_resolve_default_bind_host())
    ap.add_argument("--port", type=int, default=int(os.getenv("NARRALUME_PORT", "8000")))
    ap.add_argument("--no-browser", action="store_true", default=os.getenv("NARRALUME_NO_BROWSER") == "1")
    ap.add_argument("--smoke-check", action="store_true", help="Verify bundled assets & APIs and exit")
    args, _ = ap.parse_known_args()

    if not args.smoke_check:
        _init_velopack()

    log_file = _setup_logging()
    logger = logging.getLogger("narralume.desktop")

    static_dir = find_static_dir()
    if static_dir:
        os.environ["NARRALUME_STATIC_DIR"] = str(static_dir)

    if args.smoke_check:
        sys.exit(run_smoke_check())

    logger.info("Starting NARRALUME Controller on %s:%s (static=%s, log=%s)", args.host, args.port, static_dir, log_file)

    if not args.no_browser:
        threading.Thread(target=_wait_and_open_browser, args=(args.port,), daemon=True).start()

    try:
        from narralume_controller.main import create_app

        app = create_app()
        uvicorn.run(app, host=args.host, port=args.port, log_level="info", log_config=None)
    except Exception:
        logger.exception("NARRALUME Controller crashed on startup")
        raise


if __name__ == "__main__":
    main()
