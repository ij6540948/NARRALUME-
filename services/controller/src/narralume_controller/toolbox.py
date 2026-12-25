"""各环节的工具箱：每个环节各自的模型、提示词、技能、工作流，以及每次改动的旧版本。

这里只管存取和选用。写作方法来自锁定的方法库，工作流由 ComfyUI 官方命令行认和跑。
"""
from __future__ import annotations

import io
import json
import re
import zipfile
from datetime import UTC, datetime
from pathlib import PurePosixPath
from typing import Any

from fastapi import HTTPException
from jinja2 import TemplateError, meta as jinja_meta
from jinja2.sandbox import SandboxedEnvironment
from sqlalchemy import select
from sqlalchemy.orm import Session

from .helpers import load_config, save_preference
from .models import JobModel, ProjectModel, ToolboxItemModel

PACKAGE = "narralume-toolbox/1"
WHOLE = "{prompt}"
_JINJA_SANDBOX = SandboxedEnvironment(autoescape=False)
_SIMPLE_BRACE_VAR_RE = re.compile(r"(?<!\{)\{([a-z][a-z0-9_]*)\}(?!\})")


def _to_jinja_source(template: str) -> str:
    """Normalize legacy `{var}` placeholders into Jinja2 `{{ var }}` syntax for sandboxed evaluation."""
    return _SIMPLE_BRACE_VAR_RE.sub(r"{{ \1 }}", template)


def _template_vars(template: str) -> set[str]:
    """Extract undeclared variable names via Jinja2 SandboxedEnvironment AST."""
    src = _to_jinja_source(template)
    try:
        return set(jinja_meta.find_undeclared_variables(_JINJA_SANDBOX.parse(src)))
    except TemplateError as exc:
        raise _refuse("invalid_template", f"提示词模板语法有误：{exc}") from exc


def render_prompt_template(template: str, variables: dict[str, Any]) -> str:
    """Safely render prompt template via Jinja2 SandboxedEnvironment."""
    src = _to_jinja_source(template)
    try:
        return _JINJA_SANDBOX.from_string(src).render(**variables)
    except TemplateError as exc:
        raise _refuse("invalid_template", f"提示词模板渲染失败：{exc}") from exc


def _refuse(code: str, message: str, status: int = 422) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})


def groups() -> list[dict[str, Any]]:
    return load_config("toolbox.json")["groups"]


def stage(stage_id: str) -> dict[str, Any]:
    found = next((s for g in groups() for s in g["stages"] if s["id"] == stage_id), None)
    if found is None:
        raise _refuse("not_found", "没有这个环节", 404)
    return found


def _node(config: dict[str, Any], path: str) -> dict[str, Any]:
    for part in path.split("."):
        config = config[part]
    return config


def flows(stage_id: str) -> list[dict[str, Any]]:
    config = load_config("generation_workflows.json")
    return [e for e in config["capabilities"].get(stage_id, []) if e["model"] not in config["off"]]


def kinds(spec: dict[str, Any]) -> list[str]:
    """这个环节能换什么。写作环节换提示词和技能，生成环节换提示词和工作流。"""
    if "path" in spec:
        return ["model", "prompt", "skill"]
    entries = flows(spec["id"])
    return ["model", *(["prompt"] if any("prompt" in e["slots"] for e in entries) else []), *(["workflow"] if entries else []), *(["lora"] if _wears(entries) else [])]


def _wears(entries: list[dict[str, Any]]) -> bool:
    known = {m for f in load_config("generation_workflows.json")["loras"]["families"] for m in f["models"]}
    return any(e["model"] in known for e in entries)


def _dynamic_stage_models(stage_id: str, db: Session | None = None) -> list[dict[str, Any]]:
    """Merge recognized dynamic library models (`workflow:<id>`) into stage model choices."""
    from . import db as dbm
    from . import model_library

    if db is not None:
        rows = model_library.dynamic_models(db, stage_id)
    else:
        with dbm.SessionLocal() as session:
            rows = model_library.dynamic_models(session, stage_id)
    return [{"id": m["id"], "name": m["name"], "engines": m["engines"], "dynamic": True, "ready": m["ready"]} for m in rows if m["on"]]


def models(spec: dict[str, Any], db: Session | None = None) -> list[dict[str, Any]]:
    if "path" in spec:
        director = load_config("director.json")
        return [{"id": m, "name": m} for m in director["clients"][director["active"]].get("models", [])]
    names = load_config("generation_workflows.json")["model_names"]
    stage_flows = flows(spec["id"])
    known = dict.fromkeys(e["model"] for e in stage_flows)
    base = [{"id": m, "name": names.get(m, m), "engines": engines_of([e for e in stage_flows if e["model"] == m])} for m in known] or [
        {"id": t, "name": t} for t in dict.fromkeys(t["name"] for t in load_config("tools.json")["capabilities"].get(spec["id"], []))
    ]
    return [*base, *_dynamic_stage_models(spec["id"], db)]


def engines_of(entries: list[dict[str, Any]]) -> list[str]:
    return list(dict.fromkeys(e.get("engine", "comfyui") for e in entries))


def default_prompt(spec: dict[str, Any]) -> str:
    return _node(load_config("director.json"), spec["path"])["prompt"] if "path" in spec else WHOLE


# —— 选用 ——
def choice(db: Session, project_id: str, stage_id: str) -> dict[str, Any]:
    """这个环节现在用什么：片子里单独选过的优先，否则用所有片子共用的。"""
    project = db.get(ProjectModel, project_id) if project_id else None
    mine = ((project.settings or {}).get("toolbox") or {}).get(stage_id) if project else None
    return mine if mine is not None else load_config("toolbox.json")["choices"].get(stage_id, {})


def choose(db: Session, project_id: str, stage_id: str, picked: dict[str, Any] | None) -> None:
    """picked 为空表示这部片子不再单独设置。"""
    spec = stage(stage_id)
    if picked is not None:
        if picked["model"] and "path" not in spec and picked["model"] not in {m["id"] for m in models(spec, db)}:
            raise _refuse("unknown_model", "没有这个模型")
        for kind, item_id in [("prompt", picked["prompt"]), ("workflow", picked["workflow"]), *(("skill", s) for s in picked["skills"]), *(("lora", s) for s in picked.get("loras", []))]:
            if not item_id:
                continue
            item = db.get(ToolboxItemModel, item_id)
            if item is None or item.kind != kind or (kind != "lora" and item.stage != stage_id):
                raise _refuse("wrong_item", f"“{spec['name']}”这个环节里没有存过它")
            if kind == "workflow" and not now(item).get("slots"):
                raise _refuse("not_checked", "这份工作流还没认出来该往哪里填内容，先让显卡电脑认一遍")
        if "path" in spec:  # 模型名只对当时用的那家 AI 有意义，换一家时各记各的
            active = load_config("director.json")["active"]
            picked = {**picked, "models": {**choice(db, project_id, stage_id).get("models", {}), active: picked.pop("model")}}
    if project_id:
        project = db.get(ProjectModel, project_id)
        if project is None:
            raise _refuse("not_found", "项目不存在", 404)
        rest = {k: v for k, v in ((project.settings or {}).get("toolbox") or {}).items() if k != stage_id}
        project.settings = {**(project.settings or {}), "toolbox": rest if picked is None else {**rest, stage_id: picked}}
    elif picked is not None:
        save_preference("toolbox.json", {"choices": {stage_id: picked}})


def picked_model(spec: dict[str, Any], picked: dict[str, Any]) -> str:
    return picked.get("models", {}).get(load_config("director.json")["active"], "") if "path" in spec else picked.get("model", "")


def _body(db: Session, item_id: str | None) -> str:
    item = db.get(ToolboxItemModel, item_id) if item_id else None
    return now(item)["body"] if item else ""


def apply_writing(db: Session, project_id: str, config: dict[str, Any]) -> dict[str, Any]:
    """把写作环节选用的模型、提示词、技能放进导演配置。"""
    for spec in (s for g in groups() for s in g["stages"] if "path" in s):
        picked, node = choice(db, project_id, spec["id"]), _node(config, spec["path"])
        if picked.get("prompt"):
            node["prompt"] = _body(db, picked["prompt"]) or node["prompt"]
        skills = [i for s in picked.get("skills", []) if (i := db.get(ToolboxItemModel, s))]
        if skills:
            node["my_skills"] = [[i.name, now(i)["body"]] for i in skills]
            node["only_mine"] = bool(picked.get("only_mine"))
        node["model"] = picked_model(spec, picked)
    return config


def resolve_shot_model(db: Session, project_id: str, way: str) -> tuple[str, bool]:
    """Resolve shot model and whether it came from an explicit user choice (never overridden by blind)."""
    picked = choice(db, project_id, "video.generate")
    if picked.get("workflow"):
        return "default", True
    if picked.get("model"):
        return picked["model"], True
    platform = load_config("platform.json")
    if picked.get("engine"):
        return platform["video_models"][way], True
    from .routers import blind

    return blind.favourite(db, way) or platform["video_models"][way], False


def check_explicit_compatibility(
    db: Session,
    project_id: str,
    model_id: str,
    *,
    is_explicit: bool,
    has_previz: bool = False,
    has_clips: bool = False,
) -> None:
    """Reject incompatible explicit model/workflow selections instead of silently overriding them."""
    if not is_explicit:
        return
    picked = choice(db, project_id, "video.generate")
    platform = load_config("platform.json")
    base = model_id.partition("@")[0]
    if has_previz and (picked.get("workflow") or base not in {"default", platform["video_models"]["with_previz"].partition("@")[0]}):
        raise _refuse("model_incompatible_with_inputs", "你手动指定的模型/工作流不支持照预演小样出片，请切回自动选型或改选支持预演的模型", 409)
    if has_clips and (picked.get("workflow") or base not in {"default", platform["video_models"]["with_clips"].partition("@")[0]}):
        raise _refuse("model_incompatible_with_inputs", "你手动指定的模型/工作流不支持照参考片段拍，请切回自动选型或改选支持片段参考的模型", 409)


def _bind_workflow_model(db: Session, target: str, params: dict[str, Any]) -> dict[str, Any]:
    item_id = target.removeprefix("workflow:")
    flow = db.get(ToolboxItemModel, item_id)
    if flow is None or flow.kind != "workflow" or not now(flow).get("slots"):
        raise _refuse("workflow_gone", "指定的动态模型工作流不存在或尚未完成识别", 409)
    return {**params, "workflow": {"id": flow.id, "version": flow.current}}


def dress(
    db: Session,
    project_id: str,
    capability: str,
    params: dict[str, Any],
    model_ids: list[str],
    kept: dict[str, Any] | None = None,
    *,
    explicit_model: bool | None = None,
    extra_lora_ids: list[str] | None = None,
) -> tuple[dict[str, Any], list[str]]:
    """生成任务提交时按环节选法装饰参数；explicit_model 为 True 时绝不覆盖用户显式指定。"""
    flows_config = load_config("generation_workflows.json")
    if model_ids == ["default"] and flows_config["off"] and capability in flows_config["capabilities"]:
        params = {**params, "not_models": flows_config["off"]}
    if model_ids and model_ids[0].startswith("workflow:"):
        params = _bind_workflow_model(db, model_ids[0], params)
    if not any(s["id"] == capability for g in groups() for s in g["stages"]):
        return params, model_ids
    picked = choice(db, project_id, capability) if kept is None else kept
    automatic = (model_ids == ["default"]) if explicit_model is None else (not explicit_model)
    frame = _body(db, picked.get("prompt"))
    if frame and params.get("prompt"):
        params = {**params, "original_prompt": params["prompt"], "prompt": render_prompt_template(frame, {"prompt": params["prompt"]})}
    flow = db.get(ToolboxItemModel, picked["workflow"]) if picked.get("workflow") else None
    if flow and automatic and not params.get("workflow"):
        return {**params, "workflow": {"id": flow.id, "version": picked.get("workflow_version", flow.current)}}, model_ids
    if automatic and not params.get("workflow"):
        pm = picked.get("model", "")
        if pm.startswith("workflow:") and pm not in flows_config["off"]:
            return _bind_workflow_model(db, pm, params), [pm]
        if pm in {e["model"] for e in flows(capability)}:
            model_ids = [pm]
    from . import loras

    return loras.wear(db, capability, picked, params, model_ids, extra_lora_ids=extra_lora_ids)


def engine(db: Session, project_id: str, capability: str, params: dict[str, Any], model_ids: list[str], as_is: bool = False, kept: dict[str, Any] | None = None) -> list[str]:
    """这个任务该用哪个本地引擎：用户显式指定的永远优先于时长自动分流规则。"""
    name = model_ids[0]
    offered = engines_of([e for e in flows(capability) if name in {"default", e["model"]}])
    if len(offered) < 2 or "@" in name or name.startswith("workflow:") or params.get("workflow"):
        return model_ids
    picked = "" if as_is else (choice(db, project_id, capability) if kept is None else kept).get("engine", "")
    known = load_config("generation_workflows.json")["engines"]
    wanted = picked or next((k for k, v in known.items() if (params.get("duration_s") or 0) > v.get("over_seconds", float("inf"))), "")
    return [f"{name}@{wanted}"] if wanted in offered else model_ids


def made_with(model_id: str, db: Session | None = None) -> str:
    """给人看的模型名和引擎名（兼容动态模型 workflow:<id>）。"""
    if model_id.startswith("workflow:"):
        item_id = model_id.removeprefix("workflow:")
        if db is not None:
            item = db.get(ToolboxItemModel, item_id)
        else:
            from . import db as dbm

            with dbm.SessionLocal() as session:
                item = session.get(ToolboxItemModel, item_id)
        return item.name if item else model_id
    config, (name, _, used) = load_config("generation_workflows.json"), model_id.partition("@")
    return "，".join(x for x in (config["model_names"].get(name, "" if name == "default" else name), config["engines"].get(used, {}).get("name", "")) if x)


def entry(db: Session, job: JobModel) -> dict[str, Any] | None:
    """任务绑定的那一版工作流，随任务一起发给显卡电脑。"""
    bound = (job.params or {}).get("workflow")
    if not bound:
        return None
    item = db.get(ToolboxItemModel, bound["id"])
    if item is None:
        raise _refuse("workflow_gone", "这个任务用的工作流已经删掉了，换一份再做", 409)
    version = item.versions[bound["version"]]
    return {"model": "mine", "template": item.name, "graph": version["body"], **(version.get("fill") or {"slots": {}, "inputs": {}})}


# —— 存取 ——
def now(item: ToolboxItemModel) -> dict[str, Any]:
    return item.versions[item.current]


def _check_body(spec: dict[str, Any], kind: str, body: Any) -> None:
    if kind == "preset":  # 工作台里存下来的一套填法，存之前已经核对过
        return
    if kind not in kinds(spec):
        raise _refuse("wrong_kind", f"“{spec['name']}”这个环节用不上这种东西")
    if kind == "workflow":
        if not isinstance(body, dict) or not isinstance(body.get("nodes"), list):
            raise _refuse("wrong_workflow", "这不是 ComfyUI 保存的工作流。在 ComfyUI 里用“保存”或“导出”，不要用“导出（API）”")
        return
    if kind == "lora":
        return
    if not isinstance(body, str) or not body.strip():
        raise _refuse("empty", "内容是空的")
    if kind == "prompt":
        lost = sorted(_template_vars(default_prompt(spec)) - _template_vars(body))
        if lost:
            raise _refuse("lost_blanks", f"这几处要原样留着，系统会把实际内容填进去：{'、'.join('{' + k + '}' for k in lost)}")


def _version(body: Any, note: str, **more: Any) -> dict[str, Any]:
    return {"at": datetime.now(UTC).isoformat(), "note": note, "body": body, **more}


def add(db: Session, stage_id: str, kind: str, name: str, body: Any, note: str = "新建", **more: Any) -> ToolboxItemModel:
    _check_body(stage(stage_id), kind, body)
    item = ToolboxItemModel(stage=stage_id, kind=kind, name=name.strip()[:80] or "没起名", versions=[_version(body, note, **more)], current=0)
    db.add(item)
    db.flush()
    return item


def save(item: ToolboxItemModel, body: Any, note: str, **more: Any) -> None:
    """改动总是存成新的一版，旧版都留着。"""
    _check_body(stage(item.stage), item.kind, body)
    item.versions = [*item.versions, _version(body, note, **more)]
    item.current = len(item.versions) - 1


def restore(item: ToolboxItemModel, version: int) -> None:
    if not 0 <= version < len(item.versions):
        raise _refuse("not_found", "没有这一版", 404)
    item.current = version


def package(item: ToolboxItemModel) -> dict[str, Any]:
    v = now(item)
    return {"narralume": PACKAGE, "stage": item.stage, "kind": item.kind, "name": item.name, "body": v["body"], "fill": v.get("fill")}


def _skill_text(raw: bytes) -> str:
    """技能包里的说明都读进来，SKILL.md 排最前。里面的脚本不会运行。"""
    limit = load_config("toolbox.json")["max_upload_mb"] * 1024 * 1024
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        docs = [i for i in z.infolist() if PurePosixPath(i.filename).suffix.lower() in {".md", ".txt"}]
        if sum(i.file_size for i in docs) > limit:
            raise _refuse("too_big", "技能包里的文字太多了")
        docs.sort(key=lambda i: (PurePosixPath(i.filename).name != "SKILL.md", i.filename))
        return "\n\n".join(f"【{i.filename}】\n{z.read(i).decode('utf-8')}" for i in docs)


def bring_in(db: Session, stage_id: str, kind: str, filename: str, raw: bytes) -> ToolboxItemModel:
    path = PurePosixPath(filename.replace("\\", "/"))
    try:
        if path.suffix.lower() == ".zip":
            return add(db, stage_id, "skill", path.stem, _skill_text(raw), "上传")
        text = raw.decode("utf-8-sig")
        if path.suffix.lower() != ".json":
            return add(db, stage_id, kind, path.stem, text, "上传")
        doc = json.loads(text)
    except (UnicodeDecodeError, json.JSONDecodeError, zipfile.BadZipFile) as exc:
        raise _refuse("unreadable", "这个文件打不开，换一个试试") from exc
    if isinstance(doc, dict) and doc.get("narralume") == PACKAGE:
        if doc.get("stage") != stage_id:
            raise _refuse("other_stage", f"这是“{stage(str(doc.get('stage')))['name']}”环节用的，到那个环节里去导入")
        return add(db, stage_id, doc["kind"], doc["name"], doc["body"], "导入", **({"fill": doc["fill"]} if doc.get("fill") else {}))
    return add(db, stage_id, "workflow", path.stem, doc, "上传")


# —— 认工作流 ——
def fields(stage_id: str) -> dict[str, dict[str, Any]]:
    """平台在这个环节会给出的内容，都来自官方模板已经登记的填法。"""
    known, names = {s for e in flows(stage_id) for s in e["slots"]}, load_config("toolbox.json")["fields"]
    return {k: v for k, v in names.items() if k in known}


def _guess(stage_id: str, slots: list[dict[str, Any]]) -> dict[str, Any]:
    """先按名字对上，用户可以自己改。"""
    free, fill = [s for s in slots if not s.get("linked_from")], {}
    for key, want in fields(stage_id).items():
        fits = [s for s in free if s["name"] in want["slots"] and want.get("type", s["type"]) == s["type"] and s["address"] not in fill.values()]
        fits.sort(key=lambda s: want["slots"].index(s["name"]))
        if fits:
            fill[key] = fits[0]["address"]
    media = load_config("toolbox.json")["media"]
    inputs = {k: found for k, m in media.items() if (found := [s["address"] for s in free if s["node_type"] in m["nodes"] and s["name"] == m["slot"]])}
    return {"slots": fill, "inputs": inputs}


def on_job_done(db: Session, job: JobModel, metrics: dict[str, Any]) -> None:
    """显卡电脑认完一份工作流：能填的位置、缺的模型都记到那一版上。下好或删掉模型后，缺什么也跟着变。"""
    if job.kind in {"model.download", "model.remove"}:
        return _files_moved(db, job)
    found = metrics.pop("found", None)
    item = db.get(ToolboxItemModel, job.params.get("item", "")) if found else None
    if item is None:
        return
    versions = [dict(v) for v in item.versions]
    v = versions[job.params["version"]]
    keep = ("address", "name", "type", "current_value", "node_type", "linked_from")
    slots = [{k: s.get(k) for k in keep} for s in found["slots"]]
    v |= {"body": found["graph"], "slots": slots, "models": found.get("models", []), "missing": found["missing"], "worker_id": metrics.get("worker_id"), "fill": v.get("fill") or _guess(item.stage, slots)}
    item.versions = versions


def model_files(item: ToolboxItemModel, worker_id: str) -> dict[tuple[str, str], dict[str, Any]]:
    """这份工作流在这台电脑上要用的模型文件，能退回去的旧版也算。"""
    return {(m["folder"], m["filename"]): m for v in item.versions if v.get("worker_id") == worker_id for m in v.get("models") or []}


def _files_moved(db: Session, job: JobModel) -> None:
    moved = {(f["folder"], f["filename"]) for f in job.params["files"]}
    for item in of_kind(db, "workflow"):
        versions = [dict(v) for v in item.versions]
        for v in (v for v in versions if v.get("worker_id") == job.params["worker_id"]):
            v["missing"] = [m for m in v.get("missing") or [] if (m["folder"], m["filename"]) not in moved]
            if job.kind == "model.remove":
                v["missing"] += [m for m in v.get("models") or [] if (m["folder"], m["filename"]) in moved]
        if versions != item.versions:
            item.versions = versions


def refill(item: ToolboxItemModel, slots: dict[str, str], inputs: dict[str, list[str]]) -> None:
    v = now(item)
    known = {s["address"] for s in v.get("slots", [])}
    if not {*slots.values(), *(a for x in inputs.values() for a in x)} <= known or not set(slots) <= set(fields(item.stage)):
        raise _refuse("unknown_slot", "工作流里没有这个位置")
    save(item, v["body"], "改了填内容的位置", **{k: v[k] for k in ("slots", "models", "missing", "worker_id") if k in v}, fill={**(v.get("fill") or {}), "slots": slots, "inputs": {k: x for k, x in inputs.items() if x}})


def of_kind(db: Session, kind: str) -> list[ToolboxItemModel]:
    return list(db.scalars(select(ToolboxItemModel).where(ToolboxItemModel.kind == kind).order_by(ToolboxItemModel.created_at)))


def items(db: Session, stage_id: str) -> list[ToolboxItemModel]:
    return list(db.scalars(select(ToolboxItemModel).where(ToolboxItemModel.stage == stage_id).order_by(ToolboxItemModel.updated_at.desc())))
