"""一场戏连着拍：几个镜头交给会记住人、声音和地点的模型一次做完，再按镜头切开，各归各位。

一段段接着算、记住谁长什么样，是第二引擎自带的 JoyAI-Echo；切开用 auto-editor。这里只把分镜写成它要的分段格式，并记好每个镜头在哪一段。
"""
from __future__ import annotations

import random
import re
from typing import Any

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import production
from .helpers import load_config, project_fps
from .models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, ShotModel, TakeModel


def _frames(seconds: float, cfg: dict[str, Any]) -> int:
    """模型一段的帧数只能是 8 的倍数加 1，取最接近的，切的时候才对得准。"""
    return max(cfg["least"], round((seconds * cfg["fps"] - 1) / cfg["step"]) * cfg["step"] + 1)


def _words(project: ProjectModel, shot: ShotModel, looks: dict[str, str]) -> str:
    refs = shot.camera.get("references", [])
    said = re.sub(r"<?Picture (\d+)>?", lambda m: refs[int(m[1]) - 1] if int(m[1]) <= len(refs) else "", shot.prompt)
    who = [f"{n}: {looks[n]}." for n in dict.fromkeys([*refs, *production.named_in(project, said)]) if looks.get(n)]
    return " ".join(" ".join([*who, said, production.continuity_words(project, shot)]).split())  # 空行是分段的意思，一个镜头里不能有


def _seen_before(db: Session, project: ProjectModel, first: ShotModel) -> AssetModel | None:
    """前面已经拍好、有同一个人又有声音的镜头，拿来让模型先认人。"""
    people = set(first.camera.get("references", []))
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id, ShotModel.order_index < first.order_index).order_by(ShotModel.order_index.desc())):
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        film = db.get(AssetModel, take.output_asset_ids[0]) if take and take.output_asset_ids else None
        if film and film.mime.startswith("video/") and (film.media_info or {}).get("audio") and people & set(shot.camera.get("references", [])):
            return film
    return None


def start(db: Session, project: ProjectModel, shots: list[ShotModel], before: AssetModel | None = None) -> JobModel:
    """太长的一场分几批，后一批先看前一批拍出来的，人还是那个人。"""
    cfg = load_config("platform.json")["one_scene"]
    if any(s.locked for s in shots):
        raise HTTPException(status_code=409, detail={"code": "locked", "message": "这一场里有锁着的镜头，解锁后再连着拍"})
    if len(shots) < 2 and before is None:
        raise HTTPException(status_code=409, detail={"code": "one_shot", "message": "这一场只有一个镜头，直接出片就行"})
    if empty := [s.title for s in shots if not s.prompt.strip()]:
        raise HTTPException(status_code=409, detail={"code": "no_words", "message": f"先写好这些镜头拍什么：{'、'.join(empty)}"})
    looks = {c.name: c.appearance for c in db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id))}
    windows, parts, at, style = [], [], 0, production.style_pack(project)
    for shot in shots:
        frames = _frames(shot.duration_frames / project_fps(project), cfg)
        if parts and at + frames > cfg["max_seconds"] * cfg["fps"]:
            break
        windows.append(cfg["window"].format(frames=frames, name=f"shot{len(parts) + 1}", words=_words(project, shot, looks)))
        parts.append({"shot_id": shot.id, "from": at / cfg["fps"], "to": (at + frames) / cfg["fps"], "made_from": production.basis(project, shot, style)})
        at += frames
    before = before or _seen_before(db, project, shots[0])
    params = {
        "prompt": "\n\n".join(windows), "frames": at, "duration_s": at / cfg["fps"], "seed": random.randrange(2**31), "one_scene": parts, "rest": [s.id for s in shots[len(parts):]],
        **production.shot_frame(project),
    }
    return production.add_job(db, project.id, "video.generate", params, asset_ids=[before.id] if before else [], model_ids=[cfg["model"]], as_is=True)


def on_job_done(db: Session, job: JobModel) -> list[JobModel]:
    """拍完切开：每个镜头得到自己的一版；没轮到的镜头接着拍。"""
    parts = (job.params or {}).get("one_scene")
    if not parts or not job.outputs:
        return []
    film, out = db.get(AssetModel, job.outputs[0]), []
    for part in parts:
        shot = db.get(ShotModel, part["shot_id"])
        if shot is None:
            continue
        cuts = ([f"0sec,{part['from']}sec"] if part["from"] else []) + ([f"{part['to']}sec,end"] if part is not parts[-1] else [])
        if not cuts:  # 这一批只有它一个，不用切
            take = TakeModel(shot_id=shot.id, job_id=job.id, input_digest=job.input_digest, output_asset_ids=[film.id], params={"source": "one_scene"}, model_lock_ids=job.model_ids)
            db.add(take)
            db.flush()
            shot.selected_take_id = shot.selected_take_id or take.id
            if shot.selected_take_id == take.id:
                production.show_on_shot(db, shot, film.id)
            continue
        cut = production.add_job(db, job.project_id, "media.proxy", {"mode": "cut", "cuts": cuts, "shot_id": shot.id, "made_from": part["made_from"], "title": shot.title}, asset_ids=[film.id], as_is=True)
        db.add(TakeModel(shot_id=shot.id, job_id=cut.id, input_digest=cut.input_digest, params={"source": "one_scene", "made_from": part["made_from"]}, model_lock_ids=job.model_ids))
        out.append(cut)
    rest = [s for i in job.params["rest"] if (s := db.get(ShotModel, i)) and not s.locked]
    return [*out, start(db, db.get(ProjectModel, job.project_id), rest, film)] if rest else out
