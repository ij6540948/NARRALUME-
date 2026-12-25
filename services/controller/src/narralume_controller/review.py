"""AI 审片：把每个镜头按时间抽几个时刻交给外接 AI 看，要重拍的由它写好改法。

看片和判断都是用户登录的那家 AI 做，方法用 drama-skills 自带的《成片看片与返工分流指南》，提示词、技能和模型在设置里都能换；这里只抽画面、送过去、把结论记到这一版上。
"""
from __future__ import annotations

import subprocess
import tempfile
import threading
from pathlib import Path
from typing import Any

import jsonschema
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.ai_director import DirectorError
from adapters.media_engine import find_ffmpeg_binary

from . import db as dbm
from . import production, quality
from .helpers import emit_event, record_revision
from .models import AssetModel, ProjectModel, ShotModel, TakeModel

STEP = "review"


def _in_use(db: Session, project_id: str) -> list[tuple[ShotModel, TakeModel, AssetModel]]:
    out = []
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)):
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        film = db.get(AssetModel, take.output_asset_ids[0]) if take and take.output_asset_ids else None
        if film and film.mime.startswith("video/"):
            out.append((shot, take, film))
    return out


def moments(film: AssetModel, out: Path, cfg: dict[str, Any]) -> Path:
    count, columns = cfg["moments"]["count"], cfg["moments"]["columns"]
    length = (film.media_info or {}).get("duration_s") or 1.0
    subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", "-i", str(production.vault().object_path(film.sha256)), "-vf", f"fps={count / length:.4f}:round=up,scale={cfg['width']}:-2,tile={columns}x{-(-count // columns)}", "-frames:v", "1", "-update", "1", str(out)], check=True, timeout=120)
    return out


def _earlier(db: Session, shot: ShotModel, now: TakeModel) -> list[str]:
    """这个镜头以前几版被指出过什么毛病。"""
    past = db.scalars(select(TakeModel).where(TakeModel.shot_id == shot.id, TakeModel.id != now.id).order_by(TakeModel.created_at))
    return [c["detail"] for t in past for c in t.scores or [] if c["id"] == "director" and c["detail"]]


def unseen(db: Session, project_id: str) -> list[str]:
    """在用的版本里 AI 还没看过的。"""
    return [take.id for _, take, _ in _in_use(db, project_id) if quality.verdict(take) is None]


def watch(project_id: str, stop: threading.Event | None = None, only_new: bool = False) -> dict[str, Any]:
    """看一遍，逐个镜头记下行不行、为什么、怎么改。用户锁定的和自己定过的也看，但只说不改。"""
    d = production.director(project_id)
    with dbm.SessionLocal() as db:
        ok_egress, egress_reason = production.egress_allowed(db.get(ProjectModel, project_id), d.cfg["active"])
        if not ok_egress:
            emit_event(db, "egress.blocked", {"entry": "review", "provider_id": d.cfg["active"], "reason": egress_reason}, project_id=project_id)
            db.commit()
            raise DirectorError(f"egress_blocked: {egress_reason}")
    cfg, found, said = d.cfg[STEP], {}, []
    with tempfile.TemporaryDirectory(prefix="narralume-review-") as tmp:
        with dbm.SessionLocal() as db:
            fresh = unseen(db, project_id)
            rows, about = [r for r in _in_use(db, project_id) if not only_new or r[1].id in fresh], production.director_context(db, db.get(ProjectModel, project_id))
            takes = {shot.order_index: take.id for shot, take, _ in rows}
            seen = [(moments(film, Path(tmp) / f"{s.order_index:03d}.jpg", cfg), {"number": s.order_index, "content": (s.camera or {}).get("summary") or s.title, "prompt": s.prompt, "references": (s.camera or {}).get("references", []), "lines": [x["text"] for x in s.sound_cues or []], "must_match": s.character_states or [], "heard": next((c["detail"] for c in t.scores or [] if c["id"] == "said"), ""), "found_by_tools": [f"{c['name']} {c['detail']}".strip() for c in t.scores or [] if not c["ok"] and c["id"] != "director"], "earlier": _earlier(db, s, t)}) for s, t, film in rows]
            render = production.load_config("render.json")
            look = {**render["subtitle"], **(db.get(ProjectModel, project_id).settings.get("subtitle") or {})}
            shape = {"aspect": production.project_setting(db, project_id, "aspect"), "safe": render["subtitle_safe"], "subtitle": look["valign"]}
        whole = {**{k: about[k] for k in ("title", "idea", "characters", "sheets")}, "frame": shape,"all_shots": [f"{x['number']} {x['content']}" for x in about["shots"]]}
        for start in range(0, len(seen), cfg["per_ask"]):  # 问的时候不占着数据库
            part = seen[start : start + cfg["per_ask"]]
            shots = [{"picture": n, **s} for n, (_, s) in enumerate(part, 1)]
            answer = d.consult(STEP, d.question(STEP, {**whole, "shots": shots}, ""), Path(tmp), [p for p, _ in part], stop)
            said.append(answer["overall"])
            found |= {x["number"]: x for x in answer["shots"]}
    with dbm.SessionLocal() as db:
        project = db.get(ProjectModel, project_id)
        sheets = (project.script_data or {}).get("sheets", {})
        for number, take_id in takes.items():
            take, x = db.get(TakeModel, take_id), found.get(number)
            if x is None or take is None:
                continue
            fine, redo = x["handling"] in cfg["fine"], x["handling"] in cfg["redo"]  # 能裁掉、能后期修的只记下来，不重拍
            verdict = {"id": "director", "name": "AI 审片", "ok": fine, "soft": not redo, "detail": f"{x['handling']}：{x['why']}" if x["why"] else "", **({"fix": x["prompt"], "references": [r for r in x["references"] if r in sheets]} if redo else {})}
            take.scores = [*(s for s in take.scores or [] if s["id"] != "director"), verdict]
        project.settings = {**project.settings, "review": {"overall": " ".join(said), "missed": sorted(set(takes) - set(found))}}
        emit_event(db, "project.updated", {"project_id": project_id, "command": STEP}, project_id=project_id)
        db.commit()
        return project.settings["review"]


def take_advice(db: Session, project: ProjectModel, shot: ShotModel, take: TakeModel) -> bool:
    """照它写的改法改这个镜头的描述，旧的留在版本里能退回。"""
    advice = next((s for s in take.scores or [] if s["id"] == "director" and s.get("fix")), None)
    if advice is None:
        return False
    shot.prompt = advice["fix"]
    if advice["references"]:
        shot.camera = {**(shot.camera or {}), "references": advice["references"]}
    record_revision(db, project, "ai_review", {"shot_id": shot.id, "why": advice["detail"]})
    return True


def in_run(run_id: str, project_id: str, stop: threading.Event) -> None:
    """自动成片里的审片：没登录、额度用完都不耽误成片，但要写明没审成。"""
    try:
        watch(project_id, stop, only_new=True)
    except (DirectorError, ValueError, jsonschema.ValidationError, subprocess.SubprocessError) as exc:
        if stop.is_set():
            raise
        with dbm.SessionLocal() as db:
            project = db.get(ProjectModel, project_id)
            project.settings = {**project.settings, "review": {"error": str(exc)[:300]}}
            db.commit()
        return
    with dbm.SessionLocal() as db:
        project = db.get(ProjectModel, project_id)
        chances = quality.chances(project)
        for shot, take, _ in _in_use(db, project_id):
            tried = len([t for t in db.scalars(select(TakeModel).where(TakeModel.shot_id == shot.id)) if t.job_id and (production.job_of(db, t).idempotency_key or "").startswith(f"{run_id}:")])
            if not shot.locked and not take.approved and 0 < tried <= chances:
                take_advice(db, project, shot, take)
        db.commit()
