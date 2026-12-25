"""长片分章。怎么分由外接 AI 定，用户能改；这里只核对说的是不是这些镜头，存下来。

章只记名字和从哪个镜头开始，镜头和时间线还是同一份：重拍哪个镜头只动哪个，整片还是一次合成。
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import production
from ..db import get_db
from ..helpers import record_revision
from ..models import ProjectModel
from .assist import _get, _shots
from .continuity import AskReq, _by_number
from .touchup import ask_ai

router = APIRouter(prefix="/api/v1/projects/{project_id}/chapters", tags=["chapters"])


class Chapter(BaseModel):
    name: str = Field(min_length=1)
    shot_id: str


class ChaptersReq(BaseModel):
    chapters: list[Chapter]


def _keep(db: Session, project: ProjectModel, chapters: list[dict[str, Any]]) -> dict[str, Any]:
    order = [s.id for s in _shots(db, project.id)]
    given = [c["shot_id"] for c in chapters]
    if chapters and not order:
        raise HTTPException(status_code=409, detail={"code": "no_shots", "message": "还没有镜头"})
    if chapters and (given[0] != order[0] or given != [i for i in order if i in given]):
        raise HTTPException(status_code=422, detail={"code": "bad_chapters", "message": "第一章要从第一个镜头开始，后面一章接着一章"})
    project.settings = {**project.settings, "chapters": chapters}
    record_revision(db, project, "chapters", {"chapters": len(chapters)})
    db.commit()
    return {"chapters": chapters}


@router.post("")
def split(project_id: str, req: AskReq, db: Session = Depends(get_db)):
    """请 AI 分章。"""
    project = _get(db, ProjectModel, project_id, "项目")
    if not _shots(db, project_id):
        raise HTTPException(status_code=409, detail={"code": "no_shots", "message": "还没有镜头"})
    about = production.director_context(db, project)
    db.commit()  # 问的时候不占着数据库
    answer = ask_ai("chapters", about, req.want, project_id)["chapters"]
    known = _by_number([{"number": c["first"]} for c in answer], _shots(db, project_id))
    return _keep(db, _get(db, ProjectModel, project_id, "项目"), [{"name": c["name"], "shot_id": known[c["first"]].id} for c in answer])


@router.put("")
def keep(project_id: str, req: ChaptersReq, db: Session = Depends(get_db)):
    """用户自己改的名字和分法；空的就是不分章。"""
    return _keep(db, _get(db, ProjectModel, project_id, "项目"), [c.model_dump() for c in req.chapters])
