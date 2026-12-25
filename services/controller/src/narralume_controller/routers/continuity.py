"""场记：每个镜头里谁是什么样子、前后接不接得上、总时长对不对。

怎么算接得上、时长怎么分，都由外接 AI 照 drama-skills 和 shuohao-skills 的方法定；这里只递资料、核对回答说的是不是这些镜头、存下来。
"""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from opentimelineio.opentime import RationalTime
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from adapters.timeline_exchange import media_frames, simulated_timeline_length, timeline_length, timeline_timing_deltas

from .. import production
from ..db import get_db
from ..helpers import load_config, project_fps, record_revision
from ..models import ProjectModel, ShotModel
from .assist import _get, _shots
from .touchup import ask_ai

router = APIRouter(prefix="/api/v1/projects/{project_id}", tags=["continuity"])


def _kinds() -> list[str]:
    states = load_config("director.json")["continuity"]["schema"]["properties"]["shots"]["items"]["properties"]["states"]
    return states["items"]["properties"]["kind"]["enum"]


def _by_number(answer: list[dict[str, Any]], shots: list[ShotModel]) -> dict[int, ShotModel]:
    known = dict(enumerate(shots, 1))
    if wrong := sorted({x["number"] for x in answer} - set(known)):
        raise HTTPException(status_code=502, detail={"code": "bad_answer", "message": f"AI 说到了没有的镜头：{'、'.join(map(str, wrong))}，再问一次"})
    return known


def _target(db: Session, project: ProjectModel) -> int:
    """定好的片长是多少格，由 OpenTimelineIO 按这部片子的帧率换。"""
    return RationalTime.from_seconds(float(production.project_setting(db, project.id, "duration_seconds")), float(project_fps(project))).to_frames()


def _now(db: Session, project: ProjectModel) -> dict[str, Any]:
    kept, shots = project.settings.get("continuity") or {}, _shots(db, project.id)
    numbers = {s.id: (n, s) for n, s in enumerate(shots, 1)}
    open_ones = [c for c in kept.get("conflicts", []) if c["shot_id"] in numbers and numbers[c["shot_id"]][1].prompt == c["was"]]  # 描述改过的就是处理过了
    target = _target(db, project)
    tl_frames = timeline_length(project.timeline_data)
    film = (project.settings or {}).get("film") or {}
    actual_film_frames = media_frames(float(film["seconds"]), project.timeline_data["fps"]) if film.get("seconds") is not None else None
    film_delta = (actual_film_frames - target) if actual_film_frames is not None else None
    within_tolerance = abs(tl_frames - target) <= 1 and (film_delta is None or abs(film_delta) <= 1)
    return {
        "length": {
            "target": target,
            "timeline": tl_frames,
            "delta_frames": tl_frames - target,
            "actual_film_frames": actual_film_frames,
            "film_delta_frames": film_delta,
            "within_tolerance": within_tolerance,
            "edited": bool(project.timeline_data.get("edited")),
        },
        "asked": bool(kept),
        "kinds": _kinds(),
        "locks": kept.get("locks", []),
        "conflicts": [{"shot_id": c["shot_id"], "number": numbers[c["shot_id"]][0], "what": c["what"], "prompt": c["prompt"], "locked": numbers[c["shot_id"]][1].locked} for c in open_ones],
        "shots": [{"id": s.id, "number": n, "title": s.title, "states": s.character_states or []} for n, s in enumerate(shots, 1)],
    }


@router.get("/continuity")
def read_continuity(project_id: str, db: Session = Depends(get_db)):
    return _now(db, _get(db, ProjectModel, project_id, "项目"))


class AskReq(BaseModel):
    want: str = ""


@router.post("/continuity")
def check_continuity(project_id: str, req: AskReq, db: Session = Depends(get_db)):
    """请 AI 当场记，把整部片子过一遍。用户亲手定的当事实给它，回来也不覆盖。"""
    project, shots = _get(db, ProjectModel, project_id, "项目"), _shots(db, project_id)
    if not shots:
        raise HTTPException(status_code=409, detail={"code": "no_shots", "message": "还没有镜头"})
    about = production.director_context(db, project)
    asked = {**about, "shots": [{**x, "states": s.character_states or []} for x, s in zip(about["shots"], shots, strict=True)]}
    db.commit()  # 问的时候不占着数据库
    answer = ask_ai("continuity", asked, req.want, project_id)
    shots = _shots(db, project_id)
    known = _by_number([*answer["shots"], *answer["conflicts"], *({"number": n} for x in answer["locks"] for n in x["shots"])], shots)
    for x in answer["shots"]:
        shot = known[x["number"]]
        mine = [s for s in shot.character_states or [] if s.get("mine")]
        fixed = {(s["who"], s["kind"]) for s in mine}
        shot.character_states = [*mine, *({k: v for k, v in s.items() if k != "mine"} for s in x["states"] if (s["who"], s["kind"]) not in fixed)]
    conflicts = [{"shot_id": known[c["number"]].id, "was": known[c["number"]].prompt, "what": c["what"], "prompt": c["prompt"]} for c in answer["conflicts"]]
    locks = [{"name": x["name"], "phrase": x["phrase"], "shot_ids": [known[n].id for n in x["shots"]]} for x in answer["locks"]]
    project.settings = {**project.settings, "continuity": {"locks": locks, "conflicts": conflicts}}
    record_revision(db, project, "continuity", {"conflicts": len(conflicts)})
    db.commit()
    return _now(db, project)


class State(BaseModel):
    who: str = Field(min_length=1)
    kind: str
    now: str = Field(min_length=1)
    since: int = Field(ge=1)
    why: str = ""


class StatesReq(BaseModel):
    states: list[State]


@router.put("/shots/{shot_id}/states")
def set_states(project_id: str, shot_id: str, req: StatesReq, db: Session = Depends(get_db)):
    """用户自己定的状态。和原来一样的不算他改的。"""
    project, shot = _get(db, ProjectModel, project_id, "项目"), _get(db, ShotModel, shot_id, "镜头")
    if shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    if any(s.kind not in _kinds() for s in req.states):
        raise HTTPException(status_code=422, detail={"code": "unknown_choice", "message": "没有这一类状态"})
    before = shot.character_states or []
    shot.character_states = [s if (s := x.model_dump()) in before else {**s, "mine": True} for x in req.states]
    record_revision(db, project, "set_states", {"shot_id": shot_id})
    db.commit()
    return _now(db, project)


@router.post("/fit")
def fit_length(project_id: str, req: AskReq, db: Session = Depends(get_db)):
    """请 AI 把每个镜头的长短重新分，总数正好等于定好的片长。只给看，不改。"""
    project, shots = _get(db, ProjectModel, project_id, "项目"), _shots(db, project_id)
    if not shots:
        raise HTTPException(status_code=409, detail={"code": "no_shots", "message": "还没有镜头"})
    if project.timeline_data.get("edited"):  # 亲手剪过以后，改镜头时长不会再动时间线
        raise HTTPException(status_code=409, detail={"code": "edited", "message": "这条时间线亲手剪过，长短到剪辑台里调，这里会跟着显示"})
    fps, target = project_fps(project), _target(db, project)
    timing = timeline_timing_deltas(project.timeline_data)
    context = {
        "shots": [{"number": n, "frames": s.duration_frames, "locked": s.locked, "content": s.prompt, "lines": [x["text"] for x in s.sound_cues or []], "voices": [{"at": x["at"], "seconds": x["say"]["seconds"]} for x in s.sound_cues or [] if x.get("say")]} for n, s in enumerate(shots, 1)],
        "timing": timing,
    }
    before = {n: (s.id, s.title, s.duration_frames, s.locked) for n, s in enumerate(shots, 1)}
    db.commit()
    answer = ask_ai("fit_length", context, req.want, project_id, target=str(target), fps=str(float(fps)))
    new = {x["number"]: x for x in answer["shots"]}
    moved = [n for n, (_, _, was, locked) in before.items() if locked and n in new and new[n]["frames"] != was]
    proposed_by_shot = {shot_id: new[n]["frames"] for n, (shot_id, _, _, _) in before.items() if n in new}
    simulated = simulated_timeline_length(project.timeline_data, proposed_by_shot) if set(new) == set(before) else -1
    if set(new) != set(before) or abs(simulated - target) > 1 or moved:
        raise HTTPException(status_code=409, detail={"code": "not_fit", "message": answer["say"] or "这次没对齐到定好的片长，再试一次"})
    return {"say": answer["say"], "target": target, "simulated_timeline": simulated, "shots": [{"id": shot_id, "number": n, "title": title, "was": was, "frames": new[n]["frames"], "why": new[n]["why"]} for n, (shot_id, title, was, _) in before.items()]}
