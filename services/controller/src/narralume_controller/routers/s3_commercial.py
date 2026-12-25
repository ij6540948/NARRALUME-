"""S3A Commercial Router: series reference import, overseas localization & blind-test switch, F09 batch feedback & golden recipes."""
from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.orm import Session

from .. import production, series_commercial
from ..db import get_db

router = APIRouter(tags=["s3-commercial"])
DbSession = Annotated[Session, Depends(get_db)]


class SeriesRefEpisodeReq(BaseModel):
    episode_number: int = Field(ge=1)
    title: str | None = Field(default=None, max_length=200)
    url: str | None = Field(default=None, max_length=2000)
    asset_id: str | None = None
    text: str | None = Field(default=None, max_length=200_000)


class SeriesRefImportReq(BaseModel):
    series_id: str
    permission: Literal["owned", "licensed", "authorized_analysis_only", "public_reference_abstract_only"]
    rights_scope: list[str] | None = None
    proof_asset_id: str | None = None
    proof_hash: str | None = None
    expires_at: str | None = None
    analysis_depth: Literal["full_deep", "standard", "keyframe_summary"] = "full_deep"
    auto_analyze: bool = True
    episodes: list[SeriesRefEpisodeReq] = Field(min_length=1, max_length=200)


@router.post("/api/v3/references/series-import")
async def post_series_reference_import(req: SeriesRefImportReq, db: DbSession):
    res, jobs = series_commercial.import_series_references(db, req)
    db.commit()
    for job in jobs:
        await production.launch_job(db, job)
    if jobs:
        db.commit()
    return res


@router.get("/api/v3/references/series/{series_id}")
def get_series_reference_list(series_id: str, db: DbSession):
    return series_commercial.get_series_references(db, series_id)


class SeriesAdaptPlanReq(BaseModel):
    target_genre: str | None = Field(default=None, max_length=80)
    target_market: str = Field(default="CN", max_length=40)
    language: str = Field(default="zh-CN", max_length=20)
    episode_count: int | None = Field(default=None, ge=1, le=200)
    mode: str = Field(default="structure", max_length=40)
    keep_locks: list[str] = Field(default_factory=list)
    reinvent_targets: list[str] = Field(default_factory=list)
    request: str = Field(default="", max_length=50_000)
    handoff: bool = False
    answer: str = ""


@router.post("/api/v3/references/series/{series_id}/adapt-plan")
def post_series_adapt_plan(series_id: str, req: SeriesAdaptPlanReq, db: DbSession):
    res = series_commercial.generate_series_adapt_plan(db, series_id, req)
    if not req.handoff:
        db.commit()
    return res


@router.get("/api/v1/localization/engines")
def get_localization_engines():
    return series_commercial.list_localization_engines()


class SeriesLocalizeReq(BaseModel):
    target_languages: list[str] = Field(min_length=1, max_length=32)
    episode_numbers: list[int] | None = None
    source_language: str = Field(default="zh-cn", max_length=20)
    subtitles: int = Field(default=1, ge=0, le=3)
    voice_gender: Literal["male", "female"] = "female"
    dub_engine: Literal["pyvideotrans", "videolingo", "auto"] = "pyvideotrans"
    lip_engine: Literal["musetalk", "latentsync", "none"] = "musetalk"
    use_series_glossary: bool = True
    blind_test_pair: bool = False
    scenario_tag: str = Field(default="standard_dialogue", max_length=80)


@router.post("/api/v1/series/{series_id}/localize")
async def post_series_localize(series_id: str, req: SeriesLocalizeReq, db: DbSession):
    res, jobs = series_commercial.localize_series(db, series_id, req)
    db.commit()
    for job in jobs:
        await production.launch_job(db, job)
    if jobs:
        db.commit()
    return res


class FeedbackImportReq(BaseModel):
    format: Literal["csv", "json"]
    content: str = Field(min_length=1, max_length=20_000_000)
    default_platform: str | None = Field(default=None, max_length=80)
    default_run_id: str | None = Field(default=None, max_length=120)


@router.post("/api/v3/production/feedback/import")
def post_feedback_import(req: FeedbackImportReq, db: DbSession):
    res = series_commercial.import_feedback_batch(db, req)
    db.commit()
    return res


@router.get("/api/v3/recipes")
def get_recipes_list(
    db: DbSession,
    q: str = "",
    status: str = "all",
    market: str = "",
    limit: int = Query(default=50, ge=1, le=500),
):
    return series_commercial.search_recipes(db, q=q, status=status, market=market, limit=limit)


class RecipeLifecycleReq(BaseModel):
    action: Literal["promote_golden", "deprecate", "rollback"]
    target_version: int | None = Field(default=None, ge=1)
    reason: str = Field(default="", max_length=500)


@router.post("/api/v3/recipes/{recipe_id}/lifecycle")
def post_recipe_lifecycle(recipe_id: str, req: RecipeLifecycleReq, db: DbSession):
    res = series_commercial.transition_recipe_lifecycle(db, recipe_id, req)
    db.commit()
    return res
