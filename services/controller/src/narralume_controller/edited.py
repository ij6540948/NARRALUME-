"""剪辑台里剪过的片子，导出要和看到的一样：先由剪辑器自己的导出把整条片子画出来，再交给合成引擎出各种格式。"""
from __future__ import annotations

import asyncio
import os
import re
import uuid
from contextlib import suppress
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from playwright.async_api import ConsoleMessage, Error as BrowserError, Page, Request, Response, async_playwright
from sqlalchemy import select
from sqlalchemy.orm import Session
from temporalio import activity
from temporalio.exceptions import ApplicationError

from adapters.media_engine import probe_media
from adapters.mlt_project import MltProject

from . import db as dbm
from . import production
from .config import settings
from .helpers import canonical_sha256, emit_event
from .models import AssetModel, JobModel, ProjectModel, RevisionModel, ShotModel, TakeModel, UploadSessionModel

ORIGIN = "edited"
_one_at_a_time = asyncio.Lock()


def as_edited(timeline: dict[str, Any], config: dict[str, Any], preset: str, plan: dict[str, Any], frame: tuple[int, int]) -> tuple[dict[str, Any], dict[str, Any]]:
    """合成时只用画好的那一条；另外记下让剪辑器画什么、画多大。"""
    chosen, fps = config["presets"][preset], timeline["fps"]
    order: dict[str, Any] = {
        "timeline": timeline,
        "frame": dict(zip(("width", "height"), frame)),
        "settings": {**config["edited"], "width": chosen["width"], "height": chosen["height"]},
        "encoder": config["edited_encoder"],
    }
    at, length = plan.get("frame"), plan["total_frames"]
    second = fps["den"] / fps["num"]
    if at is not None:  # 只要一张画面，就只画那一刻
        order["range"], length = {"startTime": at * second, "endTime": (at + 1) * second}, 1
    elif rf := plan.get("range_frames"):
        order["range"] = {"startTime": rf["in"] * second, "endTime": (rf["out"] + 1) * second}
        length = max(1, int(rf["out"]) - int(rf["in"]) + 1)
    clip = {"id": ORIGIN, "asset_id": ORIGIN, "timeline_start_frame": 0, "timeline_duration_frames": length}
    whole = MltProject({"fps": fps, "color_config": timeline.get("color_config"), "tracks": [{"id": "V1", "kind": "video", "clips": [clip]}]}, config, preset, {ORIGIN: "video/mp4"}).build()
    base = {k: v for k, v in plan.items() if k != "range_frames"}
    return {**base, **whole, "srt": plan["srt"], **({"frame": 0} if at is not None else {})}, order


def _drawn(db: Session, project_id: str, digest: str) -> AssetModel | None:
    """同一条时间线、同样大小已经画过，几种格式共用。"""
    return next((a for a in db.scalars(select(AssetModel).where(AssetModel.project_id == project_id)) if (a.source or {}).get("origin") == ORIGIN and a.source["order"] == digest), None)


def _clear(db: Session, project_id: str) -> None:
    """时间线改过以后，之前画的那些没有任务、成片或历史版本还要用的就清掉，不占硬盘。"""
    busy = {
        i
        for j in db.scalars(select(JobModel).where(JobModel.state.in_(production.ACTIVE_JOB_STATES)))
        for i in [*(j.input_assets or []), *(j.outputs or [])]
    }
    proj = db.get(ProjectModel, project_id)
    if proj and (film_id := ((proj.settings or {}).get("film") or {}).get("asset_id")):
        busy.add(film_id)
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)):
        busy.update(shot.ref_asset_ids or [])
    for take in db.scalars(select(TakeModel).join(ShotModel).where(ShotModel.project_id == project_id)):
        busy.update(take.output_asset_ids or [])
    rev_blobs = [str(r.snapshot) for r in db.scalars(select(RevisionModel).where(RevisionModel.project_id == project_id))]
    files = []
    for old in db.scalars(select(AssetModel).where(AssetModel.project_id == project_id)).all():
        if (old.source or {}).get("origin") == ORIGIN and old.id not in busy and not any(old.id in blob for blob in rev_blobs):
            files.append(old.sha256)
            db.delete(old)
    db.commit()
    if files:
        still_used = set(db.scalars(select(AssetModel.sha256).where(AssetModel.sha256.in_(files))))
        uploading = set(db.scalars(select(UploadSessionModel.sha256).where(UploadSessionModel.committed.is_(False), UploadSessionModel.sha256.in_(files))))
        for sha in set(files) - still_used - uploading:  # 同样内容别处还有人用或正在上传就不动文件
            production.vault().object_path(sha).unlink(missing_ok=True)


def _keep(film: Path) -> tuple[Path, int, str]:
    vault, upload = production.vault(), str(uuid.uuid4())
    with film.open("rb") as f:
        for i, piece in enumerate(iter(lambda: f.read(8 << 20), b"")):
            vault.write_chunk(upload, i, piece)
    return vault.commit_upload(upload, "")


def _log_path(job_id: str) -> Path:
    root = Path(os.environ["NARRALUME_LOG_DIR"]) if os.getenv("NARRALUME_LOG_DIR") else settings.resolved_data_dir() / "logs"
    root.mkdir(parents=True, exist_ok=True)
    safe_id = re.sub(r"[^A-Za-z0-9_.-]+", "_", job_id)
    return root / f"edited_{safe_id}.log"


async def _draw(page: Page, project_id: str, order: dict[str, Any], told: Any, job_id: str = "export") -> Path:
    """在后台打开剪辑器，用它自己的导出队列画完，把文件收回来。"""
    loop, patience, said, phases = asyncio.get_running_loop(), production.load_config("render.json")["edited_stuck_s"], [], []
    log_file = _log_path(job_id)
    failed: asyncio.Future[None] = loop.create_future()
    moved, step, last_progress = loop.time(), "打开剪辑器", None

    def record(kind: str, message: str) -> None:
        line = f"{datetime.now(timezone.utc).isoformat()} [{kind}] {message}\n"
        with log_file.open("a", encoding="utf-8") as fh:
            fh.write(line)

    record("start", f"project={project_id} encoder={order.get('encoder')} frame={order.get('frame')} range={order.get('range')}")

    def broken(why: str) -> None:
        record("broken", f"{why} step={step}")
        if not failed.done():
            tail_phases = " -> ".join(phases[-5:])
            phase_note = f" 阶段轨迹：{tail_phases}。" if tail_phases else ""
            said_note = f" 它自己报的是：{'；'.join(said[-3:])}" if said else ""
            failed.set_exception(ApplicationError(f"剪辑台没有画出来：{why}，停在“{step}”。{phase_note}{said_note} 详细日志：{log_file}", non_retryable=True))

    def alive(done: float) -> None:
        nonlocal moved, last_progress
        record("progress", f"done={done:.4f}")
        if last_progress is None or done > last_progress:
            last_progress = done
            moved = loop.time()
        told(done)

    def heard(line: ConsoleMessage) -> None:
        """剪辑器自己会说走到哪一步了；报错、提醒和阶段日志全部落盘。"""
        nonlocal moved, step
        text = line.text[:500]
        record(f"console.{line.type}", text)
        if line.text.startswith("[export-phase]"):
            moved, step = loop.time(), line.text.removeprefix("[export-phase]").strip()
            phases.append(step[:200])
        elif line.type in ("error", "warning"):
            said.append(line.text[:300])

    def on_pageerror(err: Any) -> None:
        msg = str(err)[:400]
        record("pageerror", msg)
        said.append(msg[:300])

    def on_requestfailed(req: Request) -> None:
        msg = f"{req.method} {req.url} ({req.failure or 'failed'})"
        record("requestfailed", msg)
        said.append(msg[:300])

    def on_response(res: Response) -> None:
        if res.status >= 400:
            record("http_error", f"{res.status} {res.url}")

    await page.expose_function("narralumeOrder", lambda: {k: v for k, v in order.items() if k != "timeline"})
    await page.expose_function("narralumeDrawing", alive)
    await page.expose_function("narralumeBroken", broken)
    page.on("console", heard)
    page.on("pageerror", on_pageerror)
    page.on("requestfailed", on_requestfailed)
    page.on("response", on_response)
    page.on("crash", lambda _: broken("浏览器退出了"))
    await page.route(re.compile(r"/projects/[^/]+/timeline$"), lambda route: route.fulfill(json=order["timeline"]))
    film = asyncio.ensure_future(page.wait_for_event("download", timeout=0))
    try:
        await page.goto(f"http://127.0.0.1:{settings.port}/editor/?project={project_id}")
        poll = min(5.0, max(0.05, float(patience) / 2.0))
        while not (await asyncio.wait({film, failed}, timeout=poll, return_when=asyncio.FIRST_COMPLETED))[0]:
            if loop.time() - moved > patience:  # 卡住了就停，别把后面排队的都堵住
                broken(f"{patience} 秒没有动静")
        if failed.done():
            failed.result()
        downloaded = Path(await film.result().path())
        record("download", str(downloaded))
        return downloaded
    finally:
        film.cancel()
        with suppress(asyncio.CancelledError, BrowserError):
            await film


@activity.defn(name="draw_edited")
async def draw_edited(job_id: str) -> None:
    async def beating() -> None:
        while True:
            activity.heartbeat()
            await asyncio.sleep(5)

    beat = asyncio.create_task(beating())
    try:
        async with _one_at_a_time:  # 一次画一条，后面排队的多半能直接用上
            await _put_in(job_id)
    finally:
        beat.cancel()


async def _put_in(job_id: str) -> None:
    with dbm.SessionLocal() as db:
        job = db.get(JobModel, job_id)
        order, project_id = job.params["edited"], job.project_id
        digest = canonical_sha256({k: v for k, v in order.items() if k != "asset_id"})
        ready = _drawn(db, project_id, digest)
        if ready is None:
            production._event(job, "running", "正在按剪辑台里的样子出画面")
            _clear(db, project_id)
            db.commit()
    if ready is None:
        def told(done: float) -> None:
            with dbm.SessionLocal() as db:
                job = db.get(JobModel, job_id)
                job.progress = done
                emit_event(db, "job.progress", {"job_id": job_id, "state": job.state, "progress": done}, project_id=project_id)
                db.commit()

        async with async_playwright() as browsers:
            browser = await browsers.chromium.launch(channel="msedge", args=production.load_config("render.json")["edited_browser"])  # Windows 自带的浏览器，不用另外下载
            try:
                film = await _draw(await browser.new_page(), project_id, order, told, job_id=job_id)
                path, size, sha = await asyncio.to_thread(_keep, film)
            finally:
                await browser.close()
    with dbm.SessionLocal() as db:
        job = db.get(JobModel, job_id)
        if ready is None:
            ready = AssetModel(project_id=project_id, sha256=sha, size=size, mime="video/mp4", media_info=probe_media(path), source={"origin": ORIGIN, "order": digest, "at": datetime.now(timezone.utc).isoformat()}, original_name="剪辑台整片.mp4")
            db.add(ready)
            db.flush()
        plan = job.params["plan"]
        plan = {**plan, "mlt": plan["mlt"].replace(f"{{{{asset:{order.get('asset_id', ORIGIN)}}}}}", f"{{{{asset:{ready.id}}}}}"), "asset_ids": [ready.id]}
        job.params = {**job.params, "plan": plan, "edited": {**order, "asset_id": ready.id}}
        job.input_assets = [ready.id]
        production.queue_job(db, job, "画面出好了，等着合成")
        db.commit()
