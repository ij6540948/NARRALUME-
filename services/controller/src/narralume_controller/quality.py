"""出片后的自动检查：毛病由 FFmpeg 和 VBench 找，这里只读它们写的结果、对照 config/quality.json 的尺度、记到这一版上。

硬毛病不过，自动成片会按设定的次数重拍；还是不过就留着最好的一版，请用户看一眼。用户自己选的、自己传的不动。
"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault

from . import production
from .config import settings
from .helpers import load_config
from .models import AssetModel, JobModel, ProjectModel, QualificationModel, ShotModel, TakeModel, WorkerModel, WorkflowRunModel

LOOK, SCORE = "quality.technical", "quality.score"


def _spans(text: str, key: str, length: float) -> list[tuple[float, float]]:
    """FFmpeg 写的开始、结束时间配成一段一段；到片尾还没结束的，算到片尾。"""
    marks = [(m[1], float(m[2])) for m in re.finditer(rf"^{re.escape(key)}_(start|end)=([\d.]+)", text, re.M)]
    starts = [t for k, t in marks if k == "start"]
    ends = [t for k, t in marks if k == "end"]
    return [(a, next((b for b in ends if b > a), length)) for a in starts]


def look(files: dict[str, str], length: float, wanted: float | None, lines: bool, film: bool = False) -> list[dict[str, Any]]:
    cfg, out = load_config("quality.json"), []
    for c in cfg["checks"]:
        if c.get("when") == "lines" and not lines or film and "film" not in c:
            continue
        spans = _spans(files.get(c["file"], ""), c["key"], length)
        longest = max(spans, key=lambda s: s[1] - s[0], default=(0.0, 0.0))
        if c["file"] not in files:  # 根本没有声音
            longest = (0.0, length)
        took = longest[1] - longest[0]
        bad = took >= length * 0.95 if c.get("whole") else took > c["film" if film else "more_than_s"]
        out.append({"id": c["id"], "name": c["name"], "ok": not bad, "detail": f"第 {longest[0]:.1f} 秒起，{took:.1f} 秒" if bad and not c.get("whole") else ""})
    if not film:
        jumps = re.findall(rf"^{re.escape(cfg['jump']['key'])}=([\d.]+)", files.get(cfg["jump"]["file"], ""), re.M)
        out.append({"id": "jump", "name": cfg["jump"]["name"], "ok": not jumps, "detail": f"第 {float(jumps[0]):.1f} 秒" if jumps else ""})
        if wanted:
            out.append({"id": "short", "name": "比要的短", "ok": length >= wanted * cfg["short_of"], "detail": f"要 {wanted:.1f} 秒，出了 {length:.1f} 秒"})
    return out


def passed(take: TakeModel) -> bool | None:
    return all(s["ok"] for s in take.scores) if take.scores else None


def _rank(take: TakeModel) -> tuple[int, float]:
    """毛病少的在前，一样多就看打分。"""
    return (-sum(not s["ok"] for s in take.scores), sum(s.get("value") or 0 for s in take.scores))


def _film(db: Session, take: TakeModel) -> AssetModel | None:
    asset = db.get(AssetModel, take.output_asset_ids[0]) if take.output_asset_ids else None
    return asset if asset and asset.mime.startswith("video/") else None


def _can_score(db: Session) -> bool:
    able = select(QualificationModel.device_uuid).where(QualificationModel.task_type == SCORE, QualificationModel.enabled.is_(True))
    return any(production.is_online(w) for w in db.scalars(select(WorkerModel).where(WorkerModel.gpu_uuid.in_(able))))


def _check(db: Session, take: TakeModel, project_id: str, kind: str, key: str | None = None) -> JobModel:
    return production.add_job(db, project_id, kind, {"take_id": take.id, **({"scores": [s["id"] for s in load_config("quality.json")["scores"]]} if kind == SCORE else {})}, asset_ids=[take.output_asset_ids[0]], idempotency_key=key, as_is=True)


def after(db: Session, job: JobModel) -> list[JobModel]:
    """做完一件活后接着要做的检查。自动成片里出的镜头由流程自己安排检查。"""
    if job.kind in {LOOK, SCORE}:
        return _record(db, job)
    if job.kind == "render.final" and job.outputs:
        return [production.add_job(db, job.project_id, LOOK, {"film": job.outputs[0]}, asset_ids=[job.outputs[0]], as_is=True)]
    take = db.scalar(select(TakeModel).where(TakeModel.job_id == job.id))
    in_run = db.get(WorkflowRunModel, (job.idempotency_key or "").split(":")[0]) is not None
    return [_check(db, take, job.project_id, LOOK)] if take and not in_run and _film(db, take) else []


def _record(db: Session, job: JobModel) -> list[JobModel]:
    vault = AssetVault(settings.resolved_data_dir() / "vault")
    reports = [db.get(AssetModel, i) for i in job.outputs or []]
    files = {a.original_name: vault.object_path(a.sha256).read_text(encoding="utf-8") for a in reports}
    job.outputs = []
    for a in reports:  # 读完就不留在素材库里
        db.delete(a)
    length = (db.get(AssetModel, job.input_assets[0]).media_info or {}).get("duration_s") or 0.0
    if job.params.get("film"):
        project = db.get(ProjectModel, job.project_id)
        if project and (project.settings.get("film") or {}).get("asset_id") == job.params["film"]:
            project.settings = {**project.settings, "film": {**project.settings["film"], "check": look(files, length, None, False, film=True)}}
        return []
    take = db.get(TakeModel, job.params["take_id"])
    shot = db.get(ShotModel, take.shot_id) if take else None
    if shot is None:
        return []
    if job.kind == SCORE:
        given = json.loads(next(iter(files.values())))
        scored = [{"id": s["id"], "name": s["name"], "value": round(float(given[s["id"]][0]), 3), "ok": float(given[s["id"]][0]) >= s["min"], "detail": ""} for s in load_config("quality.json")["scores"] if s["id"] in given]
        take.scores = [*(s for s in take.scores if "value" not in s), *scored]
    else:
        take.scores = look(files, length, (db.get(JobModel, take.job_id).params or {}).get("duration_s"), bool(shot.sound_cues))
    _keep_best(db, shot)
    in_run = (job.idempotency_key or "").count(":") > 0
    return [_check(db, take, job.project_id, SCORE)] if job.kind == LOOK and not in_run and passed(take) and _can_score(db) else []


def _keep_best(db: Session, shot: ShotModel) -> None:
    """在用的那一版没过，又有更好的，就换上更好的。用户自己定过的不换。"""
    now = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
    if now is None or now.approved or shot.locked or passed(now) is not False:
        return
    best = max((t for t in db.scalars(select(TakeModel).where(TakeModel.shot_id == shot.id)) if t.scores and t.output_asset_ids), key=_rank)
    if best.id != now.id and _rank(best) > _rank(now):
        shot.selected_take_id = best.id
        production.show_on_shot(db, shot, best.output_asset_ids[0])


def next_round(db: Session, project: ProjectModel, run_id: str, existing: dict[str, JobModel], remake: Any) -> list[JobModel]:
    """自动成片这一轮出完之后：没查的去查，不合格的按次数重拍；都妥了就返回空的。"""
    chances = int(project.settings.get("auto_redo", load_config("quality.json")["redo"]["default"]))
    scoring, todo = _can_score(db), []
    mine: dict[str, list[TakeModel]] = defaultdict(list)
    for t in db.scalars(select(TakeModel).join(ShotModel, TakeModel.shot_id == ShotModel.id).where(ShotModel.project_id == project.id).order_by(TakeModel.created_at)):
        job = db.get(JobModel, t.job_id) if t.job_id else None
        if job and (job.idempotency_key or "").startswith(f"{run_id}:"):
            mine[t.shot_id].append(t)
    for shot_id, takes in mine.items():
        shot = db.get(ShotModel, shot_id)
        waiting = []
        for t in (t for t in takes if _film(db, t)):
            steps = [LOOK] if not t.scores else [SCORE] if scoring and passed(t) and not any("value" in s for s in t.scores) else []
            waiting += [_check(db, t, project.id, k, f"{run_id}:{k}:{t.id}") for k in steps if f"{run_id}:{k}:{t.id}" not in existing]
        now = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        if not waiting and not shot.locked and now in takes and not now.approved and passed(now) is False and len(takes) <= chances:
            waiting = [remake(shot, f"redo{len(takes)}:{shot.id}")]
        todo += waiting
    return todo


def doubts(db: Session, project_id: str) -> list[dict[str, Any]]:
    """重拍过还是没过、要请用户看一眼的镜头。"""
    out = []
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)):
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        if take and not take.approved and passed(take) is False:
            out.append({"shot_id": shot.id, "job_id": take.job_id, "take_id": take.id, "number": shot.order_index, "reason": "；".join(s["name"] + (f"（{s['detail']}）" if s["detail"] else "") for s in take.scores if not s["ok"])})
    return out
