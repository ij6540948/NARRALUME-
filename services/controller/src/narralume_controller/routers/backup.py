"""设置页里的备份和恢复：支持恢复验证日志查询、安全任务真续跑摘要与人工核实解锁。"""
from __future__ import annotations

import asyncio

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from .. import backup, production
from ..db import get_db
from ..helpers import load_config, save_preference
from ..models import JobModel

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


@router.get("/verify-log")
def verify_log():
    """最近一次备份独立目录还原验证耗时与结果（A26-16）。"""
    return backup.read_verify_log()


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
    wait: bool = False


@router.post("/restore")
async def restore(req: RestoreReq, later: BackgroundTasks):
    if backup.state["doing"] or await asyncio.to_thread(backup.busy):
        raise HTTPException(status_code=409, detail={"code": "busy", "message": "还有任务在做，先等它们做完或停掉，再恢复"})
    if req.wait:
        summary = await backup.doing("正在恢复", backup.restore, req.id)
        return {"doing": "", **summary}
    backup.state["doing"] = "正在恢复"
    later.add_task(backup.doing, "正在恢复", backup.restore, req.id)
    return {"doing": backup.state["doing"]}


class ConfirmJobReq(BaseModel):
    decision: str
    confirmation_token: str


@router.get("/pending-confirm")
def pending_confirm_jobs(db: Session = Depends(get_db)):
    """返回所有恢复后处于 WAITING_HUMAN_VERIFY 的待人工核实任务列表。"""
    rows = db.scalars(
        select(JobModel)
        .where(JobModel.state == backup.WAITING_HUMAN_VERIFY)
        .order_by(desc(JobModel.updated_at))
    ).all()
    items = [
        {
            "job_id": j.id,
            "project_id": j.project_id,
            "kind": j.kind,
            "state": j.state,
            "fence": j.fence,
            "wait_reason": j.wait_reason,
            "created_at": j.created_at.isoformat() if j.created_at else None,
            "updated_at": j.updated_at.isoformat() if j.updated_at else None,
        }
        for j in rows
    ]
    return {"items": items, "count": len(items)}


@router.post("/confirm-job/{job_id}")
def confirm_job_after_restore(job_id: str, req: ConfirmJobReq, db: Session = Depends(get_db)):
    return backup.confirm_after_restore(db, job_id, req.decision, req.confirmation_token)
