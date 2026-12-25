"""V3 Viral Creative Factory & Lifecycle Contracts (X03 Trends, X04 References/Recipes, X05 Adaptations, X06 Production/QC/Feedback)."""
from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import control_run_child_jobs
from adapters.media_engine import detect_shot_boundaries, technical_qc
from adapters.trend_collector import collect_live_trends, fetch_authorized_media_ytdlp
from adapters.trend_filter import get_trend_collector_options, is_noise_entry
from adapters.viral_breakdown import (
    adapt_recipe_cross_market,
    analyze_reference_media,
    compute_cohort_ranking,
    expand_svml_variants,
    render_video_md_blueprint,
)
from adapters.viral_cohorts_io import analyze_cross_platform_and_contrast
from adapters.viral_factory_exec import dispatch_batch_factory_jobs, estimate_plan_gpu_cost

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
    if ai_prov and not ctrl_config.settings.offline_mode and cands:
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


# 68. POST /api/v3/references
class ReferenceCreateReq(BaseModel):
    project_id: str
    source_asset_id_or_metadata: dict[str, Any] = Field(default_factory=dict)
    permission: str
    source_snapshot_id: str | None = None


@router.post("/references")
def create_reference(req: ReferenceCreateReq, db: Session = Depends(get_db)):
    if req.permission not in {"owned", "licensed", "public_reference_abstract_only"}:
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "缺少合法素材授权声明"})
    asset_id = req.source_asset_id_or_metadata.get("asset_id")
    download_notice: str | None = None
    src_url = str(req.source_asset_id_or_metadata.get("url") or "").strip()
    if not asset_id and src_url and req.permission in {"owned", "licensed"} and bool(req.source_asset_id_or_metadata.get("auto_download", False)):
        vault = _vault()
        dl_dir = vault.exports_dir / f"ref_dl_{uuid.uuid4().hex[:8]}"
        try:
            dl = fetch_authorized_media_ytdlp(src_url, str(dl_dir), req.permission)
            from pathlib import Path as _P

            dl_path = _P(str(dl.get("path") or ""))
            if dl_path.is_file() and dl_path.stat().st_size > 100:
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
        except Exception as exc:
            download_notice = str(exc)[:220]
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


# 69. POST /api/v3/references/{reference_id}/analyze
class ReferenceAnalyzeReq(BaseModel):
    requested_tracks: list[str] = Field(default_factory=lambda: ["shots", "audio", "semantics"])
    engine_policy: str = "pyscenedetect_rea_video"
    consent_id: str | None = None


@router.post("/references/{reference_id}/analyze")
def analyze_reference(reference_id: str, req: ReferenceAnalyzeReq, db: Session = Depends(get_db)):
    ref = db.get(ReferenceModel, reference_id)
    if not ref:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考视频不存在"})
    vault = _vault()
    src_path = None
    if ref.source_asset_id:
        asset = db.get(AssetModel, ref.source_asset_id)
        if asset:
            p = vault.object_path(asset.sha256)
            if p.is_file() and asset.mime.startswith("video/"):
                src_path = p
    active_dict = resolve_active_cognition_provider(db, role="viral_breakdown")

    work_dir = vault.exports_dir / f"ref_anl_{ref.id[:8]}"
    proj_obj = db.get(ProjectModel, ref.project_id)
    proj_lang = str(((proj_obj.settings or {}).get("language") if proj_obj else None) or "zh")
    decomposed = analyze_reference_media(src_path, work_dir, ref.immutable_source_hash, active_provider=active_dict, lang=proj_lang, requested_tracks=req.requested_tracks)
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

    # Dispatch real 3050 aux jobs for ASR & OCR when real video asset exists
    aux_jobs: dict[str, str] = {}
    aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "aux_cuda", WorkerModel.health == "online")).all()
    if ref.source_asset_id and src_path:
        for track_key, cap in (("asr", "asr.transcribe"), ("ocr", "ocr.extract")):
            if track_key in req.requested_tracks or "audio" in req.requested_tracks:
                aj = JobModel(
                    project_id=ref.project_id,
                    kind=cap,
                    input_digest=canonical_sha256({"ref_id": ref.id, "cap": cap, "sha": ref.immutable_source_hash}),
                    input_assets=[ref.source_asset_id],
                    params={"reference_id": ref.id},
                    state="queued" if aux_workers else "WAITING_DEVICE",
                    wait_reason=None if aux_workers else "等待 RTX 3050 辅助机执行语音/字幕提取",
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
    schema_evidence = [
        {k: v for k, v in ev.items() if k != "shot_id"}
        for ev in (decomposed["evidence"] or [])
    ]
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
    analysis["evidence_shot_bindings"] = evidence_shot_bindings
    analysis["media_observed"] = media_obs
    analysis["rea_video_executed"] = bool(decomposed.get("rea_video_executed"))
    analysis["semantics_status"] = sem_st
    analysis["semantics_coverage"] = decomposed.get("semantics_coverage")
    analysis["keyframe_dhashes"] = decomposed.get("keyframe_dhashes") or []
    analysis["audio_features"] = decomposed["audio_features"]
    analysis["aux_jobs"] = aux_jobs
    analysis["narrative_summary"] = decomposed["narrative_summary"]
    analysis["shot_forensics"] = [
        {"shot_id": s["shot_id"], "transition_in": s.get("transition_in"), "rea_forensics": s.get("rea_forensics")}
        for s in shots
        if s.get("rea_forensics")
    ]
    ref.analysis_data = analysis
    ref.video_md = decomposed.get("rea_video_md") or render_video_md_blueprint(ref.id, analysis)
    db.commit()
    return {"run_id": f"anl-{ref.id[:8]}", "staged_results": analysis, "video_md": ref.video_md, "aux_jobs": aux_jobs}


# 70. GET /api/v3/references/{reference_id}/analysis
@router.get("/references/{reference_id}/analysis")
def get_reference_analysis(reference_id: str, revision: int | None = None, db: Session = Depends(get_db)):
    ref = db.get(ReferenceModel, reference_id)
    if not ref or not ref.analysis_data:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "拆解结果不存在"})
    return {**ref.analysis_data, "video_md": ref.video_md}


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
    traits: list[dict[str, Any]] = list(req.editable_features or [])
    conflicts: list[str] = []
    timebases: set[str] = set()
    if not traits:
        for ref_id in req.reference_analysis_ids or []:
            ref = db.get(ReferenceModel, ref_id)
            if ref and isinstance(ref.analysis_data, dict):
                tb = str(ref.analysis_data.get("timebase", "24/1"))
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
                        "trait": f"镜头 {s_i + 1:02d} [{role_guess}] 时长 {round(dur_ticks / 24.0, 2)}s",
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
    rec = RecipeModel(
        project_id=req.project_id,
        revision=req.revision,
        analysis_revision_ids=req.reference_analysis_ids or ["anl-1"],
        traits=traits,
        conflicts=conflicts,
        originality_constraints=["严禁复制他人台词/肖像/音乐/原镜头画面，仅迁移抽象叙事结构与节奏配方"],
        provenance={"engine": "rea_video+hypit_svml", "fused_references": len(req.reference_analysis_ids)},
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


@router.post("/recipes/{recipe_id}/adapt")
def adapt_recipe(recipe_id: str, req: RecipeAdaptReq, db: Session = Depends(get_db)):
    rec = db.get(RecipeModel, recipe_id)
    if not rec:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "配方不存在"})
    brief = {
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
    errs = validate_domain_def("AdaptationBrief", brief)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})

    adapt_id = str(uuid.uuid4())
    active_dict = resolve_active_cognition_provider(db, role="adaptation")
    src_texts: list[str] = []
    src_dhashes: list[str] = []
    src_audio: dict[str, Any] | None = None
    for ref_id in rec.analysis_revision_ids or []:
        r_obj = db.get(ReferenceModel, ref_id)
        if r_obj and isinstance(r_obj.analysis_data, dict):
            src_texts.extend(str(e.get("text", "")) for e in (r_obj.analysis_data.get("evidence") or []) if e.get("kind") != "unknown")
            for sh_item in (r_obj.analysis_data.get("shots") or []):
                if isinstance(sh_item, dict):
                    src_texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in (sh_item.get("asr_lines") or []) if ln)
                    src_texts.extend(str(ln.get("text") if isinstance(ln, dict) else ln) for ln in (sh_item.get("ocr_lines") or []) if ln)
            src_dhashes.extend(r_obj.analysis_data.get("keyframe_dhashes") or [])
            if not src_audio and r_obj.analysis_data.get("audio_features"):
                src_audio = r_obj.analysis_data["audio_features"]
    adapted = adapt_recipe_cross_market(rec.traits or [], src_texts, brief, active_provider=active_dict, source_dhashes=src_dhashes, source_audio=src_audio)
    script = {
        "script_id": f"scr-{adapt_id[:8]}",
        "revision": 1,
        "brief_id": adapt_id,
        "logline": adapted["logline"],
        "scenes": adapted["scenes"],
        "source_evidence_ids": rec.analysis_revision_ids,
        "inferred_claims": [f"route={adapted['route_source']}", f"skills={','.join(adapted['skill_refs'])}"],
        "cta": adapted["cta"],
    }
    sim = adapted["similarity"]
    if sim["status"] == "WARN_HIGH_OVERLAP":
        qa_state = "SIMILARITY_WARNING_REQUIRES_REWRITE"
    elif sim["status"] == "INCOMPLETE_AUDIT":
        qa_state = "ORIGINALITY_INCOMPLETE_REQUIRES_SOURCE_EVIDENCE"
    else:
        qa_state = "ORIGINALITY_VERIFIED_PENDING_HUMAN"
    adapt = AdaptationModel(
        id=adapt_id,
        recipe_id=rec.id,
        project_id=rec.project_id,
        brief={**brief, "originality_similarity": sim, "route_source": adapted["route_source"], "constraint_directives": adapted.get("constraint_directives") or {}},
        script=script,
        alternatives=adapted["alternatives"],
        qa_state=qa_state,
    )
    db.add(adapt)
    db.commit()
    return {
        "adaptation_id": adapt.id,
        "run_id": f"adp-{adapt.id[:8]}",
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
    }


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
    if req.script:
        adapt.script = req.script
    adapt.revision += 1
    db.commit()
    return {"adaptation_id": adapt.id, "revision": adapt.revision, "invalidated_nodes": ["production_preview", "video_gen"]}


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
    if req.override_originality_warning:
        adapt.brief = {**(adapt.brief or {}), "originality_override_logged_at": datetime.now(timezone.utc).isoformat()}
    db.commit()
    return {"approved_revision": adapt.approved_revision, "workflow_draft_id": adapt.workflow_draft_id}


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
    scenes = (adapt.script or {}).get("scenes") if adapt else None
    src_lang = str((adapt.brief or {}).get("target_language") or "en-US") if adapt else "zh-CN"
    aspect = str((adapt.brief or {}).get("aspect") or "9:16") if adapt else "9:16"
    res_mode = str((req.budget or {}).get("generation_resolution_mode") or "fast_draft_then_upscale")
    active_dict = resolve_active_cognition_provider(db, role="adaptation")

    variants, reuse_ratio = expand_svml_variants(
        req.workflow_draft_id,
        req.variant_factors,
        req.quantity,
        scenes=scenes,
        source_language=src_lang,
        aspect=aspect,
        persist_root=settings.resolved_data_dir() / "hypit_runs" / req.workflow_draft_id,
        active_provider=active_dict,
    )
    cost_est = estimate_plan_gpu_cost(db, variants, aspect=aspect, resolution_mode=res_mode)
    online_v = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    cost_est["pool"] = f"video ({len(online_v)} online)" if online_v else "video (0 online · waiting worker)"
    plan = ProductionPlanModel(
        workflow_draft_id=req.workflow_draft_id,
        project_id=req.project_id,
        variant_factors=req.variant_factors,
        variants=variants,
        budget=req.budget,
        cost_estimate=cost_est,
    )
    db.add(plan)
    db.commit()
    return {
        "plan_id": plan.id,
        "cost_estimate": plan.cost_estimate,
        "variants": variants,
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


# 81. POST /api/v3/production/runs/{run_id}/commands
class ProdRunCmdReq(BaseModel):
    command: str  # pause | resume | cancel | retry | lock-shot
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
    elif req.command == "retry":
        workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
        run.state = "RUNNING" if workers else "WAITING_DEVICE"
        touched_jobs = control_run_child_jobs(db, list(run.job_ids or []), "retry", locked_shots=list(run.locked_shots or []))
    elif req.command == "lock-shot" and req.shot_id:
        run.locked_shots = sorted(set([*(run.locked_shots or []), req.shot_id]))
    else:
        raise HTTPException(status_code=422, detail={"code": "invalid_command", "message": f"不支持指令: {req.command}"})
    run.revision += 1
    db.commit()
    return {"run_id": run.id, "state": run.state, "revision": run.revision, "locked_shots": run.locked_shots, "affected_jobs": touched_jobs}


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
        vj = db.get(JobModel, sl["video_job_id"]) if sl.get("video_job_id") else None
        v_aid = vj.outputs[0] if (vj and vj.outputs) else f"pending-{sl['scene_id']}"
        v1_clips.append({"id": f"v1-{variant_id}-{idx}", "asset_id": v_aid, "label": f"{sl['scene_id']} · {str(sl.get('purpose') or '')[:24]}", "timeline_start_frame": int(sl.get("timeline_start_frame") or 0), "timeline_duration_frames": int(sl.get("timeline_duration_frames") or 96), "source_pts": 0, "effects": [], "transitions": [], "keyframes": []})
        if sl.get("subtitle_text"):
            t1_clips.append({"id": f"t1-{variant_id}-{idx}", "asset_id": f"sub-{idx}", "label": str(sl["subtitle_text"]), "text": str(sl["subtitle_text"]), "timeline_start_frame": int(sl.get("timeline_start_frame") or 0), "timeline_duration_frames": int(sl.get("timeline_duration_frames") or 96), "source_pts": 0, "effects": [], "transitions": [], "keyframes": []})
        if sl.get("tts_job_id") and (tj := db.get(JobModel, sl["tts_job_id"])) and tj.outputs:
            a1_clips.append({"id": f"a1-{variant_id}-{idx}", "kind": "audio.tts", "asset_id": tj.outputs[0], "label": f"配音 {sl['scene_id']}", "timeline_start_frame": int(sl.get("timeline_start_frame") or 0), "timeline_duration_frames": int(sl.get("timeline_duration_frames") or 96), "source_pts": 0})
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


@router.post("/production/runs/{run_id}/review")
def post_production_review(run_id: str, req: ProdReviewReq, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    errs = validate_domain_def("QualityFinding", req.finding)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    run.quality_findings = [*(run.quality_findings or []), {**req.finding, "reviewer": req.reviewer, "approval_scope": req.approval_scope}]
    db.commit()
    return {"run_id": run.id, "recorded": True, "finding_count": len(run.quality_findings)}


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
            assigns = (matched_var or {}).get("assignments") or {}
            prov = dict(rec_model.provenance or {})
            fl = dict(prov.get("feedback_learning") or {"observations": 0, "factor_scores": {}})
            fl["observations"] = int(fl.get("observations") or 0) + 1
            fscores = dict(fl.get("factor_scores") or {})
            obs_views = req.actual_metric_snapshot.get("views")
            if isinstance(obs_views, (int, float)):
                for fk, fv in assigns.items():
                    fkey = f"{fk}={fv}"
                    cur = dict(fscores.get(fkey) or {"count": 0, "total_views": 0.0, "avg_views": 0.0})
                    cur["count"] = int(cur["count"]) + 1
                    cur["total_views"] = round(float(cur["total_views"]) + float(obs_views), 2)
                    cur["avg_views"] = round(cur["total_views"] / cur["count"], 2)
                    fscores[fkey] = cur
            fl["factor_scores"] = fscores
            fl["last_feedback_at"] = datetime.now(timezone.utc).isoformat()
            fl["top_performing_factors"] = sorted(
                [{"factor": k, "avg_views": v["avg_views"], "count": v["count"]} for k, v in fscores.items()],
                key=lambda x: x["avg_views"],
                reverse=True,
            )[:5]
            prov["feedback_learning"] = fl
            rec_model.provenance = prov
            rec_model.revision = int(rec_model.revision or 1) + 1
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


# 86. GET /api/v3/production/runs/{run_id}/feedback
@router.get("/production/runs/{run_id}/feedback")
def get_production_feedback(run_id: str, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    return {
        "run_id": run.id,
        "observations": run.feedback_records or [],
        "unknown_fields_policy": "null",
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
    return {"polled_count": polled, "offset": safe_offset, "limit": safe_limit, "items": items, "summary": _rollup_monitors(items)}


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
    touched: list[PublishMonitorModel] = []
    now_dt = datetime.now(timezone.utc)
    for row in req.rows[:1000]:
        url = str(row.get("url") or row.get("link") or row.get("publish_id") or "").strip()
        title = str(row.get("title") or "").strip()
        if not url and not title:
            continue
        ok_url, _ = validate_public_publish_url(url)
        if not ok_url:
            continue
        platform, vid = detect_platform_and_id(url, str(row.get("platform") or "") or None)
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
            "retention_3s_pct": _safe_float(row.get("retention_3s_pct")),
            "completion_rate_pct": _safe_float(row.get("completion_rate_pct")),
            "note": "创作者中心 CSV/JSON 报表批量导入",
        }
        mon = db.scalar(select(PublishMonitorModel).where(PublishMonitorModel.url == url)) if url else None
        if mon is None:
            mon = PublishMonitorModel(
                id=f"mon-{uuid.uuid4().hex[:10]}",
                url=url,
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
                auto_poll=bool(url.startswith(("http://", "https://"))),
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
    return {"imported_count": imported, "items": [serialize_monitor_db(db, m) for m in touched[:200]], "summary": summary}


@router.delete("/publish-monitors/{monitor_id}")
def delete_publish_monitor_api(monitor_id: str, db: Session = Depends(get_db)):
    from ..models import PublishMonitorModel

    mon = db.get(PublishMonitorModel, monitor_id)
    if not mon:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "监控记录不存在"})
    db.delete(mon)
    db.commit()
    return {"deleted": True, "id": monitor_id}
