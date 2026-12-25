"""S3A commercial services: series reference ingestion, cross-episode bible & overseas batch localization."""
from __future__ import annotations

import json
import os
import re
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from fastapi import HTTPException
from sqlalchemy import asc, select
from sqlalchemy.orm import Session

from . import production, rights, series_ledger, viral, viral_adaptation
from .helpers import canonical_sha256, emit_event, load_config
from .models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, ReferenceModel, SeriesModel
from .recipe_feedback import import_feedback_batch, search_recipes, transition_recipe_lifecycle

__all__ = [
    "build_reference_bible",
    "generate_series_adapt_plan",
    "get_series_references",
    "import_feedback_batch",
    "import_series_references",
    "list_localization_engines",
    "localize_series",
    "on_localization_job_done",
    "search_recipes",
    "transition_recipe_lifecycle",
]


def _must_series(db: Session, series_id: str) -> SeriesModel:
    if (s := db.get(SeriesModel, series_id)) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "剧集不存在"})
    return s


def _uniq(items: list[Any], limit: int = 80) -> list[Any]:
    out, seen = [], set()
    for it in items:
        if it not in ("", None, {}, []) and (k := json.dumps(it, sort_keys=True, ensure_ascii=False, default=str)) not in seen:
            seen.add(k)
            out.append(it)
            if len(out) >= limit:
                break
    return out


def _series_refs(db: Session, series_id: str) -> list[tuple[int, ReferenceModel]]:
    eps = list(db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(asc(ProjectModel.episode_number))))
    ep_map = {p.id: int(p.episode_number or 1) for p in eps}
    rows = list(db.scalars(select(ReferenceModel).where(ReferenceModel.project_id.in_(list(ep_map))).order_by(asc(ReferenceModel.created_at)))) if ep_map else []
    paired = [(int((r.analysis_data or {}).get("episode_number") or ep_map.get(r.project_id, 1)), r) for r in rows]
    return sorted(paired, key=lambda pair: (pair[0], pair[1].created_at or datetime.min.replace(tzinfo=UTC)))


def build_reference_bible(db: Session, series: SeriesModel, paired: list[tuple[int, ReferenceModel]], analysis_depth: str | None = None) -> dict[str, Any]:
    prev = dict((series.story_bible or {}).get("reference_bible") or {})
    chars = [*list(prev.get("characters") or []), *({"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.series_id == series.id)))]
    scenes, props, styles, pacing = list(prev.get("scenes") or []), list(prev.get("props") or []), list(prev.get("style_benchmarks") or []), list(prev.get("pacing_notes") or [])
    ep_nums, depth = set(), analysis_depth or str(prev.get("analysis_depth") or "full_deep")
    for n, ref in paired:
        ep_nums.add(n)
        d = ref.analysis_data or {}
        depth = str(d.get("analysis_depth") or depth)
        scenes.append({"episode_number": n, "reference_id": ref.id, "title": str(d.get("title") or f"第{n}集参考")})
        if s := str(d.get("summary") or "").strip():
            styles.append({"episode_number": n, "reference_id": ref.id, "note": s})
        if shots := (d.get("analysis") or {}).get("shots") or []:
            pacing.append({"episode_number": n, "reference_id": ref.id, "shot_count": len(shots)})
        for sid, lk in (d.get("looks") or {}).items():
            if isinstance(lk, dict):
                if loc := lk.get("place") or lk.get("setting"):
                    scenes.append({"episode_number": n, "shot_id": sid, "location": str(loc)})
                if pr := lk.get("props") or lk.get("object"):
                    props.append({"episode_number": n, "shot_id": sid, "item": str(pr)})
                if who := lk.get("people") or lk.get("character"):
                    chars.append({"name": str(who), "episode_number": n, "source_reference_id": ref.id})
        if isinstance(study := d.get("study"), dict):
            styles.extend({"episode_number": n, "trait": str(k["name"]), "how": str(k.get("how") or "")} for k in (study.get("keep") or []) if isinstance(k, dict) and k.get("name"))
            if beats := study.get("beats") or []:
                pacing.append({"episode_number": n, "reference_id": ref.id, "beats_count": len(beats)})
        elif d.get("text") and ref.video_md:
            pacing.append({"episode_number": n, "reference_id": ref.id, "text_excerpt": ref.video_md.strip()[:120]})
    return {"characters": _uniq(chars), "scenes": _uniq(scenes), "props": _uniq(props), "style_benchmarks": _uniq(styles), "pacing_notes": _uniq(pacing), "episode_count": len(ep_nums), "analysis_depth": depth, "updated_at": datetime.now(UTC).isoformat()}


def _analyze_gate(ref: ReferenceModel, text_only: bool) -> tuple[bool, str, str]:
    if text_only:
        return False, "text_only", "纯脚本文本参考不触发视频拆解任务"
    try:
        rights.assert_reference_can_analyze(ref)
        return True, "", ""
    except HTTPException as exc:
        det = exc.detail if isinstance(exc.detail, dict) else {}
        return False, str(det.get("code") or "rights_restricted"), str(det.get("message") or "缺少分析授权")


def import_series_references(db: Session, req: Any) -> tuple[dict[str, Any], list[JobModel]]:
    series = _must_series(db, req.series_id)
    r_rec = rights.build_rights_record(db, permission=req.permission, rights_scope=req.rights_scope, proof_asset_id=req.proof_asset_id, proof_hash=req.proof_hash, expires_at=req.expires_at)
    eps = {int(p.episode_number or 1): p for p in db.scalars(select(ProjectModel).where(ProjectModel.series_id == series.id))}
    created, jobs, skipped_reasons = [], [], []
    for ep in req.episodes:
        num, url, words = int(ep.episode_number), str(ep.url or "").strip(), str(ep.text or "").strip()
        if num not in eps:
            eps[num] = production.create_project(db, title=(ep.title or f"{series.title} 第{num}集").strip(), prompt=words, active_mode="guided", series_id=series.id, episode_number=num)
        proj = eps[num]
        asset = db.get(AssetModel, ep.asset_id) if ep.asset_id else None
        if ep.asset_id and asset is None:
            raise HTTPException(status_code=404, detail={"code": "asset_not_found", "message": f"参考素材不存在：{ep.asset_id}"})
        if asset is not None and not asset.mime.startswith("video/"):
            raise HTTPException(status_code=422, detail={"code": "not_a_video", "message": "参考片必须为视频素材"})
        if asset is None and not words and not re.match(r"https?://\S+$", url):
            raise HTTPException(status_code=422, detail={"code": "source_required", "message": f"第 {num} 集需提供视频素材、有效链接或脚本文本"})
        text_only = bool(words and asset is None and not url)
        title = (ep.title or (asset.original_name if asset else "") or url or words[:24] or f"第{num}集参考").strip()
        ref = ReferenceModel(project_id=proj.id, source_asset_id=asset.id if asset else None, permission=req.permission, immutable_source_hash=asset.sha256 if asset else canonical_sha256({"url": url} if url else {"text": words}), video_md=words if text_only else "", analysis_data={"title": title, "url": url or None, "text": text_only, "episode_number": num, "series_id": series.id, "analysis_depth": req.analysis_depth, "rights_record": r_rec})
        db.add(ref)
        db.flush()
        proj.settings = {**(proj.settings or {}), "reference_ids": list(dict.fromkeys([*((proj.settings or {}).get("reference_ids") or []), ref.id]))}
        can_ana, skip_code, skip_msg = _analyze_gate(ref, text_only)
        job_id = None
        if req.auto_analyze and can_ana:
            sp = r_rec.get("sandbox_cleanup_policy")
            job = viral.break_down(db, ref, analysis_depth=req.analysis_depth) if ref.source_asset_id else production.add_job(db, proj.id, "media.ingest", {"url": url, "reference_id": ref.id, "analysis_depth": req.analysis_depth, "series_id": series.id, "episode_number": num, **({"analysis_sandbox_policy": sp} if sp else {})})
            ref.analysis_data = {**ref.analysis_data, "job_id": job.id}
            job_id = job.id
            jobs.append(job)
        elif req.auto_analyze and not can_ana:
            skipped_reasons.append({"reference_id": ref.id, "episode_number": num, "reason": skip_code, "message": skip_msg})
        created.append({"reference_id": ref.id, "episode_number": num, "project_id": proj.id, "title": title, "permission": ref.permission, "rights_scope": list(r_rec.get("rights_scope") or []), "can_analyze": can_ana, "analysis_job_id": job_id})
    bible = series_ledger.normalize_story_bible(series.story_bible)
    ref_bible = build_reference_bible(db, series, _series_refs(db, series.id), analysis_depth=req.analysis_depth)
    bible["reference_bible"], series.story_bible = ref_bible, bible
    emit_event(db, "references.series.imported", {"series_id": series.id, "imported_count": len(created), "analysis_depth": req.analysis_depth, "skipped_analysis_count": len(skipped_reasons)})
    return {"series_id": series.id, "analysis_depth": req.analysis_depth, "imported_count": len(created), "skipped_analysis_count": len(skipped_reasons), "skipped_analysis_reasons": skipped_reasons, "references": created, "reference_bible": ref_bible}, jobs


def get_series_references(db: Session, series_id: str) -> dict[str, Any]:
    series, paired = _must_series(db, series_id), _series_refs(db, series_id)
    ref_bible = build_reference_bible(db, series, paired)
    items = []
    for n, r in paired:
        d = r.analysis_data or {}
        ready = bool(r.video_md or d.get("analysis"))
        can_ana, _, _ = _analyze_gate(r, bool(d.get("text")))
        jid = d.get("job_id")
        status = "done" if ready else ("restricted" if not can_ana else ("analyzing" if jid else "pending"))
        items.append({"reference_id": r.id, "episode_number": n, "project_id": r.project_id, "title": str(d.get("title") or r.id), "permission": r.permission, "rights_scope": list(rights.reference_rights_record(r).get("rights_scope") or []), "ready": ready, "can_analyze": can_ana, "analysis_job_id": jid, "status": status, "shot_count": len((d.get("analysis") or {}).get("shots") or []), "analysis_depth": str(d.get("analysis_depth") or ref_bible["analysis_depth"])})
    return {"series_id": series.id, "analysis_depth": ref_bible["analysis_depth"], "references": items, "reference_bible": ref_bible}


def generate_series_adapt_plan(db: Session, series_id: str, req: Any) -> dict[str, Any]:
    """Generate cross-episode series_dna & adapted_series_bible and persist into series.story_bible."""
    from .routers.v3_viral_factory import _consult

    series = _must_series(db, series_id)
    paired = _series_refs(db, series_id)
    return viral_adaptation.build_series_adapt_plan(db, series, paired, req, _consult)


def _engine_row(entry: dict[str, Any], is_first: bool) -> dict[str, Any]:
    src = entry.get("source") or {}
    rev, parts = str(src.get("revision") or ""), [p for p in urlparse(str(src.get("url") or "")).path.split("/") if p]
    repo = f"{parts[0]}/{parts[1]}" if len(parts) >= 2 else str(entry.get("name") or "")
    mark = Path(os.getenv("NARRALUME_ENGINES_DIR") or os.path.expandvars("%ProgramData%/Narralume/engines")) / str(entry.get("dir") or "") / "installed.json"
    try:
        installed = mark.is_file() and json.loads(mark.read_text(encoding="utf-8")).get("revision") == rev
    except (OSError, ValueError):
        installed = False
    return {"id": str(entry.get("id") or entry["name"]).lower(), "name": str(entry["name"]), "locked_ref": f"{repo}@{rev[:12]}" if rev else repo, "installed": installed, "default": bool(entry.get("default", is_first)), "notes": str(entry.get("notes") or "")}


def list_localization_engines() -> dict[str, Any]:
    cfg = load_config("tools.json")
    caps = cfg.get("capabilities") or {}
    dub = [t for t in (caps.get("asr.transcribe") or []) if (t.get("when") or {}).get("mode") == "dub"]
    return {"dub_engines": [_engine_row(e, i == 0) for i, e in enumerate(dub)], "lip_engines": [_engine_row(e, i == 0) for i, e in enumerate(caps.get("audio.lip") or [])], "scenarios": list(cfg.get("localization_scenarios") or [])}


def _dub_voice(lang: str, gender: str = "female") -> str:
    dub_item = next((it for g in (load_config("touchup.json").get("groups") or []) for it in (g.get("items") or []) if it.get("id") == "dub"), {})
    table = (((dub_item.get("lookup") or {}).get("voice") or {}).get("table") or {})
    key = lang.strip().lower()
    row = table.get(key) or table.get(key.split("-")[0]) or (next(iter(table.values())) if table else {})
    return str(row.get(gender) or (next(iter(row.values())) if isinstance(row, dict) and row else ""))


def localize_series(db: Session, series_id: str, req: Any) -> tuple[dict[str, Any], list[JobModel]]:
    series = _must_series(db, series_id)
    langs = list(dict.fromkeys(str(x).strip() for x in req.target_languages if str(x).strip()))
    eps = [e for e in db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id).order_by(asc(ProjectModel.episode_number))) if not req.episode_numbers or int(e.episode_number or 1) in set(req.episode_numbers)]
    if not langs or not eps:
        raise HTTPException(status_code=422, detail={"code": "language_required" if not langs else "no_episodes", "message": "至少指定目标语言且剧集下存在分集"})
    glossary = dict((series_ledger.normalize_story_bible(series.story_bible)["static_bible"]).get("glossary") or {}) if req.use_series_glossary else {}
    cat = list_localization_engines()
    r_dub = next((e["id"] for e in cat["dub_engines"] if e["default"]), cat["dub_engines"][0]["id"]) if req.dub_engine == "auto" else req.dub_engine
    dub_list = [e["id"] for e in cat["dub_engines"]] if req.blind_test_pair else [r_dub]
    lip_list = ([e["id"] for e in cat["lip_engines"]] if req.blind_test_pair else [req.lip_engine]) if req.lip_engine != "none" else []
    src_lang, subs, gender = str(getattr(req, "source_language", "zh-cn") or "zh-cn"), str(getattr(req, "subtitles", 1)), str(getattr(req, "voice_gender", "female") or "female")
    jobs_out, jobs, skipped = [], [], []
    for ep in eps:
        ep_num, film_id = int(ep.episode_number or 1), ((ep.settings or {}).get("film") or {}).get("asset_id")
        film = db.get(AssetModel, film_id) if film_id else None
        if film is None:
            skipped.append({"project_id": ep.id, "episode_number": ep_num, "reason": "missing_film_asset"})
            continue
        rights.assert_assets_allowed(db, [film], required_scopes=("remake", "voice_clone"), action_label="多语言海外译制")
        for lang in langs:
            pair_id = f"loc-pair-{uuid.uuid4().hex[:10]}" if req.blind_test_pair else None
            base = {"mode": "dub", "from": src_lang, "to": lang, "target_language": lang, "voice": _dub_voice(lang, gender), "subtitles": subs, "glossary": glossary, "lip_engine": req.lip_engine, "scenario_tag": req.scenario_tag, "series_id": series.id, "episode_number": ep_num, **({"glossary_json": json.dumps(glossary, ensure_ascii=False)} if glossary else {}), **({"follow_up_lip_engines": lip_list} if lip_list else {})}
            for idx, eng in enumerate(dub_list):
                slot = chr(65 + idx) if req.blind_test_pair else None
                params = {**base, "dub_engine": eng, **({"blind_pair_id": pair_id, "blind_slot": slot} if pair_id else {})}
                j = production.add_job(db, ep.id, "asr.transcribe", params, asset_ids=[film.id], as_is=True)
                jobs.append(j)
                jobs_out.append({"job_id": j.id, "project_id": ep.id, "episode_number": ep_num, "language": lang, "kind": j.kind, "engine": eng, "state": j.state, "blind_pair_id": pair_id, "blind_slot": slot})
    if not jobs_out:
        raise HTTPException(status_code=422, detail={"code": "missing_film_asset", "message": "所选分集尚无成片，请先生成成片后再发起译制", "skipped_episodes": skipped})
    emit_event(db, "series.localization.queued", {"series_id": series.id, "target_languages": langs, "dub_engine": req.dub_engine, "lip_engine": req.lip_engine, "blind_test_pair": req.blind_test_pair, "scenario_tag": req.scenario_tag, "lip_sync_pending_after_dub": bool(lip_list), "skipped_episodes": skipped, "job_count": len(jobs_out)})
    return {"series_id": series.id, "target_languages": langs, "dub_engine": req.dub_engine, "lip_engine": req.lip_engine, "glossary_terms_injected": len(glossary), "blind_test_pair": req.blind_test_pair, "scenario_tag": req.scenario_tag, "lip_sync_pending_after_dub": bool(lip_list), "skipped_episodes": skipped, "jobs": jobs_out}, jobs


def on_localization_job_done(db: Session, job: JobModel, verified_assets: list[AssetModel]) -> list[JobModel]:
    """Chain dual-input audio.lip jobs only after asr.transcribe (mode='dub') produces a verified dubbed output."""
    p = job.params or {}
    follow = [str(e).strip() for e in (p.get("follow_up_lip_engines") or []) if str(e).strip()]
    src_vid = (job.input_assets or [None])[0]
    if job.kind != "asr.transcribe" or p.get("mode") != "dub" or not follow or not verified_assets or not src_vid:
        return []
    dubbed_id, spawned = verified_assets[0].id, []
    for idx, lip_eng in enumerate(follow):
        lp = {"series_id": p.get("series_id"), "episode_number": p.get("episode_number"), "to": p.get("to"), "target_language": p.get("target_language") or p.get("to"), "dub_engine": p.get("dub_engine"), "lip_engine": lip_eng, "scenario_tag": p.get("scenario_tag"), "parent_dub_job_id": job.id, **({"blind_pair_id": p["blind_pair_id"]} if p.get("blind_pair_id") else {}), **({"blind_slot": chr(65 + idx) if len(follow) > 1 else p.get("blind_slot")} if (len(follow) > 1 or p.get("blind_slot")) else {})}
        spawned.append(production.add_job(db, job.project_id, "audio.lip", lp, asset_ids=[src_vid, dubbed_id], as_is=True))
    emit_event(db, "series.localization.lip_chained", {"parent_dub_job_id": job.id, "series_id": p.get("series_id"), "episode_number": p.get("episode_number"), "source_video_id": src_vid, "dubbed_asset_id": dubbed_id, "lip_engines": follow, "lip_job_ids": [j.id for j in spawned]}, project_id=job.project_id)
    return spawned
