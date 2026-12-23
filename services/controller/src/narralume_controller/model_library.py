"""加、停、更新底子模型。目录、配方和下载地址都来自 ComfyUI 官方模板库，这里只取来放进对应环节。"""
from __future__ import annotations

import json
import time
from typing import Any

import httpx
from fastapi import HTTPException
from sqlalchemy.orm import Session

from . import toolbox
from .config import settings
from .helpers import load_config, save_preference
from .models import ToolboxItemModel


def _rules() -> dict[str, Any]:
    return load_config("generation_workflows.json")["library"]


def _get(name: str) -> Any:
    try:
        r = httpx.get(f"{_rules()['base']}/{name}", timeout=30, follow_redirects=True)
    except httpx.TransportError as exc:
        raise toolbox._refuse("offline", "连不上官方模型库，检查一下网络", 503) from exc
    if not r.is_success:
        raise toolbox._refuse("not_found", "官方模型库里已经没有这一份了", 404)
    return r.json()


def _catalog() -> list[dict[str, Any]]:
    """官方目录一天取一次；断网时用上次取到的。"""
    kept = settings.resolved_data_dir() / "cache" / "model-library.json"
    if not kept.is_file() or time.time() - kept.stat().st_mtime > _rules()["fresh_hours"] * 3600:
        try:
            groups = _get(_rules()["index"])
        except HTTPException:
            if not kept.is_file():
                raise
        else:
            kept.parent.mkdir(parents=True, exist_ok=True)
            kept.write_text(json.dumps(groups, ensure_ascii=False), encoding="utf-8")
    found = {t["name"]: t for g in json.loads(kept.read_text(encoding="utf-8")) for t in g["templates"]}
    return [t for t in found.values() if t.get("openSource") and not t.get("requiresCustomNodes")]  # 只要能在自己电脑上跑、不用另装插件的


def _mine(db: Session) -> dict[tuple[str, str], ToolboxItemModel]:
    return {(i.stage, v["from"]): i for i in toolbox.of_kind(db, "workflow") for v in i.versions if v.get("from")}


def stages() -> list[dict[str, str]]:
    return [{"id": s, "name": toolbox.stage(s)["name"]} for s in _rules()["stages"]]


def browse(db: Session, stage_id: str, query: str) -> list[dict[str, Any]]:
    wanted, mine, words = set(_rules()["stages"].get(stage_id, [])), _mine(db), query.lower().split()
    fits = [t for t in _catalog() if wanted & set(t["tags"]) and all(w in f"{t['title']} {t['description']} {' '.join(t.get('models') or [])} {' '.join(t['tags'])}".lower() for w in words)]
    return [
        {"template": t["name"], "title": t["title"], "about": t["description"], "models": t.get("models") or [], "size": t.get("size") or 0, "date": t["date"], "picture": f"{_rules()['base']}/{t['name']}-1.{t['mediaSubtype']}", "added": mine[(stage_id, t["name"])].id if (stage_id, t["name"]) in mine else ""}
        for t in sorted(fits, key=lambda t: t.get("usage") or 0, reverse=True)
    ]


def bring(db: Session, stage_id: str, template: str) -> ToolboxItemModel:
    found = next((t for t in _catalog() if t["name"] == template), None)
    if found is None or stage_id not in _rules()["stages"]:
        raise toolbox._refuse("not_found", "官方模型库里没有这一份", 404)
    if had := _mine(db).get((stage_id, template)):
        return had
    graph = _get(f"{template}.json")
    return toolbox.add(db, stage_id, "workflow", found["title"], graph, "从官方模型库加的", **{"from": template, "official": graph})


def renew(db: Session, item: ToolboxItemModel) -> bool:
    """官方有新的就存成新一版；旧的一版和它的模型文件都留着，不好用能退回去。"""
    last = next((v for v in reversed(item.versions) if v.get("from")), None)
    if last is None:
        raise toolbox._refuse("not_official", "这一份不是从官方模型库加的，没有新版可查", 409)
    graph = _get(f"{last['from']}.json")
    if graph == last["official"]:
        return False
    toolbox.save(item, graph, "更新到官方最新", **{"from": last["from"], "official": graph})
    return True


def switch(model: str, on: bool) -> list[str]:
    """停用的模型哪里都不再选它，文件不动，随时能再开。"""
    config = load_config("generation_workflows.json")
    if model not in {e["model"] for entries in config["capabilities"].values() for e in entries}:
        raise toolbox._refuse("not_found", "没有这个模型", 404)
    off = sorted({*config["off"], model} - ({model} if on else set()))
    save_preference("generation_workflows.json", {"off": off})
    return off
