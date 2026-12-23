"""NARRALUME · 叙光 FastAPI Master Controller Application (86 REST/SSE Contracts + SPA Hosting)."""
from __future__ import annotations

import asyncio
import os
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import production
from .config import settings
from .db import init_db
from .routers import core_v1, v3_cluster_cognition, v3_viral_factory


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    temporal = asyncio.create_task(production.orchestrator.serve(production.ACTIVITIES))
    yield
    temporal.cancel()
    with suppress(asyncio.CancelledError):
        await temporal


def create_app() -> FastAPI:
    app = FastAPI(
        title="NARRALUME · 叙光 Master Controller",
        version="1.0.0",
        description="86 REST/SSE contracts, unified Series→Episode→Scene→Shot→Take database, hardware route isolation & locked high-star OSS adapters.",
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
    app.include_router(v3_cluster_cognition.router)
    app.include_router(v3_viral_factory.router)

    from .paths import find_static_dir

    static_dir_str = os.getenv("NARRALUME_STATIC_DIR") or settings.static_dir
    static_path = Path(static_dir_str) if static_dir_str else find_static_dir()
    if static_path and static_path.is_dir():
        assets_dir = static_path / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="web-assets")

        @app.get("/{full_path:path}", include_in_schema=False)
        def serve_spa(full_path: str):
            candidate = static_path / full_path
            if full_path and candidate.is_file():
                return FileResponse(candidate)
            return FileResponse(static_path / "index.html")

    return app


app = create_app()
