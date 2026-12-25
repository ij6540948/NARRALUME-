"""出片后的自动检查：毛病由 FFmpeg、VBench 和本机看图模型找，这里只读它们写的结果、对照 config/quality.json 的尺度、记到这一版上。

硬毛病不过，自动成片会按设定的次数重拍；还是不过就留着最好的一版，请用户看一眼。用户自己选的、自己传的不动。
整条成片能不能交付也由这里说：都查过、都没毛病才算能交付；没查完或没过的，要用户看过点头。
"""
from __future__ import annotations

import json
import re
import subprocess
import tempfile
from collections import defaultdict
from fractions import Fraction
from pathlib import Path
from typing import Any

from rapidfuzz import fuzz, utils
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.media_engine import find_ffmpeg_binary, probe_media
from adapters.timeline_exchange import media_frames, timeline_length

from . import production
from .helpers import load_config
from .models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel, WorkflowRunModel
from .paths import find_resource

LOOK, SCORE, LIPS, MATCH, SAID = "quality.technical", "quality.score", "quality.lips", "quality.match", "asr.transcribe"
FILMS = {"render.final", "variant.build"}


def quality_policy() -> dict[str, Any]:
    """Load quality policy & objective-fact boundaries from config/quality_policy.json (提13)."""
    try:
        return load_config("quality_policy.json")
    except FileNotFoundError:
        return {
            "decision_authority": "ai_or_human",
            "tools_report_facts_only": True,
            "technical_fact_thresholds": {"whole_ratio": 0.95, "frame_tolerance": 1, "short_of": 0.95, "default_auto_redo": 1},
        }


def _spans(text: str, key: str, length: float) -> list[tuple[float, float]]:
    """FFmpeg 写的开始、结束时间配成一段一段；到片尾还没结束的，算到片尾。"""
    marks = [(m[1], float(m[2])) for m in re.finditer(rf"^{re.escape(key)}_(start|end)=([\d.]+)", text, re.M)]
    starts = [t for k, t in marks if k == "start"]
    ends = [t for k, t in marks if k == "end"]
    return [(a, next((b for b in ends if b > a), length)) for a in starts]


def look(
    files: dict[str, str],
    length: float,
    wanted: float | None,
    lines: bool,
    film: bool = False,
    *,
    target_frames: int | None = None,
    fps: dict[str, int] | None = None,
) -> list[dict[str, Any]]:
    cfg, policy, out = load_config("quality.json"), quality_policy(), []
    fact_cfg = policy.get("technical_fact_thresholds") or {}
    whole_ratio = float(fact_cfg.get("whole_ratio", 0.95))
    frame_tol = int(fact_cfg.get("frame_tolerance", 1))
    short_of = float(fact_cfg.get("short_of", cfg["short_of"]))
    for c in cfg["checks"]:
        if c.get("when") == "lines" and not lines or film and "film" not in c or c.get("film_only") and not film:
            continue
        spans = _spans(files.get(c["file"], ""), c["key"], length)
        longest = max(spans, key=lambda s: s[1] - s[0], default=(0.0, 0.0))
        if c["file"] not in files:  # 根本没有声音
            longest = (0.0, length)
        took = longest[1] - longest[0]
        bad = took >= length * whole_ratio if c.get("whole") else took > c["film" if film else "more_than_s"]
        out.append({"id": c["id"], "name": c["name"], "ok": not bad, "detail": f"第 {longest[0]:.1f} 秒起，{took:.1f} 秒" if bad and not c.get("whole") else "", **{k: True for k in ("soft", "ask_user") if c.get(k)}})
    if film and target_frames is not None and fps is not None:
        actual = media_frames(length, fps)
        diff = actual - int(target_frames)
        matched = abs(diff) <= frame_tol
        out.append({
            "id": "duration_match",
            "name": "成片总时长与目标不符",
            "ok": matched,
            "ask_user": True,
            "detail": "" if matched else f"目标 {int(target_frames)} 帧，实测 {actual} 帧（差 {diff:+d} 帧）",
        })
    if not film:
        jumps = re.findall(rf"^{re.escape(cfg['jump']['key'])}=([\d.]+)", files.get(cfg["jump"]["file"], ""), re.M)
        out.append({"id": "jump", "name": cfg["jump"]["name"], "ok": not jumps, "detail": f"第 {float(jumps[0]):.1f} 秒" if jumps else ""})
        if wanted:
            out.append({"id": "short", "name": "比要的短", "ok": length >= wanted * short_of, "detail": f"要 {wanted:.1f} 秒，出了 {length:.1f} 秒"})
    return out


def verdict(take: TakeModel | None) -> dict[str, Any] | None:
    """外接 AI 看过画面给的结论。"""
    return next((s for s in (take.scores or []) if s["id"] == "director"), None) if take else None


def passed(take: TakeModel) -> bool | None:
    """客观硬故障（缺文件/损坏）不可被覆盖；创意判断以 AI 审片为准，没看过才按设置里的尺度。"""
    if take.scores and any(not s["ok"] and s.get("hard") for s in take.scores):
        return False
    if said := verdict(take):
        return said["ok"] or said["soft"]
    return all(s["ok"] or s.get("soft") for s in take.scores) if take.scores else None


def unspoken(take: TakeModel | None) -> bool:
    """该有台词，却没声音，或者说的不是那句词：要重新配。"""
    return any(s["id"] in {"silence", "said"} and not s["ok"] for s in (take.scores or [])) if take else False


def _same_picture(take: TakeModel, checks: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """只换了嘴和声音的版本：画面 AI 看过了，结论跟着走；冒出原来没有的毛病就不算。"""
    seen = (take.params or {}).get("seen") or []
    bad = [{s["id"] for s in rows if not s["ok"] and not s.get("soft") and s["id"] != "director"} for rows in (checks, seen)]
    return [*checks, *(s for s in seen if s["id"] == "director")] if bad[0] <= bad[1] else checks


def _rank(take: TakeModel) -> tuple[bool, int, float]:
    """过了的在前，再看毛病多少，一样多就看打分。"""
    return (passed(take) is True, -sum(not s["ok"] for s in take.scores), sum(s.get("value") or 0 for s in take.scores))


def _film(db: Session, take: TakeModel) -> AssetModel | None:
    asset = db.get(AssetModel, take.output_asset_ids[0]) if take.output_asset_ids else None
    return asset if asset and asset.mime.startswith("video/") else None


def _check(db: Session, take: TakeModel, project_id: str, kind: str, key: str | None = None) -> JobModel:
    if kind == MATCH:
        spec = _match(db, take, db.get(ShotModel, take.shot_id))
        return production.add_job(db, project_id, kind, spec["params"], asset_ids=spec["asset_ids"], idempotency_key=key, as_is=True)
    return production.add_job(db, project_id, kind, {"take_id": take.id, **({"scores": [s["id"] for s in load_config("quality.json")["scores"]]} if kind == SCORE else {})}, asset_ids=[take.output_asset_ids[0]], idempotency_key=key, as_is=True)


def _match(db: Session, take: TakeModel, shot: ShotModel) -> dict[str, Any] | None:
    """拿哪些图跟这个镜头对照、问什么。没有设定图也没有上一个镜头的，没什么可对照。"""
    cfg, project = load_config("quality.json")["match"], db.get(ProjectModel, shot.project_id)
    sheets = (project.script_data or {}).get("sheets", {})
    made = take.params.get("made_from") or production.basis(project, shot, production.style_pack(project))
    designs = [(n, a) for n, a in made["references"].items() if n in sheets and a][: cfg["most"]]
    last = db.scalar(select(ShotModel).where(ShotModel.project_id == shot.project_id, ShotModel.scene_id == shot.scene_id, ShotModel.order_index < shot.order_index).order_by(ShotModel.order_index.desc()).limit(1))
    before = _film(db, db.get(TakeModel, last.selected_take_id)) if last and last.selected_take_id else None
    kinds = {"person" if sheets[n]["kind"] == "character" else "thing" for n, _ in designs} | ({"before"} if before else set())
    items = [i for i in cfg["items"] if i["needs"] in kinds]
    if not items:
        return None
    said = [cfg["references"].format(n=n, name=name) for n, (name, _) in enumerate(designs, 1)]
    said += [cfg["before"].format(n=len(said) + 1)] if before else []
    said += [cfg["now"].format(n=len(said) + 1)]
    answer = {"type": "object", "properties": {"ok": {"type": "boolean"}, "why": {"type": "string", "maxLength": 80}}, "required": ["ok", "why"]}
    shape = {"type": "object", "properties": {i["id"]: answer for i in items}, "required": [i["id"] for i in items]}
    length = (_film(db, take).media_info or {}).get("duration_s") or 1.0
    ask = cfg["ask"].format(pictures=" ".join(said), questions="\n".join(f"{i['id']}: {i['ask']}" for i in items))
    return {"params": {"take_id": take.id, "rate": round(3 / length, 4), "before": bool(before), "ask": ask, "shape": json.dumps(shape)}, "asset_ids": [take.output_asset_ids[0], *([before.id] if before else []), *(a for _, a in designs)]}


def _project_profile_cfg(project: ProjectModel | None, film_meta: dict[str, Any] | None = None) -> tuple[str | None, dict[str, Any]]:
    prof_id = (film_meta or {}).get("delivery_profile") or ((project.settings or {}).get("delivery_profile") if project else None)
    profiles = quality_policy().get("delivery_profiles") or {}
    if prof_id and str(prof_id) in profiles:
        return str(prof_id), dict(profiles[str(prof_id)])
    return None, {}


def _more(db: Session, take: TakeModel, shot: ShotModel) -> list[str]:
    """硬毛病都没有，再听台词、看打分和口型，查过的不重复查。"""
    if not passed(take):
        return []
    proj = db.get(ProjectModel, shot.project_id)
    _pid, prof_cfg = _project_profile_cfg(proj, (proj.settings or {}).get("film") if proj else None)
    allow_asr = bool(prof_cfg.get("run_asr", True))
    allow_lips = bool(prof_cfg.get("run_lips", True))
    dubbed = (take.params or {}).get("source") == "lips"  # 只换了嘴和声音，画面在换之前查过了
    done = {s["id"] for s in take.scores} | ({SCORE} if any("value" in s for s in take.scores) else set())
    seen = done & {i["id"] for i in load_config("quality.json")["match"]["items"]}
    talks = allow_asr and any(not x.get("say") for x in shot.sound_cues or []) and not unspoken(take) and bool((_film(db, take).media_info or {}).get("audio"))
    wanted = ((SAID, "said" not in done and talks), (SCORE, SCORE not in done and not dubbed), (LIPS, allow_lips and "lips" not in done and bool(shot.sound_cues)), (MATCH, not seen and not dubbed and _match(db, take, shot) is not None))
    return [k for k, need in wanted if need and production.can_do(db, k)]


def after(db: Session, job: JobModel) -> list[JobModel]:
    """做完一件活后接着要做的检查。自动成片里出的镜头由流程自己安排检查。"""
    if job.kind in {LOOK, SCORE, LIPS, MATCH} or job.kind == SAID and job.params.get("take_id"):
        return _record(db, job)
    in_run = db.get(WorkflowRunModel, (job.idempotency_key or "").split(":")[0]) is not None
    if job.kind in FILMS:
        return [_check_film(db, job.project_id, job.outputs[0])] if job.outputs and not in_run and job.params.get("kind", "film") == "film" else []
    take = db.scalar(select(TakeModel).where(TakeModel.job_id == job.id))
    return [_check(db, take, job.project_id, LOOK)] if take and not in_run and _film(db, take) else []


def _check_film(db: Session, project_id: str, asset_id: str, key: str | None = None) -> JobModel:
    proj = db.get(ProjectModel, project_id)
    prof_id, _ = _project_profile_cfg(proj, (proj.settings or {}).get("film") if proj else None)
    params: dict[str, Any] = {"film": asset_id, **({"delivery_profile": prof_id} if prof_id else {})}
    return production.add_job(db, project_id, LOOK, params, asset_ids=[asset_id], idempotency_key=key, as_is=True)


def film_round(db: Session, project: ProjectModel, run_id: str, existing: dict[str, JobModel]) -> list[JobModel]:
    """自动成片合成完，整条再查一遍才算这一步做完。"""
    film = (project.settings.get("film") or {}).get("asset_id")
    key = f"{run_id}:film:{film}"
    return [_check_film(db, project.id, film, key)] if film and key not in existing else []


def _record(db: Session, job: JobModel) -> list[JobModel]:
    vault = production.vault()
    reports = [db.get(AssetModel, i) for i in job.outputs or []]
    files = {a.original_name: vault.object_path(a.sha256).read_text(encoding="utf-8") for a in reports}
    job.outputs = []
    for a in reports:  # 读完就不留在素材库里
        db.delete(a)
    length = (db.get(AssetModel, job.input_assets[0]).media_info or {}).get("duration_s") or 0.0
    if job.params.get("film"):
        project = db.get(ProjectModel, job.project_id)
        if project and (project.settings.get("film") or {}).get("asset_id") == job.params["film"]:
            tl = project.timeline_data or {}
            fps = tl.get("fps") or load_config("platform.json")["project_defaults"]["fps"]
            film_meta = project.settings["film"]
            expected = film_meta.get("expected_frames")
            if expected is None and tl.get("tracks"):
                tl_frames = timeline_length(tl)
                expected = tl_frames if tl_frames > 0 else None
            film_asset = db.get(AssetModel, job.input_assets[0]) if job.input_assets else None
            media_info = (film_asset.media_info or {}) if film_asset else {}
            video_meta = media_info.get("video") or {}
            sw, sh = film_meta.get("source_widths") or [], film_meta.get("source_heights") or []
            req_profile = job.params.get("delivery_profile") or film_meta.get("delivery_profile") or (project.settings or {}).get("delivery_profile")
            film_path = vault.object_path(film_asset.sha256) if film_asset and film_asset.sha256 else None
            if film_path is not None and film_path.is_file():
                qc_res = check_film(
                    film_path,
                    files=files,
                    source_widths=sw or None,
                    source_heights=sh or None,
                    target_frames=expected,
                    fps=fps,
                    delivery_profile=req_profile,
                )
                checks = list(qc_res.get("checks") or [])
                resolved_profile = qc_res.get("delivery_profile")
                loudness = qc_res.get("loudness")
                applied_checks = list(qc_res.get("applied_checks") or [])
                tech_facts: dict[str, Any] = {
                    "fps": qc_res.get("fps", 0.0),
                    "duration_s": qc_res.get("duration_s", round(float(length), 4)),
                    "has_audio": bool(qc_res.get("has_audio")),
                    "black_frames": int(qc_res.get("black_frames") or 0),
                    "freeze_frames": int(qc_res.get("freeze_frames") or 0),
                    "decode_ok": bool(qc_res.get("decode_ok")),
                    "delivery_profile": resolved_profile,
                    **{k: qc_res[k] for k in ("is_4k", "target_width", "target_height", "resolution_source", "native_source_count", "upscaled_source_count", "label") if k in qc_res},
                    **({"loudness": loudness} if loudness is not None else {}),
                }
            else:
                fps_val = _parse_fps_float(video_meta.get("fps")) or round(float(fps["num"]) / float(fps["den"]), 4)
                black_spans = _spans(files.get("video.txt", ""), "lavfi.black", length)
                freeze_spans = _spans(files.get("video.txt", ""), "lavfi.freezedetect.freeze", length)
                checks = look(files, length, None, False, film=True, target_frames=expected, fps=fps)
                resolved_profile = req_profile
                loudness = None
                applied_checks = []
                tech_facts = {
                    "fps": round(fps_val, 4),
                    "duration_s": round(float(length), 4),
                    "has_audio": bool(media_info.get("audio")) or ("audio.txt" in files),
                    "black_frames": int(round(sum(max(0.0, b - a) for a, b in black_spans) * fps_val)),
                    "freeze_frames": int(round(sum(max(0.0, b - a) for a, b in freeze_spans) * fps_val)),
                    "decode_ok": not bool(media_info.get("probe_error")),
                }
                if video_meta.get("width") and video_meta.get("height"):
                    if sw and sh:
                        tech_facts.update(classify_resolution_source(int(video_meta["width"]), int(video_meta["height"]), sw, sh))
                    else:
                        tech_facts["is_4k"] = max(int(video_meta["width"]), int(video_meta["height"])) >= 3840
            project.settings = {
                **project.settings,
                "film": {
                    **film_meta,
                    "check": checks,
                    "delivery_profile": resolved_profile,
                    **({"loudness": loudness} if loudness is not None else {}),
                    **({"applied_checks": applied_checks} if applied_checks else {}),
                    "technical_facts": tech_facts,
                },
            }
        return []
    take = db.get(TakeModel, job.params["take_id"])
    shot = db.get(ShotModel, take.shot_id) if take else None
    if shot is None:
        return []
    if job.kind == SCORE:
        given = json.loads(next(iter(files.values())))
        scored = [{"id": s["id"], "name": s["name"], "value": round(float(given[s["id"]][0]), 3), "ok": float(given[s["id"]][0]) >= s["min"], "detail": ""} for s in load_config("quality.json")["scores"] if s["id"] in given]
        take.scores = [*(s for s in take.scores if "value" not in s), *scored]
    elif job.kind == MATCH:
        found = json.loads(next(iter(files.values())))
        asked = [i for i in load_config("quality.json")["match"]["items"] if i["id"] in found]
        take.scores = [*(s for s in take.scores if s["id"] not in found), *({"id": i["id"], "name": i["name"], "ok": found[i["id"]]["ok"], "soft": i.get("soft", False), "detail": found[i["id"]]["why"]} for i in asked)]
    elif job.kind == SAID:
        rule = load_config("quality.json")["said"]
        heard = "".join(s["text"] for s in json.loads(next(t for n, t in files.items() if n.endswith(".json")))["segments"])
        wrote = "".join(x["text"] for x in shot.sound_cues or [])
        like = round(fuzz.ratio(heard, wrote, processor=utils.default_process))
        take.scores = [*(s for s in take.scores if s["id"] != "said"), {"id": "said", "name": rule["name"], "ok": like >= rule["min"], "soft": True, "detail": "" if like >= rule["min"] else f"听到的是“{heard.strip()[:40]}”"}]
    elif job.kind == LIPS:
        found = json.loads(next(iter(files.values())))
        off = found["verdict"] == "may_not_follow"
        take.scores = [*(s for s in take.scores if s["id"] != "lips"), {"id": "lips", "name": load_config("quality.json")["lips"]["name"], "ok": not off, "soft": True, "detail": f"差 {abs(found['best_lag_s']):.2f} 秒" if off else ""}]
    else:
        take.scores = _same_picture(take, look(files, length, (db.get(JobModel, take.job_id).params or {}).get("duration_s"), bool(shot.sound_cues)))
    _keep_best(db, shot)
    in_run = (job.idempotency_key or "").count(":") > 0
    return [_check(db, take, job.project_id, k) for k in _more(db, take, shot)] if job.kind == LOOK and not in_run else []


def _keep_best(db: Session, shot: ShotModel) -> None:
    """在用的那一版没过，又有更好的，就换上更好的。用户自己定过的不换。"""
    now = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
    if now is None or now.approved or shot.locked or passed(now) is not False:
        return
    best = max((t for t in db.scalars(select(TakeModel).where(TakeModel.shot_id == shot.id)) if t.scores and t.output_asset_ids), key=_rank)
    if best.id != now.id and _rank(best) > _rank(now):
        shot.selected_take_id = best.id
        production.show_on_shot(db, shot, best.output_asset_ids[0])


def chances(project: ProjectModel) -> int:
    """一个镜头最多自动重拍几次。"""
    default_redo = int((quality_policy().get("technical_fact_thresholds") or {}).get("default_auto_redo", load_config("quality.json")["redo"]["default"]))
    return int(project.settings.get("auto_redo", default_redo))


def next_round(db: Session, project: ProjectModel, run_id: str, existing: dict[str, JobModel], remake: Any = None, by_ai: bool = False) -> list[JobModel]:
    """自动成片这一轮出完之后：没查的去查，不合格的按次数重拍；都妥了就返回空的。没给 remake 就只查不拍；by_ai 是等 AI 看过说不行才拍。"""
    most = chances(project)
    todo = []
    mine: dict[str, list[TakeModel]] = defaultdict(list)
    for t in db.scalars(select(TakeModel).join(ShotModel, TakeModel.shot_id == ShotModel.id).where(ShotModel.project_id == project.id).order_by(TakeModel.created_at)):
        job = db.get(JobModel, t.job_id) if t.job_id else None
        if job and (job.idempotency_key or "").startswith(f"{run_id}:"):
            mine[t.shot_id].append(t)
    for shot_id, takes in mine.items():
        shot = db.get(ShotModel, shot_id)
        waiting = []
        for t in (t for t in takes if _film(db, t)):
            steps = [LOOK] if not t.scores else _more(db, t, shot)
            waiting += [_check(db, t, project.id, k, f"{run_id}:{k}:{t.id}") for k in steps if f"{run_id}:{k}:{t.id}" not in existing]
        now = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        if remake and (verdict(now) or not by_ai) and not waiting and not shot.locked and now in takes and not now.approved and passed(now) is False and len(takes) <= most:
            waiting = [remake(shot, f"redo{len(takes)}:{shot.id}")]
        todo += waiting
    return todo


def doubts(db: Session, project_id: str) -> list[dict[str, Any]]:
    """重拍过还是没过、要请用户看一眼的镜头。"""
    out = []
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)):
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        if take and not take.approved and passed(take) is False:
            out.append({"shot_id": shot.id, "job_id": take.job_id, "take_id": take.id, "number": shot.order_index, "advice": next((s["fix"] for s in take.scores if s.get("fix")), None), "reason": "；".join(s["name"] + (f"（{s['detail']}）" if s["detail"] else "") for s in take.scores if not s["ok"])})
    return out


def found(film: dict[str, Any]) -> list[str]:
    """工具在整条成片里量到的。"""
    return [f"{c['name']}（{c['detail']}）" if c["detail"] else c["name"] for c in film.get("check") or [] if not c["ok"]]


def delivery(db: Session, project: ProjectModel) -> dict[str, Any] | None:
    """这条成片能不能交付，差在哪。"""
    film, must = project.settings.get("film") or {}, load_config("quality.json")["must"]
    if not film.get("asset_id"):
        return None
    film_asset = db.get(AssetModel, film["asset_id"])
    hard_missing = (
        (film_asset is not None and not production.vault().object_path(film_asset.sha256).is_file())
        or bool(film.get("sha256") and (film_asset is None or film_asset.sha256 != film["sha256"] or not production.vault().object_path(film_asset.sha256).is_file()))
    )
    wrong = found(film)
    last = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == project.id).order_by(WorkflowRunModel.created_at.desc()).limit(1))
    chief = next((s["chief_said"][-1] for s in (last.steps if last else []) if s["step_id"] == "export" and s.get("chief_said")), None)
    if chief and chief["pass"] is not None and chief.get("film") == film["asset_id"]:  # 总导演看过这一条，量到的那些算不算毛病由它定；换了新成片，旧话不算
        unseen = found({"check": [c for c in film.get("check") or [] if c.get("ask_user")]})  # 它看的是画面，听不到的留给用户
        wrong = [*([] if chief["pass"] else [f"总导演不放行：{chief['say']}"]), *unseen]
    if hard_missing:
        wrong = ["成片文件缺失或已损坏，无法交付", *wrong]
    wrong += [f"镜头 {d['number']}：{d['reason']}" for d in doubts(db, project.id)]
    unchecked: list[str] = []
    needs_external_review: list[str] = []
    prof_id, prof_cfg = _project_profile_cfg(project, film)
    allow_asr = bool(prof_cfg.get("run_asr", True))
    match_tool_ready = production.can_do(db, MATCH)
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)):
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        if take is None or not take.job_id or take.approved or shot.locked or not _film(db, take):  # 自己传的、自己定过的，用户说了算
            continue
        if allow_asr and unspoken(take) and any(not x.get("say") for x in shot.sound_cues or []):
            wrong.append(f"镜头 {shot.order_index}：台词没有配上")
        seen, dubbed = {s["id"] for s in take.scores or []}, (take.params or {}).get("source") == "lips"
        compared = dubbed or seen & {i["id"] for i in load_config("quality.json")["match"]["items"]} or _match(db, take, shot) is None
        skipped = verdict(take) is None and shot.order_index in (project.settings.get("review") or {}).get("missed", [])  # AI 自己说漏看的，写进“没有全部查过”给用户看
        if skipped or (LOOK in must and not take.scores):
            unchecked.append(str(shot.order_index))
        elif MATCH in must and passed(take) and not compared:
            if match_tool_ready:
                unchecked.append(str(shot.order_index))
            else:
                needs_external_review.append(str(shot.order_index))
    busy = db.scalar(select(JobModel.id).where(JobModel.project_id == project.id, JobModel.kind.in_((LOOK, SCORE, LIPS, MATCH)), JobModel.state.in_(production.ACTIVE_JOB_STATES)).limit(1))
    missing = [*(["整条成片还没查"] if not film.get("check") else []), *([f"镜头 {'、'.join(unchecked)} 没有全部查过"] if unchecked else [])]
    external_notes = [f"镜头 {'、'.join(needs_external_review)} 需外接 AI 或人工审看（本机未安装 quality.match 看图工具）"] if needs_external_review else []
    if why := (project.settings.get("review") or {}).get("error"):
        missing.append(f"AI 没有审成片：{why}")
    seen_ok = bool(film.get("seen")) and film.get("seen_asset_id", film["asset_id"]) == film["asset_id"] and not hard_missing
    state = (
        "checking" if busy
        else "wrong" if hard_missing
        else "seen" if seen_ok
        else "wrong" if wrong
        else "unchecked" if missing
        else "needs_external_review" if external_notes
        else "ok"
    )
    pol = quality_policy()
    return {
        "asset_id": film["asset_id"],
        "state": state,
        "delivery_profile": film.get("delivery_profile") or prof_id,
        "loudness": film.get("loudness"),
        "reasons": [*wrong, *missing, *external_notes],
        "needs_external_review": bool(external_notes),
        "said": (project.settings.get("review") or {}).get("overall", ""),
        "decision_authority": pol.get("decision_authority", "ai_or_human"),
        "tools_report_facts_only": bool(pol.get("tools_report_facts_only", True)),
    }


def _locate_media_tool(name: str) -> str | None:
    """Resolve locked Shotcut/FFmpeg runtime binary before PATH fallback."""
    for cand in (find_resource("runtime", "shotcut", "Shotcut", f"{name}.exe"), find_resource("runtime", "shotcut", "Shotcut", name)):
        if cand and cand.is_file():
            return str(cand)
    return find_ffmpeg_binary(name)


def _parse_fps_float(raw: Any) -> float | None:
    if isinstance(raw, (int, float)) and raw > 0:
        return float(raw)
    if isinstance(raw, str) and raw.strip():
        try:
            val = float(Fraction(raw.strip()))
            return val if val > 0 else None
        except (ValueError, ZeroDivisionError):
            return None
    return None


def classify_resolution_source(
    target_width: int, target_height: int,
    source_widths: list[int] | tuple[int, ...], source_heights: list[int] | tuple[int, ...],
) -> dict[str, Any]:
    """Classify output resolution source as native vs upscaled; never label upscaled 4K as native (A16-03)."""
    tw, th = int(target_width), int(target_height)
    t_long, t_short = max(tw, th), min(tw, th)
    is_4k = t_long >= 3840
    pairs = [(int(w), int(h)) for w, h in zip(source_widths, source_heights, strict=False) if int(w) > 0 and int(h) > 0]
    native_n = sum(1 for sw, sh in pairs if max(sw, sh) >= t_long and min(sw, sh) >= t_short)
    upscaled_n = len(pairs) - native_n
    source = "native" if pairs and upscaled_n == 0 else "upscaled"
    label = ("原生 4K" if source == "native" else "放大 4K") if is_4k else ("原生分辨率" if source == "native" else "放大分辨率")
    return {
        "is_4k": is_4k, "target_width": tw, "target_height": th, "resolution_source": source,
        "native_source_count": native_n, "upscaled_source_count": upscaled_n, "label": label,
    }


def _ffprobe_json(path: Path) -> dict[str, Any] | None:
    ffprobe = _locate_media_tool("ffprobe")
    if not ffprobe:
        return None
    proc = subprocess.run([ffprobe, "-v", "error", "-print_format", "json", "-show_format", "-show_streams", str(path)], capture_output=True, text=True, encoding="utf-8", errors="replace", check=False, timeout=60)
    if proc.returncode != 0 or not proc.stdout.strip():
        return None
    try:
        return json.loads(proc.stdout)
    except ValueError:
        return None


_IMAGE_EXTS = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".tif", ".tiff"}


def resolve_delivery_profile(
    profile: str | None,
    *,
    path: Path,
    has_video: bool,
    has_audio: bool,
    duration_s: float,
) -> tuple[str, dict[str, Any]]:
    profiles = quality_policy().get("delivery_profiles") or {}
    if profile and profile in profiles:
        return profile, dict(profiles[profile])
    if path.suffix.lower() in _IMAGE_EXTS or (has_video and not has_audio and duration_s <= 0.05):
        inferred = "image"
    elif not has_video and has_audio:
        inferred = "audio_only"
    elif has_video and not has_audio:
        inferred = "silent_video"
    else:
        inferred = "commercial_master"
    return inferred, dict(profiles.get(inferred) or {"checks": ["decode"], "run_black_freeze": has_video, "run_silence": has_audio, "run_ebur128": has_audio, "allow_vmaf_with_reference": has_video})


def check_film(
    path: Path | str, *, files: dict[str, str] | None = None,
    source_widths: list[int] | None = None, source_heights: list[int] | None = None,
    target_frames: int | None = None, fps: dict[str, int] | None = None,
    reference_path: Path | str | None = None,
    delivery_profile: str | None = None,
    target_lufs: float | None = None,
    tolerance_lu: float | None = None,
    max_true_peak_dbtp: float | None = None,
) -> dict[str, Any]:
    """Deterministic ffprobe/FFmpeg/PyAV technical QC with delivery-profile matrix & EBU R128 loudness (Stage S1 Module 5)."""
    target = Path(path)
    if not target.is_file():
        return {"ok": False, "decode_ok": False, "fps": 0.0, "duration_s": 0.0, "width": None, "height": None, "has_audio": False, "black_frames": 0, "freeze_frames": 0, "checks": [], "error": f"文件不存在：{target}"}

    probe_tool, ff_data = "ffprobe", _ffprobe_json(target)
    width = height = None
    fps_val, fps_rational, duration_s, has_audio, probe_error = None, "24/1", 0.0, False, ""
    if ff_data is not None:
        streams = ff_data.get("streams") or []
        v_s = next((s for s in streams if s.get("codec_type") == "video"), None)
        has_audio = any(s.get("codec_type") == "audio" for s in streams)
        if v_s:
            width, height = int(v_s.get("width") or 0) or None, int(v_s.get("height") or 0) or None
            fps_rational = str(v_s.get("avg_frame_rate") or v_s.get("r_frame_rate") or "24/1")
            fps_val = _parse_fps_float(fps_rational)
            duration_s = float(v_s.get("duration") or (ff_data.get("format") or {}).get("duration") or 0.0)
        else:
            duration_s = float((ff_data.get("format") or {}).get("duration") or 0.0)
    else:
        probe_tool, pm = "pyav", probe_media(target)
        probe_error, duration_s, has_audio = str(pm.get("probe_error") or ""), float(pm.get("duration_s") or 0.0), pm.get("audio") is not None
        if v_info := pm.get("video"):
            width, height = int(v_info.get("width") or 0) or None, int(v_info.get("height") or 0) or None
            fps_rational = str(v_info.get("fps") or "24/1")
            fps_val = _parse_fps_float(fps_rational)

    profile_id, prof_cfg = resolve_delivery_profile(delivery_profile, path=target, has_video=width is not None, has_audio=has_audio, duration_s=duration_s)
    run_bf = bool(prof_cfg.get("run_black_freeze", True)) and width is not None
    run_sil = bool(prof_cfg.get("run_silence", True)) and has_audio
    run_ebu = bool(prof_cfg.get("run_ebur128", False)) and has_audio

    fps_float = round(fps_val or 24.0, 4)
    filter_files = dict(files) if files is not None else {}
    decode_ok, decode_error = (not probe_error and (width is not None or has_audio)), probe_error
    if files is None and (ffmpeg := _locate_media_tool("ffmpeg")):
        with tempfile.TemporaryDirectory(prefix="narralume-qc-") as tmp:
            v_log, a_log = Path(tmp) / "video.txt", Path(tmp) / "audio.txt"
            cmd = [ffmpeg, "-v", "error", "-i", str(target)]
            if run_bf:
                cmd += ["-vf", f"blackdetect=d=0.2:pix_th=0.08,freezedetect=n=-60dB:d=1,metadata=print:file={v_log.name}"]
            if run_sil:
                cmd += ["-af", f"silencedetect=n=-50dB:d=0.5,ametadata=print:file={a_log.name}"]
            proc = subprocess.run([*cmd, "-f", "null", "-"], cwd=tmp, capture_output=True, text=True, encoding="utf-8", errors="replace", check=False, timeout=180)
            decode_ok = proc.returncode == 0
            decode_error = "" if decode_ok else (proc.stderr or proc.stdout).strip()[:400]
            if v_log.is_file():
                filter_files["video.txt"] = v_log.read_text(encoding="utf-8", errors="replace")
            if a_log.is_file():
                filter_files["audio.txt"] = a_log.read_text(encoding="utf-8", errors="replace")

    black_spans = _spans(filter_files.get("video.txt", ""), "lavfi.black", duration_s) if run_bf else []
    freeze_spans = _spans(filter_files.get("video.txt", ""), "lavfi.freezedetect.freeze", duration_s) if run_bf else []
    frac = Fraction(fps_rational) if "/" in fps_rational else Fraction(fps_float).limit_denominator(1001)
    raw_checks = look(filter_files, duration_s, None, False, film=True, target_frames=target_frames, fps=fps or {"num": frac.numerator, "den": frac.denominator}) if decode_ok else []
    checks = [
        c for c in raw_checks
        if not ((not run_bf and c["id"] in {"black", "still", "freeze"}) or (not run_sil and c["id"] == "silence"))
    ]
    loudness: dict[str, Any] | None = None
    if decode_ok and run_ebu:
        from adapters.quality import measure_loudness_ebur128

        t_lufs = float(target_lufs if target_lufs is not None else prof_cfg.get("target_lufs", -14.0))
        t_tol = float(tolerance_lu if tolerance_lu is not None else prof_cfg.get("tolerance_lu", 2.0))
        t_tp = float(max_true_peak_dbtp if max_true_peak_dbtp is not None else prof_cfg.get("max_true_peak_dbtp", -1.0))
        loudness = measure_loudness_ebur128(target, target_lufs=t_lufs, tolerance_lu=t_tol, max_true_peak_dbtp=t_tp)
        if loudness.get("ok"):
            checks.append({
                "id": "loudness_ebur128",
                "name": "响度符合交付标准 (EBU R128)",
                "ok": bool(loudness.get("within_target")),
                "ask_user": True,
                "detail": "" if loudness.get("within_target") else f"实测 {loudness['integrated_lufs']} LUFS / 真峰值 {loudness['true_peak_dbtp']} dBTP（目标 {t_lufs}±{t_tol} LUFS，峰值 ≤ {t_tp} dBTP）",
            })
    if decode_ok and prof_cfg.get("require_audio") and not has_audio:
        checks.append({"id": "missing_audio_track", "name": "缺少必需音轨", "ok": False, "detail": f"交付类型 {profile_id} 要求包含音轨"})
    if decode_ok and prof_cfg.get("require_video") and width is None:
        checks.append({"id": "missing_video_track", "name": "缺少必需画面轨", "ok": False, "detail": f"交付类型 {profile_id} 要求包含画面轨"})

    pol = quality_policy()
    out: dict[str, Any] = {
        "ok": decode_ok and all(c["ok"] or c.get("soft") or c.get("ask_user") for c in checks),
        "delivery_profile": profile_id,
        "applied_checks": list(prof_cfg.get("checks") or []),
        "decode_ok": decode_ok, "fps": fps_float, "fps_rational": fps_rational,
        "duration_s": round(duration_s, 4), "width": width, "height": height, "has_audio": has_audio,
        "black_frames": int(round(sum(max(0.0, b - a) for a, b in black_spans) * fps_float)),
        "freeze_frames": int(round(sum(max(0.0, b - a) for a, b in freeze_spans) * fps_float)),
        "black_spans": black_spans, "freeze_spans": freeze_spans, "probe_tool": probe_tool, "checks": checks,
        "decision_authority": pol.get("decision_authority", "ai_or_human"),
        "tools_report_facts_only": bool(pol.get("tools_report_facts_only", True)),
    }
    if loudness is not None:
        out["loudness"] = loudness
    if decode_error:
        out["error"] = decode_error
    if width and height:
        out.update(classify_resolution_source(width, height, source_widths, source_heights) if source_widths is not None and source_heights is not None else {"is_4k": max(width, height) >= 3840, "resolution_source": "unknown"})
    if reference_path is not None and decode_ok:
        if not prof_cfg.get("allow_vmaf_with_reference", True):
            out["vmaf"] = {"ok": False, "code": "vmaf_not_applicable", "tool": "ffmpeg_libvmaf", "error": f"交付类型 {profile_id} 不适用 libvmaf"}
        else:
            from adapters.quality import compute_vmaf

            out["vmaf"] = compute_vmaf(target, reference_path)
    return out
