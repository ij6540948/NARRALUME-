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
from .models import PairingTokenModel, ProjectModel, WorkerModel, WorkflowRunModel
from .routers import accounts_cloud_v2, brand_pro_v3, core_v1, lineage_export_ops_v3, nle_models_v4, ops_autonomous_v4, studio_ai_v2, studio_media_v3, system_viral_v3, v3_cluster_cognition, v3_viral_factory, workbench_v3


def _poll_unattended_overnight_batches(db) -> int:
    """Execute scheduled unattended overnight batch queues when local hour & GPU thermal guard match."""
    from adapters.auto_pipeline import dispatch_auto_generation_jobs, execute_auto_preproduction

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
        (float((w.metrics or {}).get("gpu_temp_c") or (w.metrics or {}).get("temp_c") or 0.0) for w in video_workers),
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
            proj = db.get(ProjectModel, str(pid))
            if not proj:
                continue
            run = WorkflowRunModel(
                workflow_id="auto-film-v1",
                project_id=proj.id,
                version="1.0.0",
                state="RUNNING",
                inputs={"auto_approve": True, "unattended_batch_id": batch.get("id"), "auto_export_master": bool(batch.get("auto_export_master", True))},
                budget={"gpu_seconds": 900, "retries": int(batch.get("max_retries_per_shot", 2))},
                steps=[],
                logs=[{"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"夜间无人值守批跑 `{batch.get('name')}` 自动启动"}],
                outputs={},
                orchestrator_meta={"engine": "unattended_batch_scheduler", "batch_id": batch.get("id")},
            )
            db.add(run)
            db.flush()
            run.steps = execute_auto_preproduction(db, proj, run)
            dispatch_auto_generation_jobs(db, proj, run)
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
    from adapters.publish_monitor import poll_due_publish_monitors
    from .routers.studio_ai_v2 import poll_workflow_triggers

    with SessionLocal() as db:
        reap_stale_workers_and_leases(db)
        poll_workflow_triggers(db=db)
        _poll_unattended_overnight_batches(db)
        db.commit()
    try:
        poll_due_publish_monitors(settings.resolved_data_dir())
    except Exception:
        pass


async def _background_scheduler_loop(stop_event: asyncio.Event) -> None:
    """Real background daemon polling due cron/file_watch DAG triggers & reaping stale worker leases off the event loop."""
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
    if os.getenv("NARRALUME_DISABLE_SCHEDULER") != "1":
        sched_task = asyncio.create_task(_background_scheduler_loop(stop_event))
    try:
        yield
    finally:
        stop_event.set()
        if sched_task is not None:
            sched_task.cancel()
            try:
                await sched_task
            except BaseException:
                pass


def create_app() -> FastAPI:
    app = FastAPI(
        title="NARRALUME · 叙光 Master Controller",
        version="3.8.0",
        description="86+ REST/SSE contracts, multi-agent AI Director, persistent Auto-Film DAG, unified Series→Episode→Scene→Shot→Take database, hardware route isolation & locked high-star OSS adapters.",
        lifespan=lifespan,
    )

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

    @app.middleware("http")
    async def lan_security_and_csrf_guard(request: Request, call_next):
        client_host = (request.client.host if request.client else "") or ""
        if client_host not in {"127.0.0.1", "::1", "localhost", "testclient", ""}:
            sec_path = settings.resolved_data_dir() / "system_security.json"
            sec_state = {"lan_session_required": True, "csrf_guard_enabled": True}
            if sec_path.is_file():
                try:
                    sec_state.update(json.loads(sec_path.read_text(encoding="utf-8")))
                except Exception:
                    pass
            path = request.url.path
            if path.startswith("/api/v1/workers/") and bool(sec_cfg.get("enforce_worker_bearer_on_lan", True)) and sec_state.get("lan_session_required", True):
                auth = request.headers.get("authorization") or ""
                token = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
                if not token:
                    return JSONResponse(status_code=401, content={"detail": {"code": "worker_auth_required", "message": "局域网 Worker 必须携带配对签发的 Bearer Token"}})
                tsha = hashlib.sha256(token.encode("utf-8")).hexdigest()
                with SessionLocal() as db:
                    tok = db.scalar(select(PairingTokenModel).where(PairingTokenModel.token_sha256 == tsha, PairingTokenModel.revoked.is_(False)))
                if tok is None:
                    return JSONResponse(status_code=401, content={"detail": {"code": "invalid_worker_token", "message": "无效或已吊销的 Worker Token"}})
            elif request.method in {"POST", "PUT", "PATCH", "DELETE"} and not path.startswith("/api/v1/pairing/") and sec_state.get("csrf_guard_enabled", True):
                origin = (request.headers.get("origin") or "").rstrip("/")
                host_hdr = (request.headers.get("host") or "").strip()
                same_origin = bool(origin and host_hdr and origin in {f"http://{host_hdr}", f"https://{host_hdr}"})
                has_csrf = bool(request.headers.get("x-narralume-csrf") or request.headers.get("authorization"))
                if origin and not same_origin and origin not in allowed_origins and not has_csrf:
                    return JSONResponse(status_code=403, content={"detail": {"code": "csrf_origin_blocked", "message": f"CSRF 防护已拦截未授权跨站来源: {origin}"}})
        return await call_next(request)

    app.include_router(core_v1.router)
    app.include_router(studio_ai_v2.router)
    app.include_router(accounts_cloud_v2.router)
    app.include_router(v3_cluster_cognition.router)
    app.include_router(v3_viral_factory.router)
    app.include_router(workbench_v3.router)
    app.include_router(studio_media_v3.router)
    app.include_router(brand_pro_v3.router)
    app.include_router(lineage_export_ops_v3.router)
    app.include_router(system_viral_v3.router)
    app.include_router(nle_models_v4.router)
    app.include_router(ops_autonomous_v4.router)

    from .paths import find_static_dir

    static_dir_str = os.getenv("NARRALUME_STATIC_DIR") or settings.static_dir
    static_path = Path(static_dir_str) if static_dir_str else find_static_dir()
    if static_path and static_path.is_dir():
        assets_dir = static_path / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="web-assets")
        media_dir = static_path / "media"
        if media_dir.is_dir():
            app.mount("/media", StaticFiles(directory=str(media_dir)), name="web-media")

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
