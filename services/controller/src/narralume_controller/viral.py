"""爆款线的回写：采集、取片、拉片的结果进库，改编版本开成真项目。"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import quote_plus

from sqlalchemy import select
from sqlalchemy.orm import Session
from temporalio import activity

from adapters.asset_vault import AssetVault
from adapters.viral_breakdown import read_breakdown, read_discussions, read_flags, read_looks, read_topics, read_videos

from . import db as dbm
from . import production, rights
from .config import settings
from .helpers import load_config, validate_domain_def
from .models import AssetModel, JobModel, ReferenceModel, TrendCandidateModel, TrendImportModel

LIBRARY = "library"  # 还没进某部片子的热点和参考放这里
PLACES = ("market", "language", "subtitle_language", "creator_region", "audience_region")


def collect(db: Session, source: dict[str, Any], ask: dict[str, str], once: str | None = None) -> JobModel:
    """建一次采集任务。ask 是用户要找什么：题材、时间、市场，和 AI 写的检索计划。"""
    window = next((w["id"] for w in source["windows"] if w["id"] == ask["window"]), source["windows"][0]["id"] if source["windows"] else "")
    fill = {"keyword": quote_plus(ask["keyword"]), "window": window}
    params = {k: re.sub(r"\{(\w+)\}", lambda m: fill[m[1]], v) if isinstance(v, str) else v for k, v in source["params"].items()}
    return production.add_job(db, LIBRARY, "trend.collect", {**params, "keyword": ask["keyword"], "market": ask["market"], "plan": ask["plan"]}, idempotency_key=once)


@activity.defn(name="watch_trends")
async def watch_trends(day: str) -> None:
    """每天把用户留心的题材再看一遍，数字接着往下记；同一天不重复。"""
    cfg = load_config("viral.json")
    sources = {s["id"]: s for s in cfg["sources"]}
    with dbm.SessionLocal() as db:
        for ask in cfg["watch"]["items"]:
            once = f"watch:{day}:{ask['source']}:{ask['keyword']}"
            if db.scalar(select(JobModel.id).where(JobModel.idempotency_key == once)) is None:
                job = collect(db, sources[ask["source"]], ask, once)
                db.commit()
                await production.launch_job(db, job)
                db.commit()


def when(text: str | None) -> datetime | None:
    if not text:
        return None
    at = datetime.fromisoformat(text)
    return at if at.tzinfo else at.replace(tzinfo=timezone.utc)


def _files(db: Session, job: JobModel) -> list[tuple[AssetModel, Path]]:
    vault = AssetVault(settings.resolved_data_dir() / "vault")
    assets = [db.get(AssetModel, i) for i in job.outputs or []]
    return [(a, vault.object_path(a.sha256)) for a in assets if a]


def save_candidates(db: Session, rows: list[dict[str, Any]], import_id: str, **common: Any) -> list[str]:
    """同一条内容再次采到，更新数字并留下一次观测，用来看涨得快不快。"""
    now, ids = datetime.now(timezone.utc), []
    for row in rows:
        platform, source_id = row.get("platform") or common["platform"], row["source_id"][:128]
        cand = db.scalar(select(TrendCandidateModel).where(TrendCandidateModel.platform == platform, TrendCandidateModel.source_id == source_id))
        if cand is None:
            cand = TrendCandidateModel(platform=platform, source_id=source_id, snapshots=[], category=row.get("category") or common["category"])
            db.add(cand)
        cand.import_id, cand.title, cand.metrics, cand.observed_at = import_id, row["title"][:255], row["metrics"], now
        cand.published_at = when(row.get("published_at")) or cand.published_at
        for place in PLACES:
            setattr(cand, place, row.get(place) or common.get(place) or getattr(cand, place) or "")
        cand.provenance = {"source_receipt": row["url"], "collection_scope": common["scope"], **row.get("extra", {})}
        cand.snapshots = [*(cand.snapshots or []), {"observed_at": now.isoformat(), "metrics": row["metrics"], "source_receipt": row["url"]}]
        db.flush()
        ids.append(cand.id)
    return ids


def _trends(db: Session, job: JobModel) -> None:
    p, cfg, rows, places = job.params, load_config("viral.json"), [], {}
    source = next(s for s in cfg["sources"] if s["params"]["source"] == p["source"])
    for _, path in _files(db, job):
        if source["reads"] == "discussions":
            found, places = read_discussions(path, cfg["platform_names"])
        else:
            found = {"videos": read_videos, "topics": read_topics}[source["reads"]](path)
        rows += found
    imp = TrendImportModel(source_id=source["id"], market=p.get("market", ""), time_range="live", status="committed", rows=[], rejected_rows=[], coverage={"sample_count": len(rows), "places": places}, provenance={"job_id": job.id, "keyword": p.get("keyword", "")})
    db.add(imp)
    db.flush()
    save_candidates(db, rows, imp.id, platform=source["platform"], market=p.get("market", ""), category=p.get("keyword") or source["id"], scope=source["id"])


def _source_video(db: Session, job: JobModel) -> list[JobModel]:
    ref = db.get(ReferenceModel, job.params["reference_id"])
    files = {Path(a.original_name).suffix: (a, path) for a, path in _files(db, job)}
    video = files[".mp4"][0]
    info = json.loads(files[".json"][1].read_text(encoding="utf-8")) if ".json" in files else {}
    ref.source_asset_id, ref.immutable_source_hash = video.id, video.sha256
    ref.analysis_data = {**ref.analysis_data, "title": info.get("title") or video.original_name}
    return [break_down(db, ref)]


def break_down(db: Session, ref: ReferenceModel, *, analysis_depth: str | None = None) -> JobModel:
    data = ref.analysis_data or {}
    eyes = data.get("eyes", "")
    depth = str(analysis_depth or data.get("analysis_depth") or "full_deep")
    kind = "vision.breakdown" if eyes == "local" else "media.breakdown"  # 本机看图要显卡，去杂活机
    params: dict[str, Any] = {"reference_id": ref.id, "eyes": eyes, "analysis_depth": depth}
    if data.get("series_id"):
        params["series_id"] = data["series_id"]
    if data.get("episode_number") is not None:
        params["episode_number"] = data["episode_number"]
    if sandbox_policy := rights.reference_rights_record(ref).get("sandbox_cleanup_policy"):
        params["analysis_sandbox_policy"] = sandbox_policy
    job = production.add_job(db, ref.project_id, kind, params, asset_ids=[ref.source_asset_id])
    ref.analysis_data = {**data, "job_id": job.id, "analysis_depth": depth}
    return job


def _breakdown(db: Session, job: JobModel) -> None:
    ref = db.get(ReferenceModel, job.params["reference_id"])
    files = {a.original_name: (a, path) for a, path in _files(db, job)}
    doc = json.loads(files["breakdown.json"][1].read_text(encoding="utf-8"))
    frames = {Path(n).stem: a.id for n, (a, _) in files.items() if n.startswith("shot_")}
    analysis = read_breakdown(ref.id, ref.analysis_revision, ref.immutable_source_hash, doc, frames)
    errors = validate_domain_def("Analysis", analysis)
    if errors:
        raise ValueError("；".join(errors))
    ref.analysis_data = {**ref.analysis_data, "analysis": analysis, "summary": doc["summary"]["verdict"], "looks": read_looks(doc), "flags": {str(s["start_tick"]): why for s, why in zip(analysis["shots"], read_flags(files["timeline.md"][1].read_text(encoding="utf-8"))) if why}, "seen_by": ref.analysis_data.get("eyes", ""), "assets": {n: a.id for n, (a, _) in files.items()}}
    ref.video_md = "\n\n".join(path.read_text(encoding="utf-8") for n, (_, path) in files.items() if n.endswith(".md"))
    policy = (job.params or {}).get("analysis_sandbox_policy") or rights.reference_rights_record(ref).get("sandbox_cleanup_policy")
    if policy == "purge_media_after_analysis_retain_abstract_only":
        rights.cleanup_analysis_sandbox(db, ref, force=True)


EDITED = "\n\n## 用户改过的镜头说明（以这里为准）\n\n"


def to_check(data: dict[str, Any]) -> list[dict[str, Any]]:
    """拆解工具自己标了要复核、也还没人核对过的镜头。"""
    flags = data.get("flags") or {}
    return [{**e, "why": flags[str(e["start_tick"])]} for e in (data.get("analysis") or {}).get("evidence", []) if e["method"] != "human" and str(e["start_tick"]) in flags]


def confirm(ref: ReferenceModel, shot_id: str, tick: int, text: str) -> bool:
    """人核对过这一条：以人写的为准，后面不再当猜测。"""
    data = ref.analysis_data
    evidence = data["analysis"]["evidence"]
    at = next((i for i, e in enumerate(evidence) if e["start_tick"] <= tick < e["end_tick"]), None)
    if at is None:
        return False
    evidence = [*evidence[:at], {**evidence[at], "text": text, "kind": "observed", "method": "human", "confidence": None}, *evidence[at + 1 :]]
    ref.analysis_data = {**data, "analysis": {**data["analysis"], "evidence": evidence}}
    _note(ref, shot_id, {"checked": text})
    return True


def describe(ref: ReferenceModel, shot_id: str, words: dict[str, str]) -> None:
    """用户改了某个镜头的说明：留下改过的，后面写版本、写分镜都以它为准。"""
    data = ref.analysis_data
    ref.analysis_data = {**data, "looks": {**data.get("looks", {}), shot_id: {**data.get("looks", {}).get(shot_id, {}), **words}}}
    _note(ref, shot_id, words)


def _note(ref: ReferenceModel, shot_id: str, words: dict[str, str]) -> None:
    data = ref.analysis_data
    edited = {**data.get("edited", {}), shot_id: {**data.get("edited", {}).get(shot_id, {}), **words}}
    ref.analysis_data = {**data, "edited": edited}
    ref.video_md = ref.video_md.split(EDITED)[0] + EDITED + "\n".join(f"- {k}：" + "；".join(v.values()) for k, v in edited.items())


def _proxy(db: Session, job: JobModel) -> None:
    if "mode" in job.params:  # 剪出来、接起来的是新片子，不是预览小片
        return
    asset = db.get(AssetModel, job.input_assets[0])
    asset.proxy_ids = job.outputs


HANDLERS = {"media.proxy": _proxy, "trend.collect": _trends, "media.ingest": _source_video, "media.breakdown": _breakdown, "vision.breakdown": _breakdown}


def on_job_done(db: Session, job: JobModel) -> list[JobModel]:
    """任务做完后的入库；返回接着要做的任务。"""
    handler = HANDLERS.get(job.kind)
    return (handler(db, job) or []) if handler else []
