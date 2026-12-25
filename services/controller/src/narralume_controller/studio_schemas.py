"""Pydantic request schemas for C2-A studio_ext router."""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field


class OneClickReq(BaseModel):
    idea: str = Field(min_length=1, max_length=100_000)
    title: str | None = Field(default=None, max_length=200)
    asset_ids: list[str] = Field(default_factory=list)
    goal: str = Field(default="", max_length=500)
    production_type: str | None = None
    style_skill: str | None = None
    duration_seconds: int | None = Field(default=None, ge=1)
    aspect: str | None = None
    budget_cap: float | None = Field(default=None, ge=0.0)
    confirm_storyboard_before_generate: bool = True
    scope: str | None = Field(default=None, max_length=60)
    source: str | None = Field(default=None, max_length=60)
    strategy: str | None = Field(default=None, max_length=60)
    recipe_id: str | None = Field(default=None, max_length=120)
    reference_ids: list[str] = Field(default_factory=list)


class RoleSpecReq(BaseModel):
    id: str = Field(min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9._-]+$")
    name: str = Field(min_length=1, max_length=120)
    prompt_template: str = Field(default="", max_length=20_000)
    skill_ref: str = Field(default="", max_length=300)
    workflow_ref: str = Field(default="", max_length=120)
    model_slot: str = Field(default="", max_length=120)
    input_docs: list[str] = Field(default_factory=list, max_length=64)
    output_schema: str = Field(default="", max_length=120)
    enabled: bool = True


class RoleUpdateReq(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=120)
    prompt_template: str | None = Field(default=None, max_length=20_000)
    skill_ref: str | None = Field(default=None, max_length=300)
    workflow_ref: str | None = Field(default=None, max_length=120)
    model_slot: str | None = Field(default=None, max_length=120)
    input_docs: list[str] | None = None
    output_schema: str | None = Field(default=None, max_length=120)
    enabled: bool | None = None


class DirectorMethodReq(BaseModel):
    id: str | None = Field(default=None, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    genre: str = Field(default="custom", max_length=64)
    description: str = Field(default="", max_length=2000)
    pacing: str = Field(default="", max_length=1000)
    camera_language: str = Field(default="", max_length=1000)
    story_structure: str = Field(default="", max_length=1000)
    prompt_guidelines: str = Field(default="", max_length=4000)


class BatchReshootReq(BaseModel):
    shot_ids: list[str] = Field(min_length=1)
    keep_continuity: bool = True
    note: str = Field(default="", max_length=2000)


class AvatarConsentReq(BaseModel):
    authorized: bool = False
    subject_type: Literal["self", "licensed_talent"] = "self"
    consent_proof_asset_id: str | None = None
    sample_asset_ids: list[str] = Field(default_factory=list, max_length=100)
    reviewed_by_human: bool = False
    notes: str = Field(default="", max_length=2000)


class UnderstandReq(BaseModel):
    asset_id: str
    project_id: str | None = None
    question: str = Field(default="", max_length=2000)


class AutoSelectReq(BaseModel):
    capability: str = Field(min_length=1, max_length=80)
    project_id: str | None = None
    min_quality_score: float | None = Field(default=None, ge=0.0, le=100.0)
    max_vram_gb: float | None = Field(default=None, gt=0.0, le=2048.0)
    prefer_speed: bool = False


class AutoTuneReq(BaseModel):
    project_id: str | None = None
    capability: str = Field(min_length=1, max_length=80)
    current_params: dict[str, Any] = Field(default_factory=dict)
    goal: Literal["speed", "quality", "vram_fit"]
    reason: str = Field(default="", max_length=500)


class WebSearchConfigReq(BaseModel):
    enabled: bool = False
    provider_url: str | None = Field(default=None, max_length=500)
    max_results: int | None = Field(default=None, ge=1, le=50)


class WebSearchReq(BaseModel):
    query: str = Field(min_length=1, max_length=500)
    max_results: int | None = Field(default=None, ge=1, le=50)
    project_id: str | None = None


class CoordinatesSpec(BaseModel):
    lat: float = Field(ge=-90.0, le=90.0)
    lng: float = Field(ge=-180.0, le=180.0)


class SceneReferenceReq(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    asset_id: str | None = None
    source_license: str = Field(min_length=1, max_length=200)
    location_name: str = Field(default="", max_length=200)
    coordinates: CoordinatesSpec | None = None
    notes: str = Field(default="", max_length=2000)


class SandboxExecReq(BaseModel):
    command: str = Field(min_length=1, max_length=100)
    args: list[str] = Field(default_factory=list, max_length=32)
    confirmed: bool = False
    confirmation_token: str = ""
    project_id: str | None = None
