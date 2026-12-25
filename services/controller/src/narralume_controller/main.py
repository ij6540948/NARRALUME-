"""NARRALUME · 叙光 FastAPI Master Controller Application (86 REST/SSE Contracts + SPA Hosting)."""
from __future__ import annotations

import asyncio
import os
import time
from contextlib import asynccontextmanager, suppress
from pathlib import Path

from fastapi import Depends, FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from . import db as dbm
from . import inbox_watch, production, series_activities, storage_gc, viral
from .config import settings
from .db import init_db
from .helpers import configure_logging, load_config, start_mdns_advertiser, stop_mdns_advertiser
from .routers import assist, backup, blind, canvas, cast, chapters, clips, color_motion, continuity, core_v1, desk, flows, hypit_ops, library, models_ops, ops, publish, rough, s3_commercial, series_ops, shelf, sound, stock, studio_ext, toolbox, touchup, tus_upload, v3_cluster_cognition, v3_viral_factory, voice, wave3_ops
from .worker_auth import lan_guard

log = configure_logging()


async def _on_inbox_file(event_id: str, path: Path) -> dict[str, object]:
    def _record() -> dict[str, object]:
        size = path.stat().st_size if path.is_file() else 0
        with dbm.SessionLocal() as db:
            return flows.accept_trigger_event(
                db,
                event_id,
                source="inbox",
                payload={"filename": path.name, "path": str(path), "size": size},
            )

    return await asyncio.to_thread(_record)


async def _bg_storage_gc_loop(stop_event: asyncio.Event) -> None:
    """Periodic disk quota monitor + low-frequency safe GC sweep/quarantine purge."""
    cfg = load_config("storage.json")
    gc_cfg = cfg.get("gc") or {}
    default_minutes = float(gc_cfg.get("interval_minutes") or 60)
    interval_s = max(0.05, float(os.getenv("NARRALUME_BG_GC_INTERVAL_SECONDS") or (default_minutes * 60.0)))
    safe_gc_hours = float(gc_cfg.get("safe_gc_interval_hours") or 6.0)
    safe_gc_interval_s = max(0.05, float(os.getenv("NARRALUME_BG_SAFE_GC_INTERVAL_SECONDS") or (safe_gc_hours * 3600.0)))
    last_safe_gc = time.monotonic()
    while not stop_event.is_set():
        try:
            with suppress(TimeoutError):
                await asyncio.wait_for(stop_event.wait(), timeout=interval_s)
            if stop_event.is_set():
                break

            run_safe_now = (time.monotonic() - last_safe_gc) >= safe_gc_interval_s

            def _check_once() -> list[str]:
                with dbm.SessionLocal() as db:
                    res = storage_gc.run_periodic_disk_check(db)
                    if run_safe_now:
                        try:
                            storage_gc.run_safe_gc(db)
                            db.commit()
                        except Exception as safe_exc:
                            db.rollback()
                            log.warning("storage_safe_gc_periodic_failed", error=str(safe_exc))
                    return list(res.get("released_job_ids") or [])

            released_ids = await asyncio.to_thread(_check_once)
            if run_safe_now:
                last_safe_gc = time.monotonic()
            for jid in released_ids:
                with dbm.SessionLocal() as db:
                    job = db.get(production.JobModel, jid)
                    if job is not None and job.state in {"queued", "WAITING_DEVICE"}:
                        try:
                            await production.launch_job(db, job)
                        except Exception as launch_exc:
                            log.warning("storage_gc_relaunch_deferred", job_id=jid, error=str(launch_exc))
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            log.warning("storage_gc_periodic_check_failed", error=str(exc))


@asynccontextmanager
async def lifespan(_app: FastAPI):
    configure_logging()
    init_db()
    settings.current_pairing_code()  # 同一台电脑上的执行服务一启动就要读它
    if os.getenv("NARRALUME_DISABLE_MDNS", "") != "1":
        with suppress(OSError):
            start_mdns_advertiser(settings.port, "1.0.0")
    temporal = asyncio.create_task(production.orchestrator.serve([*production.ACTIVITIES, *series_activities.SERIES_ACTIVITIES, viral.watch_trends, touchup.translate_film, touchup.hand_words], load_config("backup.json")["hour"], load_config("viral.json")["watch"]))
    inbox_stop = asyncio.Event()
    inbox_task: asyncio.Task | None = None
    if os.getenv("NARRALUME_DISABLE_INBOX_WATCH", "") != "1":
        inbox_dir = settings.resolved_data_dir() / "inbox"
        inbox_task = asyncio.create_task(
            inbox_watch.collect_stable_inbox_events(
                inbox_dir,
                stop_event=inbox_stop,
                on_event=_on_inbox_file,
                force_polling=os.getenv("NARRALUME_INBOX_FORCE_POLLING", "") == "1",
            )
        )
    gc_stop = asyncio.Event()
    gc_task: asyncio.Task | None = None
    if os.getenv("NARRALUME_DISABLE_BG_GC", "") != "1":
        gc_task = asyncio.create_task(_bg_storage_gc_loop(gc_stop))
    try:
        yield
    finally:
        stop_mdns_advertiser()
        inbox_stop.set()
        gc_stop.set()
        for task in (inbox_task, gc_task, temporal):
            if task is not None:
                task.cancel()
                with suppress(asyncio.CancelledError):
                    await task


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
    app.include_router(hypit_ops.router)
    app.include_router(series_ops.router)
    app.include_router(tus_upload.router)
    app.include_router(color_motion.router)
    app.include_router(stock.router)
    app.include_router(canvas.router)
    app.include_router(flows.router)
    app.include_router(cast.router)
    app.include_router(toolbox.router)
    app.include_router(v3_cluster_cognition.router)
    app.include_router(s3_commercial.router)
    app.include_router(v3_viral_factory.router)
    app.include_router(v3_viral_factory.eyes_router)
    app.include_router(voice.router)
    app.include_router(ops.router)
    app.include_router(models_ops.router)
    app.include_router(wave3_ops.router)
    app.include_router(studio_ext.router)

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
