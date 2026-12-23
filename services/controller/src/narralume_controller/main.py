"""NARRALUME · 叙光 FastAPI Master Controller Application (86 REST/SSE Contracts + SPA Hosting)."""
from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from .config import settings
from .db import SessionLocal, init_db
from .models import ProjectModel
from .routers import accounts_cloud_v2, brand_pro_v3, core_v1, lineage_export_ops_v3, nle_models_v4, ops_autonomous_v4, studio_ai_v2, studio_media_v3, system_viral_v3, v3_cluster_cognition, v3_viral_factory, workbench_v3


def _run_scheduler_tick() -> None:
    from adapters.cluster_ops import reap_stale_workers_and_leases
    from .routers.studio_ai_v2 import poll_workflow_triggers

    with SessionLocal() as db:
        reap_stale_workers_and_leases(db)
        poll_workflow_triggers(db=db)
        db.commit()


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
        version="3.7.0",
        description="86+ REST/SSE contracts, multi-agent AI Director, persistent Auto-Film DAG, unified Series→Episode→Scene→Shot→Take database, hardware route isolation & locked high-star OSS adapters.",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
    )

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
            candidate = static_path / full_path
            if full_path and candidate.is_file():
                return FileResponse(candidate)
            return FileResponse(static_path / "index.html")

    return app


app = create_app()
