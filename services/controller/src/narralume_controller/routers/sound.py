"""声音工作台：给角色定声音、念对白、配音效、配乐。"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.ai_director import DirectorError

from .. import production, rights, sound
from ..db import get_db
from ..helpers import lay_sounds, load_config, record_revision
from ..models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel
from .core_v1 import _serialize_job
from .touchup import _tools

router = APIRouter(prefix="/api/v1/projects/{project_id}/sound", tags=["sound"])


def _project(project_id: str, db: Session = Depends(get_db)) -> ProjectModel:
    project = db.get(ProjectModel, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return project


def _shot(db: Session, project: ProjectModel, shot_id: str) -> ShotModel:
    shot = db.get(ShotModel, shot_id)
    if shot is None or shot.project_id != project.id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不在了"})
    return shot


@router.get("")
def desk(project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    """声音这一页要的全部：谁在说话、每句对白配好没有、每个镜头的音效、配乐。"""
    shots, fps = sound.shots_of(db, project.id), production.project_fps(project)
    latest: dict[Any, JobModel] = {}
    for j in db.scalars(select(JobModel).where(JobModel.project_id == project.id, JobModel.kind.in_(("audio.tts", "audio.sfx", "audio.music", "audio.lip", "asr.transcribe"))).order_by(JobModel.created_at)):
        if note := (j.params or {}).get("sound"):
            latest[(note["what"], note.get("shot_id"), note.get("index"), note.get("who"))] = j
    doing = lambda *key: _serialize_job(j) if (j := latest.get(key)) and (j.state in production.ACTIVE_JOB_STATES or j.state == "failed") else None  # noqa: E731
    speakers = list(dict.fromkeys(x["who"] for s in shots for x in s.sound_cues or [] if x.get("who")))
    rows = []
    for s in shots:
        length = float(s.duration_frames / fps)
        shown = db.get(AssetModel, s.preview_url.split("/")[-2]) if s.preview_url else None
        cues = s.sound_cues or []
        rows.append({
            "id": s.id, "number": s.order_index, "title": s.title, "seconds": length, "preview_url": s.preview_url, "film": bool(shown and shown.mime.startswith("video/")),
            "own_sound": (s.camera or {}).get("own_sound", "keep"), "foley": (s.camera or {}).get("foley"), "foley_job": doing("foley", s.id, None, None), "lips_job": doing("lips", s.id, None, None), "hear_job": doing("heard", s.id, None, None),
            "lips": bool(shown and (s.camera or {}).get("lips") == shown.id), "lips_off": next((x["detail"] or "没跟上" for x in (take.scores or []) if x["id"] == "lips" and not x["ok"]), "") if (take := db.get(TakeModel, s.selected_take_id) if s.selected_take_id else None) else "", "voiced": any(x.get("say") for x in cues),
            "lines": [{**x, "index": i, "job": doing("line", s.id, i, None), "over": max(0.0, round(x["at"] + x["say"]["seconds"] / load_config("sound.json")["fastest"] - (cues[i + 1]["at"] if i + 1 < len(cues) else length), 1)) if x.get("say") else 0} for i, x in enumerate(cues)],
        })
    return {
        "people": [{"name": n, **{k: v for k, v in sound.voice_of(db, project, n).items() if k in ("say", "asset_id", "consent")}, "job": doing("voice", None, None, n)} for n in speakers],
        "shots": rows,
        "music": (project.settings or {}).get("music"),
        "music_job": doing("music", None, None, None),
        "tunes": [{"asset_id": j.outputs[0], "tags": j.params.get("prompt", "")} for j in db.scalars(select(JobModel).where(JobModel.project_id == project.id, JobModel.kind == "audio.music", JobModel.state == "succeeded").order_by(desc(JobModel.created_at)).limit(1000)) if j.outputs],
        "consent": load_config("sound.json")["consent"],
        "languages": [{"id": x["params"]["language"], "name": x["name"]} for x in _tools()["transcribe"]["choices"][0]["items"]],
        "ready": {k: production.can_do(db, v) for k, v in {"speech": "audio.tts", "foley": "audio.sfx", "lips": "audio.lip", "hear": "asr.transcribe", "music": "audio.music"}.items()},
    }


async def _go(db: Session, jobs: list[JobModel]) -> dict[str, Any]:
    db.commit()
    for job in jobs:
        await production.launch_job(db, job)
    db.commit()
    return {"items": [_serialize_job(j) for j in jobs]}


class VoiceReq(BaseModel):
    who: str = Field(min_length=1, max_length=60)
    say: str = Field(default="", max_length=100_000)  # 描述一个声音
    asset_id: str = ""  # 或者用现成的录音
    consent: str = ""


@router.post("/voices")
async def set_voice(req: VoiceReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    if not req.asset_id:
        if not req.say.strip():
            raise HTTPException(status_code=422, detail={"code": "say_something", "message": "说说这个声音是什么样的"})
        return await _go(db, [sound.audition(db, project, req.who, req.say.strip())])
    asset = db.get(AssetModel, req.asset_id)
    if asset is None or not asset.mime.startswith("audio/"):
        raise HTTPException(status_code=422, detail={"code": "wrong_kind", "message": "要用一段录音"})
    if req.consent not in {c["id"] for c in load_config("sound.json")["consent"]}:
        raise HTTPException(status_code=422, detail={"code": "need_consent", "message": "先说明这个声音是谁的、能不能用"})
    rights.assert_assets_allowed(db, [asset], required_scopes=("voice_clone",), action_label="用于声音克隆或角色配音")
    row = sound.person(db, project, req.who, make=True)
    row.voice_profile = {**(row.voice_profile or {}), "asset_id": asset.id, "consent": {"kind": req.consent, "sha256": asset.sha256, "at": datetime.now(timezone.utc).isoformat()}}
    db.commit()
    return {"items": []}


class LineReq(BaseModel):
    shot_id: str
    index: int = Field(ge=0)
    text: str = Field(default="", max_length=100_000)
    who: str = Field(default="", max_length=60)
    how: str = Field(default="", max_length=100_000)
    at: float | None = Field(default=None, ge=0)
    seconds: float | None = Field(default=None, gt=0)


@router.put("/lines")
def write_line(req: LineReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    """改一句对白；序号排到最后就是新加一句，词清空就是删掉。词改了，原来念的那条就不要了。"""
    shot = _shot(db, project, req.shot_id)
    lines, length = json.loads(json.dumps(shot.sound_cues or [])), float(shot.duration_frames / production.project_fps(project))
    if req.index > len(lines):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这句对白"})
    if not req.text.strip():
        lines[req.index : req.index + 1] = []
    else:
        start = lines[-1]["at"] + lines[-1]["seconds"] if lines else 0.0
        was = lines[req.index] if req.index < len(lines) else {"at": min(start, max(0.0, length - 1)), "seconds": max(1.0, length - start)}
        now = {**was, "text": req.text.strip(), "who": req.who.strip(), "how": req.how.strip(), "at": min(was["at"] if req.at is None else req.at, max(0.0, length - 0.5)), "seconds": req.seconds or was["seconds"]}
        if (was.get("text"), was.get("who", ""), was.get("how", "")) != (now["text"], now["who"], now["how"]):
            now.pop("say", None)
        lines[req.index : req.index + 1] = [now]
    shot.sound_cues = sorted(lines, key=lambda x: x["at"])
    db.flush()
    lay_sounds(project, sound.shots_of(db, project.id))
    record_revision(db, project, "sound.line", {"shot_id": shot.id})
    db.commit()
    return {"lines": len(shot.sound_cues)}


class SpeakReq(BaseModel):
    items: list[tuple[str, int]] = Field(default_factory=list, max_length=2000)  # 空的就是把还没配的都配上


@router.post("/speak")
async def speak(req: SpeakReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    picked = req.items or [(s.id, i) for s in sound.shots_of(db, project.id) for i, x in enumerate(s.sound_cues or []) if not x.get("say")]
    jobs = []
    for shot_id, i in picked:
        shot = _shot(db, project, shot_id)
        if i >= len(shot.sound_cues or []):
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这句对白"})
        jobs.append(sound.speak(db, project, shot, i))
    if not jobs:
        raise HTTPException(status_code=409, detail={"code": "nothing_to_say", "message": "每一句都配好了"})
    return await _go(db, jobs)


def _films(db: Session, project: ProjectModel, shot_ids: list[str], what: str) -> list[ShotModel]:
    shots = [_shot(db, project, i) for i in shot_ids]
    for s in shots:
        shown = db.get(AssetModel, s.preview_url.split("/")[-2]) if s.preview_url else None
        if shown is None or not shown.mime.startswith("video/"):
            raise HTTPException(status_code=409, detail={"code": "no_film", "message": f"镜头 {s.order_index} 还没有视频，先出片再{what}"})
    return shots


class LipsReq(BaseModel):
    shot_ids: list[str] = Field(min_length=1, max_length=500)


@router.post("/lips")
async def lips(req: LipsReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    shots = _films(db, project, req.shot_ids, "对口型")
    for s in shots:
        if s.locked:
            raise HTTPException(status_code=409, detail={"code": "locked", "message": f"镜头 {s.order_index} 锁着，先解锁"})
        if not any(x.get("say") for x in s.sound_cues or []):
            raise HTTPException(status_code=409, detail={"code": "nothing_said", "message": f"镜头 {s.order_index} 的对白还没配音"})
    return await _go(db, [sound.lips(db, project, s) for s in shots])


class HearReq(BaseModel):
    shot_id: str
    language: str = Field(default="zh", pattern="^[a-z]{2}$")


@router.post("/hear")
async def hear(req: HearReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    return await _go(db, [sound.listen(db, project, _films(db, project, [req.shot_id], "听台词")[0], req.language)])


class FoleyReq(BaseModel):
    shot_ids: list[str] = Field(min_length=1, max_length=500)
    text: str = Field(default="", max_length=100_000)


@router.post("/foley")
async def foley(req: FoleyReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    return await _go(db, [sound.foley(db, project, s, req.text.strip()) for s in _films(db, project, req.shot_ids, "配音效")])


class MusicReq(BaseModel):
    text: str = Field(default="", max_length=100_000)
    lyrics: str = Field(default="", max_length=100_000)
    asset_id: str | None = None  # 换成现成的一段


@router.post("/music")
async def music(req: MusicReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    if req.asset_id:
        asset = db.get(AssetModel, req.asset_id)
        if asset is None or not asset.mime.startswith("audio/"):
            raise HTTPException(status_code=422, detail={"code": "wrong_kind", "message": "要选一段音乐"})
        rights.assert_assets_allowed(db, [asset], required_scopes=("pixel_reuse",), action_label="作为项目配乐使用")
        project.settings = {**project.settings, "music": {"asset_id": asset.id, "seconds": asset.media_info["duration_s"], "tags": asset.original_name}}
        lay_sounds(project, sound.shots_of(db, project.id))
        return await _go(db, [])
    if not req.text.strip():
        raise HTTPException(status_code=422, detail={"code": "say_something", "message": "说说想要什么样的音乐"})
    return await _go(db, [sound.score(db, project, req.text.strip(), req.lyrics.strip())])


@router.delete("/music")
def no_music(project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    project.settings = {**project.settings, "music": None}
    lay_sounds(project, sound.shots_of(db, project.id))
    db.commit()
    return {"music": None}


class IdeaReq(BaseModel):
    want: str = Field(default="", max_length=100_000)


@router.post("/music/idea")
def music_idea(req: IdeaReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    try:
        return {"text": sound.music_brief(project, sound.shots_of(db, project.id), req.want)}
    except (DirectorError, ValueError) as exc:
        raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)}) from exc


class OwnReq(BaseModel):
    shot_ids: list[str] = Field(min_length=1, max_length=2000)
    keep: Literal["keep", "low", "off"]
    foley: bool = True  # 关掉就把配好的音效拿走


@router.post("/original")
def original(req: OwnReq, project: ProjectModel = Depends(_project), db: Session = Depends(get_db)):
    """镜头自己带的声音留着、调小还是关掉。"""
    for shot in (_shot(db, project, i) for i in req.shot_ids):
        shot.camera = {**{k: v for k, v in (shot.camera or {}).items() if req.foley or k != "foley"}, "own_sound": req.keep}
    db.flush()
    lay_sounds(project, sound.shots_of(db, project.id))
    db.commit()
    return {"updated": len(req.shot_ids)}
