"""Unified single-source-of-truth ORM models for NARRALUME.

Supports first-class multi-episode short-drama hierarchy:
Series -> Episode -> Project -> Revision -> Scene -> Shot -> Take
plus full 86-contract entities (Assets, Workers, Leases, Jobs, Timeline, Agent,
Workflows, Single-Subscription Cognition, Trends, References, Recipes, Adaptations,
Production Runs, Quality Findings, and Feedback).
"""
from __future__ import annotations

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, JSON, String, Text
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class SeriesModel(Base):
    __tablename__ = "series"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    logline: Mapped[str] = mapped_column(Text, default="")
    genre: Mapped[str] = mapped_column(String(64), default="short_drama")
    story_bible: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class CharacterBibleModel(Base):
    __tablename__ = "character_bible"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    series_id: Mapped[str | None] = mapped_column(String(64), ForeignKey("series.id"), nullable=True)
    project_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    role: Mapped[str] = mapped_column(String(64), default="lead")
    appearance: Mapped[str] = mapped_column(Text, default="")
    costume: Mapped[str] = mapped_column(Text, default="")
    voice_profile: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    ref_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    lora_lock_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ProjectModel(Base):
    __tablename__ = "projects"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    series_id: Mapped[str | None] = mapped_column(String(64), ForeignKey("series.id"), nullable=True)
    episode_number: Mapped[int] = mapped_column(Integer, default=1)
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    prompt: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String(32), default="in_progress")
    active_mode: Mapped[str] = mapped_column(String(32), default="guided")
    guided_step: Mapped[int] = mapped_column(Integer, default=1)
    current_revision: Mapped[str] = mapped_column(String(64), default=_uuid)
    settings: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    script_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    timeline_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    style_bible_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    cover_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class RevisionModel(Base):
    __tablename__ = "revisions"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String(64), ForeignKey("projects.id"), index=True)
    parent_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    author_id: Mapped[str] = mapped_column(String(64), default="creator")
    command: Mapped[str] = mapped_column(String(128), nullable=False)
    delta: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ShotModel(Base):
    __tablename__ = "shots"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String(64), ForeignKey("projects.id"), index=True)
    scene_id: Mapped[str] = mapped_column(String(64), default="scene-01")
    order_index: Mapped[int] = mapped_column(Integer, default=1)
    title: Mapped[str] = mapped_column(String(255), default="")
    duration_frames: Mapped[int] = mapped_column(Integer, default=144)
    prompt: Mapped[str] = mapped_column(Text, default="")
    negative_prompt: Mapped[str | None] = mapped_column(Text, nullable=True)
    ref_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    character_states: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    camera: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    selected_take_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    locked: Mapped[bool] = mapped_column(Boolean, default=False)
    sound_cues: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    preview_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="draft")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class TakeModel(Base):
    __tablename__ = "takes"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    shot_id: Mapped[str] = mapped_column(String(64), ForeignKey("shots.id"), index=True)
    job_id: Mapped[str] = mapped_column(String(64), index=True)
    output_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    input_digest: Mapped[str] = mapped_column(String(64), default="")
    params: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    actual_seed: Mapped[int] = mapped_column(Integer, default=0)
    model_lock_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    workflow_sha: Mapped[str] = mapped_column(String(64), default="")
    scores: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    approved: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class AssetModel(Base):
    __tablename__ = "assets"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    sha256: Mapped[str] = mapped_column(String(64), index=True)
    size: Mapped[int] = mapped_column(Integer, default=0)
    mime: Mapped[str] = mapped_column(String(128), default="application/octet-stream")
    media_info: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    source: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    immutable: Mapped[bool] = mapped_column(Boolean, default=True)
    proxy_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    original_name: Mapped[str] = mapped_column(String(255), default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class UploadSessionModel(Base):
    __tablename__ = "upload_sessions"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    size: Mapped[int] = mapped_column(Integer, nullable=False)
    media_type: Mapped[str] = mapped_column(String(128), nullable=False)
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    chunk_size: Mapped[int] = mapped_column(Integer, default=4_194_304)
    received_ranges: Mapped[list[int]] = mapped_column(JSON, default=list)
    committed: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class WorkerModel(Base):
    __tablename__ = "workers"
    id: Mapped[str] = mapped_column(String(64), primary_key=True)
    registration_id: Mapped[str] = mapped_column(String(64), default=_uuid)
    pool: Mapped[str] = mapped_column(String(32), default="cpu")
    gpu_uuid: Mapped[str] = mapped_column(String(128), default="CPU-ONLY")
    gpu_name: Mapped[str] = mapped_column(String(128), default="CPU")
    vram_bytes: Mapped[int] = mapped_column(Integer, default=0)
    ram_bytes: Mapped[int] = mapped_column(Integer, default=0)
    disk_free_bytes: Mapped[int] = mapped_column(Integer, default=0)
    driver: Mapped[str] = mapped_column(String(64), default="none")
    version: Mapped[str] = mapped_column(String(64), default="1.0.0")
    local_engines: Mapped[list[str]] = mapped_column(JSON, default=list)
    capability_manifest: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    health: Mapped[str] = mapped_column(String(32), default="online")
    active_attempt: Mapped[str | None] = mapped_column(String(64), nullable=True)
    last_seen: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class QualificationModel(Base):
    __tablename__ = "qualifications"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    device_uuid: Mapped[str] = mapped_column(String(128), index=True)
    pool: Mapped[str] = mapped_column(String(32), default="video")
    task_type: Mapped[str] = mapped_column(String(64), nullable=False)
    model_lock: Mapped[str] = mapped_column(String(128), nullable=False)
    workflow_sha: Mapped[str] = mapped_column(String(64), default="default")
    evidence_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    expiry: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ClusterPolicyModel(Base):
    __tablename__ = "cluster_policies"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    policy_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    preview_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    applied: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class JobModel(Base):
    __tablename__ = "jobs"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    kind: Mapped[str] = mapped_column(String(64), nullable=False)
    input_digest: Mapped[str] = mapped_column(String(64), default="")
    input_assets: Mapped[list[str]] = mapped_column(JSON, default=list)
    workflow_sha: Mapped[str] = mapped_column(String(64), default="default")
    model_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    seed: Mapped[int] = mapped_column(Integer, default=0)
    params: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    budget: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    priority: Mapped[int] = mapped_column(Integer, default=0)
    state: Mapped[str] = mapped_column(String(32), default="queued", index=True)
    wait_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)
    attempt_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    worker_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    fence: Mapped[int] = mapped_column(Integer, default=0)
    progress: Mapped[float | None] = mapped_column(Float, nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String(128), index=True)
    outputs: Mapped[list[str]] = mapped_column(JSON, default=list)
    events: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class AgentSessionModel(Base):
    __tablename__ = "agent_sessions"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    mode: Mapped[str] = mapped_column(String(32), default="assisted")
    messages: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class AgentPlanModel(Base):
    __tablename__ = "agent_plans"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    session_id: Mapped[str] = mapped_column(String(64), index=True)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    proposals: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    diff_preview: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    applied: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class WorkflowDefModel(Base):
    __tablename__ = "workflows"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    version: Mapped[str] = mapped_column(String(64), default="1.0.0")
    schema_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    digest: Mapped[str] = mapped_column(String(64), nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class WorkflowRunModel(Base):
    __tablename__ = "workflow_runs"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    workflow_id: Mapped[str] = mapped_column(String(64), index=True)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    version: Mapped[str] = mapped_column(String(64), default="1.0.0")
    state: Mapped[str] = mapped_column(String(32), default="WAITING_DEVICE")
    inputs: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    budget: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    steps: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    logs: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    outputs: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    orchestrator_meta: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class ProviderConnectionModel(Base):
    __tablename__ = "provider_connections"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    provider_id: Mapped[str] = mapped_column(String(64), nullable=False)
    official_flow_id: Mapped[str] = mapped_column(String(64), default="official_cli")
    consent_scope: Mapped[list[str]] = mapped_column(JSON, default=list)
    state: Mapped[str] = mapped_column(String(32), default="ready")
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class CognitionTaskModel(Base):
    __tablename__ = "cognition_tasks"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    role: Mapped[str] = mapped_column(String(64), nullable=False)
    input_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    context_version: Mapped[str] = mapped_column(String(64), default="1")
    schema_id: Mapped[str] = mapped_column(String(64), default="Script")
    consent_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    state: Mapped[str] = mapped_column(String(32), default="WAITING_MANUAL")
    route: Mapped[str] = mapped_column(String(64), default="manual_handoff")
    route_reason: Mapped[str] = mapped_column(Text, default="")
    handoff_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    handoff_envelope: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    validated_result: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    receipts: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class TrendImportModel(Base):
    __tablename__ = "trend_imports"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    source_id: Mapped[str] = mapped_column(String(64), nullable=False)
    market: Mapped[str] = mapped_column(String(32), default="US")
    time_range: Mapped[str] = mapped_column(String(64), default="7d")
    status: Mapped[str] = mapped_column(String(32), default="staged")
    rows: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    rejected_rows: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    coverage: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    provenance: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class TrendCandidateModel(Base):
    __tablename__ = "trend_candidates"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    import_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    platform: Mapped[str] = mapped_column(String(64), index=True)
    source_id: Mapped[str] = mapped_column(String(128), nullable=False)
    title: Mapped[str] = mapped_column(String(255), default="")
    market: Mapped[str] = mapped_column(String(32), index=True, default="US")
    language: Mapped[str] = mapped_column(String(32), default="en")
    category: Mapped[str] = mapped_column(String(64), default="short_drama")
    disposition: Mapped[str] = mapped_column(String(32), default="active")
    revision: Mapped[int] = mapped_column(Integer, default=1)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    provenance: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    snapshots: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    published_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ReferenceModel(Base):
    __tablename__ = "references"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    source_asset_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    source_snapshot_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    permission: Mapped[str] = mapped_column(String(64), nullable=False)
    immutable_source_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    analysis_revision: Mapped[int] = mapped_column(Integer, default=1)
    analysis_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    video_md: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class RecipeModel(Base):
    __tablename__ = "recipes"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    analysis_revision_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    traits: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    conflicts: Mapped[list[str]] = mapped_column(JSON, default=list)
    originality_constraints: Mapped[list[str]] = mapped_column(JSON, default=list)
    provenance: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class AdaptationModel(Base):
    __tablename__ = "adaptations"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    recipe_id: Mapped[str] = mapped_column(String(64), index=True)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    status: Mapped[str] = mapped_column(String(32), default="draft")
    brief: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    script: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    alternatives: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    qa_state: Mapped[str] = mapped_column(String(32), default="PENDING_REVIEW")
    approved_revision: Mapped[int | None] = mapped_column(Integer, nullable=True)
    workflow_draft_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ProductionPlanModel(Base):
    __tablename__ = "production_plans"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    workflow_draft_id: Mapped[str] = mapped_column(String(64), index=True)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    variant_factors: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    variants: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    budget: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    cost_estimate: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ProductionRunModel(Base):
    __tablename__ = "production_runs"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    plan_id: Mapped[str] = mapped_column(String(64), index=True)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    revision: Mapped[int] = mapped_column(Integer, default=1)
    state: Mapped[str] = mapped_column(String(32), default="WAITING_DEVICE")
    job_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    locked_shots: Mapped[list[str]] = mapped_column(JSON, default=list)
    artifacts: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    quality_findings: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    feedback_records: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class IdempotencyModel(Base):
    __tablename__ = "idempotency_keys"
    key: Mapped[str] = mapped_column(String(192), primary_key=True)
    request_hash: Mapped[str] = mapped_column(String(64), nullable=False)
    response_body: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class EventLogModel(Base):
    __tablename__ = "event_logs"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    event_type: Mapped[str] = mapped_column(String(64), nullable=False)
    project_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class PairingTokenModel(Base):
    __tablename__ = "pairing_tokens"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    worker_public_id: Mapped[str] = mapped_column(String(128), index=True)
    token_sha256: Mapped[str] = mapped_column(String(64), nullable=False)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class AccountProfileModel(Base):
    """Multi-account subscription & cloud benefit vault (Google/Gemini, Claude, OpenAI, Cloud GPU)."""

    __tablename__ = "account_profiles"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    vendor: Mapped[str] = mapped_column(String(32), index=True)  # google_gemini | anthropic_claude | openai_codex | google_cloud_gpu
    label: Mapped[str] = mapped_column(String(128), nullable=False)
    account_email: Mapped[str] = mapped_column(String(255), default="")
    tier: Mapped[str] = mapped_column(String(32), default="pro")  # ultra | pro | max | plus | team | free
    auth_mode: Mapped[str] = mapped_column(String(32), default="official_cli")  # official_cli (primary) | browser_profile (primary) | api_key (backup)
    api_key: Mapped[str] = mapped_column(Text, default="")
    cli_config_dir: Mapped[str] = mapped_column(String(512), default="")
    browser_profile: Mapped[str] = mapped_column(String(128), default="")
    gcp_project_id: Mapped[str] = mapped_column(String(128), default="")
    default_model: Mapped[str] = mapped_column(String(128), default="")
    veo_model: Mapped[str] = mapped_column(String(128), default="veo-3.1-fast-generate-preview")
    is_active: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    quota_status: Mapped[str] = mapped_column(String(32), default="active")  # active | quota_low | exhausted | cooldown
    requests_used: Mapped[int] = mapped_column(Integer, default=0)
    cooldown_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    auto_failover: Mapped[bool] = mapped_column(Boolean, default=True)
    notes: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class ReferencePackModel(Base):
    """Unified ReferencePack library for Character, Product/Prop, Scene, and Style packs (A03-11..14, A09, A28-01/02)."""

    __tablename__ = "reference_packs"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    pack_type: Mapped[str] = mapped_column(String(32), index=True, default="character")  # character | product | scene | style
    name: Mapped[str] = mapped_column(String(128), nullable=False)
    description: Mapped[str] = mapped_column(Text, default="")
    ref_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    ref_weights: Mapped[dict[str, float]] = mapped_column(JSON, default=dict)
    attributes: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    shot_states: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class BrandKitModel(Base):
    """Deterministic Brand Kit & Motion Overlay definitions per project (A13-01..12)."""

    __tablename__ = "brand_kits"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String(64), index=True)
    name: Mapped[str] = mapped_column(String(128), default="默认品牌套件")
    logo_asset_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    primary_color: Mapped[str] = mapped_column(String(32), default="#5B6BFF")
    secondary_color: Mapped[str] = mapped_column(String(32), default="#17181B")
    accent_color: Mapped[str] = mapped_column(String(32), default="#34D399")
    font_family: Mapped[str] = mapped_column(String(128), default="Microsoft YaHei")
    motion_presets: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    overlays: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class BenchmarkRecordModel(Base):
    """Persistent GPU/model generation duration & benchmark history (A18-15/16, A24-02/03)."""

    __tablename__ = "benchmark_records"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    worker_id: Mapped[str] = mapped_column(String(64), index=True, default="local")
    gpu_name: Mapped[str] = mapped_column(String(128), default="Unknown GPU")
    task_type: Mapped[str] = mapped_column(String(64), index=True)
    model_id: Mapped[str] = mapped_column(String(128), default="default")
    width: Mapped[int] = mapped_column(Integer, default=832)
    height: Mapped[int] = mapped_column(Integer, default=480)
    frames: Mapped[int] = mapped_column(Integer, default=1)
    duration_s: Mapped[float] = mapped_column(Float, default=0.0)
    vram_peak_mb: Mapped[float] = mapped_column(Float, default=0.0)
    status: Mapped[str] = mapped_column(String(32), default="succeeded")
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class LanSessionModel(Base):
    """Scoped LAN multi-device browser/client session (`owner` or read-only `viewer`) with TTL & revocation."""

    __tablename__ = "lan_sessions"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    label: Mapped[str] = mapped_column(String(128), default="局域网设备")
    role: Mapped[str] = mapped_column(String(16), default="viewer", index=True)  # owner | viewer
    token_sha256: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    device_hint: Mapped[str] = mapped_column(String(255), default="")
    revoked: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class PublishMonitorModel(Base):
    """Scalable SQLite/PostgreSQL global publish viewership monitor (zero 500-item truncation cap)."""

    __tablename__ = "publish_monitors"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    url: Mapped[str] = mapped_column(Text, default="", index=True)
    platform: Mapped[str] = mapped_column(String(64), index=True, default="其他平台")
    video_id: Mapped[str] = mapped_column(String(128), default="")
    market: Mapped[str] = mapped_column(String(32), index=True, default="US")
    title: Mapped[str] = mapped_column(String(255), default="")
    title_locked: Mapped[bool] = mapped_column(Boolean, default=False)
    thumbnail_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    project_id: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    run_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    revision_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    variant_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    recipe_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    hook_label: Mapped[str | None] = mapped_column(String(128), nullable=True)
    auto_poll: Mapped[bool] = mapped_column(Boolean, default=True)
    poll_interval_minutes: Mapped[int] = mapped_column(Integer, default=60)
    auth_state: Mapped[str] = mapped_column(String(64), default="public_or_manual")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    last_polled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)


class PublishSnapshotModel(Base):
    """Time-series publish performance observation with exact timestamp, source, and metric provenance."""

    __tablename__ = "publish_snapshots"
    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    monitor_id: Mapped[str] = mapped_column(String(64), ForeignKey("publish_monitors.id", ondelete="CASCADE"), index=True)
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)
    platform: Mapped[str] = mapped_column(String(64), default="")
    video_id: Mapped[str] = mapped_column(String(128), default="")
    source: Mapped[str] = mapped_column(String(64), default="unavailable")
    metric_status: Mapped[str] = mapped_column(String(64), default="PENDING")
    title: Mapped[str | None] = mapped_column(String(255), nullable=True)
    thumbnail_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    duration_s: Mapped[int | None] = mapped_column(Integer, nullable=True)
    views: Mapped[int | None] = mapped_column(Integer, nullable=True)
    likes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    comments: Mapped[int | None] = mapped_column(Integer, nullable=True)
    shares: Mapped[int | None] = mapped_column(Integer, nullable=True)
    favorites: Mapped[int | None] = mapped_column(Integer, nullable=True)
    retention_3s_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    completion_rate_pct: Mapped[float | None] = mapped_column(Float, nullable=True)
    metric_definitions: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    note: Mapped[str] = mapped_column(Text, default="")


class SeriesContinuityEntryModel(Base):
    """Atomic cross-episode & intra-episode continuity ledger with optimistic version CAS, draft/lock & asset provenance."""

    __tablename__ = "series_continuity_entries"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    series_id: Mapped[str] = mapped_column(String(64), ForeignKey("series.id", ondelete="CASCADE"), index=True)
    entity_type: Mapped[str] = mapped_column(String(32), index=True)  # character_state | costume | prop_state | scene_state | plot_debt | foreshadow | lock | episode_summary
    entity_id: Mapped[str] = mapped_column(String(128), index=True)
    state_kind: Mapped[str] = mapped_column(String(64), default="attribute", index=True)
    effective_from_ep: Mapped[int] = mapped_column(Integer, default=1, index=True)
    effective_to_ep: Mapped[int | None] = mapped_column(Integer, nullable=True, index=True)
    effective_from_scene_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    effective_from_shot_id: Mapped[str | None] = mapped_column(String(64), nullable=True, index=True)
    effective_order_index: Mapped[int | None] = mapped_column(Integer, nullable=True)
    draft_state: Mapped[str] = mapped_column(String(24), default="approved", index=True)  # draft | approved
    status: Mapped[str] = mapped_column(String(32), default="active", index=True)  # active | resolved | superseded
    locked: Mapped[bool] = mapped_column(Boolean, default=False, index=True)
    version: Mapped[int] = mapped_column(Integer, default=1)
    previous_version_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    source_origin: Mapped[str] = mapped_column(String(128), default="manual")  # manual | script | shot_commit | qc_review | rea_video_prescan
    asset_version_ref: Mapped[str | None] = mapped_column(String(128), nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    updated_by_run_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class StudioProductionQueueModel(Base):
    """Business authorization, priority, budget & Temporal Workflow projection table (NEVER a second scheduling engine)."""

    __tablename__ = "studio_production_queue"
    id: Mapped[str] = mapped_column(String(64), primary_key=True, default=_uuid)
    target_type: Mapped[str] = mapped_column(String(32), index=True, default="series")  # series | project | viral_batch
    target_id: Mapped[str] = mapped_column(String(64), index=True)
    title: Mapped[str] = mapped_column(String(255), default="")
    priority: Mapped[int] = mapped_column(Integer, default=100, index=True)
    authorization_receipt: Mapped[str] = mapped_column(String(255), default="")
    strategy: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    budget_cap: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    temporal_workflow_id: Mapped[str | None] = mapped_column(String(192), nullable=True, index=True)
    state: Mapped[str] = mapped_column(String(32), default="QUEUED", index=True)  # Projected from Temporal: QUEUED | RUNNING | PAUSED | WAITING_GATE | WAITING_AI_QUOTA | SUCCEEDED | FAILED | CANCELLED
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)
