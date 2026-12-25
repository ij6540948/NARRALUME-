"""NARRALUME · 叙光 FastAPI Master Controller Application (86 REST/SSE Contracts + SPA Hosting)."""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import subprocess
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path

if os.name == "nt" and not getattr(subprocess.Popen.__init__, "_narralume_hidden", False):
    _CREATE_NO_WINDOW = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
    _orig_popen_init = subprocess.Popen.__init__

    def _hidden_popen_init(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        kwargs.setdefault("creationflags", 0)
        kwargs["creationflags"] |= _CREATE_NO_WINDOW
        return _orig_popen_init(self, *args, **kwargs)

    _hidden_popen_init._narralume_hidden = True  # type: ignore[attr-defined]
    subprocess.Popen.__init__ = _hidden_popen_init  # type: ignore[method-assign]

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy import select

from .config import settings
from .db import SessionLocal, init_db
from .models import IdempotencyModel, LanSessionModel, PairingTokenModel, ProjectModel, WorkerModel, WorkflowRunModel
from .routers import accounts_cloud_v2, brand_pro_v3, core_v1, lineage_export_ops_v3, nle_models_v4, ops_autonomous_v4, previs_reinforce_v6, reinforce_v6, series_automation_v5, studio_ai_v2, studio_media_v3, system_viral_v3, v3_cluster_cognition, v3_viral_factory, workbench_v3


def _poll_unattended_overnight_batches(db) -> int:
    """Execute scheduled unattended overnight batch queues atomically via unified durable Temporal/Prefect orchestration."""
    from adapters.orchestrator_bridge import execute_step_via_temporal

    fp = settings.resolved_data_dir() / "unattended_batches.json"
    if not fp.is_file():
        return 0
    try:
        data = json.loads(fp.read_text(encoding="utf-8"))
        items = list(data.get("items") or [])
    except Exception:
        return 0
    now_local = datetime.now()
    today_key = now_local.strftime("%Y-%m-%d")
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    max_live_temp = max(
        (float((w.metrics or {}).get("gpu_temp_c") or (w.metrics or {}).get("temp_celsius") or (w.metrics or {}).get("temp_c") or 0.0) for w in video_workers),
        default=0.0,
    )
    dirty = False
    launched = 0
    for batch in items:
        if not batch.get("enabled") or batch.get("last_run_date") == today_key:
            continue
        if int(batch.get("start_hour_local", 23)) != now_local.hour:
            continue
        if video_workers and max_live_temp >= float(batch.get("max_gpu_temp_c", 82)):
            continue
        run_ids: list[str] = []
        for pid in list(batch.get("project_ids") or [])[:12]:
            idem_key = f"overnight:{batch.get('id')}:{today_key}:{pid}"
            if db.get(IdempotencyModel, idem_key) is not None:
                continue
            proj = db.get(ProjectModel, str(pid))
            if not proj:
                continue
            run = WorkflowRunModel(
                workflow_id="auto-film-v1",
                project_id=proj.id,
                version="1.0.0",
                state="RUNNING",
                inputs={"auto_approve": True, "unattended_batch_id": batch.get("id"), "allow_template_draft": bool(batch.get("allow_template_draft", False)), "auto_export_master": bool(batch.get("auto_export_master", True))},
                budget={"gpu_seconds": 900, "retries": int(batch.get("max_retries_per_shot", 2))},
                steps=[],
                logs=[{"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"夜间无人值守批跑 `{batch.get('name')}` 经统一编排自动启动"}],
                outputs={},
                orchestrator_meta={"engine": "temporal_unattended_batch", "batch_id": batch.get("id"), "unified_execution": True},
            )
            db.add(run)
            db.add(IdempotencyModel(key=idem_key, request_hash=hashlib.sha256(idem_key.encode("utf-8")).hexdigest(), response_body={"run_id": run.id}))
            db.commit()
            pre_out, tr_pre = execute_step_via_temporal(run.id, "auto_preproduction", "cognition.script", {"project_id": proj.id, "workflow_id": "auto-film-v1", "workflow_run_id": run.id}, "autofilm.preproduction")
            db.expire_all()
            run = db.get(WorkflowRunModel, run.id) or run
            traces = [tr_pre]
            if run.state != "WAITING_AI_HANDOFF":
                _, tr_disp = execute_step_via_temporal(run.id, "auto_dispatch_jobs", "video.generate", {"project_id": proj.id, "workflow_id": "auto-film-v1", "workflow_run_id": run.id}, "autofilm.dispatch_jobs")
                traces.append(tr_disp)
                db.expire_all()
                run = db.get(WorkflowRunModel, run.id) or run
            run.orchestrator_meta = {**(run.orchestrator_meta or {}), "step_traces": traces, "unified_execution": True}
            db.commit()
            run_ids.append(run.id)
            launched += 1
        batch["last_run_date"] = today_key
        batch["last_run_ids"] = run_ids
        batch["status"] = "dispatched" if run_ids else "idle_no_projects"
        dirty = True
    if dirty:
        fp.write_text(json.dumps({"items": items}, ensure_ascii=False, indent=2), encoding="utf-8")
    return launched


def _run_scheduler_tick() -> None:
    from adapters.cluster_ops import reap_stale_workers_and_leases
    from .routers.studio_ai_v2 import poll_workflow_triggers

    with SessionLocal() as db:
        reap_stale_workers_and_leases(db)
        poll_workflow_triggers(db=db)
        _poll_unattended_overnight_batches(db)
        db.commit()


def _run_publish_monitor_tick() -> None:
    from adapters.publish_monitor import migrate_legacy_json_monitors, poll_due_publish_monitors_db

    with SessionLocal() as db:
        migrate_legacy_json_monitors(db, settings.resolved_data_dir())
        poll_due_publish_monitors_db(db)
        db.commit()


async def _background_scheduler_loop(stop_event: asyncio.Event) -> None:
    """Fast local DB daemon polling cron/file_watch triggers & reaping stale worker leases (isolated from external HTTP)."""
    interval = max(2.0, float(os.getenv("NARRALUME_SCHEDULER_INTERVAL_S", "15.0")))
    while not stop_event.is_set():
        try:
            await asyncio.to_thread(_run_scheduler_tick)
        except Exception:
            pass
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval)
        except asyncio.TimeoutError:
            continue


async def _publish_monitor_loop(stop_event: asyncio.Event) -> None:
    """Isolated external-network polling loop for user-enrolled publish monitors so network stalls never block leases."""
    interval = max(15.0, float(os.getenv("NARRALUME_MONITOR_INTERVAL_S", "60.0")))
    while not stop_event.is_set():
        try:
            await asyncio.to_thread(_run_publish_monitor_tick)
        except Exception:
            pass
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=interval)
        except asyncio.TimeoutError:
            continue


def _seed_initial_projects_if_empty() -> None:
    """Seed clean showcase-ready starter projects only on first launch of an empty DB."""
    if os.getenv("NARRALUME_NO_SEED") == "1":
        return
    with SessionLocal() as db:
        if db.query(ProjectModel).count() > 0:
            return
        from .routers.core_v1 import ProjectCreateReq, create_project

        starters = [
            ("海岸尽头的光", "一位女孩在海岸寻找失落的灯塔，在冷调海风与晚霞之间重拾记忆的光束。", "guided"),
            ("山谷的回声", "清晨薄雾笼罩群山，记录一场跨越季节的自然纪实短片。", "assisted"),
            ("城市之间", "黄昏的跨江天际线与穿梭人群，呈现现代都市的细腻切片。", "manual"),
        ]
        for title, prompt, mode in starters:
            create_project(ProjectCreateReq(title=title, prompt=prompt, active_mode=mode), db=db)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    _seed_initial_projects_if_empty()
    stop_event = asyncio.Event()
    sched_task = None
    monitor_task = None
    if os.getenv("NARRALUME_DISABLE_SCHEDULER") != "1":
        sched_task = asyncio.create_task(_background_scheduler_loop(stop_event))
        monitor_task = asyncio.create_task(_publish_monitor_loop(stop_event))
    try:
        yield
    finally:
        stop_event.set()
        for t in (sched_task, monitor_task):
            if t is not None:
                t.cancel()
                try:
                    await t
                except BaseException:
                    pass


def create_app() -> FastAPI:
    app = FastAPI(
        title="NARRALUME · 叙光 Master Controller",
        version="3.8.0",
        description="86+ REST/SSE contracts, multi-agent AI Director, persistent Auto-Film DAG, unified Series→Episode→Scene→Shot→Take database, hardware route isolation & locked high-star OSS adapters.",
        lifespan=lifespan,
    )

    @app.exception_handler(RuntimeError)
    async def _handle_infra_runtime_error(_request: Request, exc: RuntimeError):
        msg = str(exc)
        if "VAULT_UNAVAILABLE" in msg:
            return JSONResponse(status_code=503, content={"detail": {"code": "VAULT_UNAVAILABLE", "message": msg}})
        if "TEMPORAL_UNAVAILABLE" in msg or "Temporal 服务不可达" in msg:
            return JSONResponse(status_code=503, content={"detail": {"code": "TEMPORAL_UNAVAILABLE", "message": msg}})
        raise exc

    from adapters.studio_config import load_studio_settings

    sec_cfg = dict(load_studio_settings().get("security") or {})
    allowed_origins = list(sec_cfg.get("allowed_cors_origins") or ["http://127.0.0.1:8000", "http://localhost:8000", "http://127.0.0.1:5173", "http://localhost:5173"])

    app.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    def _is_worker_allowed_route(method: str, path: str) -> bool:
        if path in {"/api/v1/health", "/api/v1/pairing/redeem", "/api/v3/cluster/qualifications", "/api/v1/analytics/benchmarks"}:
            return True
        if path.startswith("/api/v1/workers/") or path.startswith("/api/v1/assets/uploads"):
            return True
        if method == "GET" and path.startswith("/api/v1/assets/") and path.endswith("/content"):
            return True
        if method == "POST" and path.startswith("/api/v1/jobs/") and path.endswith("/preview-frame"):
            return True
        return False

    def _is_viewer_forbidden_read(path: str) -> bool:
        return (
            path.startswith("/api/v2/accounts")
            or path.startswith("/api/v1/system/security")
            or path.startswith("/api/v1/lan-sessions")
            or path.startswith("/api/v1/pairing/")
        )

    @app.middleware("http")
    async def lan_security_and_csrf_guard(request: Request, call_next):
        client_host = (request.client.host if request.client else "") or ""
        is_loopback = client_host in {"127.0.0.1", "::1", "localhost", "testclient", ""}
        path = request.url.path
        method = request.method.upper()
        is_api = path.startswith("/api/")

        sec_path = settings.resolved_data_dir() / "system_security.json"
        sec_state = {"lan_session_required": True, "csrf_guard_enabled": True}
        if sec_path.is_file():
            try:
                sec_state.update(json.loads(sec_path.read_text(encoding="utf-8")))
            except Exception:
                pass

        auth_hdr = request.headers.get("authorization") or ""
        bearer_tok = auth_hdr[7:].strip() if auth_hdr.lower().startswith("bearer ") else ""
        cookie_tok = (request.cookies.get("narralume_lan_session") or "").strip()
        presented_tok = bearer_tok or cookie_tok
        auth_via_cookie = bool(cookie_tok and not bearer_tok)

        # Always resolve explicit credentials even on loopback so worker/viewer tokens cannot escalate privileges!
        principal_role: str | None = "host_owner" if (is_loopback and not presented_tok) else None
        if presented_tok and is_api:
            tsha = hashlib.sha256(presented_tok.encode("utf-8")).hexdigest()
            now_utc = datetime.now(timezone.utc)
            with SessionLocal() as db:
                lsess = db.scalar(select(LanSessionModel).where(LanSessionModel.token_sha256 == tsha, LanSessionModel.revoked.is_(False)))
                if lsess is not None:
                    exp = lsess.expires_at if lsess.expires_at.tzinfo else lsess.expires_at.replace(tzinfo=timezone.utc)
                    if exp > now_utc:
                        principal_role = lsess.role
                        lsess.last_used_at = now_utc
                        db.commit()
                if principal_role is None:
                    wtok = db.scalar(select(PairingTokenModel).where(PairingTokenModel.token_sha256 == tsha, PairingTokenModel.revoked.is_(False)))
                    if wtok is not None:
                        principal_role = "worker"

        request.state.auth_role = principal_role or "anonymous"

        # 1. Enforce strict CSRF / Origin guard on mutating API calls (even for authenticated cookies!)
        if is_api and method in {"POST", "PUT", "PATCH", "DELETE"} and path not in {"/api/v1/pairing/redeem", "/api/v1/lan-sessions/exchange"} and sec_state.get("csrf_guard_enabled", True):
            origin = (request.headers.get("origin") or "").rstrip("/")
            host_hdr = (request.headers.get("host") or "").strip()
            same_origin = bool(origin and host_hdr and origin in {f"http://{host_hdr}", f"https://{host_hdr}"})
            if origin and not same_origin and origin not in allowed_origins:
                if auth_via_cookie or not (request.headers.get("x-narralume-csrf") or bearer_tok):
                    return JSONResponse(status_code=403, content={"detail": {"code": "csrf_origin_blocked", "message": f"CSRF 防护已拦截未授权跨站来源: {origin}"}})

        # 2. Enforce worker & viewer token scope everywhere (prevents privilege escalation on both LAN & loopback)
        if is_api and principal_role == "worker" and not _is_worker_allowed_route(method, path):
            return JSONResponse(status_code=403, content={"detail": {"code": "worker_scope_forbidden", "message": "Worker 算力凭证无权访问主控管理或创作接口"}})
        if is_api and principal_role == "viewer":
            if method not in {"GET", "HEAD", "OPTIONS"} and path != "/api/v1/lan-sessions/logout":
                return JSONResponse(status_code=403, content={"detail": {"code": "viewer_scope_forbidden", "message": "只读访客会话禁止执行写入或控制操作"}})
            if _is_viewer_forbidden_read(path):
                return JSONResponse(status_code=403, content={"detail": {"code": "viewer_scope_forbidden", "message": "只读访客会话无权读取安全配置或订阅凭据"}})

        # 3. Require valid scoped authentication on non-loopback LAN clients
        if is_api and not is_loopback and sec_state.get("lan_session_required", True):
            public_lan_paths = {"/api/v1/health", "/api/v1/pairing/redeem", "/api/v1/lan-sessions/exchange", "/api/v1/lan-sessions/logout"}
            if path not in public_lan_paths and principal_role is None:
                if path.startswith("/api/v1/workers/"):
                    return JSONResponse(status_code=401, content={"detail": {"code": "worker_auth_required", "message": "局域网 Worker 必须携带配对签发的有效 Bearer Token"}})
                return JSONResponse(status_code=401, content={"detail": {"code": "lan_auth_required", "message": "局域网设备访问主控需先通过主控本机签发的会话配对授权"}})

        return await call_next(request)

    app.include_router(core_v1.router)
    app.include_router(studio_ai_v2.router)
    app.include_router(accounts_cloud_v2.router)
    app.include_router(v3_cluster_cognition.router)
    app.include_router(v3_viral_factory.router)
    app.include_router(workbench_v3.router)
    app.include_router(studio_media_v3.router)
    app.include_router(series_automation_v5.router)
    app.include_router(brand_pro_v3.router)
    app.include_router(lineage_export_ops_v3.router)
    app.include_router(system_viral_v3.router)
    app.include_router(nle_models_v4.router)
    app.include_router(ops_autonomous_v4.router)
    app.include_router(reinforce_v6.router)
    app.include_router(previs_reinforce_v6.router)

    from .paths import find_openreel_static_dir, find_static_dir

    openreel_dir = find_openreel_static_dir()
    if openreel_dir and openreel_dir.is_dir():
        app.mount("/openreel-studio", StaticFiles(directory=str(openreel_dir), html=True), name="openreel-studio")

    static_dir_str = os.getenv("NARRALUME_STATIC_DIR") or settings.static_dir
    static_path = Path(static_dir_str) if static_dir_str else find_static_dir()
    if static_path and static_path.is_dir():
        assets_dir = static_path / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="web-assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa(full_path: str):
            root_resolved = static_path.resolve()
            if full_path:
                try:
                    candidate = (root_resolved / full_path).resolve()
                    if candidate.is_relative_to(root_resolved) and candidate.is_file():
                        return FileResponse(candidate)
                except Exception:
                    pass
            return FileResponse(root_resolved / "index.html")

    return app


app = create_app()
