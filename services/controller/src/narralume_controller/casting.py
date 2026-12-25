"""造型室：把用户的一句话或照片，变成哪部片都能请来演的角色、场景、道具。设计方法、提示词和过期判断来自 shuohao-skills，出图出声由显卡排队做。"""
from __future__ import annotations

import json
import random
import subprocess
import tempfile
import uuid
from pathlib import Path
from typing import Any

import jsonschema
from adapters.ai_director import DirectorError
from adapters.asset_vault import AssetVault
from adapters.script_runner import script_runner
from fastapi import HTTPException
from sqlalchemy.orm import Session

from . import lineage, production, rights
from .config import settings
from .helpers import emit_event, load_config
from .models import AssetModel, CastModel, CharacterBibleModel, JobModel, ProjectModel
from .paths import find_resource

VOICE = "voice"


def _skills() -> Path:
    return find_resource("vendor", "shuohao-skills", "skills")


def _refs(do: str, **ask: Any) -> Any:
    """character-refs 自己的函数算，这里只传话。"""
    bridge = find_resource("services", "controller", "adapters", "character_refs.mjs")
    res = subprocess.run([script_runner(), str(bridge), (_skills() / "character-refs").as_posix()], input=json.dumps({"do": do, **ask}), capture_output=True, text=True, encoding="utf-8", timeout=60, check=False)
    if res.returncode:
        raise HTTPException(status_code=422, detail={"code": "character_refs", "message": res.stderr.strip()[-600:]})
    return json.loads(res.stdout)


def looks() -> list[dict[str, Any]]:
    cfg = load_config("cast.json")
    return [{**look, "scene": cfg["scene_styles"][look["id"]]} for look in _refs("looks")] + cfg["looks"]


def kind_of(item: CastModel) -> dict[str, Any]:
    return next(k for k in load_config("cast.json")["kinds"] if k["id"] == item.kind)


def look_of(item: CastModel) -> dict[str, Any]:
    return next(x for x in looks() if x["id"] == item.request["look"])


# —— 设计 ——
def question(item: CastModel, context: dict[str, Any]) -> tuple[Any, str]:
    d = production.director(item.id)
    return d, d.question(kind_of(item)["ask"], context, item.request["description"])


def _novel_art(kind: str, design: dict[str, Any]) -> str:
    """场景用方法库自带的检查；它要求至少有一个场景，单独做道具时跳过这一条。"""
    if kind != "scene":
        return ""
    doc = {"source": "造型室", "dynasty": design["dynasty"], "scenes": [{"id": "S01", "primary": True, "usage": {"episodes": [1], "beats": []}, **design}], "props": []}
    with tempfile.TemporaryDirectory(prefix="nrlm_cast_") as tmp:
        (Path(tmp) / "art.json").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
        res = subprocess.run([script_runner(), str(_skills() / "novel-art" / "scripts" / "novel-art.mjs"), "validate", "art.json"], cwd=tmp, capture_output=True, text=True, encoding="utf-8", timeout=60, check=False)
    return "" if res.returncode == 0 else (res.stdout + res.stderr).strip()


def design(item: CastModel, answer: str = "", context: dict[str, Any] | None = None) -> None:
    """只给了照片就照照片来；写了描述就请 AI 按方法设计，过上游自带检查才收。"""
    cfg = load_config("cast.json")
    ask = kind_of(item)["ask"]
    if item.kind == "character" and item.request["photo_ids"] and not item.request["description"]:
        age, gender = item.request["age"], item.request["gender"]
        made = json.loads(json.dumps(cfg["photo_intake"]).replace("{age}", str(age)))
        made["identity"] |= {"age": age, "gender": gender}
    else:
        d, prompt = question(item, context or {})
        rounds = 1 if answer else d.cfg["repair_rounds"] + 1
        for left in reversed(range(rounds)):
            try:
                if answer:
                    text = answer
                else:
                    cwd = settings.resolved_data_dir() / "director" / f"cast-{uuid.uuid4().hex[:12]}"
                    cwd.mkdir(parents=True)
                    text = d._ask(prompt, cwd, title=d.cfg[ask]["title"], model=d.cfg[ask]["model"], role=ask, session_id=str(cwd))
                made = d.read_answer(ask, text)
                problems = "\n".join(_refs("check", intake=made)) if item.kind == "character" else _novel_art(item.kind, made)
            except jsonschema.ValidationError as exc:
                problems = f"{exc.json_path}：{exc.message}"
            except DirectorError as exc:
                raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc
            except ValueError as exc:
                problems = f"不是完整的 JSON：{exc}"
            if not problems:
                break
            if not left:
                raise HTTPException(status_code=422, detail={"code": "bad_answer", "message": f"设计还缺东西：{problems[:600]}"})
            prompt = question(item, context or {})[1] + "\n\n" + d.cfg["repair"].replace("{problems}", problems[:8000]).replace("{previous}", text)
    item.name = item.name or made["name"]
    if item.kind == "character":
        item.voice = {"all": [], "current": None, "say": made.pop("voice", ""), **(item.voice or {})}
        made = {"intake": made, "asset": _refs("create", intake=made, look={k: v for k, v in look_of(item).items() if k not in ("name", "scene")})}
    item.design = made


def facts(item: CastModel) -> list[dict[str, str]]:
    """给用户看的设定，一行一条中文。"""
    d = item.design
    if not d:
        return []
    if item.kind == "character":
        x = d["intake"]
        rows = [("身份", x["identity"]), ("长相", x["face"]), ("头发", x["hair"]), ("身形", x.get("build")), ("上身", x["outfit"]["top"]), ("下身", x["outfit"]["bottom"]), *(("细节", y) for y in x["outfit"]["details"])]
        return [{"label": label, "text": f["text"], "guessed": f.get("source") in ("inferred", "default")} for label, f in rows if f]
    return [{"label": "用处", "text": d["summary"], "guessed": False}, {"label": "年代", "text": d["dynasty"], "guessed": False}, *({"label": a["name"], "text": a["desc"], "guessed": False} for a in d["anchors"])]


# —— 出图 ——
def views(item: CastModel) -> list[dict[str, Any]]:
    """这个造型该有哪些图、每张怎么画、参考哪几张。"""
    if not item.design:
        return []
    cfg, kind = load_config("cast.json"), kind_of(item)
    if item.kind == "character":
        return [{**v, "auto": v["tier"] in kind["auto_tiers"]} for v in _refs("plan", asset=item.design["asset"])]
    style, d = look_of(item)["scene"], item.design
    image, base = d["image"], {"negative": d["image"]["negativePrompt"], "stale": [], "anchor": False, "refs": [kind["anchor"]]}
    states = d["lighting" if item.kind == "scene" else "states"]
    out = [
        {**base, "view": "main", "label": states[0]["state"], "ratio": kind["aspect"], "text": f"{image['prompt']}. {states[0]['prompt']}. {style}", "refs": [], "anchor": True, "auto": False},
        *({**base, "view": f"state-{i}", "label": s["state"], "ratio": kind["aspect"], "text": f"{cfg['sheet_rule']}{s['prompt']}. {style}", "auto": True} for i, s in enumerate(states[1:], 1)),
        {**base, "view": "sheet", "label": "设定图", "ratio": load_config("platform.json")["sheet_aspect_ratio"], "text": f"{image['sheet']} {cfg['sheet_rule']}{style}", "auto": True},
    ]
    if "angles" in kind:
        out.append({**base, "view": "angles", "label": "各个角度", "ratio": kind["aspect"], "text": "", "capability": kind["angles"], "auto": False})
    return out


def _picture(item: CastModel, view: str) -> dict[str, Any]:
    return {"current": None, "all": [], **(item.pictures or {}).get(view, {})}


def _keep(item: CastModel, view: str, asset_ids: list[str], current: str | None) -> None:
    now = _picture(item, view)
    item.pictures = {**(item.pictures or {}), view: {"current": current or now["current"], "all": [*now["all"], *(a for a in asset_ids if a not in now["all"])]}}


def draw(db: Session, item: CastModel, view: str, *, count: int = 1, say: str = "", based_on: str = "", model: str = "") -> list[JobModel]:
    """画一张或几张候选。say 是用户说要改哪里，在现在这张上改。"""
    cfg = load_config("cast.json")
    spec = next((v for v in views(item) if v["view"] == view), None)
    if spec is None:
        raise HTTPException(status_code=404, detail={"code": "unknown_view", "message": f"没有这张图：{view}"})
    photos = item.request["photo_ids"]
    if photos:
        photo_assets = [a for pid in photos if (a := db.get(AssetModel, pid)) is not None]
        if photo_assets:
            rights.assert_assets_allowed(db, photo_assets, required_scopes=("pixel_reuse",), action_label="用于造型室角色参考生成")
    if say:
        base = based_on or _picture(item, view)["current"]
        if not base:
            raise HTTPException(status_code=409, detail={"code": "no_picture", "message": "先画出一张，再说要改哪里"})
        capability, assets, text = "image.edit", [base], cfg["say_rule"] + say
    elif spec["anchor"]:
        capability, assets, text = ("image.edit", photos, f"{cfg['photo_rule']} {spec['text']}") if photos else ("image.generate", [], spec["text"])
    else:
        assets = [a for r in spec["refs"] if (a := _picture(item, r)["current"])]
        if not assets:
            raise HTTPException(status_code=409, detail={"code": "no_anchor", "message": "先从候选里挑定一张，别的角度才能照着画"})
        capability, text = spec.get("capability", "image.edit"), spec["text"]
    params = {"prompt": text, "negative_prompt": spec["negative"], **production.frame(spec["ratio"], cfg["megapixels"]), "cast": {"id": item.id, "view": view}}
    return [production.add_job(db, item.id, capability, {**params, "seed": random.randrange(2**31)}, asset_ids=assets, model_ids=[model or "default"]) for _ in range(count)]


def speak(db: Session, item: CastModel, line: str, say: str) -> JobModel:
    item.voice = {**item.voice, "say": say}
    return production.add_job(db, item.id, "audio.tts", {"text": line or load_config("cast.json")["voice_line"], "control": say, "cast": {"id": item.id, "view": VOICE}})


def pick(db: Session, item: CastModel, view: str, asset_id: str) -> list[JobModel]:
    """挑定一张。挑的是正面全身或主画面时，别的角度照着它接着画。"""
    if view == VOICE:
        item.voice = {**item.voice, "current": asset_id, "all": [*(x for x in item.voice["all"] if x != asset_id), asset_id]}
        return []
    plan = {v["view"]: v for v in views(item)}
    if view not in plan:
        raise HTTPException(status_code=404, detail={"code": "unknown_view", "message": f"没有这张图：{view}"})
    _settle(db, item, view, asset_id, "picked")
    if not plan[view]["anchor"]:
        return []
    return [job for v in plan.values() if v["auto"] for job in draw(db, item, v["view"])]


def lora_lock_id(item: CastModel) -> str | None:
    """Return the character's bound trained LoRA toolbox item ID, if any."""
    return (item.design or {}).get("lora_item_id") or None


def _settle(db: Session, item: CastModel, view: str, asset_id: str, model: str) -> None:
    """定下这张。重选主图时级联标旧所有下游衍生资产，角色图交给 character-refs 记版本。"""
    old_current = _picture(item, view).get("current")
    if item.kind != "character":
        _keep(item, view, [asset_id], asset_id)
        if old_current and old_current != asset_id:
            lineage.mark_downstream_stale(db, old_current, asset_id, reason=f"造型“{item.name}”的“{view}”画面已重选", project_id=item.id)
        return
    vault = AssetVault(settings.resolved_data_dir() / "vault")
    source = db.get(AssetModel, asset_id)
    with tempfile.TemporaryDirectory(prefix="nrlm_cast_") as tmp:
        file = Path(tmp) / "marked"
        done = _refs("record", asset=item.design["asset"], view=view, input=str(vault.object_path(source.sha256)), output=str(file), model=model)
        _, size, digest = vault.store_bytes(file.read_bytes())
    marked = AssetModel(project_id=item.id, sha256=digest, size=size, mime=source.mime, media_info=source.media_info, source={"origin": "cast", "from": asset_id}, original_name=f"{item.name} {view}{Path(source.original_name).suffix}")
    db.add(marked)
    db.flush()
    lineage.record_edges(db, [asset_id], [marked.id], relation="cast_marked", project_id=item.id)
    item.design = {**item.design, "asset": done["asset"]}
    now = _picture(item, view)
    item.pictures = {**(item.pictures or {}), view: {"current": marked.id, "all": [marked.id if a == asset_id else a for a in now["all"]] if asset_id in now["all"] else [*now["all"], marked.id]}}
    if old_current and old_current != marked.id:
        lineage.mark_downstream_stale(db, old_current, marked.id, reason=f"造型“{item.name}”的“{view}”画面已重选", project_id=item.id)


def on_job_done(db: Session, job: JobModel) -> None:
    item = db.get(CastModel, job.params["cast"]["id"])
    if item is None:
        return
    view = job.params["cast"]["view"]
    if view == VOICE:
        item.voice = {**item.voice, "all": [*item.voice["all"], *job.outputs], "current": item.voice["current"] or job.outputs[0]}
    elif next((v["anchor"] for v in views(item) if v["view"] == view), True) or view == "angles":
        _keep(item, view, job.outputs, None)  # 候选由用户挑
    else:
        _settle(db, item, view, job.outputs[0], job.model_ids[0])
    emit_event(db, "cast.changed", {"cast_id": item.id, "view": view}, project_id=item.id)


# —— 请来演 ——
def join(db: Session, item: CastModel, project: ProjectModel, name: str) -> None:
    """放进一部片：镜头里提到这个名字，就带上它的参考图和声音。"""
    anchor = _picture(item, kind_of(item)["anchor"])["current"]
    if not anchor:
        raise HTTPException(status_code=409, detail={"code": "not_ready", "message": "还没有挑定样子，先在造型室挑一张"})
    prompt = next(v["text"] for v in views(item) if v["anchor"])
    data = json.loads(json.dumps(project.script_data or {}))
    data.setdefault("sheets", {})[name] = {"kind": item.kind, "prompt": prompt, "asset_id": anchor, "cast_id": item.id}
    project.script_data = data
    if item.kind != "character":
        return
    row = db.query(CharacterBibleModel).filter_by(project_id=project.id, name=name).one_or_none() or CharacterBibleModel(project_id=project.id, series_id=project.series_id, name=name)
    row.appearance = "；".join(f["text"] for f in facts(item))
    row.ref_asset_ids = [p["current"] for p in item.pictures.values() if p["current"]]
    row.voice_profile = {"say": item.voice.get("say", ""), "asset_id": item.voice.get("current")}
    if bound_lora := lora_lock_id(item):
        row.lora_lock_id = bound_lora
    db.add(row)
    if project.series_id:
        shared = db.query(CharacterBibleModel).filter_by(series_id=project.series_id, project_id=None, name=name).one_or_none() or CharacterBibleModel(series_id=project.series_id, project_id=None, name=name)
        shared.appearance = row.appearance
        shared.ref_asset_ids = list(row.ref_asset_ids or [])
        shared.voice_profile = dict(row.voice_profile or {})
        if row.lora_lock_id:
            shared.lora_lock_id = row.lora_lock_id
        db.add(shared)
