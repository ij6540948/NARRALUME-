"""设置页里的备份和恢复。"""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, BackgroundTasks, HTTPException
from pydantic import BaseModel

from .. import backup, production
from ..helpers import load_config, save_preference

router = APIRouter(prefix="/api/v1/platform/backup", tags=["platform"])


def _refuse(exc: Exception) -> HTTPException:
    return HTTPException(status_code=422, detail={"code": "backup_failed", "message": str(exc)})


@router.get("")
async def look():
    """存到哪、有哪几份、现在在做什么。"""
    cfg = load_config("backup.json")
    out = {"place": cfg["place"], "hour": cfg["hour"], "keep": cfg["keep"], "items": [], **backup.state}
    if cfg["place"] and not out["doing"]:
        try:
            out["items"] = await asyncio.to_thread(backup.history, cfg["place"])
        except backup.BackupError as exc:
            out["error"] = f"打不开存备份的地方：{exc}"
    return out


class PlaceReq(BaseModel):
    place: str


@router.put("")
async def choose(req: PlaceReq):
    place = req.place.strip().strip('"')
    try:
        await asyncio.to_thread(backup.choose, place)
    except (backup.BackupError, OSError) as exc:
        raise _refuse(exc) from exc
    save_preference("backup.json", {"place": place})
    backup.state["error"] = ""
    return await look()


@router.post("/run")
async def run():
    if backup.state["doing"]:
        raise HTTPException(status_code=409, detail={"code": "busy", "message": f"{backup.state['doing']}，等它做完"})
    await production.orchestrator.back_up_now()
    backup.state["doing"] = "正在备份"
    return {"doing": backup.state["doing"]}


class RestoreReq(BaseModel):
    id: str


@router.post("/restore")
async def restore(req: RestoreReq, later: BackgroundTasks):
    if backup.state["doing"] or await asyncio.to_thread(backup.busy):
        raise HTTPException(status_code=409, detail={"code": "busy", "message": "还有任务在做，先等它们做完或停掉，再恢复"})
    backup.state["doing"] = "正在恢复"
    later.add_task(backup.doing, "正在恢复", backup.restore, req.id)
    return {"doing": backup.state["doing"]}
