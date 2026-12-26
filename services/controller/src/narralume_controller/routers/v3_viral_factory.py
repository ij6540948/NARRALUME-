"""V3 Viral Creative Factory & Lifecycle Contracts (X03 Trends, X04 References/Recipes, X05 Adaptations, X06 Production/QC/Feedback)."""
from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import control_run_child_jobs
from adapters.auto_quality_post import maybe_rework_production_slot
from adapters.cognition_router import is_live_cognition_available, max_vlm_images
from adapters.media_engine import detect_shot_boundaries, technical_qc
from adapters.originality_audit import check_multimodal_originality
from adapters.route_admission import allowed_pools_for_task
from adapters.trend_collector import collect_live_trends, fetch_authorized_media_ytdlp
from adapters.trend_filter import get_trend_collector_options, is_noise_entry
from adapters.viral_breakdown import (
    adapt_recipe_cross_market,
    analyze_reference_media,
    compute_cohort_ranking,
    expand_svml_variants,
    render_video_md_blueprint,
)
from adapters.viral_cohorts_io import analyze_cross_platform_and_contrast, parse_fps
from adapters.viral_deep_adapt import (
    load_element_swap_config,
    promote_adaptation_to_project,
    resolve_adaptation_qa_state,
    rewrite_single_adaptation_scene,
    run_deep_viral_adaptation,
)
from adapters.viral_factory_exec import dispatch_batch_factory_jobs, estimate_plan_gpu_cost
from adapters.viral_series_breakdown import (
    aggregate_series_references,
    backfill_early_foreshadow_shots,
    build_analysis_coverage,
    extract_visual_clue_index,
    get_breakdown_profile,
    ingest_authorized_series_urls,
    is_reference_revoked,
    revoke_reference_authorization,
    run_rea_video_visual_prescan,
    select_shots_for_deep_analysis,
    sync_recipe_with_latest_aux_results,
    validate_reference_permission,
)

from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, check_idempotency, emit_event, resolve_active_cognition_provider, save_idempotency, validate_domain_def
from ..models import (
    AdaptationModel,
    AssetModel,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    ProjectModel,
    ProviderConnectionModel,
    RecipeModel,
    ReferenceModel,
    TrendCandidateModel,
    TrendImportModel,
    WorkerModel,
)

router = APIRouter(prefix="/api/v3", tags=["v3-viral-factory"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _safe_float(val: Any, default: float | None = None) -> float | None:
    if val in (None, ""):
        return default
    try:
        cleaned = str(val).strip().replace(",", "").replace("%", "")
        return float(cleaned)
    except (TypeError, ValueError):
        return default


def _safe_int(val: Any, default: int | None = None) -> int | None:
    f = _safe_float(val, None)
    return int(f) if f is not None else default


def _trend_budget_path():
    p = settings.resolved_data_dir() / "trend_budget.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


class TrendBudgetReq(BaseModel):
    enabled: bool = False
    providers: list[str] = Field(default_factory=list)
    monthly_budget_usd: float = 25.0
    spent_usd_this_month: float | None = None


@router.get("/trends/budget")
def get_trend_budget():
    bp = _trend_budget_path()
    if bp.is_file():
        try:
            return json.loads(bp.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"enabled": False, "providers": [], "monthly_budget_usd": 25.0, "spent_usd_this_month": 0.0, "persisted": False}


@router.patch("/trends/budget")
def update_trend_budget(req: TrendBudgetReq):
    bp = _trend_budget_path()
    cur = get_trend_budget()
    data = {
        "enabled": bool(req.enabled),
        "providers": [str(x) for x in req.providers],
        "monthly_budget_usd": max(0.0, min(5000.0, float(req.monthly_budget_usd))),
        "spent_usd_this_month": float(req.spent_usd_this_month) if req.spent_usd_this_month is not None else float(cur.get("spent_usd_this_month") or 0.0),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "persisted": True,
    }
    bp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    return data


# 61. POST /api/v3/trends/imports
class TrendImportReq(BaseModel):
    source_id: str
    import_asset_or_authorized_query: dict[str, Any] = Field(default_factory=dict)
    market: str = "US"
    time_range: str = "7d"
    rows: list[dict[str, Any]] = Field(default_factory=list)
    idempotency_key: str | None = None


@router.post("/trends/imports")
def create_trend_import(req: TrendImportReq, db: Session = Depends(get_db)):
    accepted = []
    rejected = []
    for idx, row in enumerate(req.rows):
        if not row.get("platform") or not row.get("source_receipt"):
            rejected.append({"row_index": idx, "reason": "缺少 platform 或 source_receipt 合法来源凭证"})
        else:
            accepted.append(row)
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


# 61a. GET /api/v3/trends/collector-options (Editable niche presets, platforms & noise rules from config/trend_sources.json)
@router.get("/trends/collector-options")
def get_trends_collector_options():
    return get_trend_collector_options()


# 61b. POST /api/v3/trends/collect (Targeted, noise-filtered live collector with optional preview-before-save)
class TrendCollectReq(BaseModel):
    market: str = "US"
    rsshub_routes: list[str] = Field(default_factory=list)
    custom_feed_urls: list[str] = Field(default_factory=list)
    limit: int = 12
    niche: str | None = "short_drama"
    keywords: str = ""
    platforms: list[str] = Field(default_factory=list)
    include_news_search: bool = False
    min_views: int = 0
    min_duration_s: int = 0
    max_duration_s: int = 0
    exclude_keywords: list[str] = Field(default_factory=list)
    exclude_noise: bool = True
    preview_only: bool = False


@router.post("/trends/collect")
def collect_trends_live(req: TrendCollectReq, db: Session = Depends(get_db)):
    live = collect_live_trends(
        market=req.market,
        rsshub_routes=req.rsshub_routes,
        custom_feed_urls=req.custom_feed_urls,
        limit=req.limit,
        niche=req.niche,
        keywords=req.keywords,
        platforms=req.platforms or None,
        include_news_search=req.include_news_search,
        min_views=req.min_views,
        min_duration_s=req.min_duration_s,
        max_duration_s=req.max_duration_s,
        exclude_keywords=req.exclude_keywords or None,
        exclude_noise=req.exclude_noise,
    )
    rows = live.get("rows") or []
    if req.preview_only:
        return {
            "preview_only": True,
            "collected_count": len(rows),
            "filtered_out_count": live.get("filtered_out_count", 0),
            "dropped_summary": live.get("dropped_summary", {}),
            "applied_filters": live.get("applied_filters", {}),
            "preview_rows": rows,
            "sources_tried": live.get("sources_tried", []),
            "errors": live.get("errors", []),
        }
    imp = TrendImportModel(
        source_id="live_targeted_video_collector",
        market=req.market,
        time_range="live",
        status="committed",
        rows=rows,
        rejected_rows=[],
        coverage={
            "market": req.market,
            "sample_count": len(rows),
            "filtered_out_count": live.get("filtered_out_count", 0),
            "dropped_summary": live.get("dropped_summary", {}),
            "applied_filters": live.get("applied_filters", {}),
            "sources_tried": live.get("sources_tried", []),
        },
        provenance={"collected_at": live.get("collected_at"), "errors": live.get("errors", [])},
    )
    db.add(imp)
    db.flush()
    created_ids: list[str] = []
    now_dt = datetime.now(timezone.utc)
    for row in rows:
        plat = str(row.get("platform", "RSSHub"))
        sid = str(row.get("source_id", uuid.uuid4()))
        prov = {
            "source_receipt": row.get("source_receipt"),
            "collection_scope": row.get("collection_scope", "live_rss"),
            "thumbnail_url": row.get("thumbnail_url"),
            "summary": row.get("summary"),
            "author": row.get("author"),
            "duration_s": row.get("duration_s"),
            "published_at": row.get("published_at"),
            "hot_tag": row.get("hot_tag"),
            "news_items": row.get("news_items") or [],
        }
        existing = db.scalars(
            select(TrendCandidateModel)
            .where(TrendCandidateModel.platform == plat, TrendCandidateModel.source_id == sid)
            .limit(1)
        ).first()
        if existing:
            existing.title = row.get("title", existing.title)
            existing.market = row.get("market", req.market)
            existing.category = row.get("category", existing.category)
            existing.metrics = row.get("metrics", existing.metrics)
            existing.provenance = prov
            existing.observed_at = now_dt
            if existing.disposition == "excluded":
                continue
            created_ids.append(existing.id)
        else:
            cand = TrendCandidateModel(
                import_id=imp.id,
                platform=plat,
                source_id=sid,
                title=row.get("title", ""),
                market=row.get("market", req.market),
                language=row.get("language", "en"),
                category=row.get("category", "short_drama"),
                metrics=row.get("metrics", {}),
                provenance=prov,
            )
            db.add(cand)
            db.flush()
            created_ids.append(cand.id)
    db.commit()
    return {
        "import_id": imp.id,
        "collected_count": len(created_ids),
        "filtered_out_count": live.get("filtered_out_count", 0),
        "dropped_summary": live.get("dropped_summary", {}),
        "applied_filters": live.get("applied_filters", {}),
        "candidate_ids": created_ids,
        "sources_tried": live.get("sources_tried", []),
        "errors": live.get("errors", []),
    }


class TrendCleanupNoiseReq(BaseModel):
    market: str | None = None
    extra_exclude_keywords: list[str] = Field(default_factory=list)
    remove_google_news: bool = True


@router.post("/trends/candidates/cleanup-noise")
def cleanup_trend_noise(req: TrendCleanupNoiseReq, db: Session = Depends(get_db)):
    """Exclude historical unrelated news/sports/politics entries so the studio radar stays focused on video trends."""
    q = select(TrendCandidateModel).where(TrendCandidateModel.disposition != "excluded")
    if req.market:
        q = q.where(TrendCandidateModel.market == req.market)
    rows = db.scalars(q).all()
    cleaned_ids: list[str] = []
    for c in rows:
        prov = c.provenance or {}
        if is_noise_entry(
            c.title or "",
            str(prov.get("summary") or ""),
            c.platform or "",
            extra_exclude_keywords=req.extra_exclude_keywords,
            include_news_search=not req.remove_google_news,
        ):
            c.disposition = "excluded"
            cleaned_ids.append(c.id)
    db.commit()
    return {"cleaned_count": len(cleaned_ids), "cleaned_ids": cleaned_ids}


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
    created_ids = []
    now_dt = datetime.now(timezone.utc)
    for row in imp.rows or []:
        plat = str(row.get("platform", "YouTube/Shorts"))
        sid = str(row.get("source_id", uuid.uuid4()))
        prov = {
            "source_receipt": row.get("source_receipt"),
            "collection_scope": row.get("collection_scope", "authorized_import"),
            "thumbnail_url": row.get("thumbnail_url"),
            "summary": row.get("summary"),
            "author": row.get("author"),
            "duration_s": row.get("duration_s"),
            "published_at": row.get("published_at"),
            "hot_tag": row.get("hot_tag"),
        }
        existing = db.scalars(
            select(TrendCandidateModel)
            .where(TrendCandidateModel.platform == plat, TrendCandidateModel.source_id == sid)
            .limit(1)
        ).first()
        if existing:
            existing.title = row.get("title", existing.title)
            existing.market = row.get("market", imp.market)
            existing.category = row.get("category", existing.category)
            existing.metrics = row.get("metrics", existing.metrics)
            existing.provenance = {**(existing.provenance or {}), **{k: v for k, v in prov.items() if v is not None}}
            existing.observed_at = now_dt
            if existing.disposition == "excluded":
                existing.disposition = "new"
            created_ids.append(existing.id)
        else:
            cand = TrendCandidateModel(
                import_id=imp.id,
                platform=plat,
                source_id=sid,
                title=row.get("title", "未命名趋势样本"),
                market=row.get("market", imp.market),
                language=row.get("language", "en"),
                category=row.get("category", "short_drama"),
                metrics=row.get("metrics", {}),
                provenance=prov,
            )
            db.add(cand)
            db.flush()
            created_ids.append(cand.id)
    imp.status = "committed"
    imp.revision += 1
    resp = {"import_id": imp.id, "status": imp.status, "revision": imp.revision, "candidate_ids": created_ids, "invalid_lines": imp.rejected_rows}
    save_idempotency(db, f"trend_commit:{import_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 64. GET /api/v3/trends/candidates
@router.get("/trends/candidates")
def list_trend_candidates(
    platform: str | None = None,
    market: str | None = None,
    language: str | None = None,
    cohort: str | None = None,
    date_range: str | None = None,
    sort: str | None = None,
    cursor: str | None = None,
    db: Session = Depends(get_db),
):
    q = select(TrendCandidateModel).where(TrendCandidateModel.disposition != "excluded").order_by(desc(TrendCandidateModel.observed_at))
    if platform:
        q = q.where(TrendCandidateModel.platform == platform)
    if market:
        q = q.where(TrendCandidateModel.market == market)
    if language:
        q = q.where(TrendCandidateModel.language == language)
    if cohort:
        q = q.where(TrendCandidateModel.category == cohort)
    rows = db.scalars(q).all()
    if date_range in {"24h", "7d", "30d"}:
        from datetime import timedelta

        days = 1 if date_range == "24h" else (7 if date_range == "7d" else 30)
        cutoff = datetime.now(timezone.utc) - timedelta(days=days)
        rows = [c for c in rows if c.observed_at and (c.observed_at.replace(tzinfo=timezone.utc) if c.observed_at.tzinfo is None else c.observed_at) >= cutoff]
    if sort == "views_desc":
        rows = sorted(rows, key=lambda c: _safe_float((c.metrics or {}).get("views"), 0.0) or 0.0, reverse=True)
    elif sort == "likes_desc":
        rows = sorted(rows, key=lambda c: _safe_float((c.metrics or {}).get("likes"), 0.0) or 0.0, reverse=True)
    items = [
        {
            "id": c.id,
            "platform": c.platform,
            "source_id": c.source_id,
            "title": c.title,
            "market": c.market,
            "language": c.language,
            "category": c.category,
            "disposition": c.disposition,
            "revision": c.revision,
            "metrics": c.metrics,
            "provenance": c.provenance,
            "observed_at": c.observed_at.isoformat(),
        }
        for c in rows
    ]
    return {
        "items": items,
        "sample_count": len(items),
        "provenance": "authorized_imports_and_public_signals_only",
        "missingness": "unknown_fields_kept_null_never_fabricated",
        "next_cursor": None,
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
def get_trend_cohorts(filters: str | None = None, binning: str = "age_24h", metric: str = "views", db: Session = Depends(get_db)):
    q = select(TrendCandidateModel).where(TrendCandidateModel.disposition != "excluded")
    if filters:
        try:
            flt = json.loads(filters) if filters.strip().startswith("{") else {"market": filters.strip()}
            if flt.get("market"):
                q = q.where(TrendCandidateModel.market == str(flt["market"]))
            if flt.get("platform"):
                q = q.where(TrendCandidateModel.platform == str(flt["platform"]))
            if flt.get("language"):
                q = q.where(TrendCandidateModel.language == str(flt["language"]))
        except Exception:
            pass
    rows = db.scalars(q).all()
    payload = [
        {
            "id": c.id,
            "platform": c.platform,
            "market": c.market,
            "language": c.language,
            "category": c.category,
            "title": c.title,
            "metrics": c.metrics,
            "snapshots": c.snapshots or [],
            "published_at": (c.provenance or {}).get("published_at") or (c.metrics or {}).get("published_at"),
            "observed_at": c.observed_at.isoformat() if c.observed_at else None,
            "source_receipt": (c.provenance or {}).get("source_receipt"),
        }
        for c in rows
    ]
    ranking = compute_cohort_ranking(payload, metric=metric)
    active_metric = metric
    if ranking.get("confidence") == "no_valid_metric" and metric == "views":
        search_ranking = compute_cohort_ranking(payload, metric="search_interest")
        if search_ranking.get("confidence") != "no_valid_metric":
            ranking = search_ranking
            active_metric = "search_interest"
    return {**ranking, "active_metric": active_metric, "binning": binning, "data_as_of": datetime.now(timezone.utc).isoformat()}


# 67b. GET /api/v3/trends/analytics (Cross-platform spread, Hit-vs-Flop contrast & Historical Feedback Backtest)
@router.get("/trends/analytics")
def get_trend_deep_analytics(metric: str = "views", db: Session = Depends(get_db)):
    rows = db.scalars(select(TrendCandidateModel).where(TrendCandidateModel.disposition != "excluded")).all()
    cands = [
        {
            "id": c.id,
            "platform": c.platform,
            "market": c.market,
            "language": c.language,
            "category": c.category,
            "title": c.title,
            "metrics": c.metrics,
            "published_at": (c.provenance or {}).get("published_at") or (c.metrics or {}).get("published_at"),
            "observed_at": c.observed_at.isoformat() if c.observed_at else None,
        }
        for c in rows
    ]
    all_runs = db.scalars(select(ProductionRunModel)).all()
    fb_obs = [rec for r in all_runs for rec in (r.feedback_records or []) if isinstance(rec, dict)]
    base = analyze_cross_platform_and_contrast(cands, fb_obs, metric=metric)
    ai_brief = None
    ai_route = "local_statistical_only"
    from adapters.agent_registry import run_specialist_agent
    from .. import config as ctrl_config

    ai_prov = resolve_active_cognition_provider(db, role="trend_analyst")
    if is_live_cognition_available(ai_prov, db=db) and cands:
        ai_res = run_specialist_agent(
            "trend_analyst",
            json.dumps(base, ensure_ascii=False)[:2500],
            db=db,
            active_provider=ai_prov,
            required_keys=["winning_patterns", "next_drama_pitches"],
            timeout_s=20.0,
        )
        if ai_res.get("ok") and isinstance(ai_res.get("data"), dict):
            ai_brief = ai_res["data"]
            ai_route = str(ai_res.get("route_source") or "external_ai")
    return {**base, "ai_strategic_brief": ai_brief, "ai_route_source": ai_route, "data_as_of": datetime.now(timezone.utc).isoformat()}


def _guard_reference_permission(permission: str, action: str, *, revoked: bool = False) -> dict[str, Any]:
    try:
        return validate_reference_permission(permission, action, revoked=revoked)
    except PermissionError as exc:
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": str(exc)}) from exc


def _resolve_reference_video_path(db: Session, ref: ReferenceModel) -> Path | None:
    if not ref.source_asset_id:
        return None
    asset = db.get(AssetModel, ref.source_asset_id)
    if not asset or not str(asset.mime or "").startswith("video/"):
        return None
    p = _vault().object_path(asset.sha256)
    return p if p.is_file() else None


def _deepen_reference_shots(
    db: Session,
    ref: ReferenceModel,
    *,
    shot_ids: list[str] | None = None,
    goal_profile: str | None = None,
    force_full_shot: bool = False,
    run_visual_prescan: bool = False,
    only_unindexed: bool = True,
) -> dict[str, Any]:
    if not isinstance(ref.analysis_data, dict) or not ref.analysis_data.get("shots"):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "请先完成 L1 参考拆解后再执行增量深化"})
    analysis = json.loads(json.dumps(ref.analysis_data))
    eff_profile = goal_profile or str(analysis.get("goal_profile") or "structure_study")
    resolved_profile, _ = get_breakdown_profile(eff_profile)
    _guard_reference_permission(ref.permission, resolved_profile, revoked=is_reference_revoked(ref))

    vault = _vault()
    src_path = _resolve_reference_video_path(db, ref)
    proj_obj = db.get(ProjectModel, ref.project_id)
    proj_lang = str(((proj_obj.settings or {}).get("language") if proj_obj else None) or "zh")
    if run_visual_prescan and src_path:
        work_dir = vault.exports_dir / f"ref_anl_{ref.id[:8]}"
        ps = run_rea_video_visual_prescan(src_path, work_dir / "rea_prescan", lang=proj_lang, use_vlm=False)
        if ps.get("executed"):
            analysis["visual_prescan_executed"] = True
            analysis["visual_clue_index"] = ps.get("visual_clue_index")

    existing_shots = [s for s in (analysis.get("shots") or []) if isinstance(s, dict)]
    selected = select_shots_for_deep_analysis(
        existing_shots,
        goal_profile=resolved_profile,
        force_full_shot=force_full_shot,
        explicit_shot_ids=shot_ids or None,
    )
    existing_cov = build_analysis_coverage(analysis, goal_profile=resolved_profile)
    vlm_ids = list(existing_cov["vlm_analyzed_shot_ids"])
    vlm_set = set(vlm_ids)
    target_shots = [s for s in selected if str(s.get("shot_id")) not in vlm_set] if (only_unindexed and not shot_ids) else selected

    shot_semantics = dict(analysis.get("shot_semantics") or {})
    evidence = list(analysis.get("evidence") or [])
    newly_analyzed: list[str] = []
    failed_batches: list[dict[str, Any]] = []
    active_dict = resolve_active_cognition_provider(db, role="viral_breakdown")

    if target_shots:
        from adapters.agent_registry import run_specialist_agent

        shots_by_id = {str(s.get("shot_id")): s for s in existing_shots}
        vlm_batch = max_vlm_images()
        for b_idx, b_start in enumerate(range(0, len(target_shots), vlm_batch)):
            batch = target_shots[b_start : b_start + vlm_batch]
            batch_kfs: list[Path] = []
            for sh in batch:
                for aid in (sh.get("keyframe_asset_ids") or [])[:1]:
                    a_row = db.get(AssetModel, aid)
                    if a_row:
                        kf_p = vault.object_path(a_row.sha256)
                        if kf_p.is_file():
                            batch_kfs.append(kf_p)
            ai_res = run_specialist_agent(
                "viral_breakdown",
                f"增量 L3 深析目标镜头（共 {len(batch)} 镜，不重跑 L1）：{json.dumps(batch, ensure_ascii=False)[:4000]}",
                active_provider=active_dict,
                extra_rules='严格返回 JSON：{"shot_semantics":[{"shot_id":"shot_001","framing":"...","emotion":"...","function":"hook|escalation|turning_point|payoff|foreshadow"}],"evidence":[{"shot_id":"shot_001","field":"turning_point|foreshadow|camera_rhythm","text":"...","confidence":0.82}]}',
                image_paths=batch_kfs or None,
                required_keys=["shot_semantics"],
            )
            if ai_res.get("ok") and isinstance(ai_res.get("data"), dict):
                data = ai_res["data"]
                sem_by_id = {str(x.get("shot_id")): x for x in (data.get("shot_semantics") or []) if isinstance(x, dict)}
                for sh in batch:
                    sid = str(sh.get("shot_id") or "")
                    if sid in sem_by_id:
                        shot_semantics[sid] = sem_by_id[sid]
                        if sid not in vlm_set:
                            vlm_ids.append(sid)
                            vlm_set.add(sid)
                        if sid not in newly_analyzed:
                            newly_analyzed.append(sid)
                for ev in (data.get("evidence") or [])[:8]:
                    if isinstance(ev, dict) and str(ev.get("text") or "").strip():
                        msh = shots_by_id.get(str(ev.get("shot_id") or "").strip())
                        evidence.append({
                            "field": str(ev.get("field") or "deep_shot_beat"),
                            "source_sha256": ref.immutable_source_hash,
                            "start_tick": int((msh or batch[0]).get("start_tick", 0)),
                            "end_tick": int((msh or batch[-1]).get("end_tick", 0)),
                            "kind": "inferred",
                            "text": str(ev.get("text") or "").strip(),
                            "confidence": max(0.1, min(0.95, float(ev.get("confidence") or 0.78))),
                            "method": str(ai_res.get("route_source") or "cognition"),
                            "engine_lock": "rea-video+cognition",
                            "asset_ids": [],
                            "documented_source": "vendor/rea-video",
                        })
            else:
                failed_batches.append({"batch_index": b_idx, "shot_ids": [str(s.get("shot_id")) for s in batch], "reason": str(ai_res.get("error") or ai_res.get("route_source") or "cognition_failed")})
                if b_idx == 0 and (not is_live_cognition_available(active_dict, db=db) or str(ai_res.get("route_source", "")).startswith("local_")):
                    break

    analysis["goal_profile"] = resolved_profile
    analysis["vlm_analyzed_shot_ids"] = vlm_ids
    analysis["shot_semantics"] = shot_semantics
    analysis["evidence"] = evidence
    coverage = build_analysis_coverage(analysis, goal_profile=resolved_profile)
    analysis["analysis_coverage"] = coverage
    if coverage["visual_semantics_analyzed"]:
        analysis["semantics_status"] = "COMPLETE" if not coverage["unindexed_shot_ids"] else "PARTIAL"
        ts = dict(analysis.get("track_status") or {})
        ts["semantics"] = "COMPLETE" if not coverage["unindexed_shot_ids"] else "WAITING"
        analysis["track_status"] = ts
    ref.analysis_revision = int(ref.analysis_revision or 1) + 1
    analysis["revision"] = ref.analysis_revision
    ref.analysis_data = analysis
    flag_modified(ref, "analysis_data")
    db.flush()
    return {
        "reference_id": ref.id,
        "revision": ref.analysis_revision,
        "l1_rerun": False,
        "goal_profile": resolved_profile,
        "requested_shot_ids": [str(s.get("shot_id")) for s in target_shots],
        "newly_analyzed_shot_ids": newly_analyzed,
        "failed_batches": failed_batches,
        "visual_prescan_executed": bool(analysis.get("visual_prescan_executed")),
        "analysis_coverage": coverage,
    }


def _run_reference_analysis(db: Session, ref: ReferenceModel, req: ReferenceAnalyzeReq) -> dict[str, Any]:
    _guard_reference_permission(ref.permission, req.goal_profile or "analyze", revoked=is_reference_revoked(ref))
    resolved_profile, profile_cfg = get_breakdown_profile(req.goal_profile)
    vault = _vault()
    src_path = _resolve_reference_video_path(db, ref)
    run_vis_sem = bool(profile_cfg.get("run_visual_semantics", True)) or bool(req.force_full_shot)
    active_dict = resolve_active_cognition_provider(db, role="viral_breakdown") if run_vis_sem else None

    work_dir = vault.exports_dir / f"ref_anl_{ref.id[:8]}"
    proj_obj = db.get(ProjectModel, ref.project_id)
    proj_lang = str(((proj_obj.settings or {}).get("language") if proj_obj else None) or "zh")
    decomposed = analyze_reference_media(
        src_path,
        work_dir,
        ref.immutable_source_hash,
        active_provider=active_dict,
        lang=proj_lang,
        requested_tracks=req.requested_tracks,
        run_vlm=run_vis_sem,
        goal_profile=resolved_profile,
        force_full_shot=bool(req.force_full_shot),
    )
    shots = decomposed["shots"]
    for sh_idx, kf_path in decomposed["keyframe_files"]:
        if kf_path.is_file():
            _, fsize, fsha = vault.store_bytes(kf_path.read_bytes())
            kf_asset = AssetModel(
                project_id=ref.project_id,
                sha256=fsha,
                size=fsize,
                mime="image/png",
                original_name=kf_path.name,
                source={"origin": "reference_keyframe", "reference_id": ref.id, "shot_index": sh_idx},
            )
            db.add(kf_asset)
            db.flush()
            shots[sh_idx]["keyframe_asset_ids"].append(kf_asset.id)

    # Dispatch real aux jobs for ASR & OCR when real video asset exists (supports both aux_cuda & aux_amd)
    aux_jobs: dict[str, str] = {}
    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(["aux_cuda", "aux_amd"]), WorkerModel.health == "online")).all()
    if ref.source_asset_id and src_path:
        for track_key, cap in (("asr", "asr.transcribe"), ("ocr", "ocr.extract")):
            if track_key in req.requested_tracks or "audio" in req.requested_tracks or resolved_profile == "pure_dubbing_localize":
                cap_pools = set(allowed_pools_for_task(cap) or ["aux_cuda"])
                cap_ready = any(w.pool in cap_pools for w in aux_workers)
                aj = JobModel(
                    project_id=ref.project_id,
                    kind=cap,
                    input_digest=canonical_sha256({"ref_id": ref.id, "cap": cap, "sha": ref.immutable_source_hash}),
                    input_assets=[ref.source_asset_id],
                    params={"reference_id": ref.id},
                    state="queued" if cap_ready else "WAITING_DEVICE",
                    wait_reason=None if cap_ready else "等待 aux_cuda/aux_amd 辅助机执行语音/字幕提取",
                    idempotency_key=f"ref-{ref.id}-{cap}-{uuid.uuid4().hex[:6]}",
                )
                db.add(aj)
                db.flush()
                aux_jobs[track_key] = aj.id

    media_obs = bool(decomposed.get("media_observed"))
    sem_st = str(decomposed.get("semantics_status") or "NOT_RUN")
    track_status = {
        "shots": "COMPLETE" if media_obs else "NOT_RUN",
        "keyframes": "COMPLETE" if decomposed["keyframe_files"] else ("NOT_APPLICABLE" if media_obs else "NOT_RUN"),
        "audio_rhythm": "COMPLETE" if decomposed["audio_features"] else ("NOT_APPLICABLE" if media_obs else "NOT_RUN"),
        "asr": "WAITING" if "asr" in aux_jobs else "NOT_RUN",
        "ocr": "WAITING" if "ocr" in aux_jobs else "NOT_RUN",
        "semantics": sem_st if sem_st in {"COMPLETE", "NOT_RUN", "BLOCKED", "WAITING", "NOT_APPLICABLE"} else "WAITING",
    }
    schema_shots = [{"shot_id": s["shot_id"], "start_tick": s["start_tick"], "end_tick": s["end_tick"], "keyframe_asset_ids": s["keyframe_asset_ids"]} for s in shots]
    schema_evidence = [{k: v for k, v in ev.items() if k != "shot_id"} for ev in (decomposed["evidence"] or [])]
    evidence_shot_bindings = [
        {"index": idx, "field": ev.get("field"), "shot_id": ev.get("shot_id"), "start_tick": ev.get("start_tick"), "end_tick": ev.get("end_tick")}
        for idx, ev in enumerate(decomposed["evidence"] or [])
    ]
    analysis = {
        "reference_id": ref.id,
        "revision": ref.analysis_revision,
        "source_sha256": ref.immutable_source_hash,
        "timebase": decomposed["timebase"],
        "origin_tick": 0,
        "end_tick": schema_shots[-1]["end_tick"] if schema_shots else 0,
        "shots": schema_shots,
        "evidence": schema_evidence,
        "track_status": track_status,
    }
    errs = validate_domain_def("Analysis", analysis)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})

    want_prescan = bool(profile_cfg.get("run_rea_video_prescan", False)) if req.run_visual_prescan is None else bool(req.run_visual_prescan)
    prescan_executed = False
    visual_clue_index: dict[str, Any] | None = None
    if want_prescan and src_path and media_obs:
        bd_json = work_dir / "rea_video_run" / "breakdown.json"
        if req.run_visual_prescan is not True and decomposed.get("rea_video_executed") and bd_json.is_file():
            try:
                bd_obj = json.loads(bd_json.read_text(encoding="utf-8"))
                visual_clue_index = extract_visual_clue_index(bd_obj, engine=f"rea-video/{(bd_obj.get('tool') or {}).get('version', '0.1.0')}")
                prescan_executed = True
            except Exception:
                prescan_executed = False
        if not prescan_executed and (req.run_visual_prescan is True or not (decomposed.get("narrative_summary") or {}).get("rea_video_error")):
            ps = run_rea_video_visual_prescan(src_path, work_dir / "rea_prescan", lang=proj_lang, use_vlm=False)
            prescan_executed = bool(ps.get("executed"))
            if prescan_executed:
                visual_clue_index = ps.get("visual_clue_index")

    vlm_shot_ids = [s["shot_id"] for s in shots if isinstance(s.get("semantics"), dict) and s.get("semantics")]
    analysis["probe"] = decomposed.get("probe")
    analysis["evidence_shot_bindings"] = evidence_shot_bindings
    analysis["media_observed"] = media_obs
    analysis["rea_video_executed"] = bool(decomposed.get("rea_video_executed"))
    analysis["visual_prescan_executed"] = prescan_executed
    if visual_clue_index is not None:
        analysis["visual_clue_index"] = visual_clue_index
    analysis["goal_profile"] = resolved_profile
    analysis["force_full_shot"] = bool(req.force_full_shot)
    analysis["semantics_status"] = sem_st
    analysis["semantics_coverage"] = decomposed.get("semantics_coverage")
    analysis["vlm_analyzed_shot_ids"] = vlm_shot_ids
    analysis["shot_semantics"] = {s["shot_id"]: s["semantics"] for s in shots if isinstance(s.get("semantics"), dict) and s.get("semantics")}
    analysis["selected_deep_shot_ids"] = [s["shot_id"] for s in select_shots_for_deep_analysis(shots, goal_profile=resolved_profile, force_full_shot=req.force_full_shot)] if media_obs else []
    analysis["keyframe_dhashes"] = decomposed.get("keyframe_dhashes") or []
    analysis["audio_features"] = decomposed["audio_features"]
    analysis["aux_jobs"] = aux_jobs
    analysis["narrative_summary"] = decomposed["narrative_summary"]
    analysis["shot_forensics"] = [
        {"shot_id": s["shot_id"], "transition_in": s.get("transition_in"), "rea_forensics": s.get("rea_forensics")}
        for s in shots
        if s.get("rea_forensics")
    ]
    coverage = build_analysis_coverage(analysis, goal_profile=resolved_profile)
    analysis["analysis_coverage"] = coverage
    ref.analysis_data = analysis
    flag_modified(ref, "analysis_data")
    ref.video_md = decomposed.get("rea_video_md") or render_video_md_blueprint(ref.id, analysis)
    db.flush()

    deferred_ids = list((decomposed.get("semantics_coverage") or {}).get("deferred_vlm_shot_ids") or [])
    if media_obs and deferred_ids and run_vis_sem and is_live_cognition_available(active_dict, db=db) and (req.force_full_shot or resolved_profile == "authorized_full_remake"):
        deep_res = _deepen_reference_shots(db, ref, shot_ids=deferred_ids, goal_profile=resolved_profile, force_full_shot=True, only_unindexed=True)
        coverage = deep_res["analysis_coverage"]
        analysis = ref.analysis_data
    return {"run_id": f"anl-{ref.id[:8]}", "staged_results": analysis, "video_md": ref.video_md, "aux_jobs": aux_jobs, "analysis_coverage": coverage}


# 68. POST /api/v3/references
class ReferenceCreateReq(BaseModel):
    project_id: str
    source_asset_id_or_metadata: dict[str, Any] = Field(default_factory=dict)
    permission: str
    source_snapshot_id: str | None = None


@router.post("/references")
def create_reference(req: ReferenceCreateReq, db: Session = Depends(get_db)):
    _guard_reference_permission(req.permission, "register")
    asset_id = req.source_asset_id_or_metadata.get("asset_id")
    download_notice: str | None = None
    src_url = str(req.source_asset_id_or_metadata.get("url") or "").strip()
    if bool(req.source_asset_id_or_metadata.get("auto_download", False)):
        _guard_reference_permission(req.permission, "download")
    if not asset_id and src_url and bool(req.source_asset_id_or_metadata.get("auto_download", False)):
        vault = _vault()
        dl_dir = vault.exports_dir / f"ref_dl_{uuid.uuid4().hex[:8]}"
        try:
            dl = fetch_authorized_media_ytdlp(src_url, str(dl_dir), req.permission)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail={"code": "forbidden", "message": str(exc)}) from exc
        except Exception as exc:
            raise HTTPException(status_code=422, detail={"code": "reference_download_failed", "message": f"参考视频下载失败：{str(exc)[:220]}", "url": src_url}) from exc
        dl_path = Path(str((dl or {}).get("path") or ""))
        if not (dl_path.is_file() and dl_path.stat().st_size > 100):
            raise HTTPException(status_code=422, detail={"code": "reference_download_failed", "message": f"参考视频下载未产生有效媒体文件：{dl_path.name or src_url}", "url": src_url})
        _, fsize, fsha = vault.store_bytes(dl_path.read_bytes())
        dl_asset = AssetModel(
            project_id=req.project_id,
            sha256=fsha,
            size=fsize,
            mime="video/mp4",
            original_name=dl_path.name,
            source={"origin": "authorized_url_ingest", "url": src_url, "permission": req.permission, "engine": dl.get("engine")},
        )
        db.add(dl_asset)
        db.flush()
        asset_id = dl_asset.id
    src_hash = hashlib.sha256(canonical_sha256(req.source_asset_id_or_metadata).encode("utf-8")).hexdigest()
    if asset_id:
        asset = db.get(AssetModel, asset_id)
        if asset:
            src_hash = asset.sha256
    ref = ReferenceModel(
        project_id=req.project_id,
        source_asset_id=asset_id,
        source_snapshot_id=req.source_snapshot_id,
        permission=req.permission,
        immutable_source_hash=src_hash,
    )
    db.add(ref)
    db.commit()
    return {"reference_id": ref.id, "source_asset_id": asset_id, "immutable_source_hash": ref.immutable_source_hash, "download_notice": download_notice}


# 68b. POST /api/v3/references/series-ingest
class SeriesIngestReq(BaseModel):
    project_id: str
    permission: str
    series_title: str = ""
    urls: list[str] = Field(default_factory=list)
    asset_ids: list[str] = Field(default_factory=list)
    allow_playlist: bool = True
    max_episodes: int = 100
    goal_profile: str = "structure_study"
    auto_analyze: bool = False
    force_full_shot: bool = False


@router.post("/references/series-ingest")
def ingest_reference_series(req: SeriesIngestReq, db: Session = Depends(get_db)):
    if req.urls:
        _guard_reference_permission(req.permission, "series_ingest")
    _guard_reference_permission(req.permission, req.goal_profile or "register")
    vault = _vault()
    created_ref_ids: list[str] = []
    if req.urls:
        dl_dir = vault.exports_dir / f"series_dl_{uuid.uuid4().hex[:8]}"
        try:
            items = ingest_authorized_series_urls(req.urls, dl_dir, req.permission, allow_playlist=req.allow_playlist, max_episodes=req.max_episodes)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail={"code": "forbidden", "message": str(exc)}) from exc
        except Exception as exc:
            raise HTTPException(status_code=422, detail={"code": "series_ingest_failed", "message": str(exc)[:300]}) from exc
        for item in items:
            fp = Path(str(item.get("path") or ""))
            if not fp.is_file():
                continue
            _, fsize, fsha = vault.store_bytes(fp.read_bytes())
            asset = AssetModel(
                project_id=req.project_id,
                sha256=fsha,
                size=fsize,
                mime="video/mp4",
                original_name=fp.name,
                source={"origin": "authorized_series_ingest", "url": item.get("url"), "permission": req.permission, "episode_number": item.get("episode_number")},
            )
            db.add(asset)
            db.flush()
            ref = ReferenceModel(
                project_id=req.project_id,
                source_asset_id=asset.id,
                permission=req.permission,
                immutable_source_hash=asset.sha256,
                analysis_data={"series_title": req.series_title, "episode_number": item.get("episode_number"), "goal_profile": req.goal_profile},
            )
            db.add(ref)
            db.flush()
            created_ref_ids.append(ref.id)

    for idx, aid in enumerate(req.asset_ids[: max(0, req.max_episodes - len(created_ref_ids))], start=len(created_ref_ids) + 1):
        asset = db.get(AssetModel, aid)
        if not asset:
            continue
        ref = ReferenceModel(
            project_id=req.project_id,
            source_asset_id=asset.id,
            permission=req.permission,
            immutable_source_hash=asset.sha256,
            analysis_data={"series_title": req.series_title, "episode_number": idx, "goal_profile": req.goal_profile},
        )
        db.add(ref)
        db.flush()
        created_ref_ids.append(ref.id)

    if req.auto_analyze:
        anl_req = ReferenceAnalyzeReq(goal_profile=req.goal_profile, force_full_shot=req.force_full_shot)
        for rid in created_ref_ids:
            ref_obj = db.get(ReferenceModel, rid)
            if ref_obj:
                _run_reference_analysis(db, ref_obj, anl_req)
    db.commit()
    agg = aggregate_series_references(db, req.project_id, created_ref_ids, series_title=req.series_title, goal_profile=req.goal_profile)
    return {
        "project_id": req.project_id,
        "series_title": agg["series_title"],
        "permission": req.permission,
        "ingested_count": len(created_ref_ids),
        "reference_ids": created_ref_ids,
        "aggregate": agg,
    }


# 68c. POST /api/v3/references/series-aggregate
class SeriesAggregateReq(BaseModel):
    project_id: str
    reference_ids: list[str] = Field(default_factory=list)
    series_title: str = ""
    goal_profile: str = "structure_study"


@router.post("/references/series-aggregate")
def aggregate_reference_series_api(req: SeriesAggregateReq, db: Session = Depends(get_db)):
    ref_ids = list(req.reference_ids or [])
    if not ref_ids:
        rows = db.scalars(select(ReferenceModel).where(ReferenceModel.project_id == req.project_id).order_by(ReferenceModel.created_at)).all()
        ref_ids = [r.id for r in rows]
    return aggregate_series_references(db, req.project_id, ref_ids, series_title=req.series_title, goal_profile=req.goal_profile)


# 68d. POST /api/v3/references/backfill-foreshadow
class BackfillForeshadowReq(BaseModel):
    project_id: str | None = None
    reference_ids: list[str] = Field(default_factory=list)
    clue_keywords: list[str] = Field(default_factory=list)
    auto_deepen: bool = True
    goal_profile: str | None = None


@router.post("/references/backfill-foreshadow")
def backfill_foreshadow_api(req: BackfillForeshadowReq, db: Session = Depends(get_db)):
    refs: list[ReferenceModel] = []
    if req.reference_ids:
        refs = [r for rid in req.reference_ids if (r := db.get(ReferenceModel, rid)) is not None]
    elif req.project_id:
        refs = list(db.scalars(select(ReferenceModel).where(ReferenceModel.project_id == req.project_id).order_by(ReferenceModel.created_at)).all())
    targets = backfill_early_foreshadow_shots(db, refs, req.clue_keywords)
    deepened: list[dict[str, Any]] = []
    if req.auto_deepen and targets:
        grouped: dict[str, list[str]] = {}
        for t in targets:
            grouped.setdefault(t["reference_id"], []).append(t["shot_id"])
        for rid, sids in grouped.items():
            ref = db.get(ReferenceModel, rid)
            if ref and not is_reference_revoked(ref) and isinstance(ref.analysis_data, dict) and ref.analysis_data.get("shots"):
                deepened.append(_deepen_reference_shots(db, ref, shot_ids=sids, goal_profile=req.goal_profile, only_unindexed=False))
        db.commit()
    return {"clue_keywords": req.clue_keywords, "matched_count": len(targets), "targets": targets, "deepened": deepened}


# 69. POST /api/v3/references/{reference_id}/analyze
class ReferenceAnalyzeReq(BaseModel):
    requested_tracks: list[str] = Field(default_factory=lambda: ["shots", "audio", "semantics"])
    engine_policy: str = "pyscenedetect_rea_video"
    consent_id: str | None = None
    goal_profile: str = "structure_study"
    force_full_shot: bool = False
    run_visual_prescan: bool | None = None


@router.post("/references/{reference_id}/analyze")
def analyze_reference(reference_id: str, req: ReferenceAnalyzeReq, db: Session = Depends(get_db)):
    ref = db.get(ReferenceModel, reference_id)
    if not ref:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考视频不存在"})
    res = _run_reference_analysis(db, ref, req)
    db.commit()
    return res


# 69b. POST /api/v3/references/{reference_id}/deepen
class ReferenceDeepenReq(BaseModel):
    shot_ids: list[str] = Field(default_factory=list)
    goal_profile: str | None = None
    force_full_shot: bool = False
    run_visual_prescan: bool = False
    only_unindexed: bool = True


@router.post("/references/{reference_id}/deepen")
def deepen_reference_analysis(reference_id: str, req: ReferenceDeepenReq, db: Session = Depends(get_db)):
    ref = db.get(ReferenceModel, reference_id)
    if not ref:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考视频不存在"})
    res = _deepen_reference_shots(
        db,
        ref,
        shot_ids=req.shot_ids or None,
        goal_profile=req.goal_profile,
        force_full_shot=req.force_full_shot,
        run_visual_prescan=req.run_visual_prescan,
        only_unindexed=req.only_unindexed,
    )
    db.commit()
    return res


# 69c. POST /api/v3/references/{reference_id}/revoke-authorization
class RevokeAuthorizationReq(BaseModel):
    reason: str = "creator_revoked"


@router.post("/references/{reference_id}/revoke-authorization")
def revoke_reference_authorization_api(reference_id: str, req: RevokeAuthorizationReq, db: Session = Depends(get_db)):
    ref = db.get(ReferenceModel, reference_id)
    if not ref:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考视频不存在"})
    res = revoke_reference_authorization(db, ref, req.reason)
    emit_event(db, "reference.authorization_revoked", res, project_id=ref.project_id)
    db.commit()
    return res


# 69d. POST /api/v3/references/{reference_id}/element-swap (补11 元素替换式复刻)
class ReferenceElementSwapReq(BaseModel):
    swap_target: str = "character"
    target_asset_id: str | None = None
    prompt: str = ""
    portrait_brand_authorized: bool = False
    consent_holder: str = ""
    project_id: str | None = None
    use_fallback_workflow: bool = False
    workflow_variant: str | None = None


@router.post("/references/{reference_id}/element-swap")
def element_swap_reference_api(reference_id: str, req: ReferenceElementSwapReq, db: Session = Depends(get_db)):
    ref = db.get(ReferenceModel, reference_id)
    if not ref:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考视频不存在"})
    _guard_reference_permission(ref.permission, "remake", revoked=is_reference_revoked(ref))
    consent_holder = str(req.consent_holder or "").strip()
    if not req.portrait_brand_authorized or not consent_holder:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "CONSENT_REQUIRED",
                "message": "元素替换式复刻必须提供明确授权确认（portrait_brand_authorized=True 且 consent_holder 非空）",
            },
        )
    es_cfg = load_element_swap_config()
    use_scail = bool(req.use_fallback_workflow) or str(req.workflow_variant or "").strip().lower() in {"wan21_scail2", "scail2", "wan21-scail2"}
    workflow_file = str((es_cfg.get("fallback_workflow_file") if use_scail else es_cfg.get("workflow_file")) or "")
    pool = str(es_cfg.get("pool") or "video")
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == pool, WorkerModel.health == "online")).all()
    j_state = "queued" if workers else "WAITING_DEVICE"
    input_assets = [a for a in (ref.source_asset_id, req.target_asset_id) if a]
    params = {
        "operation": "element_swap",
        "workflow_file": workflow_file,
        "workflow_variant": "wan21_scail2" if use_scail else "wan_animate2",
        "fallback_workflow_file": es_cfg.get("fallback_workflow_file"),
        "pool": pool,
        "swap_target": req.swap_target,
        "reference_id": ref.id,
        "source_asset_id": ref.source_asset_id,
        "target_asset_id": req.target_asset_id,
        "prompt": req.prompt,
        "portrait_brand_authorized": True,
        "consent_holder": consent_holder,
        "upstream_source": es_cfg.get("upstream_source"),
    }
    job = JobModel(
        project_id=req.project_id or ref.project_id,
        kind="video.retake",
        input_digest=canonical_sha256({"operation": "element_swap", "reference_id": ref.id, "swap_target": req.swap_target, "target_asset_id": req.target_asset_id, "workflow_file": workflow_file, "prompt": req.prompt}),
        input_assets=input_assets,
        model_ids=["default"],
        params=params,
        state=j_state,
        wait_reason=None if workers else f"等待 {pool} (50xx) 主力算力机执行元素替换式复刻 ({workflow_file})",
        idempotency_key=f"elem-swap-{ref.id[:8]}-{uuid.uuid4().hex[:8]}",
    )
    db.add(job)
    db.flush()
    emit_event(db, "reference.element_swap.queued", {"reference_id": ref.id, "job_id": job.id, "workflow_file": workflow_file, "swap_target": req.swap_target}, project_id=job.project_id)
    db.commit()
    return {
        "job_id": job.id,
        "kind": job.kind,
        "state": job.state,
        "pool": pool,
        "workflow_file": workflow_file,
        "workflow_variant": params["workflow_variant"],
        "reference_id": ref.id,
        "swap_target": req.swap_target,
        "consent_recorded": True,
        "portrait_brand_authorized": True,
        "consent_holder": consent_holder,
        "params": job.params,
    }


# 70. GET /api/v3/references/{reference_id}/analysis
@router.get("/references/{reference_id}/analysis")
def get_reference_analysis(reference_id: str, revision: int | None = None, db: Session = Depends(get_db)):
    ref = db.get(ReferenceModel, reference_id)
    if not ref or not ref.analysis_data:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "拆解结果不存在"})
    cov = build_analysis_coverage(ref.analysis_data, goal_profile=str(ref.analysis_data.get("goal_profile") or "structure_study"))
    return {
        **ref.analysis_data,
        "video_md": ref.video_md,
        "analysis_coverage": cov,
        "permission": ref.permission,
        "authorization_revoked": is_reference_revoked(ref),
    }


# 71. POST /api/v3/references/{reference_id}/analysis/commands
class AnalysisCmdReq(BaseModel):
    command: str  # split | merge | retime
    expected_revision: int
    payload: dict[str, Any] = Field(default_factory=dict)


@router.post("/references/{reference_id}/analysis/commands")
def reference_analysis_commands(reference_id: str, req: AnalysisCmdReq, db: Session = Depends(get_db)):
    ref = db.get(ReferenceModel, reference_id)
    if not ref:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考视频不存在"})
    if req.expected_revision != ref.analysis_revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "拆解版本冲突"})
    data = dict(ref.analysis_data or {})
    shots = list(data.get("shots", []))
    target_idx = 0
    if req.payload.get("shot_id"):
        for idx, sh in enumerate(shots):
            if str(sh.get("shot_id")) == str(req.payload["shot_id"]):
                target_idx = idx
                break
    elif req.payload.get("shot_index") is not None and shots:
        try:
            target_idx = max(0, min(len(shots) - 1, int(req.payload["shot_index"])))
        except (TypeError, ValueError) as exc:
            raise HTTPException(status_code=422, detail={"code": "invalid_shot_index", "message": "shot_index 必须为整数"}) from exc
    if req.command == "split" and shots:
        s0 = shots[target_idx]
        st, en = int(s0["start_tick"]), int(s0["end_tick"])
        req_split = req.payload.get("split_tick")
        parsed_split = _safe_int(req_split, None) if req_split is not None else None
        mid = parsed_split if (parsed_split is not None and st < parsed_split < en) else (st + en) // 2
        if mid <= st:
            mid = st + 1
        shots = [
            *shots[:target_idx],
            {**s0, "end_tick": mid},
            {"shot_id": f"{s0['shot_id']}_b", "start_tick": mid, "end_tick": max(mid + 1, en), "keyframe_asset_ids": []},
            *shots[target_idx + 1 :],
        ]
    elif req.command == "merge" and len(shots) >= 2:
        m_idx = min(target_idx, len(shots) - 2)
        shots = [*shots[:m_idx], {**shots[m_idx], "end_tick": shots[m_idx + 1]["end_tick"]}, *shots[m_idx + 2 :]]
    elif req.command == "retime" and shots and "end_tick" in req.payload:
        parsed_end = _safe_int(req.payload["end_tick"], None)
        if parsed_end is None:
            raise HTTPException(status_code=422, detail={"code": "invalid_end_tick", "message": "end_tick 必须为整数"})
        shots[target_idx] = {**shots[target_idx], "end_tick": max(int(shots[target_idx]["start_tick"]) + 1, parsed_end)}
    elif req.command == "annotate" and shots:
        shots[target_idx] = {**shots[target_idx], **{k: v for k, v in req.payload.items() if k in {"role", "hook_type", "camera_note", "emotion", "note"}}}
    ref.analysis_revision += 1
    data["revision"] = ref.analysis_revision
    data["shots"] = shots
    ref.analysis_data = data
    ref.video_md = render_video_md_blueprint(ref.id, data)
    db.commit()
    return {"revision": ref.analysis_revision, "audit_receipt": canonical_sha256(data), "analysis": data}


# 72. POST /api/v3/recipes
class RecipeCreateReq(BaseModel):
    project_id: str
    reference_analysis_ids: list[str]
    editable_features: list[dict[str, Any]] = Field(default_factory=list)
    revision: int = 1


@router.post("/recipes")
def create_recipe(req: RecipeCreateReq, db: Session = Depends(get_db)):
    for ref_id in req.reference_analysis_ids or []:
        ref_chk = db.get(ReferenceModel, ref_id)
        if ref_chk:
            _guard_reference_permission(ref_chk.permission, "recipe", revoked=is_reference_revoked(ref_chk))
    traits: list[dict[str, Any]] = list(req.editable_features or [])
    conflicts: list[str] = []
    timebases: set[str] = set()
    if not traits:
        for ref_id in req.reference_analysis_ids or []:
            ref = db.get(ReferenceModel, ref_id)
            if ref and isinstance(ref.analysis_data, dict):
                tb = str(ref.analysis_data.get("timebase", "24/1"))
                fps_tb = max(1e-6, parse_fps(tb))
                timebases.add(tb)
                ref_shots = list(ref.analysis_data.get("shots") or []) if bool(ref.analysis_data.get("media_observed")) else []
                for s_i, sh in enumerate(ref_shots[:24]):
                    dur_ticks = max(1, int(sh.get("end_tick", 72)) - int(sh.get("start_tick", 0)))
                    role_guess = "golden_3s_hook" if s_i == 0 else ("climax_cta" if s_i == len(ref_shots) - 1 else "beat_escalation")
                    traits.append({
                        "source_reference_id": ref.id, "source_sha256": ref.immutable_source_hash,
                        "shot_id": sh.get("shot_id") or f"shot_{s_i + 1:03d}", "timebase": tb,
                        "start_tick": int(sh.get("start_tick", 0)), "end_tick": int(sh.get("end_tick", 72)),
                        "beat_role": str(sh.get("role") or role_guess),
                        "trait": f"镜头 {s_i + 1:02d} [{role_guess}] 时长 {round(dur_ticks / fps_tb, 2)}s",
                        "transfer_rule": "abstract_only", "prohibited_reuse": ["raw_frames", "original_dialogue", "original_music_stem", "original_faces"],
                        "permission_receipt": ref.permission,
                    })
                for ev in (ref.analysis_data.get("evidence") or [])[:12]:
                    txt = str(ev.get("text") or ev.get("field") or "").strip()
                    if not txt or "NOT_RUN" in txt or "未提供本地可解码" in txt:
                        continue
                    traits.append(
                        {
                            "source_reference_id": ref.id,
                            "source_sha256": ref.immutable_source_hash,
                            "timebase": tb,
                            "start_tick": int(ev.get("start_tick", 0)),
                            "end_tick": int(ev.get("end_tick", 72)),
                            "trait": txt,
                            "transfer_rule": "abstract_only",
                            "permission_receipt": ref.permission,
                        }
                    )
        if len(timebases) > 1:
            conflicts.append(f"多参考帧率不一致（{sorted(timebases)}），融合时将统一映射至工程 24/1 时基")
    if not traits:
        traits = [
            {
                "source_reference_id": req.reference_analysis_ids[0] if req.reference_analysis_ids else "ref-abstract",
                "source_sha256": canonical_sha256({"project_id": req.project_id, "refs": req.reference_analysis_ids}),
                "timebase": "24/1",
                "start_tick": 0,
                "end_tick": 72,
                "beat_role": "golden_3s_hook",
                "trait": "3秒视觉悬念钩子与景别递进节奏（抽象默认骨架，未观测本地参考画面）",
                "transfer_rule": "abstract_only",
                "permission_receipt": "abstract_skeleton_only",
            }
        ]
    from adapters.agent_registry import run_specialist_agent

    synth_prov = resolve_active_cognition_provider(db, role="recipe_synthesizer")
    synth_res = run_specialist_agent(
        "recipe_synthesizer",
        f"多参考数量：{len(req.reference_analysis_ids or [])}；时基集合：{sorted(timebases) or ['24/1']}\n已抽取特征：{json.dumps(traits[:16], ensure_ascii=False)[:2500]}\n已知冲突：{json.dumps(conflicts, ensure_ascii=False)}",
        db=db,
        active_provider=synth_prov,
        required_keys=["traits"],
        timeout_s=20.0,
    )
    synth_route = str(synth_res.get("route_source") or "local_deterministic")
    synth_live = bool(synth_res.get("ok") and isinstance(synth_res.get("data"), dict) and synth_route.startswith(("official_cli:", "litellm:", "local_llm:")))
    if synth_live and isinstance(synth_res["data"].get("traits"), list) and synth_res["data"]["traits"]:
        existing_texts = {str(t.get("trait") or "").strip() for t in traits}
        for item in synth_res["data"]["traits"][:16]:
            if isinstance(item, dict) and (t_txt := str(item.get("trait") or "").strip()) and t_txt not in existing_texts:
                traits.append({
                    "source_reference_id": str(item.get("source_ref") or (req.reference_analysis_ids[0] if req.reference_analysis_ids else "ref-abstract")),
                    "source_sha256": canonical_sha256({"trait": t_txt, "refs": req.reference_analysis_ids}),
                    "timebase": "24/1",
                    "start_tick": 0,
                    "end_tick": 72,
                    "beat_role": str(item.get("beat_role") or "synthesized_pattern"),
                    "trait": t_txt,
                    "transfer_rule": "abstract_only",
                    "weight": float(item.get("weight") or 0.8),
                    "permission_receipt": "recipe_synthesizer_abstract_only",
                })
                existing_texts.add(t_txt)
        for c_item in synth_res["data"].get("conflicts") or []:
            if isinstance(c_item, dict):
                c_txt = f"{c_item.get('axis') or '节奏/风格'}冲突：{c_item.get('description') or ''}（建议：{c_item.get('resolution') or '统一以核心主线为准'}）"
            else:
                c_txt = str(c_item or "").strip()
            if c_txt and c_txt not in conflicts:
                conflicts.append(c_txt)

    rec = RecipeModel(
        project_id=req.project_id,
        revision=req.revision,
        analysis_revision_ids=req.reference_analysis_ids or ["anl-1"],
        traits=traits,
        conflicts=conflicts,
        originality_constraints=["严禁复制他人台词/肖像/音乐/原镜头画面，仅迁移抽象叙事结构与节奏配方"],
        provenance={
            "engine": "rea_video+hypit_svml",
            "fused_references": len(req.reference_analysis_ids),
            "recipe_synthesizer": {
                "agent_role": "recipe_synthesizer",
                "mode": "live_llm" if synth_live else "local_template_fallback",
                "route_source": synth_route,
                "loaded_skills": list(synth_res.get("loaded_skills") or []),
            },
        },
    )
    db.add(rec)
    db.commit()
    return {"recipe_id": rec.id, "revision": rec.revision, "traits": rec.traits, "conflicts": rec.conflicts, "provenance": rec.provenance}


# 73. GET /api/v3/recipes/{recipe_id}
@router.get("/recipes/{recipe_id}")
def get_recipe(recipe_id: str, db: Session = Depends(get_db)):
    rec = db.get(RecipeModel, recipe_id)
    if not rec:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "配方不存在"})
    return {
        "recipe_id": rec.id,
        "revision": rec.revision,
        "analysis_revision_ids": rec.analysis_revision_ids,
        "traits": rec.traits,
        "conflicts": rec.conflicts,
        "originality_constraints": rec.originality_constraints,
        "provenance": rec.provenance,
    }


# 74. POST /api/v3/recipes/{recipe_id}/commands
class RecipeCmdReq(BaseModel):
    expected_revision: int
    traits: list[dict[str, Any]] | None = None
    originality_constraints: list[str] | None = None


@router.post("/recipes/{recipe_id}/commands")
def recipe_commands(recipe_id: str, req: RecipeCmdReq, db: Session = Depends(get_db)):
    rec = db.get(RecipeModel, recipe_id)
    if not rec:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "配方不存在"})
    if req.expected_revision != rec.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "配方版本冲突"})
    if req.traits is not None:
        rec.traits = req.traits
    if req.originality_constraints is not None:
        rec.originality_constraints = req.originality_constraints
    rec.revision += 1
    db.commit()
    return {"recipe_id": rec.id, "revision": rec.revision, "traits": rec.traits}


# 74b. POST /api/v3/recipes/{recipe_id}/sync-aux
@router.post("/recipes/{recipe_id}/sync-aux")
def sync_recipe_aux_api(recipe_id: str, db: Session = Depends(get_db)):
    rec = db.get(RecipeModel, recipe_id)
    if not rec:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "配方不存在"})
    res = sync_recipe_with_latest_aux_results(db, rec)
    db.commit()
    return res


# 75. POST /api/v3/recipes/{recipe_id}/adapt
class RecipeAdaptReq(BaseModel):
    target_market: str = "US"
    language: str = "en-US"
    audience: str = "18-35 drama fans"
    goal: str = "completion_rate"
    mode: str = "localize"
    constraints: list[str] = Field(default_factory=list)
    consent_id: str | None = None
    seconds: float = 60.0
    aspect: str = "9:16"
    user_story_brief: str = ""
    new_theme_or_product: str = ""
    new_world_setting: str = ""
    new_characters_hint: str = ""
    reconstruct_axes: list[str] = Field(default_factory=list)
    rewrite_depth: str = "deep_reconstruct"
    preserve_elements: list[str] = Field(default_factory=list)
    auto_rewrite_on_reskin: bool = True


@router.post("/recipes/{recipe_id}/adapt")
def adapt_recipe(recipe_id: str, req: RecipeAdaptReq, db: Session = Depends(get_db)):
    rec = db.get(RecipeModel, recipe_id)
    if not rec:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "配方不存在"})
    core_brief = {
        "recipe_id": rec.id,
        "recipe_revision": rec.revision,
        "target_market": req.target_market,
        "target_language": req.language,
        "platform": "Shorts/Reels/TikTok",
        "audience_description": req.audience,
        "market_evidence_ids": [],
        "mode": req.mode,
        "seconds": req.seconds,
        "aspect": req.aspect,
        "goal": req.goal,
        "constraints": req.constraints,
        "excluded_assets": [],
        "consent_id": req.consent_id,
    }
    errs = validate_domain_def("AdaptationBrief", core_brief)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    brief = {
        **core_brief,
        "user_story_brief": req.user_story_brief,
        "new_theme_or_product": req.new_theme_or_product,
        "new_world_setting": req.new_world_setting,
        "new_characters_hint": req.new_characters_hint,
        "reconstruct_axes": list(req.reconstruct_axes or []),
        "rewrite_depth": req.rewrite_depth,
        "preserve_elements": list(req.preserve_elements or []),
        "auto_rewrite_on_reskin": bool(req.auto_rewrite_on_reskin),
    }

    adapt_id = str(uuid.uuid4())
    active_dict = resolve_active_cognition_provider(db, role="adaptation")
    src_texts: list[str] = []
    src_dhashes: list[str] = []
    src_audio: dict[str, Any] | None = None
    for ref_id in rec.analysis_revision_ids or []:
        r_obj = db.get(ReferenceModel, ref_id)
        if r_obj:
            adapt_action = req.mode if req.mode in {"remake", "authorized_full_remake", "dubbing", "pure_dubbing_localize", "dubbing_localize"} else "adapt"
            _guard_reference_permission(r_obj.permission, adapt_action, revoked=is_reference_revoked(r_obj))
        if r_obj and isinstance(r_obj.analysis_data, dict):
            src_texts.extend(str(e.get("text", "")) for e in (r_obj.analysis_data.get("evidence") or []) if e.get("kind") != "unknown")
            for sh_item in (r_obj.analysis_data.get("shots") or []):
                if isinstance(sh_item, dict):
                    src_texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in (sh_item.get("asr_lines") or []) if ln)
                    src_texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in (sh_item.get("ocr_lines") or []) if ln)
            src_dhashes.extend(r_obj.analysis_data.get("keyframe_dhashes") or [])
            if not src_audio and r_obj.analysis_data.get("audio_features"):
                src_audio = r_obj.analysis_data["audio_features"]
    adapted = run_deep_viral_adaptation(rec.traits or [], src_texts, brief, active_provider=active_dict, source_dhashes=src_dhashes, source_audio=src_audio, db=db)
    script = {
        "script_id": f"scr-{adapt_id[:8]}",
        "revision": 1,
        "brief_id": adapt_id,
        "title": adapted["title"],
        "logline": adapted["logline"],
        "world_bible": adapted["world_bible"],
        "reconstruction_matrix": adapted["reconstruction_matrix"],
        "characters": adapted["characters"],
        "cultural_notes": adapted["cultural_notes"],
        "scenes": adapted["scenes"],
        "source_evidence_ids": rec.analysis_revision_ids,
        "inferred_claims": [f"route={adapted['route_source']}", f"skills={','.join(adapted['skill_refs'])}"],
        "cta": adapted["cta"],
        "adaptation_status": adapted["adaptation_status"],
        "anti_reskin_audit": adapted["anti_reskin_audit"],
        "auto_rewritten": adapted["auto_rewritten"],
        **({"handoff_envelope": adapted["handoff_envelope"]} if adapted.get("handoff_envelope") else {}),
    }
    sim = adapted["similarity"]
    qa_state = resolve_adaptation_qa_state(sim, script, adapted.get("adaptation_status"))
    adapt = AdaptationModel(
        id=adapt_id,
        recipe_id=rec.id,
        project_id=rec.project_id,
        brief={
            **brief,
            "originality_similarity": sim,
            "anti_reskin_audit": adapted["anti_reskin_audit"],
            "auto_rewritten": adapted["auto_rewritten"],
            "route_source": adapted["route_source"],
            "constraint_directives": adapted.get("constraint_directives") or {},
        },
        script=script,
        alternatives=adapted["alternatives"],
        qa_state=qa_state,
    )
    db.add(adapt)
    db.commit()
    return {
        "adaptation_id": adapt.id,
        "run_id": f"adp-{adapt.id[:8]}",
        "title": adapted["title"],
        "world_bible": adapted["world_bible"],
        "reconstruction_matrix": adapted["reconstruction_matrix"],
        "characters": adapted["characters"],
        "cultural_notes": adapted["cultural_notes"],
        "anti_reskin_audit": adapted["anti_reskin_audit"],
        "auto_rewritten": adapted["auto_rewritten"],
        "adaptation_status": adapted["adaptation_status"],
        **({"handoff_envelope": adapted["handoff_envelope"]} if adapted.get("handoff_envelope") else {}),
        "script": adapt.script,
        "alternatives": adapt.alternatives,
        "originality_similarity": sim,
        "route_source": adapted["route_source"],
        "QA_state": adapt.qa_state,
    }


# 76. GET /api/v3/adaptations/{adaptation_id}
@router.get("/adaptations/{adaptation_id}")
def get_adaptation(adaptation_id: str, db: Session = Depends(get_db)):
    adapt = db.get(AdaptationModel, adaptation_id)
    if not adapt:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "改编方案不存在"})
    return {
        "adaptation_id": adapt.id,
        "revision": adapt.revision,
        "brief": adapt.brief,
        "script": adapt.script,
        "approved_revision": adapt.approved_revision,
        "status": adapt.status,
        "QA_state": adapt.qa_state,
    }


def _recompute_adaptation_originality(db: Session, adapt: AdaptationModel) -> dict[str, Any]:
    rec = db.get(RecipeModel, adapt.recipe_id) if adapt.recipe_id else None
    src_texts: list[str] = []
    src_dhashes: list[str] = []
    src_audio: dict[str, Any] | None = None
    for ref_id in ((rec.analysis_revision_ids or []) if rec else []):
        r_obj = db.get(ReferenceModel, ref_id)
        if r_obj and isinstance(r_obj.analysis_data, dict):
            src_texts.extend(str(e.get("text", "")) for e in (r_obj.analysis_data.get("evidence") or []) if isinstance(e, dict) and e.get("kind") != "unknown")
            for sh_item in (r_obj.analysis_data.get("shots") or []):
                if isinstance(sh_item, dict):
                    src_texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in (sh_item.get("asr_lines") or []) if ln)
                    src_texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in (sh_item.get("ocr_lines") or []) if ln)
            src_dhashes.extend(r_obj.analysis_data.get("keyframe_dhashes") or [])
            if not src_audio and r_obj.analysis_data.get("audio_features"):
                src_audio = r_obj.analysis_data["audio_features"]
    script = adapt.script if isinstance(adapt.script, dict) else {}
    scenes = [s for s in (script.get("scenes") or []) if isinstance(s, dict)]
    logline = str(script.get("logline") or "")
    adapted_core = (
        [str(line) for sc in scenes for line in (sc.get("dialogue") or []) if str(line or "").strip()]
        + [str(sc.get("new_story_beat") or "") for sc in scenes if sc.get("new_story_beat") and not sc.get("needs_localization_handoff")]
    )
    adapted_lines = adapted_core + ([logline] if (adapted_core and logline) else [])
    sim = check_multimodal_originality(
        src_texts,
        adapted_lines,
        source_beats=[" ".join(str(t.get(k) or "").strip() for k in ("beat_role", "trait") if str(t.get(k) or "").strip()) for t in ((rec.traits or []) if rec else []) if isinstance(t, dict)],
        adapted_beats=[" ".join(str(s.get(k) or "").strip() for k in ("beat_role", "purpose", "new_story_beat") if str(s.get(k) or "").strip()) for s in scenes],
        source_dhashes=src_dhashes,
        source_audio=src_audio,
        required_dimensions=("text_tfidf", "plot_structure"),
        reconstruction_matrix=script.get("reconstruction_matrix"),
    )
    adapt.qa_state = resolve_adaptation_qa_state(sim, script)
    adapt.brief = {**(adapt.brief or {}), "originality_similarity": sim, "anti_reskin_audit": (sim.get("dimensions") or {}).get("anti_reskin")}
    flag_modified(adapt, "brief")
    return sim


# 77. POST /api/v3/adaptations/{adaptation_id}/commands
class AdaptCmdReq(BaseModel):
    expected_revision: int
    script: dict[str, Any] | None = None


@router.post("/adaptations/{adaptation_id}/commands")
def adaptation_commands(adaptation_id: str, req: AdaptCmdReq, db: Session = Depends(get_db)):
    adapt = db.get(AdaptationModel, adaptation_id)
    if not adapt:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "改编方案不存在"})
    if req.expected_revision != adapt.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "改编版本冲突"})
    sim: dict[str, Any] | None = None
    if req.script:
        adapt.script = req.script
        flag_modified(adapt, "script")
        sim = _recompute_adaptation_originality(db, adapt)
    adapt.revision += 1
    db.commit()
    return {
        "adaptation_id": adapt.id,
        "revision": adapt.revision,
        "QA_state": adapt.qa_state,
        "originality_similarity": sim if sim is not None else (adapt.brief or {}).get("originality_similarity"),
        "invalidated_nodes": ["production_preview", "video_gen"],
    }


# 77b. POST /api/v3/adaptations/{adaptation_id}/rewrite-scene
class AdaptRewriteSceneReq(BaseModel):
    scene_index: int = 0
    instruction: str
    preserve_beat_role: bool = True


@router.post("/adaptations/{adaptation_id}/rewrite-scene")
def rewrite_adaptation_scene_api(adaptation_id: str, req: AdaptRewriteSceneReq, db: Session = Depends(get_db)):
    adapt = db.get(AdaptationModel, adaptation_id)
    if not adapt:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "改编方案不存在"})
    instr = str(req.instruction or "").strip()
    if not instr:
        raise HTTPException(status_code=422, detail={"code": "empty_instruction", "message": "单场重写指令不能为空"})
    active_dict = resolve_active_cognition_provider(db, role="adaptation")
    try:
        res = rewrite_single_adaptation_scene(db, adapt, req.scene_index, instr, preserve_beat_role=req.preserve_beat_role, active_provider=active_dict)
    except (IndexError, ValueError) as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_scene_index", "message": str(exc)}) from exc
    db.commit()
    return res


# 77c. POST /api/v3/adaptations/{adaptation_id}/promote-project
class AdaptPromoteProjectReq(BaseModel):
    target_mode: str = "guided"
    title: str | None = None


@router.post("/adaptations/{adaptation_id}/promote-project")
def promote_adaptation_project_api(adaptation_id: str, req: AdaptPromoteProjectReq, db: Session = Depends(get_db)):
    adapt = db.get(AdaptationModel, adaptation_id)
    if not adapt:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "改编方案不存在"})
    res = promote_adaptation_to_project(db, adapt, target_mode=req.target_mode, title=req.title)
    db.commit()
    return res


# 78. POST /api/v3/adaptations/{adaptation_id}/approve
class AdaptApproveReq(BaseModel):
    revision: int
    approval_scope: str = "full_script"
    exclusions: list[str] = Field(default_factory=list)
    budget: dict[str, Any] = Field(default_factory=lambda: {"max_variants": 4, "max_generation_seconds": 300})
    override_originality_warning: bool = False


@router.post("/adaptations/{adaptation_id}/approve")
def approve_adaptation(adaptation_id: str, req: AdaptApproveReq, db: Session = Depends(get_db)):
    adapt = db.get(AdaptationModel, adaptation_id)
    if not adapt:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "改编方案不存在"})
    if req.revision != adapt.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "批准版本与当前版本不符"})
    if adapt.qa_state == "SIMILARITY_WARNING_REQUIRES_REWRITE" and not req.override_originality_warning:
        raise HTTPException(
            status_code=422,
            detail={"code": "BLOCKED_SIMILARITY", "message": "原创查重存在高相似预警，请先修改主线/分场台词复查通过后再批准投产"},
        )
    adapt.approved_revision = req.revision
    adapt.status = "approved"
    adapt.workflow_draft_id = f"wfd-{adapt.id[:8]}"
    exclusions = [str(x).strip() for x in (req.exclusions or []) if str(x).strip()]
    brief_upd = {
        **(adapt.brief or {}),
        "approval_scope": req.approval_scope,
        "exclusions": exclusions,
        "excluded_assets": list(dict.fromkeys([*((adapt.brief or {}).get("excluded_assets") or []), *exclusions])),
        "budget": dict(req.budget or {}),
        "approved_budget": dict(req.budget or {}),
    }
    if req.override_originality_warning:
        brief_upd["originality_override_logged_at"] = datetime.now(timezone.utc).isoformat()
    adapt.brief = brief_upd
    flag_modified(adapt, "brief")
    db.commit()
    return {
        "approved_revision": adapt.approved_revision,
        "workflow_draft_id": adapt.workflow_draft_id,
        "approval_scope": req.approval_scope,
        "exclusions": exclusions,
        "budget": dict(req.budget or {}),
    }


# 79. POST /api/v3/production/preview
class ProductionPreviewReq(BaseModel):
    workflow_draft_id: str
    project_id: str = "default"
    variant_factors: dict[str, list[Any]] = Field(default_factory=dict)
    quantity: int = 2
    budget: dict[str, Any] = Field(default_factory=lambda: {"max_generation_seconds": 1800, "max_retries": 3})


@router.post("/production/preview")
def preview_production(req: ProductionPreviewReq, db: Session = Depends(get_db)):
    adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == req.workflow_draft_id))
    adapt_brief = (adapt.brief or {}) if adapt else {}
    exclusions = [str(x).strip() for x in (adapt_brief.get("exclusions") or []) if str(x).strip()]
    excl_set = set(exclusions)
    scenes = (adapt.script or {}).get("scenes") if adapt else None
    if scenes and excl_set:
        filtered_scenes = []
        for sc in scenes:
            if not isinstance(sc, dict) or str(sc.get("scene_id") or "") in excl_set:
                continue
            sc_copy = dict(sc)
            if sc_copy.get("bound_ref_asset_ids"):
                sc_copy["bound_ref_asset_ids"] = [a for a in sc_copy["bound_ref_asset_ids"] if str(a) not in excl_set]
            if sc_copy.get("bound_ref_pack_ids"):
                sc_copy["bound_ref_pack_ids"] = [p for p in sc_copy["bound_ref_pack_ids"] if str(p) not in excl_set]
            filtered_scenes.append(sc_copy)
        if not filtered_scenes:
            raise HTTPException(status_code=422, detail={"code": "all_scenes_excluded", "message": "批准排除项已排除所有场次，无法生成生产预览"})
        scenes = filtered_scenes
    eff_factors: dict[str, list[Any]] = {}
    for fk, fvals in (req.variant_factors or {}).items():
        kept = [v for v in fvals if str(v) not in excl_set and f"{fk}={v}" not in excl_set]
        if kept:
            eff_factors[fk] = kept
    eff_budget = {**(adapt_brief.get("approved_budget") or adapt_brief.get("budget") or {}), **(req.budget or {})}
    src_lang = str(adapt_brief.get("target_language") or "en-US") if adapt else "zh-CN"
    aspect = str(adapt_brief.get("aspect") or "9:16") if adapt else "9:16"
    res_mode = str(eff_budget.get("generation_resolution_mode") or "fast_draft_then_upscale")
    from adapters.agent_registry import run_specialist_agent

    ab_prov = resolve_active_cognition_provider(db, role="ab_variant_strategist")
    ab_res = run_specialist_agent(
        "ab_variant_strategist",
        f"画幅：{aspect}；源语言：{src_lang}；计划变体数：{req.quantity}；现有因子：{json.dumps(eff_factors, ensure_ascii=False)}；预算：{json.dumps(eff_budget, ensure_ascii=False)}；分场数：{len(scenes or [])}",
        db=db,
        active_provider=ab_prov,
        required_keys=["variant_factors"],
        timeout_s=20.0,
    )
    ab_route = str(ab_res.get("route_source") or "local_deterministic")
    ab_live = bool(ab_res.get("ok") and isinstance(ab_res.get("data"), dict) and ab_route.startswith(("official_cli:", "litellm:", "local_llm:")))
    if ab_live and not eff_factors and isinstance(ab_res["data"].get("variant_factors"), dict):
        for fk, fvals in ab_res["data"]["variant_factors"].items():
            if isinstance(fvals, list):
                kept = [v for v in fvals if str(v) not in excl_set and f"{fk}={v}" not in excl_set]
                if kept:
                    eff_factors[str(fk)] = kept

    sub_prov = resolve_active_cognition_provider(db, role="subtitle_localization_editor")
    variants, reuse_ratio = expand_svml_variants(
        req.workflow_draft_id,
        eff_factors,
        req.quantity,
        scenes=scenes,
        source_language=src_lang,
        aspect=aspect,
        persist_root=settings.resolved_data_dir() / "hypit_runs" / req.workflow_draft_id,
        active_provider=sub_prov,
    )
    variant_strategy = {
        "agent_role": "ab_variant_strategist",
        "mode": "live_llm" if ab_live else "local_template_fallback",
        "route_source": ab_route,
        "recommended_factors": (ab_res["data"].get("variant_factors") if ab_live else eff_factors) or {"hook": ["visual_mystery"], "ending": ["cliffhanger_cta"]},
        "shared_scene_indices": list((ab_res["data"].get("shared_scene_indices") if ab_live else None) or ([1] if len(scenes or []) >= 3 else [])),
        "estimated_reuse_ratio": float((ab_res["data"].get("estimated_reuse_ratio") if ab_live else None) or reuse_ratio),
        "rationale": str((ab_res["data"].get("rationale") if ab_live else "") or "共享中段核心镜底片，优先在开场 3 秒钩子与结尾转化位做正交 A/B 变体，在显卡预算内放大批量产能。"),
    }
    cost_est = estimate_plan_gpu_cost(db, variants, aspect=aspect, resolution_mode=res_mode)
    online_v = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    cost_est["pool"] = f"video ({len(online_v)} online)" if online_v else "video (0 online · waiting worker)"
    cost_est["variant_strategy"] = variant_strategy
    if exclusions:
        cost_est["applied_exclusions"] = exclusions
    plan = ProductionPlanModel(
        workflow_draft_id=req.workflow_draft_id,
        project_id=req.project_id,
        variant_factors=eff_factors,
        variants=variants,
        budget=eff_budget,
        cost_estimate=cost_est,
    )
    db.add(plan)
    db.commit()
    return {
        "plan_id": plan.id,
        "cost_estimate": plan.cost_estimate,
        "variants": variants,
        "variant_strategy": variant_strategy,
        "applied_exclusions": exclusions,
        "reuse": {"shared_character_bible": True, "reuse_ratio": reuse_ratio, "svml_engine": "vendor/hypit"},
        "queue_forecast": "narralume-video-50xx",
        "required_approvals": ["creator_batch_approval"],
    }


# 80. POST /api/v3/production/runs
class ProductionRunReq(BaseModel):
    plan_id: str
    expected_revision: int = 1
    approval_id: str


@router.post("/production/runs")
def start_production_run(req: ProductionRunReq, db: Session = Depends(get_db)):
    plan = db.get(ProductionPlanModel, req.plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "批量生产计划不存在"})
    adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
    rec_for_plan = db.get(RecipeModel, adapt.recipe_id) if adapt else None
    if rec_for_plan:
        for ref_id in rec_for_plan.analysis_revision_ids or []:
            r_chk = db.get(ReferenceModel, ref_id)
            if r_chk and is_reference_revoked(r_chk):
                _guard_reference_permission(r_chk.permission, "production", revoked=True)
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    run = ProductionRunModel(plan_id=plan.id, project_id=plan.project_id, state="RUNNING" if workers else "WAITING_DEVICE", job_ids=[])
    db.add(run)
    db.flush()

    try:
        dispatched = dispatch_batch_factory_jobs(db, plan, run, req.approval_id)
    except ValueError as exc:
        db.rollback()
        raise HTTPException(status_code=422, detail={"code": "budget_exceeded", "message": str(exc)}) from exc
    job_ids = dispatched["job_ids"]
    ev = emit_event(db, "production.run.created", {"run_id": run.id, "job_ids": job_ids, "measured_reuse": dispatched["measured_reuse"]}, project_id=plan.project_id)
    db.commit()
    return {"run_id": run.id, "state": run.state, "job_ids": job_ids, "measured_reuse": dispatched["measured_reuse"], "event_cursor": ev.id}


def _rework_failed_production_slots(
    db: Session,
    run: ProductionRunModel,
    *,
    target_shot_ids: set[str] | None = None,
    force_fail_reason: str | None = None,
) -> list[str]:
    """Invoke `maybe_rework_production_slot` for failed/QC-failed unlocked slots and sync manifest job IDs."""
    locked_set = set(run.locked_shots or [])
    vault = _vault()
    reworked_new_ids: list[str] = []
    replaced_map: dict[str, str] = {}
    for jid in list(run.job_ids or []):
        job = db.get(JobModel, jid)
        if not job:
            continue
        jp = job.params or {}
        slot_refs = {str(jp.get(k) or "") for k in ("scene_id", "shot_id", "slot_key", "variant_id") if jp.get(k)}
        if locked_set and (slot_refs & locked_set):
            continue
        if target_shot_ids is not None and not (slot_refs & target_shot_ids):
            continue
        before_ids = list(run.job_ids or [])
        did_rework = maybe_rework_production_slot(db, run, job, vault)
        if not did_rework and force_fail_reason and job.state == "succeeded":
            prev_state, prev_wait = job.state, job.wait_reason
            job.state = "failed"
            job.wait_reason = force_fail_reason
            did_rework = maybe_rework_production_slot(db, run, job, vault)
            if not did_rework:
                job.state, job.wait_reason = prev_state, prev_wait
        if did_rework:
            after_ids = list(run.job_ids or [])
            new_id = next((x for x in after_ids if x not in before_ids), None)
            if new_id:
                reworked_new_ids.append(new_id)
                replaced_map[jid] = new_id
    if replaced_map:
        plan = db.get(ProductionPlanModel, run.plan_id)
        if plan and isinstance(plan.cost_estimate, dict) and plan.cost_estimate.get("variant_manifest"):
            manifest = [dict(vm) for vm in (plan.cost_estimate.get("variant_manifest") or [])]
            for vm in manifest:
                slots = [dict(s) for s in (vm.get("slots") or [])]
                for sl in slots:
                    if sl.get("video_job_id") in replaced_map:
                        sl["video_job_id"] = replaced_map[sl["video_job_id"]]
                    if sl.get("lipsync_job_id") in replaced_map:
                        sl["lipsync_job_id"] = replaced_map[sl["lipsync_job_id"]]
                vm["slots"] = slots
            plan.cost_estimate = {**plan.cost_estimate, "variant_manifest": manifest}
            flag_modified(plan, "cost_estimate")
    return reworked_new_ids


# 81. POST /api/v3/production/runs/{run_id}/commands
class ProdRunCmdReq(BaseModel):
    command: str  # pause | resume | cancel | retry | rework | lock-shot
    expected_revision: int | None = None
    shot_id: str | None = None


@router.post("/production/runs/{run_id}/commands")
def production_run_commands(run_id: str, req: ProdRunCmdReq, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    if req.expected_revision is not None and req.expected_revision != run.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "批次版本冲突"})
    touched_jobs = 0
    reworked_job_ids: list[str] = []
    if req.command == "pause":
        run.state = "WAITING_MANUAL"
        touched_jobs = control_run_child_jobs(db, list(run.job_ids or []), "pause", locked_shots=list(run.locked_shots or []))
    elif req.command == "cancel":
        run.state = "CANCELED"
        touched_jobs = control_run_child_jobs(db, list(run.job_ids or []), "cancel", locked_shots=list(run.locked_shots or []))
    elif req.command == "resume":
        workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
        run.state = "RUNNING" if workers else "WAITING_DEVICE"
        touched_jobs = control_run_child_jobs(db, list(run.job_ids or []), "resume", locked_shots=list(run.locked_shots or []))
    elif req.command in {"retry", "rework", "rework-failed"}:
        workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
        run.state = "RUNNING" if workers else "WAITING_DEVICE"
        if req.command == "retry":
            touched_jobs = control_run_child_jobs(db, list(run.job_ids or []), "retry", locked_shots=list(run.locked_shots or []))
        failed_shots = {str(f.get("shot_id")) for f in (run.quality_findings or []) if str(f.get("status") or "").upper() == "FAIL" and f.get("shot_id")}
        if req.shot_id:
            failed_shots.add(req.shot_id)
        if failed_shots or req.command in {"rework", "rework-failed"}:
            reworked_job_ids = _rework_failed_production_slots(db, run, target_shot_ids=failed_shots or None)
            touched_jobs += len(reworked_job_ids)
    elif req.command == "lock-shot" and req.shot_id:
        run.locked_shots = sorted(set([*(run.locked_shots or []), req.shot_id]))
    else:
        raise HTTPException(status_code=422, detail={"code": "invalid_command", "message": f"不支持指令: {req.command}"})
    run.revision += 1
    db.commit()
    return {"run_id": run.id, "state": run.state, "revision": run.revision, "locked_shots": run.locked_shots, "affected_jobs": touched_jobs, "reworked_job_ids": reworked_job_ids}


# 81b. POST /api/v3/production/runs/{run_id}/variants/{variant_id}/open-in-nle (X06-05 Unified NLE Bridge)
@router.post("/production/runs/{run_id}/variants/{variant_id}/open-in-nle")
def open_variant_in_unified_nle(run_id: str, variant_id: str, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    plan = db.get(ProductionPlanModel, run.plan_id)
    proj = db.get(ProjectModel, run.project_id)
    if not plan or not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "未找到对应工程或计划"})
    manifest = list((plan.cost_estimate or {}).get("variant_manifest") or [])
    vm = next((x for x in manifest if str(x.get("variant_id")) == variant_id), None)
    if not vm:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": f"未找到变体 {variant_id}"})
    v1_clips, t1_clips, a1_clips = [], [], []
    for idx, sl in enumerate(vm.get("slots") or [], start=1):
        lip_j = db.get(JobModel, sl["lipsync_job_id"]) if sl.get("lipsync_job_id") else None
        use_lip = bool(lip_j and lip_j.state == "succeeded" and lip_j.outputs)
        vj = lip_j if use_lip else (db.get(JobModel, sl["video_job_id"]) if sl.get("video_job_id") else None)
        real_v_aid = str(vj.outputs[0]) if (vj and vj.outputs) else ""
        v1_clips.append({
            "id": f"v1-{variant_id}-{idx}",
            "asset_id": real_v_aid,
            "label": f"{sl['scene_id']} · {str(sl.get('purpose') or '')[:24]}",
            "timeline_start_frame": int(sl.get("timeline_start_frame") or 0),
            "timeline_duration_frames": int(sl.get("timeline_duration_frames") or 96),
            "source_pts": 0,
            "effects": [],
            "transitions": [],
            "keyframes": [],
            **({"preview_url": f"/api/v1/assets/{real_v_aid}/content"} if real_v_aid else {"placeholder": True}),
            **({"lipsync_applied": True, "has_embedded_audio": True} if use_lip else {}),
        })
        if sl.get("subtitle_text"):
            t1_clips.append({"id": f"t1-{variant_id}-{idx}", "asset_id": f"sub-{idx}", "label": str(sl["subtitle_text"]), "text": str(sl["subtitle_text"]), "timeline_start_frame": int(sl.get("timeline_start_frame") or 0), "timeline_duration_frames": int(sl.get("timeline_duration_frames") or 96), "source_pts": 0, "effects": [], "transitions": [], "keyframes": []})
        if (not use_lip) and sl.get("tts_job_id") and (tj := db.get(JobModel, sl["tts_job_id"])) and tj.outputs:
            a1_clips.append({"id": f"a1-{variant_id}-{idx}", "kind": "audio.tts", "asset_id": tj.outputs[0], "preview_url": f"/api/v1/assets/{tj.outputs[0]}/content", "label": f"配音 {sl['scene_id']}", "timeline_start_frame": int(sl.get("timeline_start_frame") or 0), "timeline_duration_frames": int(sl.get("timeline_duration_frames") or 96), "source_pts": 0})
    existing = dict(proj.timeline_data or {})
    tracks = [
        {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "muted": False, "locked": False, "clips": []},
        {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "muted": False, "locked": False, "clips": v1_clips},
        {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "muted": False, "locked": False, "clips": t1_clips},
        {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "muted": False, "locked": False, "clips": a1_clips},
        {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "muted": False, "locked": False, "clips": next((t.get("clips") or [] for t in (existing.get("tracks") or []) if t.get("id") == "A2"), [])},
        {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "muted": False, "locked": False, "clips": next((t.get("clips") or [] for t in (existing.get("tracks") or []) if t.get("id") == "A3"), [])},
    ]
    new_tl = {**existing, "id": existing.get("id") or f"tl-{proj.id[:8]}", "fps": {"num": 24, "den": 1}, "active_variant_id": variant_id, "tracks": tracks}
    new_tl["render_hash"] = canonical_sha256(new_tl)
    proj.timeline_data = new_tl
    from ..helpers import record_revision

    rev = record_revision(db, proj, "viral.load_variant_timeline", {"variant_id": variant_id, "clips_loaded": len(v1_clips)})
    db.commit()
    return {"project_id": proj.id, "variant_id": variant_id, "timeline_revision": rev.id, "clips_loaded": len(v1_clips), "nle_route": f"/projects/{proj.id}/manual"}


# 82. GET /api/v3/production/runs/{run_id}/artifacts
@router.get("/production/runs/{run_id}/artifacts")
def get_production_artifacts(run_id: str, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    return {"run_id": run.id, "state": run.state, "artifacts": run.artifacts, "timeline_id": f"tl-{run.project_id[:8]}"}


# 83. GET /api/v3/production/runs/{run_id}/quality
@router.get("/production/runs/{run_id}/quality")
def get_production_quality(run_id: str, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    tech = [f for f in (run.quality_findings or []) if f.get("reviewer_kind") == "technical"]
    sem = [f for f in (run.quality_findings or []) if f.get("reviewer_kind") in {"ai_semantic", "human"}]
    failed = [f.get("shot_id") for f in (run.quality_findings or []) if f.get("status") == "FAIL"]
    return {
        "technical_checks": tech,
        "semantic_checks": sem,
        "failed_shots": failed,
        "artifacts": run.artifacts,
        "unreadable_reason": None if run.artifacts else "尚未生成最终视频工件（等待算力机执行完成）",
    }


# 84. POST /api/v3/production/runs/{run_id}/review
class ProdReviewReq(BaseModel):
    finding: dict[str, Any]
    approval_scope: str = "artifact"
    reviewer: str = "creator"
    auto_rework: bool = True


@router.post("/production/runs/{run_id}/review")
def post_production_review(run_id: str, req: ProdReviewReq, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    errs = validate_domain_def("QualityFinding", req.finding)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    run.quality_findings = [*(run.quality_findings or []), {**req.finding, "reviewer": req.reviewer, "approval_scope": req.approval_scope}]
    flag_modified(run, "quality_findings")
    reworked_job_ids: list[str] = []
    if req.auto_rework and str(req.finding.get("status") or "").upper() == "FAIL":
        sid = str(req.finding.get("shot_id") or "").strip()
        target_ids = {sid} if sid else None
        reworked_job_ids = _rework_failed_production_slots(
            db, run, target_shot_ids=target_ids, force_fail_reason=str(req.finding.get("detail") or "质检审片未通过自动返工"),
        )
    db.commit()
    return {
        "run_id": run.id,
        "recorded": True,
        "finding_count": len(run.quality_findings),
        "rework_dispatched": bool(reworked_job_ids),
        "reworked_job_ids": reworked_job_ids,
    }


def _update_recipe_feedback_learning(
    rec_model: RecipeModel,
    assigns: dict[str, Any],
    *,
    obs_views: float | None = None,
    obs_comp: float | None = None,
) -> None:
    prov = dict(rec_model.provenance or {})
    fl = dict(prov.get("feedback_learning") or {"observations": 0, "factor_scores": {}})
    fl["observations"] = int(fl.get("observations") or 0) + 1
    fscores = dict(fl.get("factor_scores") or {})
    effective_assigns = assigns or {"overall": "observed"}
    for fk, fv in effective_assigns.items():
        if fv in (None, ""):
            continue
        fkey = f"{fk}={fv}"
        cur = dict(fscores.get(fkey) or {"count": 0, "total_views": 0.0, "avg_views": 0.0})
        cur["count"] = int(cur.get("count") or 0) + 1
        if isinstance(obs_views, (int, float)):
            cur["views_count"] = int(cur.get("views_count") or (cur["count"] - 1)) + 1
            cur["total_views"] = round(float(cur.get("total_views") or 0.0) + float(obs_views), 2)
            cur["avg_views"] = round(cur["total_views"] / max(1, cur["views_count"]), 2)
        if isinstance(obs_comp, (int, float)):
            cur["completion_count"] = int(cur.get("completion_count") or 0) + 1
            cur["total_completion_rate_pct"] = round(float(cur.get("total_completion_rate_pct") or 0.0) + float(obs_comp), 2)
            cur["avg_completion_rate_pct"] = round(cur["total_completion_rate_pct"] / max(1, cur["completion_count"]), 2)
        fscores[fkey] = cur
    fl["factor_scores"] = fscores
    fl["last_feedback_at"] = datetime.now(timezone.utc).isoformat()
    fl["top_performing_factors"] = sorted(
        [
            {
                "factor": k,
                "avg_views": v.get("avg_views", 0.0),
                **({"avg_completion_rate_pct": v["avg_completion_rate_pct"]} if "avg_completion_rate_pct" in v else {}),
                "count": v["count"],
            }
            for k, v in fscores.items()
        ],
        key=lambda x: (float(x.get("avg_views") or 0.0), float(x.get("avg_completion_rate_pct") or 0.0)),
        reverse=True,
    )[:5]
    prov["feedback_learning"] = fl
    rec_model.provenance = prov
    flag_modified(rec_model, "provenance")
    rec_model.revision = int(rec_model.revision or 1) + 1


def sync_publish_snapshot_feedback(db: Session, mon: Any, snap: dict[str, Any]) -> dict[str, Any]:
    """Automatically roll fresh PublishMonitor views/completion_rate into ProductionRun.feedback_records & Recipe.provenance."""
    obs_views = _safe_int(snap.get("views"))
    obs_comp = _safe_float(snap.get("completion_rate_pct") if snap.get("completion_rate_pct") is not None else snap.get("completion_rate"))
    if obs_views is None and obs_comp is None:
        return {"synced": False}
    metrics = {
        k: v
        for k, v in (
            ("views", obs_views),
            ("likes", _safe_int(snap.get("likes"))),
            ("comments", _safe_int(snap.get("comments"))),
            ("shares", _safe_int(snap.get("shares"))),
            ("retention_3s_pct", _safe_float(snap.get("retention_3s_pct"))),
            ("completion_rate_pct", obs_comp),
        )
        if v is not None
    }
    prun = db.get(ProductionRunModel, mon.run_id) if getattr(mon, "run_id", None) else None
    plan = db.get(ProductionPlanModel, prun.plan_id) if prun else None
    run_updated = False
    if prun is not None:
        rec_entry = {
            "feedback_id": f"pmfb-{uuid.uuid4().hex[:10]}",
            "monitor_id": mon.id,
            "publication_id": str(mon.video_id or mon.id),
            "artifact_sha256": hashlib.sha256(f"{mon.id}:{mon.variant_id or ''}".encode("utf-8")).hexdigest(),
            "variant_id": str(mon.variant_id or "v001"),
            "source_receipt": f"publish_monitor:{snap.get('source') or 'snapshot'}",
            "observed_at": str(snap.get("observed_at") or datetime.now(timezone.utc).isoformat()),
            "exposure_hours": 0.0,
            "paid_promotion": None,
            "metrics": metrics,
            "data_class": "actual",
        }
        prun.feedback_records = [*(prun.feedback_records or []), rec_entry]
        flag_modified(prun, "feedback_records")
        run_updated = True
    rec_model = db.get(RecipeModel, mon.recipe_id) if getattr(mon, "recipe_id", None) else None
    if rec_model is None and plan is not None:
        adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
        rec_model = db.get(RecipeModel, adapt.recipe_id) if adapt else None
    recipe_updated = False
    if rec_model is not None:
        assigns: dict[str, Any] = {}
        if plan and mon.variant_id:
            matched_var = next((v for v in (plan.variants or []) if v.get("variant_id") == mon.variant_id), None)
            assigns.update((matched_var or {}).get("assignments") or {})
        if mon.hook_label and "hook" not in assigns:
            assigns["hook"] = mon.hook_label
        if mon.market and "market" not in assigns:
            assigns["market"] = mon.market
        if mon.platform and "platform" not in assigns:
            assigns["platform"] = mon.platform
        _update_recipe_feedback_learning(rec_model, assigns, obs_views=obs_views, obs_comp=obs_comp)
        recipe_updated = True
    return {"synced": run_updated or recipe_updated, "run_updated": run_updated, "recipe_updated": recipe_updated}


# 85. POST /api/v3/production/runs/{run_id}/feedback
class ProdFeedbackReq(BaseModel):
    publication_id: str
    artifact_id: str
    actual_metric_snapshot: dict[str, Any]
    source: str
    variant_id: str = "v001"
    exposure_hours: float = 24.0
    paid_promotion: bool | None = None
    data_class: str = "actual"
    predicted_views: float | None = None


@router.post("/production/runs/{run_id}/feedback")
def post_production_feedback(run_id: str, req: ProdFeedbackReq, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    art_hash = hashlib.sha256(req.artifact_id.encode("utf-8")).hexdigest()
    clean_metrics: dict[str, int | None] = {}
    extra_source_tags: list[str] = []
    for mk, mv in (req.actual_metric_snapshot or {}).items():
        if mv is None:
            clean_metrics[str(mk)] = None
        elif isinstance(mv, bool):
            clean_metrics[str(mk)] = int(mv)
        elif isinstance(mv, (int, float)):
            clean_metrics[str(mk)] = int(round(mv))
        elif isinstance(mv, str):
            s_val = mv.strip()
            if s_val.replace(".", "", 1).isdigit():
                clean_metrics[str(mk)] = int(round(float(s_val)))
            elif s_val:
                extra_source_tags.append(f"{mk}={s_val}")
    source_receipt = f"{req.source} ({', '.join(extra_source_tags)})" if extra_source_tags else req.source
    record = {
        "publication_id": req.publication_id,
        "artifact_sha256": art_hash,
        "variant_id": req.variant_id,
        "source_receipt": source_receipt,
        "observed_at": datetime.now(timezone.utc).isoformat(),
        "exposure_hours": req.exposure_hours,
        "paid_promotion": req.paid_promotion,
        "metrics": clean_metrics,
        "data_class": req.data_class,
    }
    errs = validate_domain_def("Feedback", record)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    fb_id = str(uuid.uuid4())
    stored_rec = {"feedback_id": fb_id, **record, **({"predicted_views": req.predicted_views} if req.predicted_views is not None else {})}
    run.feedback_records = [*(run.feedback_records or []), stored_rec]

    # Real commercial feedback loop: update parent RecipeModel's factor performance weights from observed publication metrics!
    recipe_updated = False
    updated_recipe_id: str | None = None
    plan = db.get(ProductionPlanModel, run.plan_id)
    if plan:
        adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
        rec_model = db.get(RecipeModel, adapt.recipe_id) if adapt else None
        if rec_model:
            matched_var = next((v for v in (plan.variants or []) if v.get("variant_id") == req.variant_id), None)
            assigns = dict((matched_var or {}).get("assignments") or {})
            obs_views = _safe_float(req.actual_metric_snapshot.get("views"))
            obs_comp = _safe_float(
                req.actual_metric_snapshot.get("completion_rate_pct")
                if req.actual_metric_snapshot.get("completion_rate_pct") is not None
                else req.actual_metric_snapshot.get("completion_rate")
            )
            _update_recipe_feedback_learning(rec_model, assigns, obs_views=obs_views, obs_comp=obs_comp)
            recipe_updated = True
            updated_recipe_id = rec_model.id

    db.commit()
    return {
        "feedback_id": fb_id,
        "flags": ["verified_feedback_schema", *(["recipe_weights_updated"] if recipe_updated else [])],
        "matched_variant": req.variant_id,
        "recipe_updated": recipe_updated,
        "updated_recipe_id": updated_recipe_id,
    }


def _run_growth_retrospective(
    db: Session,
    *,
    observations: list[dict[str, Any]],
    monitors_summary: dict[str, Any] | None = None,
    recipe_learning: dict[str, Any] | None = None,
) -> dict[str, Any]:
    from adapters.agent_registry import run_specialist_agent

    ga_prov = resolve_active_cognition_provider(db, role="performance_growth_analyst")
    obs_brief = [
        {"variant": o.get("variant_id"), "metrics": o.get("metrics"), "exposure_hours": o.get("exposure_hours"), "paid_promotion": o.get("paid_promotion"), "predicted_views": o.get("predicted_views")}
        for o in (observations or [])[:20]
        if isinstance(o, dict)
    ]
    ga_res = run_specialist_agent(
        "performance_growth_analyst",
        f"发布回流观测样本数：{len(obs_brief)}\n观测数据：{json.dumps(obs_brief, ensure_ascii=False)[:2000]}\n巡检汇总：{json.dumps(monitors_summary or {}, ensure_ascii=False)[:800]}\n配方历史因子权重：{json.dumps(recipe_learning or {}, ensure_ascii=False)[:800]}",
        db=db,
        active_provider=ga_prov,
        required_keys=["top_winning_factors", "next_iteration_actions"],
        timeout_s=20.0,
    )
    ga_route = str(ga_res.get("route_source") or "local_statistical_fallback")
    ga_live = bool(ga_res.get("ok") and isinstance(ga_res.get("data"), dict) and ga_route.startswith(("official_cli:", "litellm:", "local_llm:")))
    if ga_live:
        d = ga_res["data"]
        return {
            "agent_role": "performance_growth_analyst",
            "mode": "live_llm",
            "route_source": ga_route,
            "top_winning_factors": list(d.get("top_winning_factors") or []),
            "underperforming_factors": list(d.get("underperforming_factors") or []),
            "prediction_error_diagnosis": str(d.get("prediction_error_diagnosis") or ""),
            "next_iteration_actions": list(d.get("next_iteration_actions") or []),
            "summary": str(d.get("summary") or d.get("prediction_error_diagnosis") or "已完成发布回流归因与下一轮变体复盘。"),
        }
    top_factors = [str(f.get("factor")) for f in ((recipe_learning or {}).get("top_performing_factors") or []) if isinstance(f, dict) and f.get("factor")]
    if not top_factors and obs_brief:
        ranked = sorted(obs_brief, key=lambda x: float(((x.get("metrics") or {}).get("views") or 0)), reverse=True)
        top_factors = [f"变体 {r.get('variant') or 'v001'}（实测播放 {(r.get('metrics') or {}).get('views') or 0}）" for r in ranked[:3]]
    breakout_n = int((monitors_summary or {}).get("breakout_count") or 0)
    stalled_n = int((monitors_summary or {}).get("stalled_count") or 0)
    actions = [
        "仅在同平台、同曝光窗口与同自然/投放条件下对照变体完播率与 3 秒留存，避免跨平台混算。",
        "优先放大高完播钩子因子并复用中段底片，淘汰低留存结尾引导。" if (obs_brief or top_factors) else "先回填至少 2 组真实发布 24h 播放与完播快照，以触发配方因子加权归因。",
    ]
    if stalled_n > 0:
        actions.append(f"当前有 {stalled_n} 条监控作品增速停滞，建议替换前 3 秒钩子画面并重做封面标题 A/B 测试。")
    return {
        "agent_role": "performance_growth_analyst",
        "mode": "local_template_fallback",
        "route_source": ga_route,
        "top_winning_factors": top_factors,
        "underperforming_factors": [],
        "prediction_error_diagnosis": f"基于 {len(obs_brief)} 条实测回流记录完成本地统计复盘（爆量 {breakout_n} 条、停滞 {stalled_n} 条）。",
        "next_iteration_actions": actions,
        "summary": f"已整理 {len(obs_brief)} 条发布回流记录并输出配方迭代建议；连接外接 AI 订阅后可解锁深度归因分析。",
    }


# 86. GET /api/v3/production/runs/{run_id}/feedback
@router.get("/production/runs/{run_id}/feedback")
def get_production_feedback(run_id: str, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    recipe_learning: dict[str, Any] | None = None
    plan = db.get(ProductionPlanModel, run.plan_id)
    if plan:
        adapt = db.scalar(select(AdaptationModel).where(AdaptationModel.workflow_draft_id == plan.workflow_draft_id))
        rec_m = db.get(RecipeModel, adapt.recipe_id) if adapt else None
        if rec_m and isinstance(rec_m.provenance, dict):
            recipe_learning = rec_m.provenance.get("feedback_learning")
    retro = _run_growth_retrospective(db, observations=list(run.feedback_records or []), recipe_learning=recipe_learning)
    return {
        "run_id": run.id,
        "observations": run.feedback_records or [],
        "unknown_fields_policy": "null",
        "growth_retrospective": retro,
    }


# 87. Global Multi-Platform Publish Viewership & Retention Monitor (YouTube / Douyin / TikTok / Bilibili / Reels / Vimeo)
class PublishMonitorCreateReq(BaseModel):
    url: str
    platform: str | None = None
    market: str = "US"
    title: str | None = None
    project_id: str | None = None
    run_id: str | None = None
    revision_id: str | None = None
    variant_id: str | None = None
    recipe_id: str | None = None
    hook_label: str | None = None
    auto_poll: bool = True
    poll_interval_minutes: int = 60
    initial_views: int | None = None
    initial_likes: int | None = None
    retention_3s_pct: float | None = None
    completion_rate_pct: float | None = None


class PublishMonitorSnapshotReq(BaseModel):
    views: int | None = None
    likes: int | None = None
    comments: int | None = None
    shares: int | None = None
    retention_3s_pct: float | None = None
    completion_rate_pct: float | None = None
    note: str = "创作者后台手工补录快照"


class PublishMonitorImportReq(BaseModel):
    rows: list[dict[str, Any]] = Field(default_factory=list)


def _rollup_monitors(items: list[dict[str, Any]]) -> dict[str, Any]:
    total_views = 0
    total_vph = 0.0
    breakout = 0
    stalled = 0
    needs_manual = 0
    for it in items:
        an = it.get("analytics") or {}
        if isinstance(an.get("latest_views"), int):
            total_views += an["latest_views"]
        if isinstance(an.get("views_per_hour"), (int, float)) and an["views_per_hour"] > 0:
            total_vph += float(an["views_per_hour"])
        lvl = str(an.get("alert_level") or "")
        if lvl == "breakout":
            breakout += 1
        elif lvl == "stalled":
            stalled += 1
        elif lvl == "needs_manual_stats":
            needs_manual += 1
    return {
        "total_monitored": len(items),
        "total_views": total_views,
        "combined_views_per_hour": round(total_vph, 1),
        "breakout_count": breakout,
        "stalled_count": stalled,
        "needs_manual_count": needs_manual,
    }


@router.get("/publish-monitors")
def list_publish_monitors_api(
    market: str | None = None,
    platform: str | None = None,
    limit: int = 200,
    offset: int = 0,
    db: Session = Depends(get_db),
):
    from adapters.publish_monitor import migrate_legacy_json_monitors, serialize_monitor_db, yt_dlp_available
    from ..config import settings as ctrl_settings
    from ..models import PublishMonitorModel

    if migrate_legacy_json_monitors(db, ctrl_settings.resolved_data_dir()):
        db.commit()
    q = select(PublishMonitorModel).order_by(desc(PublishMonitorModel.created_at))
    if market:
        q = q.where(PublishMonitorModel.market == market.upper())
    all_rows = db.scalars(q).all()
    if platform:
        all_rows = [r for r in all_rows if platform.lower() in str(r.platform or "").lower()]
    total_count = len(all_rows)
    safe_offset = max(0, int(offset))
    safe_limit = max(1, min(1000, int(limit)))
    page_rows = all_rows[safe_offset : safe_offset + safe_limit]
    items = [serialize_monitor_db(db, r) for r in page_rows]
    summary = _rollup_monitors(items)
    summary["total_monitored"] = total_count
    return {
        "items": items,
        "total": total_count,
        "limit": safe_limit,
        "offset": safe_offset,
        "has_more": (safe_offset + len(items)) < total_count,
        "summary": summary,
        "yt_dlp_available": yt_dlp_available(),
    }


@router.post("/publish-monitors")
def create_publish_monitor_api(req: PublishMonitorCreateReq, db: Session = Depends(get_db)):
    from adapters.publish_monitor import (
        append_snapshot_db,
        detect_platform_and_id,
        probe_published_video_metrics,
        serialize_monitor_db,
        validate_public_publish_url,
    )
    from ..models import PublishMonitorModel

    ok_url, reason = validate_public_publish_url(req.url)
    if not ok_url:
        raise HTTPException(status_code=422, detail={"code": "ssrf_target_blocked", "message": reason})
    platform, vid = detect_platform_and_id(req.url, req.platform)
    try:
        snap = probe_published_video_metrics(req.url, platform_hint=platform)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "ssrf_target_blocked", "message": str(exc)}) from exc
    if req.initial_views is not None and snap.get("views") is None:
        snap["views"] = req.initial_views
        snap["metric_status"] = "CREATOR_REPORTED"
        snap["source"] = "creator_reported_initial"
    if req.initial_likes is not None and snap.get("likes") is None:
        snap["likes"] = req.initial_likes
    if req.retention_3s_pct is not None:
        snap["retention_3s_pct"] = req.retention_3s_pct
    if req.completion_rate_pct is not None:
        snap["completion_rate_pct"] = req.completion_rate_pct

    mid = f"mon-{uuid.uuid4().hex[:10]}"
    now_dt = datetime.now(timezone.utc)
    mon = PublishMonitorModel(
        id=mid,
        url=req.url.strip(),
        platform=str(snap.get("platform") or platform),
        video_id=str(snap.get("video_id") or vid),
        market=(req.market or "US").upper(),
        title=((req.title or "").strip() or str(snap.get("title") or "") or f"{platform} 发布作品 ({vid[:12]})")[:255],
        title_locked=bool((req.title or "").strip()),
        thumbnail_url=snap.get("thumbnail_url"),
        project_id=req.project_id,
        run_id=req.run_id,
        revision_id=req.revision_id,
        variant_id=req.variant_id,
        recipe_id=req.recipe_id,
        hook_label=req.hook_label,
        auto_poll=bool(req.auto_poll),
        poll_interval_minutes=max(15, int(req.poll_interval_minutes or 60)),
        auth_state=str(snap.get("metric_status") or "public_or_manual"),
        created_at=now_dt,
        last_polled_at=now_dt,
    )
    db.add(mon)
    db.flush()
    append_snapshot_db(db, mon, snap)
    db.commit()
    return serialize_monitor_db(db, mon)


@router.post("/publish-monitors/{monitor_id}/poll")
def poll_single_publish_monitor_api(monitor_id: str, db: Session = Depends(get_db)):
    from adapters.publish_monitor import append_snapshot_db, probe_published_video_metrics, serialize_monitor_db
    from ..models import PublishMonitorModel

    mon = db.get(PublishMonitorModel, monitor_id)
    if not mon:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "监控记录不存在"})
    try:
        snap = probe_published_video_metrics(str(mon.url or ""), platform_hint=mon.platform)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "ssrf_target_blocked", "message": str(exc)}) from exc
    append_snapshot_db(db, mon, snap)
    mon.last_polled_at = datetime.now(timezone.utc)
    mon.auth_state = str(snap.get("metric_status") or mon.auth_state)
    if snap.get("title") and not mon.title_locked:
        mon.title = str(snap["title"])[:255]
    if snap.get("thumbnail_url"):
        mon.thumbnail_url = str(snap["thumbnail_url"])
    db.commit()
    return serialize_monitor_db(db, mon)


@router.post("/publish-monitors/poll-all")
def poll_all_publish_monitors_api(limit: int = 50, offset: int = 0, db: Session = Depends(get_db)):
    from adapters.publish_monitor import append_snapshot_db, probe_published_video_metrics, serialize_monitor_db
    from ..models import PublishMonitorModel

    safe_limit = max(1, min(200, int(limit)))
    safe_offset = max(0, int(offset))
    rows = db.scalars(select(PublishMonitorModel).order_by(PublishMonitorModel.last_polled_at.asc().nullsfirst()).offset(safe_offset).limit(safe_limit)).all()
    polled = 0
    for mon in rows:
        if not str(mon.url or "").startswith(("http://", "https://")):
            continue
        try:
            snap = probe_published_video_metrics(str(mon.url), platform_hint=mon.platform)
        except Exception:
            continue
        append_snapshot_db(db, mon, snap)
        mon.last_polled_at = datetime.now(timezone.utc)
        mon.auth_state = str(snap.get("metric_status") or mon.auth_state)
        if snap.get("title") and not mon.title_locked:
            mon.title = str(snap["title"])[:255]
        if snap.get("thumbnail_url"):
            mon.thumbnail_url = str(snap["thumbnail_url"])
        polled += 1
    db.commit()
    items = [serialize_monitor_db(db, r) for r in rows]
    summary = _rollup_monitors(items)
    obs_list = [{"variant_id": it.get("variant_id") or it.get("title"), "metrics": {"views": (it.get("analytics") or {}).get("latest_views"), "completion_rate_pct": (it.get("analytics") or {}).get("latest_completion_rate_pct")}} for it in items]
    retro = _run_growth_retrospective(db, observations=obs_list, monitors_summary=summary)
    return {"polled_count": polled, "offset": safe_offset, "limit": safe_limit, "items": items, "summary": summary, "growth_retrospective": retro}


class PublishRetrospectiveReq(BaseModel):
    run_id: str | None = None
    recipe_id: str | None = None
    market: str | None = None
    platform: str | None = None


@router.post("/publish-monitors/retrospective")
def publish_monitors_retrospective_api(req: PublishRetrospectiveReq, db: Session = Depends(get_db)):
    from adapters.publish_monitor import serialize_monitor_db
    from ..models import PublishMonitorModel

    q = select(PublishMonitorModel).order_by(desc(PublishMonitorModel.created_at))
    if req.market:
        q = q.where(PublishMonitorModel.market == req.market.upper())
    if req.run_id:
        q = q.where(PublishMonitorModel.run_id == req.run_id)
    if req.recipe_id:
        q = q.where(PublishMonitorModel.recipe_id == req.recipe_id)
    rows = db.scalars(q.limit(200)).all()
    if req.platform:
        rows = [r for r in rows if req.platform.lower() in str(r.platform or "").lower()]
    items = [serialize_monitor_db(db, r) for r in rows]
    summary = _rollup_monitors(items)
    obs: list[dict[str, Any]] = []
    if req.run_id and (run_m := db.get(ProductionRunModel, req.run_id)):
        obs.extend(list(run_m.feedback_records or []))
    for it in items:
        an = it.get("analytics") or {}
        obs.append({"variant_id": it.get("variant_id") or it.get("title"), "metrics": {"views": an.get("latest_views"), "completion_rate_pct": an.get("latest_completion_rate_pct")}})
    rec_learn = None
    if req.recipe_id and (rec_m := db.get(RecipeModel, req.recipe_id)) and isinstance(rec_m.provenance, dict):
        rec_learn = rec_m.provenance.get("feedback_learning")
    retro = _run_growth_retrospective(db, observations=obs, monitors_summary=summary, recipe_learning=rec_learn)
    return {"summary": summary, "monitored_count": len(items), "growth_retrospective": retro}


@router.post("/publish-monitors/{monitor_id}/snapshot")
def add_monitor_manual_snapshot_api(monitor_id: str, req: PublishMonitorSnapshotReq, db: Session = Depends(get_db)):
    from adapters.publish_monitor import append_snapshot_db, serialize_monitor_db
    from ..models import PublishMonitorModel

    mon = db.get(PublishMonitorModel, monitor_id)
    if not mon:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "监控记录不存在"})
    snap = {
        "observed_at": datetime.now(timezone.utc).isoformat(),
        "platform": mon.platform,
        "video_id": mon.video_id,
        "source": "creator_studio_manual_snapshot",
        "metric_status": "CREATOR_REPORTED",
        "views": req.views,
        "likes": req.likes,
        "comments": req.comments,
        "shares": req.shares,
        "retention_3s_pct": req.retention_3s_pct,
        "completion_rate_pct": req.completion_rate_pct,
        "note": req.note,
    }
    append_snapshot_db(db, mon, snap)
    db.commit()
    return serialize_monitor_db(db, mon)


@router.post("/publish-monitors/import-csv")
def import_publish_monitors_csv_api(req: PublishMonitorImportReq, db: Session = Depends(get_db)):
    from adapters.publish_monitor import (
        append_snapshot_db,
        detect_platform_and_id,
        serialize_monitor_db,
        validate_public_publish_url,
    )
    from ..models import PublishMonitorModel

    imported = 0
    skipped = 0
    touched: list[PublishMonitorModel] = []
    now_dt = datetime.now(timezone.utc)
    for row in req.rows[:1000]:
        raw_url = str(row.get("url") or row.get("link") or "").strip()
        publish_id = str(row.get("publish_id") or row.get("video_id") or "").strip()
        title = str(row.get("title") or "").strip()
        if raw_url:
            if not raw_url.lower().startswith(("http://", "https://")):
                skipped += 1
                continue
            ok_url, _ = validate_public_publish_url(raw_url)
            if not ok_url:
                skipped += 1
                continue
            platform, vid = detect_platform_and_id(raw_url, str(row.get("platform") or "") or None)
            if publish_id:
                vid = publish_id
            stored_url = raw_url
        else:
            if not (publish_id and title):
                skipped += 1
                continue
            platform = str(row.get("platform") or "其他平台").strip() or "其他平台"
            vid = publish_id
            stored_url = ""
        snap = {
            "observed_at": str(row.get("observed_at") or now_dt.isoformat()),
            "platform": platform,
            "video_id": vid,
            "source": "creator_studio_csv_import",
            "metric_status": "CREATOR_REPORTED",
            "views": _safe_int(row.get("views")),
            "likes": _safe_int(row.get("likes")),
            "comments": _safe_int(row.get("comments")),
            "shares": _safe_int(row.get("shares")),
            "retention_3s_pct": _safe_float(row.get("retention_3s_pct") if row.get("retention_3s_pct") is not None else row.get("retention_3s")),
            "completion_rate_pct": _safe_float(row.get("completion_rate_pct") if row.get("completion_rate_pct") is not None else row.get("completion_rate")),
            "note": "创作者中心 CSV/JSON 报表批量导入",
        }
        if stored_url:
            mon = db.scalar(select(PublishMonitorModel).where(PublishMonitorModel.url == stored_url))
        else:
            mon = db.scalar(select(PublishMonitorModel).where(PublishMonitorModel.video_id == vid, PublishMonitorModel.platform == platform))
        if mon is None:
            mon = PublishMonitorModel(
                id=f"mon-{uuid.uuid4().hex[:10]}",
                url=stored_url,
                platform=platform,
                video_id=vid,
                market=str(row.get("market") or "US").upper(),
                title=(title or f"{platform} 导入作品 ({vid[:12]})")[:255],
                title_locked=bool(title),
                project_id=row.get("project_id"),
                run_id=row.get("run_id"),
                revision_id=row.get("revision_id"),
                variant_id=row.get("variant_id"),
                recipe_id=row.get("recipe_id"),
                hook_label=row.get("hook_label"),
                auto_poll=bool(stored_url.startswith(("http://", "https://"))),
                poll_interval_minutes=60,
                auth_state="CREATOR_REPORTED",
                created_at=now_dt,
                last_polled_at=now_dt,
            )
            db.add(mon)
            db.flush()
        append_snapshot_db(db, mon, snap)
        touched.append(mon)
        imported += 1
    db.commit()
    all_mons = db.scalars(select(PublishMonitorModel).order_by(desc(PublishMonitorModel.created_at))).all()
    all_serialized = [serialize_monitor_db(db, m) for m in all_mons[:200]]
    summary = _rollup_monitors(all_serialized)
    summary["total_monitored"] = len(all_mons)
    return {"imported_count": imported, "skipped_count": skipped, "items": [serialize_monitor_db(db, m) for m in touched[:200]], "summary": summary}


@router.delete("/publish-monitors/{monitor_id}")
def delete_publish_monitor_api(monitor_id: str, db: Session = Depends(get_db)):
    from ..models import PublishMonitorModel

    mon = db.get(PublishMonitorModel, monitor_id)
    if not mon:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "监控记录不存在"})
    db.delete(mon)
    db.commit()
    return {"deleted": True, "id": monitor_id}
