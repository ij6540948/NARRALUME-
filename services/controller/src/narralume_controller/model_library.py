"""加、停、更新底子模型。目录、配方和下载地址都来自 ComfyUI 官方模板库，这里只取来放进对应环节。"""
from __future__ import annotations

import json
import time
from typing import Any

import httpx
from adapters.route_admission import allowed_pools_for_task
from fastapi import HTTPException
from sqlalchemy.orm import Session

from . import toolbox
from .config import settings
from .helpers import load_config, save_preference
from .models import ToolboxItemModel

WORKFLOW_MODEL_PREFIX = "workflow:"
_UI_ONLY_NODE_TYPES = {"Note", "MarkdownNote", "Reroute", "PrimitiveNode", "Group"}


def is_offline_mode() -> bool:
    return bool(settings.offline_mode or load_config("platform.json").get("offline_mode", False))


def _rules() -> dict[str, Any]:
    return load_config("generation_workflows.json")["library"]


def _get(name: str) -> Any:
    if is_offline_mode():
        raise toolbox._refuse("offline_mode_enabled", "当前处于完全离线模式，已禁止访问外网官方模型库", 503)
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


def dynamic_models(db: Session, stage_id: str | None = None, *, only_official: bool = False) -> list[dict[str, Any]]:
    """Recognized workflow items promoted into the unified model view (`workflow:<id>`)."""
    off = set(load_config("generation_workflows.json").get("off") or [])
    out: list[dict[str, Any]] = []
    for item in toolbox.of_kind(db, "workflow"):
        if stage_id and item.stage != stage_id:
            continue
        v = toolbox.now(item)
        if not v.get("slots"):
            continue
        official = any(ver.get("from") for ver in item.versions)
        if only_official and not official:
            continue
        model_id = f"{WORKFLOW_MODEL_PREFIX}{item.id}"
        missing = v.get("missing") or []
        out.append({
            "id": model_id, "item_id": item.id, "name": item.name, "stage": item.stage,
            "engines": ["comfyui"], "official": official, "recognized": True, "ready": len(missing) == 0,
            "template": next((ver["from"] for ver in reversed(item.versions) if ver.get("from")), v.get("template", "")),
            "missing": missing, "on": model_id not in off, "dynamic": True,
            "inputs": list(((v.get("fill") or {}).get("inputs") or {}).keys()), "worker_id": v.get("worker_id"),
        })
    return out


def unified_models(db: Session, capability: str | None = None, device: str | None = None, query: str | None = None) -> list[dict[str, Any]]:
    """Merge built-in generation models and recognized dynamic official library models."""
    config = load_config("generation_workflows.json")
    stage_names = {s["id"]: s["name"] for g in toolbox.groups() for s in g["stages"]}
    sets: dict[str, dict[str, Any]] = {}
    for kind, entries in config["capabilities"].items():
        if (capability and kind != capability) or (device and device not in allowed_pools_for_task(kind)):
            continue
        for e in entries:
            one = sets.setdefault(e["model"], {"id": e["model"], "family": config["model_names"].get(e["model"], e["model"]), "on": e["model"] not in config["off"], "stages": [], "tasks": [], "engines": [], "recipes": [], "dynamic": False})
            for field, value in (("stages", stage_names.get(kind)), ("tasks", kind), ("engines", config["engines"][e.get("engine", "comfyui")]["name"]), ("recipes", e["template"])):
                if value and value not in one[field]:
                    one[field].append(value)
    comfy_name = config["engines"]["comfyui"]["name"]
    for dyn in dynamic_models(db, capability):
        if device and device not in allowed_pools_for_task(dyn["stage"]):
            continue
        sets[dyn["id"]] = {"id": dyn["id"], "family": dyn["name"], "on": dyn["on"], "stages": [stage_names.get(dyn["stage"], dyn["stage"])], "tasks": [dyn["stage"]], "engines": [comfy_name], "recipes": [dyn["template"] or dyn["item_id"]], "dynamic": True, "official": dyn["official"], "ready": dyn["ready"], "item_id": dyn["item_id"]}
    models = list(sets.values())
    if query:
        ql = query.lower()
        models = [m for m in models if ql in m["id"].lower() or ql in m["family"].lower()]
    return models


def switch(model: str, on: bool, db: Session | None = None) -> list[str]:
    """停用的模型哪里都不再选它（含盲比默认与候选），文件不动，随时能再开。支持动态模型 workflow:<id>。"""
    config = load_config("generation_workflows.json")
    builtins = {e["model"] for entries in config["capabilities"].values() for e in entries}
    known_dynamic = False
    if model.startswith(WORKFLOW_MODEL_PREFIX):
        item_id = model.removeprefix(WORKFLOW_MODEL_PREFIX)
        if db is not None:
            item = db.get(ToolboxItemModel, item_id)
            known_dynamic = item is not None and item.kind == "workflow"
        else:
            from . import db as dbm

            with dbm.SessionLocal() as session:
                item = session.get(ToolboxItemModel, item_id)
                known_dynamic = item is not None and item.kind == "workflow"
    if model not in builtins and not known_dynamic and model not in config["off"]:
        raise toolbox._refuse("not_found", "没有这个模型", 404)
    off = sorted({*config["off"], model} - ({model} if on else set()))
    save_preference("generation_workflows.json", {"off": off})
    return off


def check_object_info_regression(workflows: list[dict[str, Any]], object_info: dict[str, Any]) -> dict[str, Any]:
    """Check saved workflows against ComfyUI /object_info for missing node classes or port drift (A27-04)."""
    drifts, migrations = [], []
    for idx, wf in enumerate(workflows):
        wf_name = str(wf.get("name") or wf.get("template") or f"workflow-{idx}")
        graph = wf.get("graph") if isinstance(wf.get("graph"), dict) else wf
        if not isinstance(graph, dict):
            continue
        sgs = [s for s in (graph.get("definitions") or {}).get("subgraphs") or [] if isinstance(s, dict)]
        sg_ids = {s.get("id") for s in sgs}
        if isinstance(graph.get("nodes"), list):
            nodes = [n for n in graph["nodes"] if isinstance(n, dict)] + [n for s in sgs for n in (s.get("nodes") or []) if isinstance(n, dict)]
        else:
            nodes = [{"id": nid, "type": b["class_type"], "api_inputs": b.get("inputs") or {}} for nid, b in graph.items() if isinstance(b, dict) and "class_type" in b]
        for node in nodes:
            ntype = str(node.get("type") or "")
            if not ntype or ntype in _UI_ONLY_NODE_TYPES or ntype in sg_ids:
                continue
            spec = object_info.get(ntype)
            if spec is None:
                drifts.append({"workflow": wf_name, "node_id": node.get("id"), "node_type": ntype, "issue": "missing_node_class"})
                migrations.append({"workflow": wf_name, "action": f"替换或重新安装缺失节点类 {ntype}"})
                continue
            inp = spec.get("input") or {}
            known = set((inp.get("required") or {}).keys()) | set((inp.get("optional") or {}).keys())
            ports = list(node["api_inputs"]) if "api_inputs" in node else [i.get("name") for i in (node.get("inputs") or []) if isinstance(i, dict) and i.get("name")]
            for port in ports:
                if known and port not in known:
                    drifts.append({"workflow": wf_name, "node_id": node.get("id"), "node_type": ntype, "port": port, "issue": "removed_or_renamed_input"})
                    migrations.append({"workflow": wf_name, "action": f"更新节点 {ntype} 端口 {port}"})
    return {"ok": not drifts, "checked": len(workflows), "drifts": drifts, "migrations": migrations}
