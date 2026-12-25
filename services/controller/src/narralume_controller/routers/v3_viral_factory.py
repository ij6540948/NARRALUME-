"""爆款线接口：热点（X03）、参考与配方（X04）、改编（X05）、批量制作与回流（X06）。"""
from __future__ import annotations

import json
import re
import shutil
import uuid
import xml.etree.ElementTree as ET
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

import httpx
import jsonschema
from adapters.ai_director import DirectorError, look
from adapters.route_admission import allowed_pools_for_task
from adapters.viral_breakdown import LOOK, compute_cohort_ranking, parse_last30days_payload, parse_rss_atom, read_table
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field
from sqlalchemy import Select, String, cast, desc, func, select
from sqlalchemy.orm import Session

from .. import activity, live, production, quality, recipe_feedback, rights, viral, viral_adaptation
from .. import variants as variants_kit
from ..config import settings
from ..db import get_db
from ..helpers import (
    canonical_sha256,
    check_idempotency,
    emit_event,
    load_config,
    save_idempotency,
    save_preference,
    validate_domain_def,
)
from ..models import (
    AdaptationModel,
    AssetModel,
    EventLogModel,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    ProjectModel,
    RecipeModel,
    ReferenceModel,
    RevisionModel,
    ShotModel,
    TakeModel,
    TrendAdviceModel,
    TrendCandidateModel,
    TrendImportModel,
    WorkflowRunModel,
)
from ..viral import LIBRARY, PLACES
from ..worker_auth import WORKER
from .core_v1 import IdemOnlyReq, RunResumeReq, pause_run, resume_run, stop_run

router = APIRouter(prefix="/api/v3", tags=["v3-viral-factory"])
eyes_router = APIRouter(prefix="/api/v1/jobs", tags=["eyes", WORKER])


def _get(db: Session, model: Any, key: str, name: str) -> Any:
    row = db.get(model, key)
    if not row:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"{name}不存在"})
    return row


class AskReq(BaseModel):
    handoff: bool = False
    answer: str = ""


@router.get("/viral/options")
def viral_options():
    """界面上能选的来源、市场、题材卡、保留/重构维度和原创底线。"""
    cfg = load_config("viral.json")
    return {
        "sources": [{k: s[k] for k in ("id", "name", "hint", "needs_keyword", "asks_ai", "windows", "region")} for s in cfg["sources"]],
        **{k: cfg[k] for k in ("markets", "modes", "vary", "max_variants", "domestic_platforms", "originality", "start", "place_states", "periods", "view_steps", "clip_lengths", "few_samples", "show_most", "write_batch", "swaps", "rights", "metric_names", "rank_by", "imported")},
        "adaptation_genres": viral_adaptation.discover_genre_cards(cfg),
        "keep_lock_options": cfg.get("keep_lock_options") or [],
        "reinvent_target_options": cfg.get("reinvent_target_options") or [],
        "multi_ref_role_options": cfg.get("multi_ref_role_options") or [],
        "originality_gate": cfg.get("originality_gate") or {},
        "import_columns": [names[-1] for names in cfg["import_columns"].values()],
    }


# 61. POST /api/v3/trends/imports
class TrendImportReq(BaseModel):
    source_id: str
    import_asset_or_authorized_query: dict[str, Any] = Field(default_factory=dict)
    market: str = ""
    time_range: str = "7d"
    rows: list[dict[str, Any]] = Field(default_factory=list)
    table: str = ""  # 从平台后台导出的 CSV 或 JSON 原文
    idempotency_key: str | None = None


def _numbers(row: dict[str, Any], names: list[str]) -> dict[str, Any]:
    """数字栏归到 metrics；没有的不补零，写的不是整数就报错。"""
    said = {k: str(row[k]).replace(",", "") for k in names if row.get(k) not in (None, "")}
    if wrong := [v for v in said.values() if not v.isdecimal()]:
        raise ValueError(f"“{wrong[0]}”不是整数")
    said = {k: int(v) for k, v in said.items()}
    try:
        viral.when(row.get("published_at"))
    except ValueError as exc:
        raise ValueError(f"看不懂这个日期：{row['published_at']}") from exc
    return {**{k: v for k, v in row.items() if k not in names}, "metrics": {**(row.get("metrics") or {}), **said}}


@router.post("/trends/imports")
def create_trend_import(req: TrendImportReq, db: Session = Depends(get_db)):
    cfg, accepted, rejected = load_config("viral.json"), [], []
    if len(req.table) > cfg["import_max_chars"]:
        raise HTTPException(status_code=413, detail={"code": "table_too_big", "message": "这个文件太大了，分成几份再导入"})
    try:
        rows = [*req.rows, *(read_table(req.table, cfg["import_columns"]) if req.table.strip() else [])]
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "bad_table", "message": f"这个文件读不出来：{exc}"}) from exc
    for idx, row in enumerate(rows):
        if not row.get("platform") or not row.get("source_receipt"):
            rejected.append({"row_index": idx, "title": row.get("title"), "reason": "没写是哪个平台，或者没有原帖链接"})
            continue
        try:
            accepted.append(_numbers(row, cfg["import_numbers"]))
        except ValueError as exc:
            rejected.append({"row_index": idx, "title": row.get("title"), "reason": str(exc)})
    imp = TrendImportModel(
        source_id=req.source_id,
        market=req.market,
        time_range=req.time_range,
        status="staged",
        rows=accepted,
        rejected_rows=rejected,
        coverage={"market": req.market, "time_range": req.time_range, "sample_count": len(accepted)},
        provenance={"source_id": req.source_id, "query": req.import_asset_or_authorized_query},
    )
    db.add(imp)
    db.commit()
    return {
        "import_id": imp.id,
        "status": imp.status,
        "counts": {"accepted": len(accepted), "rejected": len(rejected)},
        "coverage": imp.coverage,
        "errors": rejected,
    }


# 61b. POST /api/v3/trends/collect
class TrendCollectReq(BaseModel):
    source: str
    keyword: str = Field(default="", max_length=200)
    window: str = ""
    market: str = ""
    handoff: bool = False
    answer: str = ""


def _plan(source: dict[str, Any], req: TrendCollectReq) -> dict[str, Any]:
    """怎么搜由外接 AI 定，检索工具照着做。"""
    names = load_config("viral.json")["platform_names"]
    places = "、".join(f"{p}（{names[p]}）" for p in source["params"]["search"].split(","))
    return _consult("trend_plan", "trends", {"market": req.market}, req.keyword.strip(), req.handoff, req.answer, places=places)


@router.post("/trends/collect")
async def collect_trends_live(req: TrendCollectReq, db: Session = Depends(get_db)):
    """开一次真采集，做完自动进热点库。"""
    source = next((s for s in load_config("viral.json")["sources"] if s["id"] == req.source), None)
    if source is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_source", "message": f"没有这个来源：{req.source}"})
    if source["needs_keyword"] and not req.keyword.strip():
        raise HTTPException(status_code=422, detail={"code": "keyword_required", "message": "写一个想看的题材再搜"})
    plan = await run_in_threadpool(_plan, source, req) if source["asks_ai"] else {}
    if req.handoff and plan:
        return plan
    job = viral.collect(db, source, {"keyword": req.keyword.strip(), "window": req.window, "market": req.market, "plan": json.dumps(plan, ensure_ascii=False) if plan else ""})
    db.commit()
    await production.launch_job(db, job)
    db.commit()
    return {"job_id": job.id, "state": job.state, "wait_reason": job.wait_reason}


class WatchReq(BaseModel):
    source: str
    keyword: str = Field(default="", max_length=200)
    window: str = ""
    market: str = ""
    on: bool = True


@router.get("/trends/watch")
def list_watch():
    cfg = load_config("viral.json")["watch"]
    return {"hour": cfg["hour"], "items": [{k: i[k] for k in ("source", "keyword", "window", "market")} for i in cfg["items"]]}


@router.put("/trends/watch")
def set_watch(req: WatchReq, db: Session = Depends(get_db)):
    """留心一个题材：每天自动再看一遍，数字接着往下记。检索计划沿用上次找它时 AI 写的那份。"""
    source = next((s for s in load_config("viral.json")["sources"] if s["id"] == req.source), None)
    if source is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_source", "message": f"没有这个来源：{req.source}"})
    rest = [i for i in load_config("viral.json")["watch"]["items"] if (i["source"], i["keyword"]) != (req.source, req.keyword)]
    if req.on:
        last = db.scalar(select(JobModel).where(JobModel.kind == "trend.collect", JobModel.params["source"].as_string() == source["params"]["source"], JobModel.params["keyword"].as_string() == req.keyword).order_by(desc(JobModel.created_at)).limit(1))
        if last is None:
            raise HTTPException(status_code=409, detail={"code": "not_searched", "message": "先找一次这个题材，再设成每天看"})
        rest.append({"source": req.source, "keyword": req.keyword, "window": req.window, "market": req.market, "plan": last.params.get("plan", "")})
    save_preference("viral.json", {"watch": {"items": rest}})
    return list_watch()


class RssHubFetchReq(BaseModel):
    route: str = Field(min_length=1, max_length=500)
    platform: str = Field(default="", max_length=120)
    market: str = Field(default="", max_length=40)
    category: str = Field(default="rsshub", max_length=120)
    limit: int = Field(default=30, ge=1, le=200)
    base_url: str | None = None


@router.post("/trends/rsshub")
def ingest_rsshub_trends(req: RssHubFetchReq, db: Session = Depends(get_db)):
    """Fetch standard RSS/Atom XML from configured DIYgod/RSSHub instance and ingest into TrendCandidateModel."""
    cfg = load_config("viral.json")
    raw_route = req.route.strip()
    feed_url = raw_route if raw_route.startswith(("http://", "https://")) else f"{(req.base_url or cfg.get('rsshub_base_url') or 'https://rsshub.app').rstrip('/')}/{raw_route.lstrip('/')}"
    settings.assert_outbound_allowed(feed_url)
    try:
        with httpx.Client(follow_redirects=True, timeout=20.0, trust_env=False, headers={"User-Agent": "NARRALUME/1.3 (RSSHub Reader)"}) as client:
            resp = client.get(feed_url)
            resp.raise_for_status()
            xml_text = resp.text
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=503, detail={"code": "rsshub_unreachable", "message": f"RSSHub 拉取失败：{exc}"}) from exc
    try:
        feed_title, rows = parse_rss_atom(xml_text, req.platform.strip(), req.limit)
    except (ET.ParseError, ValueError) as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_rss_xml", "message": f"RSS/Atom XML 解析失败：{exc}"}) from exc
    imp = TrendImportModel(source_id="rsshub", market=req.market, time_range="live", status="committed", rows=[], rejected_rows=[], coverage={"sample_count": len(rows), "feed_title": feed_title}, provenance={"feed_url": feed_url, "route": req.route})
    db.add(imp)
    db.flush()
    ids = viral.save_candidates(db, rows, imp.id, platform=req.platform.strip() or feed_title or "RSSHub", market=req.market, category=req.category.strip() or "rsshub", scope="rsshub")
    emit_event(db, "trends.rsshub.ingested", {"import_id": imp.id, "feed_url": feed_url, "count": len(ids)})
    db.commit()
    return {"engine": "rsshub", "import_id": imp.id, "feed_url": feed_url, "feed_title": feed_title, "count": len(ids), "candidate_ids": ids}


class Last30DaysIngestReq(BaseModel):
    keyword: str = Field(min_length=1, max_length=200)
    market: str = Field(default="", max_length=40)
    report: dict[str, Any] = Field(default_factory=dict)
    items: list[dict[str, Any]] = Field(default_factory=list)
    generate_advice: bool = False
    advice_want: str = Field(default="", max_length=1000)


@router.post("/trends/last30days/ingest")
def ingest_last30days(req: Last30DaysIngestReq, db: Session = Depends(get_db)):
    """Ingest structured multi-platform last30days-skill report into TrendCandidateModel with optional topic advice."""
    rows, places = parse_last30days_payload(req.report, req.items, load_config("viral.json").get("platform_names") or {})
    if not rows:
        raise HTTPException(status_code=422, detail={"code": "empty_discussions", "message": "未提供有效的近 30 天讨论条目"})
    imp = TrendImportModel(source_id="last30days", market=req.market, time_range="30d", status="committed", rows=[], rejected_rows=[], coverage={"sample_count": len(rows), "places": places, "keyword": req.keyword}, provenance={"engine": "last30days-skill", "keyword": req.keyword})
    db.add(imp)
    db.flush()
    ids = viral.save_candidates(db, rows, imp.id, platform="", market=req.market, category=req.keyword.strip(), scope="discussions")
    advice_out: dict[str, Any] | None = None
    if req.generate_advice:
        cands = [c for cid in ids if (c := db.get(TrendCandidateModel, cid)) is not None]
        cited = {str(n): {"id": c.id, "title": c.title, "platform": c.platform, "url": (c.provenance or {}).get("source_receipt", ""), "numbers": c.metrics or {}, "seen_at": c.observed_at.isoformat()} for n, c in enumerate(cands, 1)}
        groups: dict[str, list[int]] = {}
        for n, c in enumerate(cands, 1):
            groups.setdefault(str((c.provenance or {}).get("story") or c.platform or req.keyword), []).append(n)
        ideas = [{"title": f"围绕「{st}」切入「{req.keyword}」实测/故事短片", "angle": f"汇总 {len(ms)} 条近 30 天真实跨平台讨论", "facts": [{"n": m, "say": cited[str(m)]["title"]} for m in ms[:5]]} for st, ms in list(groups.items())[:5]]
        covers = {"count": len(cands), "platforms": sorted({c.platform for c in cands}), "newest": max(c.observed_at.isoformat() for c in cands), "oldest": min(c.observed_at.isoformat() for c in cands), "without_views": sum("views" not in (c.metrics or {}) for c in cands)}
        adv = TrendAdviceModel(want=req.advice_want or req.keyword, answer={"summary": f"基于近 30 天「{req.keyword}」共 {len(cands)} 条讨论归类出 {len(ideas)} 个选题。", "groups": [{"name": k, "members": v} for k, v in groups.items()], "ideas": ideas}, cited=cited, covers=covers)
        db.add(adv)
        db.flush()
        advice_out = _advice(adv)
    emit_event(db, "trends.last30days.ingested", {"import_id": imp.id, "keyword": req.keyword, "count": len(ids)})
    db.commit()
    return {"engine": "last30days", "import_id": imp.id, "keyword": req.keyword, "count": len(ids), "candidate_ids": ids, "places": places, "advice": advice_out}


# 62. GET /api/v3/trends/imports/{import_id}
@router.get("/trends/imports/{import_id}")
def get_trend_import(import_id: str, db: Session = Depends(get_db)):
    imp = db.get(TrendImportModel, import_id)
    if not imp:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "趋势导入记录不存在"})
    return {
        "import_id": imp.id,
        "status": imp.status,
        "accepted_rows": imp.rows,
        "rejected_rows": imp.rejected_rows,
        "provenance": imp.provenance,
        "revision": imp.revision,
    }


# 63. POST /api/v3/trends/imports/{import_id}/commit
class TrendCommitReq(BaseModel):
    expected_revision: int | None = None
    idempotency_key: str | None = None


@router.post("/trends/imports/{import_id}/commit")
def commit_trend_import(import_id: str, req: TrendCommitReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"trend_commit:{import_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    imp = db.get(TrendImportModel, import_id)
    if not imp:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "趋势导入记录不存在"})
    if req.expected_revision is not None and req.expected_revision != imp.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "导入映射版本冲突"})
    rows = [{**r, "title": r.get("title") or "未命名", "source_id": str(r.get("source_id") or r["source_receipt"]), "url": r["source_receipt"], "metrics": r.get("metrics") or {}} for r in imp.rows or []]
    imported = load_config("viral.json")["imported"]["id"]
    created_ids = viral.save_candidates(db, rows, imp.id, platform="", market=imp.market, category=imported, scope=imported)
    imp.status = "committed"
    imp.revision += 1
    resp = {"import_id": imp.id, "status": imp.status, "revision": imp.revision, "candidate_ids": created_ids, "invalid_lines": imp.rejected_rows}
    save_idempotency(db, f"trend_commit:{import_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


class Narrow:
    """雷达里的筛选条件：列表、排行、选题建议用的是同一套。没有这个数字的，筛这个数字时就不算进来。"""

    def __init__(
        self,
        platform: str | None = None,
        market: str | None = None,
        language: str | None = None,
        cohort: str | None = None,
        scope: str | None = None,
        date_range: str | None = Query(default=None, pattern=r"^\d+d$"),
        min_views: int | None = Query(default=None, ge=0),
        min_seconds: int | None = Query(default=None, ge=0),
        max_seconds: int | None = Query(default=None, ge=0),
        saved: bool = False,
    ) -> None:
        c = TrendCandidateModel
        views, seconds = c.metrics["views"].as_float(), c.provenance["seconds"].as_float()
        self.wants = [c.disposition == "saved" if saved else c.disposition != "excluded"]
        self.wants += [column == value for column, value in ((c.platform, platform), (c.market, market), (c.language, language), (c.category, cohort), (c.provenance["collection_scope"].as_string(), scope)) if value]
        if date_range:
            self.wants.append(func.coalesce(c.published_at, c.observed_at) >= datetime.now(UTC) - timedelta(days=int(date_range[:-1])))
        if min_views is not None:
            self.wants.append(views >= min_views)
        if min_seconds is not None:
            self.wants.append(seconds >= min_seconds)
        if max_seconds is not None:
            self.wants.append(seconds <= max_seconds)

    def __call__(self, q: Select[Any]) -> Select[Any]:
        return q.where(*self.wants)


# 64. GET /api/v3/trends/candidates
@router.get("/trends/candidates")
def list_trend_candidates(
    platform: str | None = None,
    cohort: str | None = None,
    scope: str | None = None,
    sort: str | None = None,
    cursor: str | None = None,
    limit: int = Query(default=60, ge=1, le=500),
    narrow: Narrow = Depends(),
    db: Session = Depends(get_db),
):
    q = narrow(select(TrendCandidateModel)).order_by(desc(TrendCandidateModel.observed_at))
    if sort == "views":
        q = q.order_by(None).order_by(desc(TrendCandidateModel.metrics["views"].as_integer()), desc(TrendCandidateModel.observed_at))
    offset = int(cursor) if cursor and cursor.isdigit() else 0
    rows = db.scalars(q.offset(offset).limit(limit + 1)).all()
    more, rows = len(rows) > limit, rows[:limit]
    items = [
        {
            "id": c.id,
            "platform": c.platform,
            "source_id": c.source_id,
            "title": c.title,
            **{place: getattr(c, place) for place in PLACES},
            "category": c.category,
            "disposition": c.disposition,
            "revision": c.revision,
            "metrics": c.metrics,
            "provenance": c.provenance,
            "snapshots": c.snapshots,
            "published_at": c.published_at.isoformat() if c.published_at else None,
            "observed_at": c.observed_at.isoformat(),
        }
        for c in rows
    ]
    within = [column == value for column, value in ((TrendCandidateModel.platform, platform), (TrendCandidateModel.provenance["collection_scope"].as_string(), scope)) if value]
    groups = db.execute(select(TrendCandidateModel.category, func.count(), func.max(TrendCandidateModel.observed_at)).where(*within).group_by(TrendCandidateModel.category)).all() if within else []
    last = db.scalar(select(TrendImportModel).where(TrendImportModel.source_id == scope, TrendImportModel.provenance["keyword"].as_string() == cohort).order_by(desc(TrendImportModel.created_at)).limit(1)) if scope and cohort else None
    return {
        "items": items,
        "places": (last.coverage or {}).get("places", {}) if last else {},
        "topics": [{"name": n, "count": c, "observed_at": at.isoformat()} for n, c, at in sorted(groups, key=lambda g: g[2], reverse=True)],
        "sample_count": len(items),
        "provenance": "authorized_imports_and_public_signals_only",
        "missingness": "unknown_fields_kept_null_never_fabricated",
        "next_cursor": str(offset + limit) if more else None,
    }


# 65. POST /api/v3/trends/candidates/{candidate_id}/disposition
class DispositionReq(BaseModel):
    action: str  # save | exclude | merge
    expected_revision: int | None = None


@router.post("/trends/candidates/{candidate_id}/disposition")
def set_candidate_disposition(candidate_id: str, req: DispositionReq, db: Session = Depends(get_db)):
    cand = db.get(TrendCandidateModel, candidate_id)
    if not cand:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "候选样本不存在"})
    if req.action not in {"save", "exclude", "merge"}:
        raise HTTPException(status_code=422, detail={"code": "invalid_action", "message": "action 须为 save/exclude/merge"})
    if req.expected_revision is not None and req.expected_revision != cand.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "版本冲突"})
    cand.disposition = "excluded" if req.action == "exclude" else ("saved" if req.action == "save" else "merged")
    cand.revision += 1
    db.commit()
    return {"id": cand.id, "disposition": cand.disposition, "revision": cand.revision, "provenance": cand.provenance}


# 66. POST /api/v3/trends/snapshots
class TrendSnapshotReq(BaseModel):
    candidate_id: str
    observed_at: str
    metrics: dict[str, Any]
    source_receipt: str


@router.post("/trends/snapshots")
def create_trend_snapshot(req: TrendSnapshotReq, db: Session = Depends(get_db)):
    cand = db.get(TrendCandidateModel, req.candidate_id)
    if not cand:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "候选样本不存在"})
    snap_id = str(uuid.uuid4())
    snap = {"snapshot_id": snap_id, "observed_at": req.observed_at, "metrics": req.metrics, "source_receipt": req.source_receipt}
    cand.snapshots = [*(cand.snapshots or []), snap]
    cand.metrics = {**(cand.metrics or {}), **req.metrics}
    db.commit()
    return {"snapshot_id": snap_id, "quality_flags": ["verified_source_receipt"]}


# 67. GET /api/v3/trends/cohorts
@router.get("/trends/cohorts")
def get_trend_cohorts(metric: str = "views", narrow: Narrow = Depends(), db: Session = Depends(get_db)):
    """同平台、同市场、同题材放一起排，说清楚样本有多少、缺多少、数据到什么时候。"""
    rows = db.scalars(narrow(select(TrendCandidateModel))).all()
    payload = [
        {"id": c.id, "platform": c.platform, "market": c.market, "category": c.category, "title": c.title, "metrics": c.metrics, "source_receipt": (c.provenance or {}).get("source_receipt")}
        for c in rows
    ]
    ranking = compute_cohort_ranking(payload, metric=metric)
    return {**ranking, "data_as_of": max((c.observed_at for c in rows), default=None)}


class SuggestReq(AskReq):
    want: str = ""
    seen: list[str] = Field(default_factory=list)  # 自己拿去问的那一份里有哪几条，编号才对得上


def _advice(row: TrendAdviceModel) -> dict[str, Any]:
    return {"id": row.id, "want": row.want, **row.answer, "cited": row.cited, "covers": row.covers, "created_at": row.created_at.isoformat()}


@router.get("/trends/advice")
def list_advice(db: Session = Depends(get_db)):
    limit = load_config("viral.json")["suggest"]["history"]
    return {"items": [_advice(a) for a in db.scalars(select(TrendAdviceModel).order_by(desc(TrendAdviceModel.created_at)).limit(limit))]}


@router.post("/trends/advice")
def suggest(req: SuggestReq, narrow: Narrow = Depends(), db: Session = Depends(get_db)):
    """AI 看完采来的热点给选题。事实要写明依据哪一条，引用了没有的就退回。"""
    most = load_config("viral.json")["suggest"]["samples"]
    if len(req.seen) > most:
        raise HTTPException(status_code=422, detail={"code": "too_many", "message": f"一次最多看 {most} 条热点"})
    if req.seen:
        rows = [_get(db, TrendCandidateModel, i, "这条热点") for i in req.seen]
    else:
        rows = db.scalars(narrow(select(TrendCandidateModel)).order_by(desc(TrendCandidateModel.observed_at)).limit(most)).all()
    if not rows:
        raise HTTPException(status_code=409, detail={"code": "no_data", "message": "还没有热点数据。先更新热榜，或者找一个题材"})
    data = [
        {
            "n": n, "id": c.id, "title": c.title, "platform": c.platform, "topic": c.category, "numbers": {k: v for k, v in c.metrics.items() if v is not None},
            "url": c.provenance["source_receipt"], "same_story": c.provenance.get("story"), "says": c.provenance.get("text"),
            **{place: getattr(c, place) or None for place in PLACES},
            "published_at": c.published_at.isoformat() if c.published_at else None, "seen_at": c.observed_at.isoformat(),
            "first_seen": c.snapshots[0] if len(c.snapshots) > 1 else None,
        }
        for n, c in enumerate(rows, 1)
    ]
    covers = {"count": len(data), "platforms": sorted({d["platform"] for d in data}), "newest": max(d["seen_at"] for d in data), "oldest": min(d["seen_at"] for d in data), "without_views": sum("views" not in d["numbers"] for d in data)}
    past = _past_results(db, list(db.scalars(select(RecipeModel.id))))
    db.commit()  # 问 AI 要好几分钟，不占着数据库
    answer = _consult("suggest", "trends", {"covers": covers, "data": data, "past_results": past}, req.want, req.handoff, req.answer)
    if req.handoff:
        return {**answer, "seen": [d["id"] for d in data]}
    known ={d["n"]: d for d in data}
    used = {f["n"] for idea in answer["ideas"] for f in idea["facts"]} | {n for g in answer["groups"] for n in g["members"]}
    if made_up := sorted(used - known.keys()):
        raise HTTPException(status_code=422, detail={"code": "no_such_data", "message": f"AI 引用了不存在的数据（编号 {'、'.join(map(str, made_up))}），这份建议不能用，再试一次"})
    row = TrendAdviceModel(want=req.want, answer=answer, cited={str(n): {k: known[n][k] for k in ("id", "title", "platform", "url", "numbers", "seen_at")} for n in used}, covers=covers)
    db.add(row)
    db.commit()
    return _advice(row)


# 68. POST /api/v3/references
class ReferenceCreateReq(BaseModel):
    project_id: str = LIBRARY
    source_asset_id_or_metadata: dict[str, Any] = Field(default_factory=dict)
    permission: str
    source_snapshot_id: str | None = None
    rights_scope: list[str] | None = None
    proof_asset_id: str | None = None
    proof_hash: str | None = None
    expires_at: str | None = None
    note: str = ""


def _reference(ref: ReferenceModel, db: Session) -> dict[str, Any]:
    data = ref.analysis_data or {}
    rec = rights.reference_rights_record(ref)
    job = db.get(JobModel, data["job_id"]) if data.get("job_id") else None
    film = db.get(AssetModel, ref.source_asset_id) if ref.source_asset_id else None
    return {
        "id": ref.id,
        "title": data.get("title"),
        "url": data.get("url"),
        "asset_id": ref.source_asset_id,
        "mime": film.mime if film else None,
        "permission": ref.permission,
        "rights_scope": rec.get("rights_scope", []),
        "rights_record": rec,
        "ready": bool(ref.video_md),
        "text": bool(data.get("text")),
        "source_kind": data.get("source_kind") or (data.get("meta") or {}).get("source_kind"),
        "meta": data.get("meta") or {},
        "studied": bool(data.get("study")),
        "summary": data.get("summary"),
        "cover": (data.get("assets") or {}).get("shot_001.jpg"),
        "job": {"id": job.id, "kind": job.kind, "state": job.state, "progress": job.progress, "detail": job.wait_reason or (job.events or [{}])[-1].get("log_delta")} if job else None,
        "created_at": ref.created_at.isoformat(),
    }


def _consult(name: str, key: str, context: dict[str, Any], message: str, handoff: bool, reply: str, *, extra_skills: list[str] | None = None, **fields: str) -> dict[str, Any]:
    """问外接 AI 一件事：主控上的客户端去问，或者把内容交给用户自己拿去问、再把回答贴回来。"""
    d = production.director(key)
    prompt = d.question(name, context, message, extra_skills=extra_skills, **fields)
    if handoff:
        return {"prompt": prompt}
    try:
        if reply:
            return d.read_answer(name, reply)
        cwd = settings.resolved_data_dir() / "director" / f"{name}-{uuid.uuid4().hex[:12]}"
        cwd.mkdir(parents=True)
        with live.stoppable(key) as stop:
            return d.consult(name, prompt, cwd, stop=stop)
    except jsonschema.ValidationError as exc:
        raise HTTPException(status_code=422, detail={"code": "bad_answer", "message": f"回答缺了东西：{exc.message}"}) from exc
    except (DirectorError, ValueError) as exc:
        raise HTTPException(status_code=422 if reply else 503, detail={"code": "director_unavailable", "message": str(exc)}) from exc


@router.post("/writing/{key}/stop")
def stop_writing(key: str):
    return {"stopped": live.stop(key)}


class PublicStudyPrepReq(BaseModel):
    title: str | None = Field(default=None, max_length=300)
    summary: str | None = Field(default=None, max_length=50_000)
    source_url: str | None = Field(default=None, max_length=2000)
    tags: list[str] = Field(default_factory=list)


@router.post("/references/{reference_id}/public-study-prep")
def prepare_public_study(reference_id: str, req: PublicStudyPrepReq, db: Session = Depends(get_db)):
    """公开链接合法深拆准备：仅写入公开元数据/摘要文本，绝不下载原片或触发 media.ingest。"""
    ref = _get(db, ReferenceModel, reference_id, "参考内容")
    rec = rights.reference_rights_record(ref)
    if rec.get("revoked") or ref.permission == "revoked":
        raise HTTPException(status_code=403, detail={"code": "rights_revoked", "message": "该参考素材授权已撤回"})
    md_text, clean_title, clean_url, clean_tags = viral_adaptation.build_public_study_summary_md(
        ref, title=req.title, summary=req.summary, source_url=req.source_url, tags=req.tags
    )
    data = dict(ref.analysis_data or {})
    meta = {**dict(data.get("meta") or {}), "source_kind": "public_metadata", "tags": clean_tags, "prepared_at": datetime.now(UTC).isoformat()}
    ref.video_md = md_text
    ref.analysis_data = {
        **data,
        "title": clean_title,
        "url": clean_url or data.get("url"),
        "text": True,
        "source_kind": "public_metadata",
        "meta": meta,
        "summary": (req.summary or data.get("summary") or clean_title)[:300],
    }
    emit_event(db, "reference.public_study_prepared", {"reference_id": ref.id, "source_kind": "public_metadata", "video_md_chars": len(md_text)}, project_id=ref.project_id)
    db.commit()
    return {"reference_id": ref.id, "status": "ready_for_study", "source_kind": "public_metadata", "video_md_chars": len(md_text)}


@router.post("/references/{reference_id}/study")
def study_reference(reference_id: str, req: AskReq, db: Session = Depends(get_db)):
    """深拆剧本：每段起什么作用、情绪怎么走、为什么火、哪些能学哪些不能搬。"""
    ref = _get(db, ReferenceModel, reference_id, "参考内容")
    if not ref.video_md:
        raise HTTPException(status_code=409, detail={"code": "not_ready", "message": "先拆完镜头，再深拆剧本"})
    text_only = "analysis" not in (ref.analysis_data or {})
    url = ref.analysis_data.get("url")
    numbers = db.scalar(select(TrendCandidateModel.metrics).where(TrendCandidateModel.provenance["source_receipt"].as_string() == url).limit(1)) if url else None
    answer = _consult("study", ref.id, {"title": ref.analysis_data.get("title"), "real_numbers": numbers, "source": ref.video_md}, "", req.handoff, req.answer, unit="全文的百分之几（0 到 100）" if text_only else "秒")
    if req.handoff:
        return answer
    ref.analysis_data = {**ref.analysis_data, "study": {**answer, "unit": "percent" if text_only else "second"}}
    db.commit()
    return {"study": ref.analysis_data["study"]}


@router.get("/references/{reference_id}/study")
def get_study(reference_id: str, db: Session = Depends(get_db)):
    ref = _get(db, ReferenceModel, reference_id, "参考内容")
    data = ref.analysis_data or {}
    return {"study": data.get("study"), "text": ref.video_md if data.get("text") else None}


@router.get("/references")
def list_references(project_id: str = LIBRARY, db: Session = Depends(get_db)):
    rows = db.scalars(select(ReferenceModel).where(ReferenceModel.project_id == project_id).order_by(desc(ReferenceModel.created_at)).limit(1000)).all()
    return {"items": [_reference(r, db) for r in rows]}


@router.post("/references")
def create_reference(req: ReferenceCreateReq, db: Session = Depends(get_db)):
    if req.permission not in rights.VALID_PERMISSIONS:
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "先说明这条参考片可以怎么用"})
    rights_record = rights.build_rights_record(
        db,
        permission=req.permission,
        rights_scope=req.rights_scope,
        proof_asset_id=req.proof_asset_id,
        proof_hash=req.proof_hash,
        expires_at=req.expires_at,
        note=req.note,
    )
    source = req.source_asset_id_or_metadata
    url, asset = str(source.get("url") or "").strip(), db.get(AssetModel, source["asset_id"]) if source.get("asset_id") else None
    if words := str(source.get("text") or "").strip():  # 剧本、小说、文案：没有画面可拆，直接深拆剧本
        ref = ReferenceModel(project_id=req.project_id, permission=req.permission, immutable_source_hash=canonical_sha256({"text": words}), video_md=words, analysis_data={"title": source.get("title") or words[:24], "text": True, "rights_record": rights_record})
        db.add(ref)
        db.commit()
        return {"reference_id": ref.id, "immutable_source_hash": ref.immutable_source_hash, "rights_record": rights_record}
    if asset is None and not re.match(r"https?://\S+$", url):
        raise HTTPException(status_code=422, detail={"code": "source_required", "message": "给一个视频链接，或者选一个已经传上来的视频"})
    if asset is not None and not asset.mime.startswith("video/"):
        raise HTTPException(status_code=422, detail={"code": "not_a_video", "message": "参考片要是视频"})
    ref = ReferenceModel(
        project_id=req.project_id,
        source_asset_id=asset.id if asset else None,
        source_snapshot_id=req.source_snapshot_id,
        permission=req.permission,
        immutable_source_hash=asset.sha256 if asset else canonical_sha256({"url": url}),
        analysis_data={"title": source.get("title") or (asset.original_name if asset else url), "url": url or None, "rights_record": rights_record},
    )
    db.add(ref)
    db.commit()
    return {"reference_id": ref.id, "immutable_source_hash": ref.immutable_source_hash, "rights_record": rights_record}


class ReferenceRightsReq(BaseModel):
    permission: str
    rights_scope: list[str] | None = None
    proof_asset_id: str | None = None
    proof_hash: str | None = None
    expires_at: str | None = None
    note: str = ""


@router.post("/references/{reference_id}/rights")
def state_rights(reference_id: str, req: ReferenceRightsReq, db: Session = Depends(get_db)):
    """登记细粒度授权范围与凭证并写入不可变审计事件。"""
    if req.permission not in rights.VALID_PERMISSIONS:
        raise HTTPException(status_code=422, detail={"code": "forbidden", "message": "先说明这条参考片可以怎么用"})
    ref = _get(db, ReferenceModel, reference_id, "参考片")
    rec = rights.build_rights_record(
        db,
        permission=req.permission,
        rights_scope=req.rights_scope,
        proof_asset_id=req.proof_asset_id,
        proof_hash=req.proof_hash,
        expires_at=req.expires_at,
        note=req.note,
    )
    ref.permission = req.permission
    ref.analysis_data = {**(ref.analysis_data or {}), "rights_record": rec}
    if ref.source_asset_id and (src := db.get(AssetModel, ref.source_asset_id)) is not None:
        src.source = {**(src.source or {}), "rights_record": rec, "rights_revoked": False}
    ev = emit_event(db, "rights.declared", {"reference_id": ref.id, "permission": req.permission, "rights_scope": rec["rights_scope"], "proof_asset_id": rec["proof_asset_id"], "proof_hash": rec["proof_hash"], "expires_at": rec["expires_at"]}, project_id=ref.project_id)
    db.commit()
    return {**_reference(ref, db), "audit_event_id": ev.id}


class ReferenceRevokeReq(BaseModel):
    scope: Literal["stop_future_only", "invalidate_derived"] = "stop_future_only"
    reason: str = Field(default="", max_length=500)
    revoked_by: str = Field(default="rights_holder", max_length=120)


@router.post("/references/{reference_id}/revoke")
def revoke_reference(reference_id: str, req: ReferenceRevokeReq, db: Session = Depends(get_db)):
    """按条款分级撤权（stop_future_only / invalidate_derived），留存审计并保留合法原创历史成果。"""
    ref = _get(db, ReferenceModel, reference_id, "参考片")
    res = rights.revoke_reference_rights(db, ref, scope=req.scope, reason=req.reason, revoked_by=req.revoked_by)
    db.commit()
    return res


# 69. POST /api/v3/references/{reference_id}/analyze
class ReferenceAnalyzeReq(BaseModel):
    requested_tracks: list[str] = Field(default_factory=lambda: ["shots", "audio", "semantics"])
    engine_policy: Literal["rea-video", "ai", "local"] = "rea-video"  # 看图：不看；用登录的订阅看；用本机显卡看
    consent_id: str | None = None


@router.post("/references/{reference_id}/analyze")
async def analyze_reference(reference_id: str, req: ReferenceAnalyzeReq, db: Session = Depends(get_db)):
    """有链接先把片子取回来，再逐镜拆解；两步都是看得见进度、能停的任务。无下载授权的公开链接硬拦截。"""
    ref = _get(db, ReferenceModel, reference_id, "参考视频")
    if req.engine_policy == "ai" and not req.consent_id:
        raise HTTPException(status_code=403, detail={"code": "consent_required", "message": "镜头画面要发给你登录的 AI，先点同意"})
    if ref.analysis_data.get("text"):
        raise HTTPException(status_code=422, detail={"code": "no_pictures", "message": "这是一段文字，没有镜头可拆，直接深拆剧本就行"})
    rights_rec = rights.assert_reference_can_analyze(ref)
    seen = {"ai": {"eyes": "ai", "consent": {"id": req.consent_id, "at": datetime.now(UTC).isoformat()}}, "local": {"eyes": "local"}}
    ref.analysis_data = {k: v for k, v in ref.analysis_data.items() if k not in {"eyes", "consent"}} | seen.get(req.engine_policy, {})
    sandbox_policy = rights_rec.get("sandbox_cleanup_policy")
    if ref.source_asset_id:
        job = viral.break_down(db, ref)
        if sandbox_policy:
            job.params = {**(job.params or {}), "analysis_sandbox_policy": sandbox_policy}
    else:
        ingest_params: dict[str, Any] = {"url": ref.analysis_data["url"], "reference_id": ref.id}
        if sandbox_policy:
            ingest_params["analysis_sandbox_policy"] = sandbox_policy
        job = production.add_job(db, ref.project_id, "media.ingest", ingest_params)
        ref.analysis_data = {**ref.analysis_data, "job_id": job.id}
    db.commit()
    await production.launch_job(db, job)
    db.commit()
    return {"run_id": job.id, "state": job.state, "wait_reason": job.wait_reason, **({"analysis_sandbox_policy": sandbox_policy} if sandbox_policy else {})}


@router.get("/references/eyes")
def reference_eyes(db: Session = Depends(get_db)):
    """看懂画面能用谁：登录的订阅，或者本机杂活显卡。"""
    d = production.director()
    signed = d.client.get("pictures") and shutil.which(d.client["command"][0])
    helper = production.online_workers(db, allowed_pools_for_task("vision.breakdown"))
    return {"items": [
        {"id": "ai", "name": d.client["name"], "ready": bool(signed), "why": "" if signed else f"主控上的 {d.client['name']} 现在不能看图", "what": f"每个镜头挑几张画面发给你登录的 {d.client['name']}，看得最准"},
        {"id": "local", "name": "本机显卡", "ready": bool(helper), "why": "" if helper else "做杂活的显卡电脑不在线", "what": "画面不出你的电脑，慢一些，说得粗一些"},
    ]}


class EyesReq(BaseModel):
    messages: list[dict[str, Any]] = Field(min_length=1)


@eyes_router.post("/{job_id}/eyes/chat/completions")
def eyes(job_id: str, req: EyesReq, db: Session = Depends(get_db)):
    """拆解工具按通用的看图接口来问，这里转给登录的订阅客户端。只认用户点过同意、正在拆的那一条。"""
    job = db.get(JobModel, job_id)
    ref = db.get(ReferenceModel, job.params.get("reference_id", "")) if job else None
    if ref is None or job.params.get("eyes") != "ai" or not (ref.analysis_data or {}).get("consent") or job.state not in production.ACTIVE_JOB_STATES:
        raise HTTPException(status_code=403, detail={"code": "not_allowed", "message": "这个任务没有获准看图"})
    db.close()  # 看一次图要好一会儿，不占着数据库
    try:
        text = look(production.director(), req.messages[-1]["content"], "看懂画面")
    except DirectorError as exc:
        raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": str(exc)[:500]}) from exc
    return {"object": "chat.completion", "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": text}}]}


# 70. GET /api/v3/references/{reference_id}/analysis
@router.get("/references/{reference_id}/analysis")
def get_reference_analysis(reference_id: str, revision: int | None = None, db: Session = Depends(get_db)):
    ref = _get(db, ReferenceModel, reference_id, "参考视频")
    data = ref.analysis_data or {}
    if not data.get("analysis"):
        raise HTTPException(status_code=404, detail={"code": "not_ready", "message": "还没有拆解结果"})
    return {**data["analysis"], "summary": data["summary"], "assets": data["assets"], "looks": data.get("looks", {}), "seen_by": data.get("seen_by", ""), "to_check": viral.to_check(data), "video_md": ref.video_md}


# 71. POST /api/v3/references/{reference_id}/analysis/commands
class AnalysisCmdReq(BaseModel):
    command: str  # split | merge | retime | describe | confirm
    expected_revision: int
    payload: dict[str, Any] = Field(default_factory=dict)


@router.post("/references/{reference_id}/analysis/commands")
def reference_analysis_commands(reference_id: str, req: AnalysisCmdReq, db: Session = Depends(get_db)):
    """工具切错镜头时手工改：在某一帧切开、和下一镜合并、挪结束点。"""
    ref = _get(db, ReferenceModel, reference_id, "参考视频")
    if req.expected_revision != ref.analysis_revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "拆解已经更新过，刷新后再改"})
    analysis = (ref.analysis_data or {}).get("analysis") or {}
    shots = [dict(s) for s in analysis.get("shots", [])]
    at = next((i for i, s in enumerate(shots) if s["shot_id"] == req.payload.get("shot_id")), None)
    if at is None:
        raise HTTPException(status_code=422, detail={"code": "shot_required", "message": "先选中要改的镜头"})
    shot, following = shots[at], shots[at + 1] if at + 1 < len(shots) else None
    tick = int(req.payload.get("tick", 0))
    if req.command == "describe" and (words := {k: str(v)[:2000] for k, v in req.payload.get("look", {}).items() if k in LOOK}):
        viral.describe(ref, shot["shot_id"], words)
    elif req.command == "confirm" and (said := str(req.payload.get("text", "")).strip()) and viral.confirm(ref, shot["shot_id"], tick, said):
        analysis = ref.analysis_data["analysis"]
    elif req.command == "split" and shot["start_tick"] < tick < shot["end_tick"]:
        shots[at : at + 1] = [{**shot, "end_tick": tick}, {**shot, "shot_id": f"{shot['shot_id']}_{tick}", "start_tick": tick, "keyframe_asset_ids": []}]
    elif req.command == "merge" and following:
        shots[at : at + 2] = [{**shot, "end_tick": following["end_tick"]}]
    elif req.command == "retime" and following and shot["start_tick"] < tick < following["end_tick"]:
        shot["end_tick"] = following["start_tick"] = tick
    else:
        raise HTTPException(status_code=422, detail={"code": "invalid_command", "message": "这个位置不能这样改"})
    ref.analysis_revision += 1
    analysis = {**analysis, "revision": ref.analysis_revision, "shots": shots}
    ref.analysis_data = {**ref.analysis_data, "analysis": analysis}
    db.commit()
    return {"revision": ref.analysis_revision, "audit_receipt": canonical_sha256(analysis), "analysis": analysis}


# 72. POST /api/v3/recipes
RECIPE_PARTS = ("traits", "originality_constraints", "conflicts")


def _title(ref: ReferenceModel) -> str:
    return (ref.analysis_data or {}).get("title") or ref.id


def _trait(ref: ReferenceModel, text: str, part: dict[str, Any] | None = None) -> dict[str, Any]:
    """从这条参考里学的一样手法。没指明哪一段的算整条：片子看镜头拆解的头尾，文字看剧本深拆的头尾。"""
    data = ref.analysis_data
    if film := data.get("analysis"):
        where = {"timebase": film["timebase"], "start_tick": (part or film["shots"][0])["start_tick"], "end_tick": (part or film["shots"][-1])["end_tick"]}
    elif not data.get("study"):
        raise HTTPException(status_code=409, detail={"code": "not_studied", "message": f"先深拆《{_title(ref)}》的剧本，才知道能学什么"})
    else:
        beats = data["study"]["beats"]
        where = {"timebase": data["study"]["unit"], "start_tick": int(min(b["from"] for b in beats)), "end_tick": int(max(b["to"] for b in beats))}
    return {"source_reference_id": ref.id, "source_sha256": ref.immutable_source_hash, **where, "trait": text, "transfer_rule": "abstract_only", "permission_receipt": ref.permission}


def _learn(ref: ReferenceModel) -> list[dict[str, Any]]:
    """深拆过就用 AI 挑出来的手法，没深拆过先用逐镜说明。"""
    data = ref.analysis_data or {}
    if data.get("study"):
        return [_trait(ref, f"{k['name']}：{k['how']}" + (f"（{k['swap']}要换成自己的）" if k["swap"] else "")) for k in data["study"]["keep"]]
    return [_trait(ref, e["text"], e) for e in (data.get("analysis") or {}).get("evidence", [])]


def _keep_old(db: Session, row: RecipeModel | AdaptationModel, why: str, **words: str) -> None:
    """改之前先留一份，随时能换回去。"""
    parts = RECIPE_PARTS if isinstance(row, RecipeModel) else ("alternatives", "script")
    note = load_config("viral.json")["draft_notes"][why].format(**words)
    snapshot = {k: getattr(row, k) for k in parts}
    db.add(RevisionModel(owner_id=row.id, command=why, delta={"note": note, "revision": row.revision}, snapshot=snapshot, digest=canonical_sha256(snapshot)))


@router.get("/drafts/{owner_id}/history")
def draft_history(owner_id: str, db: Session = Depends(get_db)):
    """配方或改编稿以前的样子，新的在前。"""
    rows = db.scalars(select(RevisionModel).where(RevisionModel.owner_id == owner_id).order_by(desc(RevisionModel.created_at)).limit(load_config("viral.json")["drafts_kept"]))
    return {"items": [{"id": h.id, "revision": h.delta["revision"], "note": h.delta["note"], "content": h.snapshot, "created_at": h.created_at.isoformat()} for h in rows]}


class RecipeCreateReq(BaseModel):
    project_id: str = LIBRARY
    reference_analysis_ids: list[str] = Field(default_factory=list)
    editable_features: list[dict[str, Any]] = Field(default_factory=list)
    revision: int = 1


@router.post("/recipes")
def create_recipe(req: RecipeCreateReq, db: Session = Depends(get_db)):
    """配方就是拆解里的逐镜手法；可以混合几条参考片，也可以不参考、只按自己的想法出多个版本。"""
    refs = [_get(db, ReferenceModel, i, "参考视频") for i in req.reference_analysis_ids]
    if any(not r.video_md for r in refs):
        raise HTTPException(status_code=409, detail={"code": "not_ready", "message": "参考片还没有拆解完"})
    traits = req.editable_features or [t for r in refs for t in _learn(r)]
    rec = RecipeModel(
        project_id=req.project_id, revision=req.revision, analysis_revision_ids=[r.id for r in refs], traits=traits, conflicts=[],
        originality_constraints=[*load_config("viral.json")["originality"], *(f"《{_title(r)}》：{x}" for r in refs for x in (r.analysis_data.get("study") or {}).get("avoid", []))], provenance={"engine": "rea-video", "references": {r.id: r.analysis_revision for r in refs}},
    )
    db.add(rec)
    db.commit()
    return {**_recipe(db, rec), "provenance": rec.provenance}


def _recipe(db: Session, rec: RecipeModel, content: dict[str, Any] | None = None, revision: int | None = None) -> dict[str, Any]:
    now = content or {k: getattr(rec, k) for k in RECIPE_PARTS}
    refs = [db.get(ReferenceModel, i) for i in rec.analysis_revision_ids]
    return {"recipe_id": rec.id, "revision": revision or rec.revision, "analysis_revision_ids": rec.analysis_revision_ids, **now, "references": [{"id": r.id, "title": _title(r)} for r in refs if r], "provenance": rec.provenance}


# 73. GET /api/v3/recipes/{recipe_id}
@router.get("/recipes/{recipe_id}")
def get_recipe(recipe_id: str, revision: int | None = None, db: Session = Depends(get_db)):
    rec = _get(db, RecipeModel, recipe_id, "配方")
    if revision is None or revision == rec.revision:
        return _recipe(db, rec)
    old = db.scalar(select(RevisionModel).where(RevisionModel.owner_id == rec.id, RevisionModel.delta["revision"].as_integer() == revision).order_by(desc(RevisionModel.created_at)).limit(1))
    if old is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这一版配方"})
    return _recipe(db, rec, old.snapshot, revision)


class BlendRecipeReq(AskReq):
    target_genre: str | None = Field(default=None, max_length=80)
    keep_locks: list[str] = Field(default_factory=list)
    reinvent_targets: list[str] = Field(default_factory=list)
    multi_ref_roles: dict[str, str] = Field(default_factory=dict)


@router.post("/recipes/{recipe_id}/blend")
def blend_recipe(recipe_id: str, req: BlendRecipeReq, db: Session = Depends(get_db)):
    """几条参考一起用：外接 AI 说各学什么抽象骨架、哪里打架、怎么取舍。"""
    rec = _get(db, RecipeModel, recipe_id, "配方")
    refs = {chr(ord("A") + i): _get(db, ReferenceModel, r, "参考内容") for i, r in enumerate(rec.analysis_revision_ids)}
    if len(refs) < 2:
        raise HTTPException(status_code=409, detail={"code": "one_reference", "message": "只有一条参考，不用取舍"})
    if missing := [_title(r) for r in refs.values() if not (r.analysis_data or {}).get("study")]:
        raise HTTPException(status_code=409, detail={"code": "not_studied", "message": f"先深拆剧本：{'、'.join(missing)}"})
    extra_skills = viral_adaptation.resolve_adaptation_skills("multi_reference", list(refs.values()), target_genre=req.target_genre, role="blend")
    ctx = {
        "references": [{"ref": k, "reference_id": r.id, "title": _title(r), "role": req.multi_ref_roles.get(r.id) or req.multi_ref_roles.get(k) or "", "study": r.analysis_data["study"]} for k, r in refs.items()],
        **({"target_genre": req.target_genre} if req.target_genre else {}),
        **({"keep_locks": req.keep_locks} if req.keep_locks else {}),
        **({"reinvent_targets": req.reinvent_targets} if req.reinvent_targets else {}),
        **({"multi_ref_roles": req.multi_ref_roles} if req.multi_ref_roles else {}),
    }
    answer = _consult("blend", rec.id, ctx, "", req.handoff, req.answer, extra_skills=extra_skills)
    if req.handoff:
        return answer
    if unknown := {x["ref"] for x in (*answer["learn"], *answer["leave"])} - refs.keys():
        raise HTTPException(status_code=422, detail={"code": "no_such_reference", "message": f"AI 提到了没有的参考（{'、'.join(sorted(unknown))}），再试一次"})
    _keep_old(db, rec, "blend")
    rec.traits = [_trait(refs[x["ref"]], x["trait"]) for x in answer["learn"]]
    rec.originality_constraints = [*load_config("viral.json")["originality"], *(f"《{_title(refs[x['ref']])}》：{x['what']}" for x in answer["leave"])]
    rec.conflicts = [f"{x['what']}。取舍：{x['choose']}" for x in answer["conflicts"]]
    rec.provenance = {**(rec.provenance or {}), **({"target_genre": req.target_genre} if req.target_genre else {}), **({"keep_locks": req.keep_locks} if req.keep_locks else {}), **({"reinvent_targets": req.reinvent_targets} if req.reinvent_targets else {}), **({"multi_ref_roles": req.multi_ref_roles} if req.multi_ref_roles else {})}
    rec.revision += 1
    db.commit()
    return _recipe(db, rec)


# 74. POST /api/v3/recipes/{recipe_id}/commands
class RecipeCmdReq(BaseModel):
    expected_revision: int
    traits: list[dict[str, Any]] | None = None
    originality_constraints: list[str] | None = None
    conflicts: list[str] | None = None
    learn: dict[str, str] = Field(default_factory=dict)  # 用户自己添一条手法：从哪条参考学、学什么
    restored: bool = False  # 这次是换回旧的


@router.post("/recipes/{recipe_id}/commands")
def recipe_commands(recipe_id: str, req: RecipeCmdReq, db: Session = Depends(get_db)):
    rec = db.get(RecipeModel, recipe_id)
    if not rec:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "配方不存在"})
    if req.expected_revision != rec.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "配方版本冲突"})
    wants = {k: v for k in RECIPE_PARTS if (v := getattr(req, k)) is not None}
    errs = [e for t in wants.get("traits", []) for e in validate_domain_def("TransferTrait", t)]
    if errs or any(t["source_reference_id"] not in rec.analysis_revision_ids for t in wants.get("traits", [])) or any(not x.strip() for k in ("originality_constraints", "conflicts") for x in wants.get(k, [])):
        raise HTTPException(status_code=422, detail={"code": "bad_recipe", "message": "每一条都要写内容，也要说明来自哪条参考", "errors": errs})
    if req.learn:
        if req.learn.get("source_reference_id") not in rec.analysis_revision_ids or not req.learn.get("trait", "").strip():
            raise HTTPException(status_code=422, detail={"code": "bad_recipe", "message": "写上学什么，再选是从哪条参考学的"})
        wants["traits"] = [*wants.get("traits", rec.traits), _trait(_get(db, ReferenceModel, req.learn["source_reference_id"], "参考内容"), req.learn["trait"].strip())]
    _keep_old(db, rec, "restore" if req.restored else "edit")
    for k, v in wants.items():
        setattr(rec, k, v)
    rec.revision += 1
    db.commit()
    return _recipe(db, rec)


# 75. POST /api/v3/recipes/{recipe_id}/adapt
class RecipeAdaptReq(BaseModel):
    target_market: str = "US"
    language: str = "en-US"
    audience: str = "看同类内容的观众"
    goal: str = "看完并互动"
    platform: str = "短视频平台"
    mode: str = "structure"
    target_genre: str | None = Field(default=None, max_length=80)
    keep_locks: list[str] = Field(default_factory=list)
    reinvent_targets: list[str] = Field(default_factory=list)
    multi_ref_roles: dict[str, str] = Field(default_factory=dict)
    constraints: list[str] = Field(default_factory=list)
    consent_id: str | None = None
    seconds: float | None = None  # 时长和画幅不写，就用配置里做同款的默认
    aspect: str = ""
    request: str = Field(default="", max_length=100_000)
    vary: list[str] = Field(default_factory=list)
    quantity: int = Field(default=2, ge=1)
    handoff: bool = False  # 不让主控上的客户端写，把要问的内容交给用户自己拿去问
    answer: str = ""  # 用户从别的 AI 拿回来的回答
    into: str = ""  # 接着往这一份改编稿里写，凑够 quantity 个
    redo: bool = False  # 换一批：锁住的留下，别的重写


def _past_results(db: Session, recipe_ids: list[str]) -> list[dict[str, Any]]:
    """同一批参考片做过的版本，发布后的真实数据。"""
    q = (
        select(ProductionRunModel, ProductionPlanModel)
        .join(ProductionPlanModel, ProductionPlanModel.id == ProductionRunModel.plan_id)
        .join(AdaptationModel, AdaptationModel.workflow_draft_id == ProductionPlanModel.workflow_draft_id)
        .where(AdaptationModel.recipe_id.in_(recipe_ids))
    )
    names = lambda plan: {v["variant_id"]: v["change"] for v in plan.variants}  # noqa: E731
    return [{"version": names(plan).get(f["variant_id"]), "metrics": f["metrics"], "hours": f["exposure_hours"], "paid": f["paid_promotion"]} for run, plan in db.execute(q) for f in run.feedback_records or []]


def _studies(refs: list[ReferenceModel]) -> list[dict[str, Any]]:
    return [r.analysis_data["study"] for r in refs if (r.analysis_data or {}).get("study")]


def _unsure(refs: list[ReferenceModel]) -> list[str]:
    """没人核对过的内容，写稿时只能当猜测。"""
    return [f"《{_title(r)}》：{x}" for r in refs for x in (*(e["text"] for e in viral.to_check(r.analysis_data or {})), *((r.analysis_data or {}).get("study") or {}).get("unsure", []))]


@router.post("/recipes/{recipe_id}/adapt")
def adapt_recipe(recipe_id: str, req: RecipeAdaptReq, db: Session = Depends(get_db)):
    """外接 AI 吃透拆解，写出几个真正不同的原创版本。要得多就分批写，每批都看得到前面写过的。"""
    rec = _get(db, RecipeModel, recipe_id, "配方")
    cfg = load_config("viral.json")
    if req.quantity > cfg["max_variants"]:
        raise HTTPException(status_code=422, detail={"code": "too_many", "message": f"一次最多做 {cfg['max_variants']} 个版本"})
    remake_modes = set((cfg.get("adaptation_skill_routing") or {}).get("authorized_remake_modes") or ("faithful_ip", "licensed_remake"))
    mode = next((m for m in cfg["modes"] if m["id"] == req.mode), None)
    if mode is None and req.mode in remake_modes:
        mode = next((m for m in cfg["modes"] if m["id"] == "licensed_remake"), {"id": req.mode, "how": "仅在全部参考素材均为自有或正式授权时按原片核心事件忠实改编。"})
    if mode is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_mode", "message": f"不支持的改编模式：{req.mode}"})
    brief_core = {
        "recipe_id": rec.id, "recipe_revision": rec.revision, "target_market": req.target_market, "target_language": req.language, "platform": req.platform,
        "audience_description": req.audience, "market_evidence_ids": [], "mode": "structure" if req.mode in remake_modes else req.mode,
        "seconds": req.seconds or cfg["start"]["seconds"], "aspect": req.aspect or cfg["start"]["aspect"], "goal": req.goal,
        "constraints": [*rec.originality_constraints, *req.constraints], "excluded_assets": [], "consent_id": req.consent_id,
    }
    errs = validate_domain_def("AdaptationBrief", brief_core)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    refs = [_get(db, ReferenceModel, i, "参考视频") for i in rec.analysis_revision_ids]
    extra_skills = viral_adaptation.resolve_adaptation_skills(req.mode, refs, target_genre=req.target_genre, role="adapt", cfg=cfg)
    brief = {
        **brief_core,
        "requested_mode": req.mode,
        **({"target_genre": req.target_genre} if req.target_genre else {}),
        **({"keep_locks": req.keep_locks} if req.keep_locks else {}),
        **({"reinvent_targets": req.reinvent_targets} if req.reinvent_targets else {}),
        **({"multi_ref_roles": req.multi_ref_roles} if req.multi_ref_roles else {}),
    }
    same = [r.id for r in db.scalars(select(RecipeModel)) if set(r.analysis_revision_ids) & set(rec.analysis_revision_ids)]
    adapt = _get(db, AdaptationModel, req.into, "改编方案") if req.into else None
    if adapt and adapt.recipe_id != rec.id:
        raise HTTPException(status_code=409, detail={"code": "other_recipe", "message": "这份稿子用的是另一份配方"})
    have = [a for a in (adapt.alternatives if adapt else []) if a.get("locked") or not req.redo]
    left = req.quantity - len(have)
    if left < 1:
        raise HTTPException(status_code=409, detail={"code": "enough", "message": "要的数量已经够了。想再写，就多要几个，或者把锁住的松开"})
    asking = left if req.handoff or req.answer else min(left, cfg["write_batch"])
    titles = {r.id: _title(r) for r in refs}
    context = {
        "brief": brief, "references": [r.video_md for r in refs], "studies": [{k: v for k, v in s.items() if k not in {"keep", "avoid", "unsure"}} for s in _studies(refs)],
        "recipe": {"learn": [{"from": titles[t["source_reference_id"]], "trait": t["trait"]} for t in rec.traits], "leave": rec.originality_constraints, "conflicts": rec.conflicts},
        "target_genre": req.target_genre, "keep_locks": req.keep_locks, "reinvent_targets": req.reinvent_targets, "multi_ref_roles": req.multi_ref_roles,
        "unsure": _unsure(refs), "written": [{k: a[k] for k in ("title", "change", "idea")} for a in have], "past_results": _past_results(db, same),
    }
    names = [v["name"] for v in cfg["vary"] if v["id"] in req.vary]
    message = req.request or "按参考片的路子，做一个全新的原创版本"
    answer = _consult("adapt", rec.id, context, message, req.handoff, req.answer, extra_skills=extra_skills, quantity=str(asking), vary="、".join(names) or "由你决定", how=mode["how"])
    if req.handoff:
        return answer
    first = max((int(a["variant_id"][1:]) for a in (adapt.alternatives if adapt else [])), default=0) + 1
    alternatives = [*have, *({"variant_id": f"v{i:03d}", **a} for i, a in enumerate(answer["alternatives"][:asking], first))]
    if adapt is None:
        adapt = AdaptationModel(recipe_id=rec.id, project_id=rec.project_id, qa_state="PENDING_REVIEW")
        db.add(adapt)
    elif req.redo:
        _keep_old(db, adapt, "redo")
    adapt.brief, adapt.alternatives, adapt.status = brief, alternatives, "draft"
    adapt.script = {"summary": answer["summary"]} if req.redo or not req.into else {**adapt.script, "summary": adapt.script.get("summary") or answer["summary"]}
    db.commit()
    return _draft(adapt)


def _draft(adapt: AdaptationModel) -> dict[str, Any]:
    script = adapt.script or {}
    return {
        "adaptation_id": adapt.id, "recipe_id": adapt.recipe_id, "revision": adapt.revision, "brief": adapt.brief, "script": script, "summary": script.get("summary", ""), "alternatives": adapt.alternatives,
        "pick": script.get("pick"), "pick_why": script.get("pick_why", ""), "approved_revision": adapt.approved_revision, "status": adapt.status, "QA_state": adapt.qa_state, "created_at": adapt.created_at.isoformat(),
    }


@router.get("/adaptations")
def list_adaptations(references: str = "", db: Session = Depends(get_db)):
    """照这几条参考写过的稿子，新的在前；关掉再打开能接着改。"""
    ids = json.dumps([i for i in references.split(",") if i])
    q = select(AdaptationModel).join(RecipeModel, RecipeModel.id == AdaptationModel.recipe_id).where(cast(RecipeModel.analysis_revision_ids, String) == ids)
    return {"items": [_draft(a) for a in db.scalars(q.order_by(desc(AdaptationModel.created_at)).limit(load_config("viral.json")["drafts_kept"]))]}


# 76. GET /api/v3/adaptations/{adaptation_id}
@router.get("/adaptations/{adaptation_id}")
def get_adaptation(adaptation_id: str, db: Session = Depends(get_db)):
    return _draft(_get(db, AdaptationModel, adaptation_id, "改编方案"))


# 77. POST /api/v3/adaptations/{adaptation_id}/commands
class AdaptCmdReq(BaseModel):
    expected_revision: int
    script: dict[str, Any] | None = None
    alternatives: list[dict[str, Any]] | None = None
    restored: bool = False  # 这次是换回旧稿


WORDS = ("title", "change", "idea")


def _locked_stay(adapt: AdaptationModel, coming: list[dict[str, Any]]) -> None:
    """锁住的版本，谁来改都不收；先松开才能改。"""
    now = {a["variant_id"]: a for a in coming}
    for a in adapt.alternatives or []:
        b = now.get(a["variant_id"])
        if a.get("locked") and b and b.get("locked") and any(a.get(k) != b.get(k) for k in WORDS):
            raise HTTPException(status_code=409, detail={"code": "locked", "message": f"《{a['title']}》锁住了，先松开再改"})


def _drafts(db: Session, adaptation_id: str) -> tuple[AdaptationModel, dict[str, Any]]:
    """改编稿和审稿、改稿都要看的背景：给谁看、参考片学什么、以前发出去的数据。"""
    adapt = _get(db, AdaptationModel, adaptation_id, "改编方案")
    rec = _get(db, RecipeModel, adapt.recipe_id, "配方")
    refs = [_get(db, ReferenceModel, i, "参考内容") for i in rec.analysis_revision_ids]
    return adapt, {"brief": adapt.brief, "studies": _studies(refs), "past_results": _past_results(db, [rec.id])}


class JudgeReq(AskReq):
    alternatives: list[dict[str, Any]] = Field(min_length=1)  # 用户正看着的稿子，手改过的也算


@router.post("/adaptations/{adaptation_id}/judge")
def judge_adaptation(adaptation_id: str, req: JudgeReq, db: Session = Depends(get_db)):
    """另开一次审稿：稿子只标代号，逐项打分、说最弱在哪、怎么改。"""
    adapt, about = _drafts(db, adaptation_id)
    _locked_stay(adapt, req.alternatives)
    names, versions = _next_few(req.alternatives, "judge", (adapt.script or {}).get("pick"))
    items = load_config("director.json")["judge"]["items"]
    answer = _consult("judge", adapt.recipe_id, {**about, "versions": versions}, "", req.handoff, req.answer, items="、".join(items))
    if req.handoff:
        return answer
    said = {names.get(v["version"]): v for v in answer["versions"]}
    adapt.alternatives = [{**a, "judge": {**said[a["variant_id"]], "total": round(sum(s["score"] for s in said[a["variant_id"]]["scores"]) / len(said[a["variant_id"]]["scores"]), 1)}} if a["variant_id"] in said else a for a in req.alternatives]
    adapt.script = {**(adapt.script or {}), "pick": names.get(answer["pick"]), "pick_why": answer["pick_why"]}
    db.commit()
    return {"alternatives": adapt.alternatives, "pick": adapt.script["pick"], "pick_why": answer["pick_why"]}


def _next_few(alternatives: list[dict[str, Any]], what: str, also: str | None = None) -> tuple[dict[str, str], list[dict[str, Any]]]:
    """这一批看哪几个：没看过的先看，一次几个写在配置里；目前最好的那个带上一起比。只给代号。"""
    todo = [a for a in alternatives if not a.get(what)] or alternatives
    todo = todo[: load_config("viral.json")["write_batch"]]
    todo += [a for a in alternatives if a["variant_id"] == also and a not in todo]
    names = {chr(ord("A") + i): a["variant_id"] for i, a in enumerate(todo)}
    if what == "original":
        return names, [{"version": n, "change": a.get("change", ""), "idea": a["idea"], **({"blueprint": a["blueprint"]} if a.get("blueprint") else {})} for n, a in zip(names, todo)]
    return names, [{"version": n, "idea": a["idea"]} for n, a in zip(names, todo)]


@router.post("/adaptations/{adaptation_id}/original")
def check_original(adaptation_id: str, req: JudgeReq, db: Session = Depends(get_db)):
    """8 维反洗稿原创度体检：同时对照参考片拆解/骨架与新稿蓝图/正文，拦截浅层换壳。"""
    adapt = _get(db, AdaptationModel, adaptation_id, "改编方案")
    _locked_stay(adapt, req.alternatives)
    rec = _get(db, RecipeModel, adapt.recipe_id, "配方")
    refs = [_get(db, ReferenceModel, i, "参考内容") for i in rec.analysis_revision_ids]
    if not refs:
        raise HTTPException(status_code=409, detail={"code": "nothing_to_compare", "message": "这份稿子没有参考片，不用比"})
    names, versions = _next_few(req.alternatives, "original")
    role = load_config("director.json")["original"]
    context = {
        "references": [
            {
                "title": _title(r),
                "breakdown": r.video_md,
                "study": (r.analysis_data or {}).get("study"),
                "skeleton": viral_adaptation.desensitize_reference_dna(r),
            }
            for r in refs
        ],
        "versions": versions,
    }
    answer = _consult("original", adapt.recipe_id, context, "", req.handoff, req.answer, items="、".join(role["items"]), levels="、".join(role["levels"]))
    if req.handoff:
        return answer
    raw_by_vid = {names[v["version"]]: v for v in answer["versions"] if v["version"] in names}
    if left_out := [i for i in names.values() if set(role["items"]) - {f["item"] for f in (raw_by_vid.get(i, {}).get("findings") or raw_by_vid.get(i, {}).get("checks") or [])}]:
        raise HTTPException(status_code=422, detail={"code": "not_all_checked", "message": f"有 {len(left_out)} 个版本没有逐项说全，再查一次"})
    normalized = {vid: viral_adaptation.normalize_originality_result(raw) for vid, raw in raw_by_vid.items()}
    adapt.alternatives = [{**a, "original": normalized[a["variant_id"]]} if a["variant_id"] in normalized else a for a in req.alternatives]
    db.commit()
    return {"alternatives": adapt.alternatives}


class ImproveReq(JudgeReq):
    variant_id: str
    request: str = Field(default="", max_length=100_000)


@router.post("/adaptations/{adaptation_id}/improve")
def improve_adaptation(adaptation_id: str, req: ImproveReq, db: Session = Depends(get_db)):
    """照审稿意见与反洗稿诊断改一个版本；改之前那稿留着，能换回去。"""
    adapt, about = _drafts(db, adaptation_id)
    mine = next((a for a in req.alternatives if a["variant_id"] == req.variant_id), None)
    if mine and mine.get("locked"):
        raise HTTPException(status_code=409, detail={"code": "locked", "message": f"《{mine['title']}》锁住了，先松开再改"})
    if mine is None or not mine.get("judge"):
        raise HTTPException(status_code=409, detail={"code": "not_judged", "message": "先审稿，才知道要改哪里"})
    _locked_stay(adapt, req.alternatives)
    rec = _get(db, RecipeModel, adapt.recipe_id, "配方")
    refs = [_get(db, ReferenceModel, i, "参考内容") for i in rec.analysis_revision_ids]
    brief = adapt.brief or {}
    extra_skills = viral_adaptation.resolve_adaptation_skills(str(brief.get("requested_mode") or brief.get("mode") or "structure"), refs, target_genre=brief.get("target_genre"), role="improve")
    now = {k: mine[k] for k in WORDS}
    orig = mine.get("original") or {}
    context = {
        **about,
        "version": {**now, **({"blueprint": mine["blueprint"]} if mine.get("blueprint") else {})},
        "judge": mine["judge"],
        "too_close": [f for f in (orig.get("findings") or orig.get("checks") or []) if f.get("fix") or f.get("level") == "太像了"],
        "rewrite_directives": orig.get("rewrite_directives") or [],
        "others": [a["idea"] for a in req.alternatives if a is not mine],
    }
    answer = _consult("improve", adapt.recipe_id, context, req.request or "照审稿意见改", req.handoff, req.answer, extra_skills=extra_skills)
    if req.handoff:
        return answer
    adapt.alternatives = req.alternatives
    _keep_old(db, adapt, "improve", title=mine["title"])
    better = {"variant_id": req.variant_id, **answer, "before": now}
    adapt.alternatives = [better if a is mine else a for a in req.alternatives]
    db.commit()
    return {"alternatives": adapt.alternatives}


@router.post("/adaptations/{adaptation_id}/commands")
def adaptation_commands(adaptation_id: str, req: AdaptCmdReq, db: Session = Depends(get_db)):
    adapt = db.get(AdaptationModel, adaptation_id)
    if not adapt:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "改编方案不存在"})
    if req.expected_revision != adapt.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "改编版本冲突"})
    if req.alternatives is not None:
        if not req.alternatives or any(not a.get(k, "").strip() for a in req.alternatives for k in ("variant_id", "title", "idea")):
            raise HTTPException(status_code=422, detail={"code": "incomplete", "message": "每个版本都要有名字和内容"})
        _locked_stay(adapt, req.alternatives)
    _keep_old(db, adapt, "restore" if req.restored else "edit")
    if req.alternatives is not None:
        prev_by_id = {a["variant_id"]: a for a in (adapt.alternatives or []) if isinstance(a, dict) and a.get("variant_id")}
        cleaned = []
        for a in req.alternatives:
            old = prev_by_id.get(a.get("variant_id"))
            if old and (a.get("idea") != old.get("idea") or a.get("blueprint") != old.get("blueprint")):
                cleaned.append({k: v for k, v in a.items() if k != "original"})
            else:
                cleaned.append(a)
        adapt.alternatives = cleaned
    if req.script:
        adapt.script = req.script
    adapt.revision += 1
    adapt.status = "draft"
    db.commit()
    return {"adaptation_id": adapt.id, "revision": adapt.revision, "alternatives": adapt.alternatives, "invalidated_nodes": ["production_preview", "video_gen"]}


# 78. POST /api/v3/adaptations/{adaptation_id}/approve
class AdaptApproveReq(BaseModel):
    revision: int
    approval_scope: str = "full_script"
    exclusions: list[str] = Field(default_factory=list)
    budget: dict[str, Any] = Field(default_factory=dict)


@router.post("/adaptations/{adaptation_id}/approve")
def approve_adaptation(adaptation_id: str, req: AdaptApproveReq, db: Session = Depends(get_db)):
    adapt = db.get(AdaptationModel, adaptation_id)
    if not adapt:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "改编方案不存在"})
    if req.revision != adapt.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "批准版本与当前版本不符"})
    viral_adaptation.assert_adaptation_originality_gate(db, adapt, exclusions=req.exclusions)
    adapt.approved_revision = req.revision
    adapt.status = "approved"
    adapt.workflow_draft_id = f"wfd-{adapt.id[:8]}"
    db.commit()
    return {"approved_revision": adapt.approved_revision, "workflow_draft_id": adapt.workflow_draft_id}


# 79. POST /api/v3/production/preview
class ProductionPreviewReq(BaseModel):
    workflow_draft_id: str
    project_id: str = LIBRARY
    variant_factors: dict[str, list[Any]] = Field(default_factory=dict)
    quantity: int = Field(default=0, ge=0)
    variant_ids: list[str] = Field(default_factory=list)
    budget: dict[str, Any] = Field(default_factory=dict)
    together: bool = False  # 几个版本写成一套稿子，共用的镜头只做一次
    handoff: bool = False  # 把要问的内容交给用户自己拿去问
    answer: str = ""


@router.post("/production/preview")
def preview_production(req: ProductionPreviewReq, request: Request, db: Session = Depends(get_db)):
    adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == req.workflow_draft_id))
    if not adapt or adapt.status != "approved":
        raise HTTPException(status_code=409, detail={"code": "not_approved", "message": "先确认要做哪几个版本"})
    variants = [v for v in adapt.alternatives if not req.variant_ids or v["variant_id"] in req.variant_ids]
    variants = variants[: req.quantity or None]
    if not variants:
        raise HTTPException(status_code=422, detail={"code": "no_variants", "message": "一个版本都没有选"})
    total, limits = len(variants) * adapt.brief["seconds"], load_config("hypit.json")["limits"]
    budget_seconds = req.budget.get("video_seconds")
    budget_variants = req.budget.get("max_variants")
    effective_seconds = min(limits["video_seconds"], int(budget_seconds)) if budget_seconds is not None else limits["video_seconds"]
    over_variants = budget_variants is not None and len(variants) > int(budget_variants)
    plan = ProductionPlanModel(
        id=str(uuid.uuid4()), workflow_draft_id=req.workflow_draft_id, project_id=req.project_id, variant_factors=req.variant_factors, variants=variants, budget=req.budget,
        revision=adapt.approved_revision,  # 只对确认过的这一版稿子算数
        cost_estimate={"variant_count": len(variants), "video_seconds": total, "limits": limits, "effective_video_seconds": effective_seconds, **({"max_variants": int(budget_variants)} if budget_variants is not None else {}), "over": total > effective_seconds or over_variants},
    )
    if req.together:  # 写稿要好几分钟，写完再存，不占着数据库
        recipe = _get(db, RecipeModel, adapt.recipe_id, "配方")
        refs = [r.video_md for r in (db.get(ReferenceModel, i) for i in recipe.analysis_revision_ids) if r]
        d, names = production.director(adapt.recipe_id), [v["variant_id"] for v in variants]
        prompt = variants_kit.question(d, plan.id, variants, adapt.brief, refs, str(request.base_url).rstrip("/"))
        if req.handoff:
            return {"prompt": prompt}
        try:
            root = variants_kit.write(d, plan.id, names, prompt, req.answer)
        except (jsonschema.ValidationError, DirectorError, ValueError) as exc:
            raise HTTPException(status_code=503, detail={"code": "director_unavailable", "message": f"稿子没写成：{getattr(exc, 'message', exc)}"[:600]}) from exc
        plan.cost_estimate = variants_kit.estimate(root, names)
    db.add(plan)
    db.commit()
    return {"plan_id": plan.id, "revision": plan.revision, "cost_estimate": plan.cost_estimate, "variants": variants, "required_approvals": ["creator_batch_approval"]}


# 80. POST /api/v3/production/runs
class ProductionRunReq(BaseModel):
    plan_id: str
    expected_revision: int | None = None
    approval_id: str = Field(min_length=1)


@router.post("/production/runs")
async def start_production_run(req: ProductionRunReq, request: Request, db: Session = Depends(get_db)):
    """每个版本开成一部真项目，各走一条自动成片流程；之后可以单独打开接着改。记录一次存全，再整批交给 Temporal。"""
    plan = db.scalar(select(ProductionPlanModel).where(ProductionPlanModel.id == req.plan_id).with_for_update())  # 两下同时点，后一下等前一下存完
    if plan is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "批量计划不存在"})
    run = db.scalar(select(ProductionRunModel).where(ProductionRunModel.plan_id == plan.id))
    ev_cursor = None
    if run is None:
        adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
        if adapt is None or adapt.status != "approved" or plan.revision != adapt.approved_revision or req.expected_revision not in (None, plan.revision):
            raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "稿子在确认以后又改过，重新确认一次再开做"})
        if plan.cost_estimate.get("over"):
            raise HTTPException(status_code=409, detail={"code": "over_budget", "message": "这一批超过了上限，少选几个版本，或者把片子改短一点"})
        brief, recipe = adapt.brief, db.get(RecipeModel, adapt.recipe_id)
        base = {
            "aspect": brief["aspect"], "duration_seconds": brief["seconds"], "locale": brief["target_language"],
            "reference_ids": recipe.analysis_revision_ids, "recipe_id": recipe.id, "adaptation_id": adapt.id,
            "adaptation_mode": brief.get("requested_mode") or brief.get("mode"),
            **({"target_genre": brief["target_genre"]} if brief.get("target_genre") else {}),
        }
        run = ProductionRunModel(plan_id=plan.id, project_id=plan.project_id, state="RUNNING", job_ids=[])
        db.add(run)
        db.flush()
        flows = []
        for v in plan.variants:
            v_settings = {**base, "variant_id": v["variant_id"], **({"adaptation_blueprint": v["blueprint"]} if v.get("blueprint") else {})}
            proj = production.create_project(db, v["title"], v["idea"], "auto", settings=v_settings)
            if "requests" in plan.cost_estimate:
                flows.append(variants_kit.launch(db, plan.id, proj, v["variant_id"], run.id, str(request.base_url).rstrip("/")))
            else:
                flows.append(production.open_run(db, proj, {"mode": "auto", "production_run_id": run.id}, budget=plan.budget))
        db.flush()
        run.job_ids = [f.id for f in flows]
        ev = emit_event(db, "production.run.created", {"run_id": run.id, "job_ids": run.job_ids, "approval_id": req.approval_id, "revision": plan.revision}, project_id=plan.project_id)
        ev_cursor = ev.id
    elif len(existing_flows := _flows(db, run)) < len(plan.variants):
        adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
        recipe = db.get(RecipeModel, adapt.recipe_id) if adapt else None
        if adapt and recipe:
            brief = adapt.brief
            base = {
                "aspect": brief["aspect"], "duration_seconds": brief["seconds"], "locale": brief["target_language"],
                "reference_ids": recipe.analysis_revision_ids, "recipe_id": recipe.id, "adaptation_id": adapt.id,
                "adaptation_mode": brief.get("requested_mode") or brief.get("mode"),
                **({"target_genre": brief["target_genre"]} if brief.get("target_genre") else {}),
            }
            present = {(db.get(ProjectModel, f.project_id).settings or {}).get("variant_id") for f in existing_flows if db.get(ProjectModel, f.project_id)}
            added = []
            for v in plan.variants:
                if v["variant_id"] in present:
                    continue
                v_settings = {**base, "variant_id": v["variant_id"], **({"adaptation_blueprint": v["blueprint"]} if v.get("blueprint") else {})}
                proj = production.create_project(db, v["title"], v["idea"], "auto", settings=v_settings)
                if "requests" in plan.cost_estimate:
                    added.append(variants_kit.launch(db, plan.id, proj, v["variant_id"], run.id, str(request.base_url).rstrip("/")))
                else:
                    added.append(production.open_run(db, proj, {"mode": "auto", "production_run_id": run.id}, budget=plan.budget))
            if added:
                db.flush()
                run.job_ids = [*[f.id for f in existing_flows], *[f.id for f in added]]
                ev = emit_event(db, "production.run.backfilled", {"run_id": run.id, "job_ids": run.job_ids, "approval_id": req.approval_id}, project_id=plan.project_id)
                ev_cursor = ev.id
    if ev_cursor is None:
        ev_cursor = db.scalar(select(EventLogModel.id).order_by(desc(EventLogModel.id)).limit(1)) or 0
    db.commit()  # 先放开计划，再等 Temporal
    await production.start_batch(db, run.id, _flows(db, run))
    return {"run_id": run.id, "job_ids": run.job_ids, "event_cursor": ev_cursor}


def _flows(db: Session, run: ProductionRunModel) -> list[WorkflowRunModel]:
    return [f for f in (db.get(WorkflowRunModel, i) for i in run.job_ids or []) if f]


def _batch(db: Session, run: ProductionRunModel) -> dict[str, Any]:
    items = []
    for flow in _flows(db, run):
        proj = db.get(ProjectModel, flow.project_id)
        step = next((s for s in flow.steps if s["state"] not in {"SUCCEEDED", "QUEUED"}), None)
        items.append({"flow_id": flow.id, "project_id": flow.project_id, "title": proj.title if proj else "已删除", "variant_id": (proj.settings or {}).get("variant_id") if proj else None, "state": flow.state, "step": step["title"] if step else None, "done_steps": sum(s["state"] == "SUCCEEDED" for s in flow.steps), "steps": len(flow.steps), "outputs": flow.outputs or [], **activity.glance(db, flow)})
    plan = db.get(ProductionPlanModel, run.plan_id)
    wanted = len(plan.variants) if plan else len(run.job_ids or [])
    missing = max(wanted - len(items), 0)
    states = {i["state"] for i in items}
    state = "INCOMPLETE" if missing or not states else "RUNNING" if states - {"SUCCEEDED", "FAILED", "CANCELED"} and len(states) > 1 else states.pop() if len(states) == 1 else "PARTIAL"
    return {"run_id": run.id, "state": state, "wanted": wanted, "missing": missing, "items": items, "feedback": run.feedback_records or [], "created_at": run.created_at.isoformat()}


@router.get("/production/runs")
def list_production_runs(db: Session = Depends(get_db)):
    return {"items": [_batch(db, r) for r in db.scalars(select(ProductionRunModel).order_by(desc(ProductionRunModel.created_at)).limit(1000))]}


def _shot_in(db: Session, run: ProductionRunModel, shot_id: str | None) -> ShotModel:
    shot = _get(db, ShotModel, shot_id or "", "镜头")
    if shot.project_id not in {f.project_id for f in _flows(db, run)}:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "这一批里没有这个镜头"})
    return shot


def _shots_in(db: Session, run: ProductionRunModel) -> list[dict[str, Any]]:
    """这一批每部片子的每个镜头：在用的那一版、查出来的毛病、AI 审片怎么说、人看过怎么说。行不行只听 AI 和人的，soft 是 AI 说不用重做。"""
    said = {f["shot_id"]: f for f in run.quality_findings or [] if f["reviewer_kind"] == "human" and f["shot_id"]}
    out = []
    for flow in _flows(db, run):
        proj = db.get(ProjectModel, flow.project_id)
        for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == flow.project_id).order_by(ShotModel.order_index)):
            take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
            film = db.get(AssetModel, take.output_asset_ids[0]) if take and take.output_asset_ids else None
            mine = said.get(shot.id)
            out.append({
                "project_id": flow.project_id, "shot_id": shot.id, "number": shot.order_index, "title": shot.title, "locked": shot.locked, "status": shot.status, "revision_id": proj.current_revision if proj else None,
                "asset": {"id": film.id, "sha256": film.sha256, "mime": film.mime} if film else None, "checks": take.scores or [] if take else [], "ai": quality.verdict(take),
                "said": {"status": mine["status"], "detail": mine["detail"]} if mine and film and mine["artifact_sha256"] == film.sha256 else None,
            })
    return out


# 81. POST /api/v3/production/runs/{run_id}/commands
class ProdRunCmdReq(BaseModel):
    command: str  # pause | resume | cancel | retry | lock-shot | unlock-shot
    expected_revision: int | None = None
    shot_id: str | None = None


@router.post("/production/runs/{run_id}/commands")
async def production_run_commands(run_id: str, req: ProdRunCmdReq, db: Session = Depends(get_db)):
    run = _get(db, ProductionRunModel, run_id, "批次")
    if req.expected_revision is not None and req.expected_revision != run.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "批次版本冲突"})
    if req.command in {"lock-shot", "unlock-shot"}:
        shot = _shot_in(db, run, req.shot_id)
        shot.locked = req.command == "lock-shot"
        run.locked_shots = sorted({*(run.locked_shots or []), shot.id} if shot.locked else {*(run.locked_shots or [])} - {shot.id})
    elif req.command in {"pause", "resume", "cancel", "retry"}:
        for flow in _flows(db, run):
            if req.command == "pause" and flow.state not in {"SUCCEEDED", "FAILED", "CANCELED", "PAUSED"}:
                await pause_run(flow.id, IdemOnlyReq(), db)
            elif req.command == "resume" and flow.state == "PAUSED" or req.command == "retry" and flow.state in {"FAILED", "CANCELED"}:
                await resume_run(flow.id, RunResumeReq(), db)
            elif req.command == "cancel":
                await stop_run(flow.id, db)
    else:
        raise HTTPException(status_code=422, detail={"code": "invalid_command", "message": f"不支持指令: {req.command}"})
    run.revision += 1
    db.commit()
    return {**_batch(db, run), "revision": run.revision, "locked_shots": run.locked_shots}


# 82. GET /api/v3/production/runs/{run_id}/artifacts
@router.get("/production/runs/{run_id}/artifacts")
def get_production_artifacts(run_id: str, db: Session = Depends(get_db)):
    batch, out = _batch(db, _get(db, ProductionRunModel, run_id, "批次")), []
    for i in batch["items"]:
        proj = db.get(ProjectModel, i["project_id"])
        for a in filter(None, (db.get(AssetModel, x) for x in i["outputs"])):
            out.append({"variant_id": i["variant_id"], "project_id": i["project_id"], "asset_id": a.id, "sha256": a.sha256, "specs": a.media_info, "quality": quality.delivery(db, proj) if proj else None, "timeline_id": proj.timeline_data.get("revision_id") if proj and proj.timeline_data else None})
    return {**batch, "artifacts": out}


# 83. GET /api/v3/production/runs/{run_id}/quality
@router.get("/production/runs/{run_id}/quality")
def get_production_quality(run_id: str, db: Session = Depends(get_db)):
    run = _get(db, ProductionRunModel, run_id, "批次")
    shots = _shots_in(db, run)
    checks = [{"shot_id": s["shot_id"], **c} for s in shots for c in s["checks"]]
    outputs = [a for flow in _flows(db, run) for a in flow.outputs or []]
    return {
        "technical_checks": [c for c in checks if c["id"] != "director"],
        "semantic_checks": [c for c in checks if c["id"] == "director"],
        "human_checks": run.quality_findings or [],
        "failed_shots": [s["shot_id"] for s in shots if (s["said"]["status"] == "FAIL" if s["said"] else s["ai"] and not s["ai"]["soft"])],
        "shots": shots,
        "artifacts": outputs,
        "unreadable_reason": None if outputs else "成片还没有做完",
    }


# 84. POST /api/v3/production/runs/{run_id}/review
class ProdReviewReq(BaseModel):
    finding: dict[str, Any]
    approval_scope: str = "artifact"
    reviewer: str = "creator"


@router.post("/production/runs/{run_id}/review")
def post_production_review(run_id: str, req: ProdReviewReq, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    errs = validate_domain_def("QualityFinding", req.finding)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    if req.finding["shot_id"]:
        shot = _shot_in(db, run, req.finding["shot_id"])
        take = db.get(TakeModel, shot.selected_take_id) if shot.selected_take_id else None
        film = db.get(AssetModel, take.output_asset_ids[0]) if take and take.output_asset_ids else None
        if film is None or film.sha256 != req.finding["artifact_sha256"]:
            raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "这个镜头刚换了新的一版，看过新的再说"})
        if req.finding["reviewer_kind"] == "human":
            take.approved = req.finding["status"] == "PASS"  # 用户点过头的，后面不再自动重拍
    run.quality_findings = [*(run.quality_findings or []), {**req.finding, "reviewer": req.reviewer, "approval_scope": req.approval_scope}]
    db.commit()
    return {"run_id": run.id, "recorded": True, "finding_count": len(run.quality_findings)}


# 85. POST /api/v3/production/runs/{run_id}/feedback
class ProdFeedbackReq(BaseModel):
    publication_id: str = Field(min_length=1)
    artifact_id: str = Field(min_length=1)
    actual_metric_snapshot: dict[str, Any]
    source: str = Field(min_length=1)
    variant_id: str = Field(min_length=1)
    exposure_hours: float = 24.0
    paid_promotion: bool | None = None
    data_class: str = "actual"
    platform: str = ""
    account_id: str | None = None
    language: str = ""
    observed_at: datetime | None = None
    window_start: datetime | None = None
    window_end: datetime | None = None
    permission_scope: Literal["owner_authorized", "public_only", "user_export", "unavailable"] = "user_export"
    unavailable_reason: str | None = None
    idempotency_key: str | None = None


def _run_owned_artifacts(db: Session, run: ProductionRunModel) -> tuple[set[str], set[str]]:
    ids, shas, pids = set(), set(), ({run.project_id} if run.project_id else set())
    for flow in _flows(db, run):
        pids.add(flow.project_id)
        outs = flow.outputs.values() if isinstance(flow.outputs, dict) else (flow.outputs or [])
        ids.update(str(x) for x in outs if isinstance(x, str) and x)
    for art in run.artifacts or []:
        if isinstance(art, dict):
            ids.update(str(art[k]) for k in ("asset_id", "id") if art.get(k))
            if art.get("sha256"):
                shas.add(str(art["sha256"]).lower())
    for pid in pids:
        if (proj := db.get(ProjectModel, pid)) is not None:
            s = proj.settings or {}
            ids.update(str(x) for x in s.get("linked_assets") or [] if x)
            if isinstance(s.get("film"), dict) and s["film"].get("asset_id"):
                ids.add(str(s["film"]["asset_id"]))
        for a in db.scalars(select(AssetModel).where(AssetModel.project_id == pid)):
            ids.add(a.id)
            shas.add((a.sha256 or "").lower())
        for t in db.scalars(select(TakeModel).join(ShotModel).where(ShotModel.project_id == pid)):
            ids.update(str(x) for x in t.output_asset_ids or [] if x)
    return ids, shas


@router.post("/production/runs/{run_id}/feedback")
def post_production_feedback(run_id: str, req: ProdFeedbackReq, db: Session = Depends(get_db)):
    run = _get(db, ProductionRunModel, run_id, "生产批次")
    artifact = _get(db, AssetModel, req.artifact_id, "成片")
    art_sha = (artifact.sha256 or "").lower()
    owned_ids, owned_shas = _run_owned_artifacts(db, run)
    if artifact.id not in owned_ids and art_sha not in owned_shas:
        raise HTTPException(status_code=422, detail={"code": "artifact_not_in_run", "message": "成片不属于该生产批次，拒绝误绑定"})
    plan = db.get(ProductionPlanModel, run.plan_id) if run.plan_id else None
    valid_variants = {str(v["variant_id"]) for v in (plan.variants or []) if isinstance(v, dict) and v.get("variant_id")} if plan else set()
    if valid_variants and req.variant_id not in valid_variants:
        raise HTTPException(status_code=422, detail={"code": "unknown_variant", "message": f"变体 {req.variant_id} 不属于本批次计划"})
    if req.exposure_hours <= 0:
        raise HTTPException(status_code=422, detail={"code": "invalid_exposure_hours", "message": "exposure_hours 必须大于 0"})
    if req.window_start and req.window_end and req.window_end <= req.window_start:
        raise HTTPException(status_code=422, detail={"code": "invalid_window", "message": "时间窗结束必须晚于开始"})

    vcfg = load_config("viral.json")
    pub_keys = set(vcfg.get("feedback_public_metrics") or ["views", "likes", "comments", "shares", "saves"])
    own_keys = set(vcfg.get("feedback_owner_metrics") or ["ctr", "retention", "avg_watch_seconds", "completion_rate", "revenue", "impressions", "clicks"])
    for mk, mv in (req.actual_metric_snapshot or {}).items():
        if mv is not None and isinstance(mv, (int, float)) and mv < 0:
            raise HTTPException(status_code=422, detail={"code": "negative_metric", "message": f"指标 {mk} 不能为负数"})
        if req.permission_scope in {"public_only", "unavailable"} and mk in own_keys and mv is not None:
            raise HTTPException(status_code=422, detail={"code": "owner_metrics_forbidden", "message": f"{req.permission_scope} 下禁止填报或编造自有指标 {mk}"})
    if req.permission_scope == "unavailable" and any(v is not None for v in (req.actual_metric_snapshot or {}).values()):
        raise HTTPException(status_code=422, detail={"code": "unavailable_has_values", "message": "数据不可用时指标必须为 null 并标注原因"})

    posts = db.scalars(select(JobModel).where(JobModel.kind == "publish.video", JobModel.params["mode"].as_string() == "post"))
    pub_job = next((j for j in posts if j.id == req.publication_id or (j.params or {}).get("platform_post_id") == req.publication_id), None)
    binding_mode, b_platform, b_account, b_lang = "external_receipt", req.platform.strip(), req.account_id, req.language.strip()
    if pub_job is not None:
        pub_sha = str((pub_job.params or {}).get("asset_sha256") or "").lower()
        if pub_sha and pub_sha != art_sha:
            raise HTTPException(status_code=409, detail={"code": "sha_mismatch", "message": "发布记录绑定的成片 SHA-256 与提交成片不一致"})
        if req.window_start and pub_job.created_at:
            pc = pub_job.created_at if pub_job.created_at.tzinfo else pub_job.created_at.replace(tzinfo=UTC)
            ws = req.window_start if req.window_start.tzinfo else req.window_start.replace(tzinfo=UTC)
            if ws < pc:
                raise HTTPException(status_code=422, detail={"code": "window_before_publish", "message": "观测时间窗早于实际发布时间"})
        binding_mode = "publish_job"
        b_platform = b_platform or str((pub_job.params or {}).get("platform") or "")
        b_account = b_account or (pub_job.params or {}).get("account")
        b_lang = b_lang or str((pub_job.params or {}).get("locale") or (pub_job.params or {}).get("subtitle_language") or "")

    ws_iso, we_iso = (req.window_start.isoformat() if req.window_start else None), (req.window_end.isoformat() if req.window_end else None)
    dedup_key = canonical_sha256({"pub": req.publication_id, "sha": art_sha, "v": req.variant_id, "h": round(float(req.exposure_hours), 2), "ws": ws_iso, "we": we_iso})
    for old in run.feedback_records or []:
        if old.get("dedup_key") == dedup_key or (req.idempotency_key and old.get("idempotency_key") == req.idempotency_key):
            return {"feedback_id": old["feedback_id"], "flags": ["duplicate_ignored"], "matched_variant": old["variant_id"], "deduplicated": True, "binding_mode": old.get("binding_mode", binding_mode)}

    schema_rec = {"publication_id": req.publication_id, "artifact_sha256": art_sha, "variant_id": req.variant_id, "source_receipt": req.source, "observed_at": (req.observed_at or datetime.now(UTC)).isoformat(), "exposure_hours": req.exposure_hours, "paid_promotion": req.paid_promotion, "metrics": req.actual_metric_snapshot, "data_class": req.data_class}
    if errs := validate_domain_def("Feedback", schema_rec):
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    fb_id = str(uuid.uuid4())
    stored = {
        "feedback_id": fb_id, **schema_rec, "artifact_id": artifact.id, "dedup_key": dedup_key, "idempotency_key": req.idempotency_key,
        "binding_mode": binding_mode, "publish_job_id": pub_job.id if pub_job else None, "platform": b_platform, "account_id": b_account, "language": b_lang,
        "permission_scope": req.permission_scope, "unavailable_reason": req.unavailable_reason or ("未授权或平台未提供自有指标" if req.permission_scope == "unavailable" else None),
        "window_start": ws_iso, "window_end": we_iso,
        "public_metrics": {k: v for k, v in req.actual_metric_snapshot.items() if k in pub_keys},
        "owner_metrics": {k: v for k, v in req.actual_metric_snapshot.items() if k in own_keys},
    }
    run.feedback_records = [*(run.feedback_records or []), stored]
    recipe_feedback.recompute_recipe_score_for_run(db, run)
    db.commit()
    return {"feedback_id": fb_id, "flags": ["verified_feedback_schema", f"bound:{binding_mode}"], "matched_variant": req.variant_id, "deduplicated": False, "binding_mode": binding_mode}


def _compare_variants(records: list[dict[str, Any]], min_samples: int) -> list[dict[str, Any]]:
    from statistics import mean

    from sklearn.preprocessing import MinMaxScaler

    groups: dict[tuple[str, str, int], list[dict[str, Any]]] = {}
    for rec in records:
        if rec.get("permission_scope") != "unavailable":
            bucket = max(1, round(float(rec.get("exposure_hours") or 24.0) / 12.0)) * 12
            groups.setdefault((str(rec.get("platform") or "unknown"), str(rec.get("language") or "unknown"), bucket), []).append(rec)
    out = []
    for (platform, lang, bucket), rows in groups.items():
        by_v: dict[str, list[dict[str, Any]]] = {}
        for r in rows:
            by_v.setdefault(str(r["variant_id"]), []).append(r)
        stats, means = [], []
        for vid, vrows in sorted(by_v.items()):
            views = [float((r.get("public_metrics") or r.get("metrics") or {}).get("views")) for r in vrows if (r.get("public_metrics") or r.get("metrics") or {}).get("views") is not None]
            avg = round(mean(views), 2) if views else None
            means.append(avg or 0.0)
            stats.append({"variant_id": vid, "sample_count": len(vrows), "avg_views": avg})
        if len(means) >= 2 and len(set(means)) > 1:
            for item, sc in zip(stats, MinMaxScaler().fit_transform([[v] for v in means]).ravel().tolist()):
                item["relative_index"] = round(float(sc), 4)
        eligible = len(stats) >= 2 and all(v["sample_count"] >= min_samples for v in stats)
        out.append({"condition": {"platform": platform, "language": lang, "exposure_bucket_hours": bucket}, "variants": stats, "sample_count": sum(v["sample_count"] for v in stats), "min_samples_required": min_samples, "promotion_eligible": eligible, "reason": "满足同条件多样本对照门禁，可供人工审阅晋升" if eligible else "样本不足，禁止自动晋升配方"})
    return out


# 86. GET /api/v3/production/runs/{run_id}/feedback
@router.get("/production/runs/{run_id}/feedback")
def get_production_feedback(run_id: str, db: Session = Depends(get_db)):
    run = _get(db, ProductionRunModel, run_id, "生产批次")
    min_samples = int(load_config("viral.json").get("feedback_min_samples", 3))
    obs = run.feedback_records or []
    comps = _compare_variants(obs, min_samples)
    eligible = any(c["promotion_eligible"] for c in comps)
    return {"run_id": run.id, "observations": obs, "variant_comparison": comps, "min_samples_required": min_samples, "promotion_eligible": eligible, "reason": "满足同条件最小样本要求" if eligible else "样本不足，禁止自动晋升配方", "unknown_fields_policy": "null"}
