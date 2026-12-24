"""剪辑台自带的 AI 剪辑接到总导演上。怎么剪、怎么摆、怎么撤回都由 OpenReel 做，这里只传话。

剪辑台按 OpenAI 的格式来问，问的内容原样交给当前登录的外接 AI，回答按同一格式交回去。
"""
from __future__ import annotations

import json
import tempfile
import uuid
from pathlib import Path
from typing import Any

import jsonschema
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from adapters.ai_director import DirectorError, pictures_in

from .. import live, production
from ..db import get_db
from ..helpers import load_config
from ..models import ProjectModel
from .touchup import _asset, _lines, may_use

router = APIRouter(prefix="/api/v1/rough", tags=["rough"])


def _style(cfg: dict[str, Any], name: str) -> dict[str, Any]:
    style = next((s for s in cfg["styles"] if s["id"] == name), None)
    if style is None:
        raise HTTPException(status_code=422, detail={"code": "bad_choice", "message": f"没有这种剪法：{name}"})
    return style


@router.get("/options")
def rough_options():
    cfg = load_config("director.json")["cut"]
    return {"start": cfg["start"], "ratio": load_config("platform.json")["project_defaults"]["aspect"], "listen": cfg["listen"], "styles": [{"id": s["id"], "what": s["what"]} for s in cfg["styles"]]}


@router.get("/{project_id}/connection")
def connection(project_id: str, db: Session = Depends(get_db)):
    """剪辑台打开这部片子时，AI 剪辑问哪里、用哪种剪法、有没有等着要剪的。"""
    project = db.get(ProjectModel, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    cfg, cut = load_config("director.json")["cut"], (project.settings or {}).get("cut")
    return {"path": cfg["path"].replace("{project_id}", project_id), "provider": cfg["provider"], "model": cut["style"] if cut else cfg["start"], "say": cut["say"] if cut else None}


class StartReq(BaseModel):
    asset_ids: list[str] = Field(min_length=1)
    style: str
    ratio: str
    want: str


@router.post("")
def start(req: StartReq, db: Session = Depends(get_db)):
    """用这些素材开一个项目，剪法和要求带过去，由剪辑台接着剪。"""
    cfg = load_config("director.json")["cut"]
    style = _style(cfg, req.style)
    assets = [_asset(db, i, cfg["kinds"]) for i in dict.fromkeys(req.asset_ids)]
    may_use(db, assets)
    opening = cfg["opening"].replace("{how}", style["how"]).replace("{want}", req.want.strip()).strip()
    settings = {"aspect": req.ratio, "linked_assets": [a.id for a in assets], "cut": {"style": style["id"], "say": opening}}
    project = production.create_project(db, Path(assets[0].original_name).stem, req.want.strip(), cfg["mode"], settings=settings)
    db.commit()
    return {"project_id": project.id}


class Ask(BaseModel):
    """剪辑台发来的，OpenAI 的 chat/completions 格式。model 是选的剪法。"""

    model: str
    messages: list[dict[str, Any]] = Field(min_length=1)
    tools: list[dict[str, Any]]


@router.post("/{project_id}/chat/completions")
def answer(project_id: str, ask: Ask, db: Session = Depends(get_db)):
    project = db.get(ProjectModel, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    director = production.director(load_config("director.json")["cut"]["live"], project_id)
    cfg = director.cfg["cut"]
    director.cfg = {**director.cfg, "cut": {**cfg, "methods": [*cfg["methods"], *_style(cfg, ask.model)["methods"]]}}
    linked = [_asset(db, i, cfg["kinds"]) for i in (project.settings or {}).get("linked_assets", [])]
    may_use(db, linked)
    words = {a.id: [{k: s[k] for k in ("start", "end", "text")} for s in said] for a in linked if (said := _lines(db, a.id)[1])}
    db.commit()  # 问的时候不占着数据库
    shown = [part for m in ask.messages if isinstance(m.get("content"), list) for part in m["content"]]
    context = {
        "rules": [m["content"] for m in ask.messages if m["role"] == "system"],
        "tools": [t["function"] for t in ask.tools],
        "messages": [m for m in ask.messages if m["role"] != "system" and not isinstance(m.get("content"), list)],
        "words": words,
    }
    with tempfile.TemporaryDirectory(prefix="narralume-cut-") as tmp:
        try:
            with live.stoppable(cfg["live"]) as stop:
                said = director.consult("cut", director.question("cut", context, ""), Path(tmp), pictures_in(shown, Path(tmp)), stop)
        except (DirectorError, ValueError, jsonschema.ValidationError) as exc:
            raise HTTPException(status_code=422, detail={"code": "director_unavailable", "message": str(exc)}) from exc
    calls = [{"id": str(uuid.uuid4()), "type": "function", "function": {"name": c["name"], "arguments": json.dumps(c["arguments"], ensure_ascii=False)}} for c in said["calls"]]
    message = {"role": "assistant", "content": said["text"], **({"tool_calls": calls} if calls else {})}
    return {"object": "chat.completion", "model": ask.model, "choices": [{"index": 0, "message": message, "finish_reason": "tool_calls" if calls else "stop"}]}
