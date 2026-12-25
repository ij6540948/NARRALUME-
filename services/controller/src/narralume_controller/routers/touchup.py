"""对一件素材或一个镜头直接做的处理：放大、补帧、擦东西、换人、去停顿、转文字……做法全在 config/touchup.json。

每次都出新文件，原来的不动；从镜头上做的，结果就是这个镜头的新一版。
"""
from __future__ import annotations

import asyncio
import json
import random
import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any, Literal

import pysubs2
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session
from temporalio import activity
from temporalio.exceptions import ApplicationError

from adapters.ai_director import DirectorError
from adapters.media_engine import find_ffmpeg_binary

from .. import db as dbm
from .. import part as parts
from .. import production, rights
from ..db import get_db
from ..helpers import load_config
from ..models import AssetModel, JobModel, ProjectModel, QualificationModel, ShotModel, TakeModel
from .core_v1 import _serialize_job, _vault
from .desk import DESK

router = APIRouter(prefix="/api/v1/touchup", tags=["touchup"])
READABLE = (".srt", ".txt", ".vtt", ".tsv")


def _tools() -> dict[str, dict[str, Any]]:
    return {t["id"]: t for g in load_config("touchup.json")["groups"] for t in g["items"]}


@router.get("/options")
def touchup_options(db: Session = Depends(get_db)):
    """能做哪些，以及现在有没有电脑做得了。"""
    able = {(q.task_type, q.model_lock) for q in db.scalars(select(QualificationModel).where(QualificationModel.enabled.is_(True)))}
    names = load_config("generation_workflows.json")["model_names"]
    return {"groups": [{"name": g["name"], "items": [{**t, "model_name": names.get(t.get("model", "")), "ready": (t["capability"], t.get("model", "default")) in able} for t in g["items"] if not t.get("hidden")]} for g in load_config("touchup.json")["groups"]]}


class TouchupReq(BaseModel):
    id: str
    asset_ids: list[str] = Field(min_length=1, max_length=500)
    with_id: str = ""
    text: str = Field(default="", max_length=100_000)
    more: str = Field(default="", max_length=100_000)
    choices: dict[str, int] = Field(default_factory=dict)
    ratio: str = Field(default="", pattern=r"^(\d{1,2}:\d{1,2})?$")
    seconds: float | None = Field(default=None, gt=0, le=36000)
    part: tuple[float, float] | None = None  # 只做其中一段，从第几秒到第几秒
    cuts: list[tuple[float, float]] = Field(default_factory=list, max_length=2000)  # 要剪掉的时间段
    title: str = Field(default="", max_length=200)
    lines: list[dict[str, Any]] = Field(default_factory=list, max_length=5000)  # 配音用的对照台词：start、end、text、to
    project_id: str = ""
    shot_id: str = ""


def _asset(db: Session, asset_id: str, kinds: list[str]) -> AssetModel:
    asset = db.get(AssetModel, asset_id)
    if asset is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    if asset.mime.split("/")[0] not in kinds:
        raise HTTPException(status_code=422, detail={"code": "wrong_kind", "message": f"“{asset.original_name}”不是这一项能处理的素材"})
    return asset


def may_use(db: Session, assets: list[AssetModel], required_scopes: list[str] | tuple[str, ...] = ("pixel_reuse",)) -> None:
    """按细粒度 rights_scope 强制校验素材使用权；未声明商业权属或无权参考原片一律硬拦截。"""
    rights.assert_assets_allowed(db, assets, required_scopes=required_scopes, action_label="直接改画面、抽特征或复用原片")


def take_frame(db: Session, asset: AssetModel, at: float | None = None) -> AssetModel:
    """从视频里取一帧存成图；不说第几秒就取最后一帧。"""
    where = ["-sseof", "-0.5"] if at is None else ["-ss", f"{at:.3f}"]
    once = ["-update", "1"] if at is None else ["-frames:v", "1", "-update", "1"]
    vault = _vault()
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "last.png"
        subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", *where, "-i", str(vault.object_path(asset.sha256)), *once, str(out)], check=True, timeout=120)
        _, size, digest = vault.store_bytes(out.read_bytes())
    frame = AssetModel(project_id=asset.project_id, sha256=digest, size=size, mime="image/png", media_info={"bytes": size}, source={"origin": "touchup", "from": asset.id}, original_name=f"{Path(asset.original_name).stem} {'最后一帧' if at is None else '封面'}.png")
    db.add(frame)
    db.flush()
    return frame


def _picked(choice: dict[str, Any], req: TouchupReq) -> dict[str, Any]:
    return choice["items"][min(req.choices.get(choice["id"], 0), len(choice["items"]) - 1)]


def _srt(lines: list[dict[str, Any]], field: str) -> str:
    subs = pysubs2.SSAFile()
    subs.extend(pysubs2.SSAEvent(start=round(x["start"] * 1000), end=round(x["end"] * 1000), text=str(x[field]).strip()) for x in lines)
    return subs.to_string("srt")


def _params(tool: dict[str, Any], req: TouchupReq, asset: AssetModel) -> dict[str, Any]:
    params: dict[str, Any] = {**tool.get("params", {}), "seed": random.randrange(2**31)}
    for c in tool.get("choices", []):
        params |= _picked(c, req)["params"]
    for name, rule in tool.get("lookup", {}).items():
        params[name] = rule["table"][params[rule["by"]]][params[name]]
    if tool.get("words") == "translate":
        if not req.lines or not all(str(x.get("to", "")).strip() for x in req.lines):
            raise HTTPException(status_code=422, detail={"code": "not_translated", "message": "还有台词没有译文"})
        for key, field in (("srt_from", "text"), ("srt_to", "to")):
            params[key] = _srt(req.lines, field)
    elif tool.get("words"):
        if not req.cuts:
            raise HTTPException(status_code=422, detail={"code": "nothing_cut", "message": "还没有选要剪掉哪里"})
        params["cuts"] = [f"{a}sec,{b}sec" for a, b in req.cuts]
        params["title"] = req.title.strip()
    ask = tool.get("text")
    if ask:
        said = req.text.strip()
        if not said and not ask.get("optional"):
            raise HTTPException(status_code=422, detail={"code": "say_something", "message": ask["hint"]})
        params[ask["param"]] = ask.get("say", "{text}").replace("{text}", said).strip()
    if more := tool.get("more"):
        if more.get("required") and not req.more.strip():
            raise HTTPException(status_code=422, detail={"code": "say_something", "message": more["hint"]})
        params[more["param"]] = req.more.strip()
    long = (asset.media_info or {}).get("duration_s")
    if tool.get("seconds") and long:
        params["duration_s"] = long
    if tool.get("lengths"):
        params["duration_s"] = req.seconds or tool["lengths"][1]
    if tool.get("length_frames") and long:
        params["length"] = round(long * 24)
    if tool.get("aspect") or tool.get("ratio"):
        chosen_ratio = req.ratio if tool.get("ratio") and req.ratio else production.shape(asset)
        platform = load_config("platform.json")
        domain = tool["capability"].split(".")[0]
        if domain in platform["touchup_megapixels"]:
            params |= production.frame(chosen_ratio, platform["touchup_megapixels"][domain])
        elif chosen_ratio in platform["aspects"]:
            w, h = platform["aspects"][chosen_ratio]
            params |= {"aspect_ratio": chosen_ratio, "width": w, "height": h}
        else:
            params |= production.frame(chosen_ratio, platform["touchup_megapixels"]["video"])
    return {k: v for k, v in params.items() if v not in (None, "")}


@router.post("")
async def touch_up(req: TouchupReq, db: Session = Depends(get_db)):
    tool = _tools().get(req.id)
    if tool is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这种处理"})
    shot = db.get(ShotModel, req.shot_id) if req.shot_id else None
    if req.shot_id and (shot is None or shot.locked):
        raise HTTPException(status_code=409, detail={"code": "locked", "message": "这个镜头锁着或者已经不在了"})
    if req.project_id and db.get(ProjectModel, req.project_id) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    extra = []
    if "with" in tool:
        if not req.with_id:
            raise HTTPException(status_code=422, detail={"code": "need_more", "message": f"还要选一个：{tool['with']['name']}"})
        extra = [_asset(db, req.with_id, [tool["with"]["kind"]])]
    elif "optional_with" in tool and req.with_id:
        extra = [_asset(db, req.with_id, [tool["optional_with"]["kind"]])]
    given_assets = [_asset(db, a, tool["takes"]) for a in dict.fromkeys(req.asset_ids)]
    if tool.get("rights"):
        req_scopes = tuple(tool.get("required_scopes") or ("pixel_reuse",))
        may_use(db, given_assets, required_scopes=req_scopes)
    for sec in extra:
        sec_scopes = ("voice_clone",) if sec.mime.startswith("audio/") else ("pixel_reuse",)
        may_use(db, [sec], required_scopes=sec_scopes)
    if tool.get("together"):  # 选中的素材整批交给上游，怎么剪由它定
        params = _params(tool, req, given_assets[0]) | {"touchup": tool["id"], "source_asset": given_assets[0].id}
        if tool["id"] == "mix" and params.get("voice") == "no-voice" and not extra:
            params["subtitle_flag"] = "--no-subtitle-enabled"
        job = production.add_job(db, req.project_id or DESK, tool["capability"], params, asset_ids=[*(a.id for a in given_assets), *(e.id for e in extra)])
        db.commit()
        await production.launch_job(db, job)
        return {"items": [_serialize_job(job)]}
    jobs = []
    for asset in given_assets:
        start = take_frame(db, asset) if tool.get("last_frame") else asset
        params = _params(tool, req, asset) | {"touchup": tool["id"], "source_asset": asset.id}
        model = next((p["model"] for c in tool.get("choices", []) if "model" in (p := _picked(c, req))), tool.get("model", "default"))
        given = [start.id, *(e.id for e in extra)]
        if "part" in tool:
            a, b = parts.check(asset, req.part, tool["part"])
            params |= {"duration_s": round(b - a, 3), "part": {"source": asset.id, "from": a, "to": b, "sound": params.pop("sound"), "shot_id": req.shot_id}}
            ends = b >= (asset.media_info or {})["duration_s"] - 0.05
            given = [take_frame(db, asset, a).id, take_frame(db, asset, None if ends else b).id] if model == tool["model"] else [parts.cut_out(_vault(), db, asset, a, b).id]
        if tool.get("seconds_of_with"):
            params["duration_s"] = (extra[0].media_info or {}).get("duration_s")
        job = production.add_job(db, shot.project_id if shot else req.project_id or DESK, tool["capability"], params, asset_ids=given, model_ids=[model], as_is="model" in tool)
        if shot and "part" not in tool:  # 只做一段的，接回原片以后才算这个镜头的新一版
            db.add(TakeModel(shot_id=shot.id, job_id=job.id, input_digest=job.input_digest, params={"source": "touchup", "touchup": tool["id"]}, model_lock_ids=job.model_ids))
        jobs.append(job)
    db.commit()
    for job in jobs:
        await production.launch_job(db, job)
    return {"items": [_serialize_job(j) for j in jobs]}


def _lines(db: Session, asset_id: str) -> tuple[JobModel | None, list[dict[str, Any]]]:
    """这件素材识别出来的台词，一句一段。没识别过就没有。"""
    done = db.scalars(select(JobModel).where(JobModel.kind == "asr.transcribe", JobModel.params["source_asset"].as_string() == asset_id, JobModel.params["touchup"].as_string() == "transcribe", JobModel.state.not_in(("cancelled", "failed"))).order_by(desc(JobModel.created_at))).first()
    for asset_id in (done.outputs or []) if done else []:
        asset = db.get(AssetModel, asset_id)
        if asset and asset.original_name.endswith(".json"):
            said = json.loads(_vault().object_path(asset.sha256).read_text(encoding="utf-8"))["segments"]
            return done, [{"start": round(s["start"], 2), "end": round(s["end"], 2), "text": s["text"].strip(), "words": [{"text": w["word"], "start": round(w["start"], 2), "end": round(w["end"], 2)} for w in s.get("words", []) if "start" in w]} for s in said]
    return done, []


@router.get("/words")
def words(asset_id: str, db: Session = Depends(get_db)):
    """按文字剪、挑精彩段用的台词稿。"""
    asset = _asset(db, asset_id, ["video", "audio"])
    job, lines = _lines(db, asset_id)
    return {"lines": lines, "job": _serialize_job(job) if job and not lines else None, "duration_s": (asset.media_info or {}).get("duration_s"), "ask": load_config("touchup.json")["highlights"], "languages": [x["name"] for x in _tools()["transcribe"]["choices"][0]["items"]]}


def ask_ai(name: str, context: Any, want: str, project_id: str = "", **fields: str) -> dict[str, Any]:
    """project_id：用这部片子自己选好的方法和模型。"""
    d = production.director("toolbox", project_id)
    with tempfile.TemporaryDirectory() as tmp:
        try:
            return d.consult(name, d.question(name, context, want, **fields), Path(tmp))
        except (DirectorError, ValueError) as exc:
            raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc


class ScriptReq(BaseModel):
    asset_ids: list[str] = Field(min_length=1)
    want: str = ""


@router.post("/script")
def mix_script(req: ScriptReq, db: Session = Depends(get_db)):
    """请 AI 照选中的素材写混剪要念的文案，给用户看着改。"""
    assets = [_asset(db, a, _tools()["mix"]["takes"]) for a in dict.fromkeys(req.asset_ids)]
    materials = [{"name": a.original_name, "tags": (a.source or {}).get("tags", []), "words": [x["text"] for x in _lines(db, a.id)[1]]} for a in assets]
    db.commit()  # 问的时候不占着数据库
    return ask_ai("mix_script", {"materials": materials}, req.want)


class TranslateReq(BaseModel):
    language: str = Field(min_length=1, max_length=20)
    lines: list[dict[str, Any]] = Field(min_length=1, max_length=5000)
    want: str = Field(default="", max_length=100_000)


@router.post("/translate")
def translate(req: TranslateReq):
    """AI 把台词逐句译好，给用户看着改。"""
    script = {i: f"限 {x['end'] - x['start']:.1f} 秒：{x['text']}" for i, x in enumerate(req.lines, 1)}
    done = {x["n"]: x["text"] for x in ask_ai("translate_lines", script, req.want, language=req.language)["lines"]}
    return {"lines": [done.get(i, "") for i in script]}


class SubtitledReq(BaseModel):
    project_id: str
    language: str
    aspects: list[str] = Field(min_length=1)
    reframe: bool = False


@router.post("/subtitled")
async def subtitled(req: SubtitledReq, db: Session = Depends(get_db)):
    """给成片配一种语言的字幕，每个画幅各出一个文件。先译台词，再由电脑出文件，都在任务里做。"""
    project = db.get(ProjectModel, req.project_id)
    if project is None or not project.settings.get("film"):
        raise HTTPException(status_code=409, detail={"code": "no_film", "message": "还没有成片，先导出一条整片"})
    film = _asset(db, project.settings["film"]["asset_id"], ["video"])
    may_use(db, [film])
    if not _lines(db, film.id)[1]:
        raise HTTPException(status_code=409, detail={"code": "no_words", "message": "先听出这条成片的台词，才能配字幕"})
    aspects, render = load_config("platform.json")["aspects"], load_config("render.json")
    languages = {x["name"] for x in _tools()["transcribe"]["choices"][0]["items"]}
    if unknown := [*({req.language} - languages), *(x for x in req.aspects if x not in aspects)]:
        raise HTTPException(status_code=422, detail={"code": "unknown_choice", "message": f"没有登记这种语言或画幅：{'、'.join(unknown)}"})
    how, jobs = render["subtitle_versions"], []
    preset = render["presets"][how["preset"]]
    for aspect in dict.fromkeys(req.aspects):  # 写了两遍的只做一份
        width, height = (n * preset["scale"] for n in aspects[aspect])
        params = {**preset["consumer"], "width": width, "height": height, "translate": how["translate"], "aspect": aspect, "language": req.language, "title": f"{req.language}字幕 {aspect}", "source_asset": film.id, **({"reframe": True} if req.reframe else {})}
        jobs.append(production.add_job(db, project.id, how["capability"], params, asset_ids=[film.id], as_is=True))
    db.commit()
    await production.launch_job(db, *jobs)
    return {"items": [_serialize_job(j) for j in jobs]}


@activity.defn(name="translate_film")
async def translate_film(job_id: str) -> str:
    """请外接 AI 把成片台词译好，交回字幕；译文由 Temporal 记着。"""
    with dbm.SessionLocal() as db:
        job = db.get(JobModel, job_id)
        language, lines = job.params["language"], _lines(db, job.params["source_asset"])[1]
    try:
        said = (await production._alive(asyncio.to_thread(translate, TranslateReq(language=language, lines=lines)), threading.Event()))["lines"]
    except HTTPException as exc:
        raise ApplicationError(exc.detail["message"]) from exc
    if not all(t.strip() for t in said):
        raise ApplicationError(f"{language}还有台词没有译文")
    return _srt([{**x, "to": t} for x, t in zip(lines, said, strict=True)], "to")


@activity.defn(name="hand_words")
def hand_words(job_ids: list[str], srt: str) -> list[str]:
    """字幕写进这几个画幅的任务；翻译时被用户取消了的不再做。"""
    with dbm.SessionLocal() as db:
        going = [j for j in (db.get(JobModel, i) for i in job_ids) if j.state in production.ACTIVE_JOB_STATES]
        for job in going:
            job.params = {k: v for k, v in job.params.items() if k != "translate"} | {"srt": srt}
            production.queue_job(db, job, "台词译好了，等着出文件")
        db.commit()
        return [j.id for j in going]


class HighlightsReq(BaseModel):
    asset_id: str
    count: int = Field(ge=1, le=500)
    seconds: int = Field(ge=5, le=36000)
    want: str = Field(default="", max_length=100_000)


@router.post("/highlights")
def highlights(req: HighlightsReq, db: Session = Depends(get_db)):
    """AI 照台词稿挑几段，用户看过再切。"""
    _, lines = _lines(db, req.asset_id)
    if not lines:
        raise HTTPException(status_code=409, detail={"code": "no_words", "message": "先识别出台词，才能挑段"})
    script = {i: f"{s['start']:.0f}秒 {s['text']}" for i, s in enumerate(lines, 1)}
    clips = ask_ai("highlights", script, req.want, count=str(req.count), seconds=str(req.seconds))["clips"]
    return {"clips": [{**c, "start": lines[c["first"] - 1]["start"], "end": lines[c["last"] - 1]["end"]} for c in clips if c["first"] <= c["last"] <= len(lines)]}


class FunClipReq(BaseModel):
    asset_id: str
    project_id: str | None = None
    mode: Literal["text", "speaker"] = "text"
    target_text: str | None = Field(default=None, max_length=20_000)
    speaker_id: str | None = Field(default=None, max_length=120)
    use_funasr: bool = True


@router.post("/funclip")
async def touchup_funclip(req: FunClipReq, db: Session = Depends(get_db)):
    """Dispatch real modelscope/FunClip (+ FunASR) text- or speaker-guided clipping job."""
    asset = _asset(db, req.asset_id, ["video", "audio"])
    may_use(db, [asset])
    if req.project_id and db.get(ProjectModel, req.project_id) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if req.mode == "text" and not (req.target_text or "").strip():
        raise HTTPException(status_code=422, detail={"code": "target_text_required", "message": "按文字剪辑模式必须提供 target_text"})
    if req.mode == "speaker" and not (req.speaker_id or "").strip():
        raise HTTPException(status_code=422, detail={"code": "speaker_id_required", "message": "按说话人剪辑模式必须提供 speaker_id"})

    params: dict[str, Any] = {
        "mode": req.mode,
        "use_funasr": req.use_funasr,
        "asr_engine": "funasr" if req.use_funasr else "whisperx",
        "source_asset": asset.id,
        "touchup": "funclip",
    }
    if req.target_text and req.target_text.strip():
        params["target_text"] = req.target_text.strip()
    if req.speaker_id and req.speaker_id.strip():
        params["speaker_id"] = req.speaker_id.strip()

    job = production.add_job(
        db,
        req.project_id or asset.project_id or DESK,
        "media.funclip",
        params,
        asset_ids=[asset.id],
        as_is=True,
    )
    db.commit()
    await production.launch_job(db, job)
    return {
        "job": _serialize_job(job),
        "engine": "funclip",
        "asr_engine": params["asr_engine"],
    }


@router.get("/results")
def touchup_results(asset_id: str, db: Session = Depends(get_db)):
    """这件素材处理过什么、做出了什么。能读的文字直接带上。"""
    names = {i: t["name"] for i, t in _tools().items()}
    rows = db.scalars(select(JobModel).where(JobModel.params["source_asset"].as_string() == asset_id, JobModel.state != "cancelled").order_by(desc(JobModel.created_at)).limit(1000))
    items = []
    for job in rows:
        made = [a for a in (db.get(AssetModel, i) for i in job.outputs or []) if a]
        items.append({
            **_serialize_job(job),
            "name": job.params.get("title") or names.get(job.params.get("touchup"), "处理"),
            "made": [{"id": a.id, "name": a.original_name, "mime": a.mime, "text": _vault().object_path(a.sha256).read_text(encoding="utf-8", errors="replace")[:200_000] if a.original_name.endswith(READABLE) else None} for a in made],
        })
    return {"items": items}
