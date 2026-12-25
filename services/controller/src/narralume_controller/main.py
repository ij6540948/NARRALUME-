"""NARRALUME · 叙光 FastAPI Master Controller Application (86 REST/SSE Contracts + SPA Hosting)."""
from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import Depends, FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import production, viral
from .config import settings
from .db import init_db
from .helpers import load_config, start_mdns_advertiser, stop_mdns_advertiser
from .routers import assist, backup, blind, canvas, cast, chapters, clips, continuity, core_v1, desk, flows, library, models_ops, ops, publish, rough, shelf, sound, toolbox, touchup, v3_cluster_cognition, v3_viral_factory, voice, wave3_ops
from .worker_auth import lan_guard


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    settings.current_pairing_code()  # 同一台电脑上的执行服务一启动就要读它
    if os.getenv("NARRALUME_DISABLE_MDNS", "") != "1":
        with suppress(OSError):
            start_mdns_advertiser(settings.port, "1.0.0")
    temporal = asyncio.create_task(production.orchestrator.serve([*production.ACTIVITIES, viral.watch_trends, touchup.translate_film, touchup.hand_words], load_config("backup.json")["hour"], load_config("viral.json")["watch"]))
    yield
    stop_mdns_advertiser()
    temporal.cancel()
    with suppress(asyncio.CancelledError):
        await temporal


def create_app() -> FastAPI:
    app = FastAPI(
        title="NARRALUME · 叙光 Master Controller",
        version="1.0.0",
        description="86 REST/SSE contracts, unified Series→Episode→Scene→Shot→Take database, hardware route isolation & locked high-star OSS adapters.",
        lifespan=lifespan,
        dependencies=[Depends(lan_guard)],
    )

    app.include_router(desk.router)
    app.include_router(backup.router)
    app.include_router(assist.router)
    app.include_router(continuity.router)
    app.include_router(chapters.router)
    app.include_router(clips.router)
    app.include_router(touchup.router)
    app.include_router(rough.router)
    app.include_router(blind.router)
    app.include_router(publish.router)
    app.include_router(sound.router)
    app.include_router(library.router)
    app.include_router(shelf.router)
    app.include_router(core_v1.router)
    app.include_router(canvas.router)
    app.include_router(flows.router)
    app.include_router(cast.router)
    app.include_router(toolbox.router)
    app.include_router(v3_cluster_cognition.router)
    app.include_router(v3_viral_factory.router)
    app.include_router(v3_viral_factory.eyes_router)
    app.include_router(voice.router)
    app.include_router(ops.router)
    app.include_router(models_ops.router)
    app.include_router(wave3_ops.router)

    from .paths import find_static_dir

    static_dir_str = os.getenv("NARRALUME_STATIC_DIR") or settings.static_dir
    static_path = Path(static_dir_str) if static_dir_str else find_static_dir()
    if static_path and static_path.is_dir():
        assets_dir = static_path / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="web-assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa(full_path: str):
            candidate = (static_path / full_path).resolve()
            if full_path and candidate.is_relative_to(static_path.resolve()) and candidate.is_file():
                return FileResponse(candidate)
            page = "editor/index.html" if full_path.rstrip("/") == "editor" else "index.html"
            return FileResponse(static_path / page)

    return app


app = create_app()
