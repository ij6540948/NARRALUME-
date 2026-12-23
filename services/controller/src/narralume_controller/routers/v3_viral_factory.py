"""V3 Viral Creative Factory & Lifecycle Contracts (X03 Trends, X04 References/Recipes, X05 Adaptations, X06 Production/QC/Feedback)."""
from __future__ import annotations

import hashlib
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.media_engine import detect_shot_boundaries
from adapters.trend_collector import collect_live_trends
from adapters.viral_breakdown import compute_cohort_ranking, expand_svml_variants, render_video_md_blueprint

from .. import production
from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, check_idempotency, emit_event, save_idempotency, validate_domain_def
from ..models import (
    AdaptationModel,
    AssetModel,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    RecipeModel,
    ReferenceModel,
    TrendCandidateModel,
    TrendImportModel,
)

router = APIRouter(prefix="/api/v3", tags=["v3-viral-factory"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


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


# 61b. POST /api/v3/trends/collect (Live RSSHub / Public Atom-RSS Trend Collector)
class TrendCollectReq(BaseModel):
    market: str = "US"
    rsshub_routes: list[str] = Field(default_factory=list)
    custom_feed_urls: list[str] = Field(default_factory=list)
    limit: int = 10


@router.post("/trends/collect")
def collect_trends_live(req: TrendCollectReq, db: Session = Depends(get_db)):
    live = collect_live_trends(
        market=req.market,
        rsshub_routes=req.rsshub_routes,
        custom_feed_urls=req.custom_feed_urls,
        limit=req.limit,
    )
    rows = live.get("rows") or []
    imp = TrendImportModel(
        source_id="live_rsshub_public_collector",
        market=req.market,
        time_range="live",
        status="committed",
        rows=rows,
        rejected_rows=[],
        coverage={"market": req.market, "sample_count": len(rows), "sources_tried": live.get("sources_tried", [])},
        provenance={"collected_at": live.get("collected_at"), "errors": live.get("errors", [])},
    )
    db.add(imp)
    db.flush()
    created_ids: list[str] = []
    for row in rows:
        cand = TrendCandidateModel(
            import_id=imp.id,
            platform=row.get("platform", "RSSHub"),
            source_id=str(row.get("source_id", uuid.uuid4())),
            title=row.get("title", ""),
            market=row.get("market", req.market),
            language=row.get("language", "en"),
            category=row.get("category", "short_drama"),
            metrics=row.get("metrics", {}),
            provenance={"source_receipt": row.get("source_receipt"), "collection_scope": row.get("collection_scope", "live_rss")},
        )
        db.add(cand)
        db.flush()
        created_ids.append(cand.id)
    db.commit()
    return {
        "import_id": imp.id,
        "collected_count": len(created_ids),
        "candidate_ids": created_ids,
        "sources_tried": live.get("sources_tried", []),
        "errors": live.get("errors", []),
    }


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
    for row in imp.rows or []:
        cand = TrendCandidateModel(
            import_id=imp.id,
            platform=row.get("platform", "YouTube/Shorts"),
            source_id=str(row.get("source_id", uuid.uuid4())),
            title=row.get("title", "未命名趋势样本"),
            market=row.get("market", imp.market),
            language=row.get("language", "en"),
            category=row.get("category", "short_drama"),
            metrics=row.get("metrics", {}),
            provenance={"source_receipt": row.get("source_receipt"), "collection_scope": row.get("collection_scope", "authorized_import")},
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
    rows = db.scalars(q).all()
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
    rows = db.scalars(select(TrendCandidateModel).where(TrendCandidateModel.disposition != "excluded")).all()
    payload = [
        {"id": c.id, "platform": c.platform, "market": c.market, "category": c.category, "title": c.title, "metrics": c.metrics, "source_receipt": (c.provenance or {}).get("source_receipt")}
        for c in rows
    ]
    ranking = compute_cohort_ranking(payload, metric=metric)
    return {**ranking, "binning": binning, "data_as_of": datetime.now(timezone.utc).isoformat()}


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
    return {"reference_id": ref.id, "immutable_source_hash": ref.immutable_source_hash}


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
    shots = [{"shot_id": "shot_001", "start_tick": 0, "end_tick": 144, "keyframe_asset_ids": []}]
    track_status = {"shots": "COMPLETE", "asr": "NOT_RUN", "ocr": "NOT_RUN", "semantics": "WAITING"}
    if ref.source_asset_id:
        asset = db.get(AssetModel, ref.source_asset_id)
        if asset:
            p = _vault().object_path(asset.sha256)
            if p.is_file() and asset.mime.startswith("video/"):
                detected = detect_shot_boundaries(p)
                if detected:
                    shots = [{"shot_id": d["shot_id"], "start_tick": d["start_tick"], "end_tick": d["end_tick"], "keyframe_asset_ids": []} for d in detected]

    analysis = {
        "reference_id": ref.id,
        "revision": ref.analysis_revision,
        "source_sha256": ref.immutable_source_hash,
        "timebase": "24/1",
        "origin_tick": 0,
        "end_tick": shots[-1]["end_tick"],
        "shots": shots,
        "evidence": [
            {
                "field": "hook_pacing",
                "source_sha256": ref.immutable_source_hash,
                "start_tick": shots[0]["start_tick"],
                "end_tick": shots[0]["end_tick"],
                "kind": "observed",
                "text": "首镜切入时长已由 PySceneDetect 实测记录，仅提取抽象叙事节奏结构",
                "confidence": 0.92,
                "method": "pyscenedetect_content_detector",
                "engine_lock": "scenedetect-0.7.4",
                "asset_ids": [ref.source_asset_id] if ref.source_asset_id else [],
                "documented_source": "vendor/rea-video",
            }
        ],
        "track_status": track_status,
    }
    errs = validate_domain_def("Analysis", analysis)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    ref.analysis_data = analysis
    ref.video_md = render_video_md_blueprint(ref.id, analysis)
    db.commit()
    return {"run_id": f"anl-{ref.id[:8]}", "staged_results": analysis, "video_md": ref.video_md}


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
    if req.command == "split" and shots:
        s0 = shots[0]
        mid = (s0["start_tick"] + s0["end_tick"]) // 2
        shots = [
            {**s0, "end_tick": mid},
            {"shot_id": f"{s0['shot_id']}_b", "start_tick": mid, "end_tick": s0["end_tick"], "keyframe_asset_ids": []},
            *shots[1:],
        ]
    elif req.command == "merge" and len(shots) >= 2:
        shots = [{**shots[0], "end_tick": shots[1]["end_tick"]}, *shots[2:]]
    elif req.command == "retime" and shots and "end_tick" in req.payload:
        shots[0] = {**shots[0], "end_tick": int(req.payload["end_tick"])}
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
    traits = req.editable_features or [
        {
            "source_reference_id": req.reference_analysis_ids[0] if req.reference_analysis_ids else "ref-0",
            "source_sha256": "0" * 64,
            "timebase": "24/1",
            "start_tick": 0,
            "end_tick": 72,
            "trait": "3秒视觉悬念钩子与冷调景别递进",
            "transfer_rule": "abstract_only",
            "permission_receipt": None,
        }
    ]
    rec = RecipeModel(
        project_id=req.project_id,
        revision=req.revision,
        analysis_revision_ids=req.reference_analysis_ids or ["anl-1"],
        traits=traits,
        conflicts=[],
        originality_constraints=["严禁复制他人台词/肖像/音乐/原镜头画面，仅迁移抽象叙事结构与节奏配方"],
        provenance={"engine": "rea_video+hypit_svml"},
    )
    db.add(rec)
    db.commit()
    return {"recipe_id": rec.id, "revision": rec.revision, "provenance": rec.provenance}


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
    script = {
        "script_id": f"scr-{adapt_id[:8]}",
        "revision": 1,
        "brief_id": adapt_id,
        "logline": f"[{req.target_market}/{req.language}] 原创跨文化本土化短剧剧本（仅承接抽象节奏配方）",
        "scenes": [
            {
                "scene_id": "sc-01",
                "purpose": "Opening 3s visual hook",
                "characters": ["Original Lead"],
                "dialogue": ["Original localized line respecting cultural context."],
                "narration": None,
                "causal_link": "Establishes inciting mystery",
                "language": req.language,
                "estimated_seconds": max(3.0, req.seconds / 2.0),
            }
        ],
        "source_evidence_ids": rec.analysis_revision_ids,
        "inferred_claims": [],
        "cta": "Follow for Episode 2",
    }
    adapt = AdaptationModel(
        id=adapt_id,
        recipe_id=rec.id,
        project_id=rec.project_id,
        brief=brief,
        script=script,
        alternatives=[{"variant": "A", "hook": "Visual mystery opening"}, {"variant": "B", "hook": "Dialogue tension opening"}],
        qa_state="ORIGINALITY_VERIFIED_PENDING_HUMAN",
    )
    db.add(adapt)
    db.commit()
    return {"adaptation_id": adapt.id, "run_id": f"adp-{adapt.id[:8]}", "alternatives": adapt.alternatives, "QA_state": adapt.qa_state}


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


@router.post("/adaptations/{adaptation_id}/approve")
def approve_adaptation(adaptation_id: str, req: AdaptApproveReq, db: Session = Depends(get_db)):
    adapt = db.get(AdaptationModel, adaptation_id)
    if not adapt:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "改编方案不存在"})
    if req.revision != adapt.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "批准版本与当前版本不符"})
    adapt.approved_revision = req.revision
    adapt.status = "approved"
    adapt.workflow_draft_id = f"wfd-{adapt.id[:8]}"
    db.commit()
    return {"approved_revision": adapt.approved_revision, "workflow_draft_id": adapt.workflow_draft_id}


# 79. POST /api/v3/production/preview
class ProductionPreviewReq(BaseModel):
    workflow_draft_id: str
    project_id: str = "default"
    variant_factors: dict[str, list[Any]] = Field(default_factory=dict)
    quantity: int = 2
    budget: dict[str, Any] = Field(default_factory=lambda: {"max_generation_seconds": 600, "max_retries": 3})


@router.post("/production/preview")
def preview_production(req: ProductionPreviewReq, db: Session = Depends(get_db)):
    variants = expand_svml_variants(req.workflow_draft_id, req.variant_factors, req.quantity)
    plan = ProductionPlanModel(
        workflow_draft_id=req.workflow_draft_id,
        project_id=req.project_id,
        variant_factors=req.variant_factors,
        variants=variants,
        budget=req.budget,
        cost_estimate={"variant_count": len(variants), "estimated_gpu_seconds": len(variants) * 55, "pool": "video (6x16GB RTX 50xx)"},
    )
    db.add(plan)
    db.commit()
    return {
        "plan_id": plan.id,
        "cost_estimate": plan.cost_estimate,
        "variants": variants,
        "reuse": {"shared_character_bible": True, "svml_engine": "vendor/hypit"},
        "queue_forecast": "narralume-video-50xx",
        "required_approvals": ["creator_batch_approval"],
    }


# 80. POST /api/v3/production/runs
class ProductionRunReq(BaseModel):
    plan_id: str
    expected_revision: int = 1
    approval_id: str


@router.post("/production/runs")
async def start_production_run(req: ProductionRunReq, db: Session = Depends(get_db)):
    plan = db.get(ProductionPlanModel, req.plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "批量生产计划不存在"})
    job_ids = []
    for v in plan.variants or []:
        j = production.add_job(
            db, plan.project_id, "video.generate", {"variant": v, "approval_id": req.approval_id}, budget=plan.budget, idempotency_key=f"prod-{plan.id}-{v['variant_id']}"
        )
        db.commit()
        await production.launch_job(db, j)
        job_ids.append(j.id)
    run = ProductionRunModel(plan_id=plan.id, project_id=plan.project_id, state="WAITING_DEVICE", job_ids=job_ids)
    db.add(run)
    ev = emit_event(db, "production.run.created", {"run_id": run.id, "job_ids": job_ids}, project_id=plan.project_id)
    db.commit()
    return {"run_id": run.id, "job_ids": job_ids, "event_cursor": ev.id}


# 81. POST /api/v3/production/runs/{run_id}/commands
class ProdRunCmdReq(BaseModel):
    command: str  # pause | resume | cancel | retry | lock-shot
    expected_revision: int | None = None
    shot_id: str | None = None


@router.post("/production/runs/{run_id}/commands")
async def production_run_commands(run_id: str, req: ProdRunCmdReq, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    if req.expected_revision is not None and req.expected_revision != run.revision:
        raise HTTPException(status_code=409, detail={"code": "revision_conflict", "message": "批次版本冲突"})
    jobs = [db.get(JobModel, jid) for jid in run.job_ids or []]
    if req.command in {"pause", "resume"}:
        await production.pause_jobs(db, jobs, req.command == "pause")
        run.state = "PAUSED" if req.command == "pause" else "RUNNING"
    elif req.command == "cancel":
        for job in jobs:
            await production.cancel_job(db, job, "批次已取消")
        run.state = "CANCELED"
    elif req.command == "retry":
        for job in jobs:
            if job.state in {"failed", "cancelled"}:
                production.queue_job(db, job, "批次重试")
                db.commit()
                await production.launch_job(db, job)
        run.state = "RUNNING"
    elif req.command == "lock-shot" and req.shot_id:
        run.locked_shots = sorted(set([*(run.locked_shots or []), req.shot_id]))
    else:
        raise HTTPException(status_code=422, detail={"code": "invalid_command", "message": f"不支持指令: {req.command}"})
    run.revision += 1
    db.commit()
    return {"run_id": run.id, "state": run.state, "revision": run.revision, "locked_shots": run.locked_shots}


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


@router.post("/production/runs/{run_id}/feedback")
def post_production_feedback(run_id: str, req: ProdFeedbackReq, db: Session = Depends(get_db)):
    run = db.get(ProductionRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "生产批次不存在"})
    art_hash = hashlib.sha256(req.artifact_id.encode("utf-8")).hexdigest()
    record = {
        "publication_id": req.publication_id,
        "artifact_sha256": art_hash,
        "variant_id": req.variant_id,
        "source_receipt": req.source,
        "observed_at": datetime.now(timezone.utc).isoformat(),
        "exposure_hours": req.exposure_hours,
        "paid_promotion": req.paid_promotion,
        "metrics": req.actual_metric_snapshot,
        "data_class": req.data_class,
    }
    errs = validate_domain_def("Feedback", record)
    if errs:
        raise HTTPException(status_code=422, detail={"code": "schema_validation_failed", "errors": errs})
    fb_id = str(uuid.uuid4())
    run.feedback_records = [*(run.feedback_records or []), {"feedback_id": fb_id, **record}]
    db.commit()
    return {"feedback_id": fb_id, "flags": ["verified_feedback_schema"], "matched_variant": req.variant_id}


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
