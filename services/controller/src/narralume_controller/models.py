"""Unified single-source-of-truth ORM models for NARRALUME.

Supports first-class multi-episode short-drama hierarchy:
Series -> Episode -> Project -> Revision -> Scene -> Shot -> Take
plus full 86-contract entities (Assets, Workers, Leases, Jobs, Timeline, Agent,
Workflows, Single-Subscription Cognition, Trends, References, Recipes, Adaptations,
Production Runs, Quality Findings, and Feedback).
"""
from __future__ import annotations

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
)
from sqlalchemy.orm import Mapped, mapped_column

from .db import Base


def _uuid() -> str:
    return str(uuid.uuid4())


def _utcnow() -> datetime:
    return datetime.now(UTC)


class SeriesModel(Base):
    __tablename__ = "series"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    title: Mapped[str] = mapped_column(String, nullable=False)
    logline: Mapped[str] = mapped_column(Text, default="")
    genre: Mapped[str] = mapped_column(String, default="short_drama")
    story_bible: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class CharacterBibleModel(Base):
    __tablename__ = "character_bible"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    series_id: Mapped[str | None] = mapped_column(String, ForeignKey("series.id"), nullable=True)
    project_id: Mapped[str | None] = mapped_column(String, nullable=True)
    name: Mapped[str] = mapped_column(String, nullable=False)
    role: Mapped[str] = mapped_column(String, default="lead")
    appearance: Mapped[str] = mapped_column(Text, default="")
    costume: Mapped[str] = mapped_column(Text, default="")
    voice_profile: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    ref_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    lora_lock_id: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class CastModel(Base):
    """造型室里做好的角色、场景、道具，哪部片都能请来用。"""

    __tablename__ = "cast_library"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=lambda: f"cast-{_uuid()}")
    kind: Mapped[str] = mapped_column(String, index=True)
    name: Mapped[str] = mapped_column(String, default="")
    request: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    design: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    pictures: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    voice: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    tags: Mapped[list[str]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class ToolboxItemModel(Base):
    """某个环节里用户自己存的一份提示词、技能或工作流，连同改过的每一版。"""

    __tablename__ = "toolbox_items"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    stage: Mapped[str] = mapped_column(String, index=True)
    kind: Mapped[str] = mapped_column(String)
    name: Mapped[str] = mapped_column(String)
    versions: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    current: Mapped[int] = mapped_column(BigInteger, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class ProjectModel(Base):
    __tablename__ = "projects"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    series_id: Mapped[str | None] = mapped_column(String, ForeignKey("series.id"), nullable=True)
    episode_number: Mapped[int] = mapped_column(BigInteger, default=1)
    title: Mapped[str] = mapped_column(String, nullable=False)
    prompt: Mapped[str] = mapped_column(Text, default="")
    status: Mapped[str] = mapped_column(String, default="in_progress")
    active_mode: Mapped[str] = mapped_column(String, default="guided")
    guided_step: Mapped[int] = mapped_column(BigInteger, default=3)
    current_revision: Mapped[str] = mapped_column(String, default=_uuid)
    settings: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    script_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    timeline_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    style_bible_id: Mapped[str | None] = mapped_column(String, nullable=True)
    cover_url: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class RevisionModel(Base):
    __tablename__ = "revisions"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str | None] = mapped_column(String, ForeignKey("projects.id"), index=True, nullable=True)
    owner_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)  # 还没进项目的配方、改编稿也留历史
    parent_id: Mapped[str | None] = mapped_column(String, nullable=True)
    author_id: Mapped[str] = mapped_column(String, default="creator")
    command: Mapped[str] = mapped_column(String, nullable=False)
    delta: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    snapshot: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    digest: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ShotModel(Base):
    __tablename__ = "shots"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String, ForeignKey("projects.id"), index=True)
    scene_id: Mapped[str] = mapped_column(String, default="scene-01")
    order_index: Mapped[int] = mapped_column(BigInteger, default=1)
    title: Mapped[str] = mapped_column(String, default="")
    duration_frames: Mapped[int] = mapped_column(BigInteger, default=144)
    prompt: Mapped[str] = mapped_column(Text, default="")
    negative_prompt: Mapped[str | None] = mapped_column(Text, nullable=True)
    ref_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    character_states: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    camera: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    selected_take_id: Mapped[str | None] = mapped_column(String, nullable=True)
    locked: Mapped[bool] = mapped_column(Boolean, default=False)
    sound_cues: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    preview_url: Mapped[str | None] = mapped_column(String, nullable=True)
    status: Mapped[str] = mapped_column(String, default="draft")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class TakeModel(Base):
    __tablename__ = "takes"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    shot_id: Mapped[str] = mapped_column(String, ForeignKey("shots.id"), index=True)
    job_id: Mapped[str] = mapped_column(String, index=True)
    output_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    input_digest: Mapped[str] = mapped_column(String, default="")
    params: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    actual_seed: Mapped[int] = mapped_column(BigInteger, default=0)
    model_lock_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    workflow_sha: Mapped[str] = mapped_column(String, default="")
    scores: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    approved: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class AssetModel(Base):
    __tablename__ = "assets"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    sha256: Mapped[str] = mapped_column(String, index=True)
    size: Mapped[int] = mapped_column(BigInteger, default=0)
    mime: Mapped[str] = mapped_column(String, default="application/octet-stream")
    media_info: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    source: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    immutable: Mapped[bool] = mapped_column(Boolean, default=True)
    proxy_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    original_name: Mapped[str] = mapped_column(String, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)


class AssetDependencyModel(Base):
    """Directed asset lineage edge: upstream regeneration marks downstream assets stale."""

    __tablename__ = "asset_dependencies"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    upstream_asset_id: Mapped[str] = mapped_column(String, ForeignKey("assets.id", ondelete="CASCADE"), index=True)
    downstream_asset_id: Mapped[str] = mapped_column(String, ForeignKey("assets.id", ondelete="CASCADE"), index=True)
    relation: Mapped[str] = mapped_column(String, default="derived_from")
    project_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class CollectionModel(Base):
    """素材集合：同一个素材可以放进好几个集合。"""

    __tablename__ = "collections"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    title: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class CollectionItemModel(Base):
    __tablename__ = "collection_items"
    collection_id: Mapped[str] = mapped_column(String, ForeignKey("collections.id", ondelete="CASCADE"), primary_key=True)
    asset_id: Mapped[str] = mapped_column(String, ForeignKey("assets.id", ondelete="CASCADE"), primary_key=True, index=True)


class UploadSessionModel(Base):
    __tablename__ = "upload_sessions"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    sha256: Mapped[str] = mapped_column(String, nullable=False)
    size: Mapped[int] = mapped_column(BigInteger, nullable=False)
    media_type: Mapped[str] = mapped_column(String, nullable=False)
    filename: Mapped[str] = mapped_column(String, nullable=False)
    chunk_size: Mapped[int] = mapped_column(BigInteger, default=4_194_304)
    received_ranges: Mapped[list[int]] = mapped_column(JSON, default=list)
    committed: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class WorkerModel(Base):
    __tablename__ = "workers"
    id: Mapped[str] = mapped_column(String, primary_key=True)
    registration_id: Mapped[str] = mapped_column(String, default=_uuid)
    pool: Mapped[str] = mapped_column(String, default="cpu")
    gpu_uuid: Mapped[str] = mapped_column(String, default="CPU-ONLY")
    gpu_name: Mapped[str] = mapped_column(String, default="CPU")
    vram_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    ram_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    disk_free_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    driver: Mapped[str] = mapped_column(String, default="none")
    version: Mapped[str] = mapped_column(String, default="1.4.0")
    local_engines: Mapped[list[str]] = mapped_column(JSON, default=list)
    capability_manifest: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    health: Mapped[str] = mapped_column(String, default="online")
    active_attempt: Mapped[str | None] = mapped_column(String, nullable=True)
    last_seen: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class QualificationModel(Base):
    __tablename__ = "qualifications"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    device_uuid: Mapped[str] = mapped_column(String, index=True)
    pool: Mapped[str] = mapped_column(String, default="video")
    task_type: Mapped[str] = mapped_column(String, nullable=False)
    model_lock: Mapped[str] = mapped_column(String, nullable=False)
    workflow_sha: Mapped[str] = mapped_column(String, default="default")
    evidence_hash: Mapped[str] = mapped_column(String, nullable=False)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    expiry: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ClusterPolicyModel(Base):
    __tablename__ = "cluster_policies"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    policy_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    preview_id: Mapped[str | None] = mapped_column(String, nullable=True)
    applied: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class JobModel(Base):
    __tablename__ = "jobs"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String, index=True)
    kind: Mapped[str] = mapped_column(String, nullable=False)
    input_digest: Mapped[str] = mapped_column(String, default="")
    input_assets: Mapped[list[str]] = mapped_column(JSON, default=list)
    workflow_sha: Mapped[str] = mapped_column(String, default="default")
    model_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    seed: Mapped[int] = mapped_column(BigInteger, default=0)
    params: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    budget: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    priority: Mapped[int] = mapped_column(BigInteger, default=0)
    state: Mapped[str] = mapped_column(String, default="queued", index=True)
    wait_reason: Mapped[str | None] = mapped_column(String, nullable=True)
    attempt_id: Mapped[str | None] = mapped_column(String, nullable=True)
    worker_id: Mapped[str | None] = mapped_column(String, nullable=True)
    fence: Mapped[int] = mapped_column(BigInteger, default=0)
    progress: Mapped[float | None] = mapped_column(Float, nullable=True)
    idempotency_key: Mapped[str] = mapped_column(String, index=True)
    outputs: Mapped[list[str]] = mapped_column(JSON, default=list)
    events: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class AgentSessionModel(Base):
    __tablename__ = "agent_sessions"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String, index=True)
    mode: Mapped[str] = mapped_column(String, default="assisted")
    messages: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class AgentPlanModel(Base):
    __tablename__ = "agent_plans"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    session_id: Mapped[str] = mapped_column(String, index=True)
    project_id: Mapped[str] = mapped_column(String, index=True)
    proposals: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    diff_preview: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    applied: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class WorkflowDefModel(Base):
    __tablename__ = "workflows"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    version: Mapped[str] = mapped_column(String, default="1.0.0")
    schema_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    digest: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class WorkflowRunModel(Base):
    __tablename__ = "workflow_runs"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    workflow_id: Mapped[str] = mapped_column(String, index=True)
    project_id: Mapped[str] = mapped_column(String, index=True)
    version: Mapped[str] = mapped_column(String, default="1.0.0")
    state: Mapped[str] = mapped_column(String, default="WAITING_DEVICE")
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
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    provider_id: Mapped[str] = mapped_column(String, nullable=False)
    official_flow_id: Mapped[str] = mapped_column(String, default="official_cli")
    consent_scope: Mapped[list[str]] = mapped_column(JSON, default=list)
    state: Mapped[str] = mapped_column(String, default="ready")
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class CognitionTaskModel(Base):
    __tablename__ = "cognition_tasks"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String, index=True)
    role: Mapped[str] = mapped_column(String, nullable=False)
    input_asset_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    context_version: Mapped[str] = mapped_column(String, default="1")
    schema_id: Mapped[str] = mapped_column(String, default="Script")
    consent_id: Mapped[str | None] = mapped_column(String, nullable=True)
    state: Mapped[str] = mapped_column(String, default="WAITING_MANUAL")
    route: Mapped[str] = mapped_column(String, default="manual_handoff")
    route_reason: Mapped[str] = mapped_column(Text, default="")
    handoff_id: Mapped[str | None] = mapped_column(String, nullable=True)
    handoff_envelope: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    validated_result: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    receipts: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class PublishAccountModel(Base):
    """发布用的平台账号。登录状态留在登录的那台电脑上，这里只记名字。"""
    __tablename__ = "publish_accounts"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    platform: Mapped[str] = mapped_column(String, nullable=False)
    name: Mapped[str] = mapped_column(String, nullable=False)
    worker_id: Mapped[str] = mapped_column(String, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class TrendImportModel(Base):
    __tablename__ = "trend_imports"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    source_id: Mapped[str] = mapped_column(String, nullable=False)
    market: Mapped[str] = mapped_column(String, default="")
    time_range: Mapped[str] = mapped_column(String, default="7d")
    status: Mapped[str] = mapped_column(String, default="staged")
    rows: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    rejected_rows: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    coverage: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    provenance: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class TrendCandidateModel(Base):
    __tablename__ = "trend_candidates"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    import_id: Mapped[str | None] = mapped_column(String, nullable=True)
    platform: Mapped[str] = mapped_column(String, index=True)
    source_id: Mapped[str] = mapped_column(String, nullable=False)
    title: Mapped[str] = mapped_column(String, default="")
    market: Mapped[str] = mapped_column(String, index=True, default="")  # 面向哪个市场。这几栏来源没说就空着，不猜
    language: Mapped[str] = mapped_column(String, default="")  # 口播语言
    subtitle_language: Mapped[str] = mapped_column(String, default="")
    creator_region: Mapped[str] = mapped_column(String, default="")
    audience_region: Mapped[str] = mapped_column(String, default="")
    category: Mapped[str] = mapped_column(String, default="short_drama")
    disposition: Mapped[str] = mapped_column(String, default="active")
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    metrics: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    provenance: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    snapshots: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    observed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class TrendAdviceModel(Base):
    """AI 看完热点给的选题建议。cited 是当时引用的那几条数据，之后数字变了也查得到原样。"""

    __tablename__ = "trend_advice"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    want: Mapped[str] = mapped_column(Text, default="")
    answer: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    cited: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    covers: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, index=True)


class ReferenceModel(Base):
    __tablename__ = "references"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String, index=True)
    source_asset_id: Mapped[str | None] = mapped_column(String, nullable=True)
    source_snapshot_id: Mapped[str | None] = mapped_column(String, nullable=True)
    permission: Mapped[str] = mapped_column(String, nullable=False)
    immutable_source_hash: Mapped[str] = mapped_column(String, nullable=False)
    analysis_revision: Mapped[int] = mapped_column(BigInteger, default=1)
    analysis_data: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    video_md: Mapped[str] = mapped_column(Text, default="")
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class RecipeModel(Base):
    __tablename__ = "recipes"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String, index=True)
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    analysis_revision_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    traits: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    conflicts: Mapped[list[str]] = mapped_column(JSON, default=list)
    originality_constraints: Mapped[list[str]] = mapped_column(JSON, default=list)
    provenance: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class AdaptationModel(Base):
    __tablename__ = "adaptations"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    recipe_id: Mapped[str] = mapped_column(String, index=True)
    project_id: Mapped[str] = mapped_column(String, index=True)
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    status: Mapped[str] = mapped_column(String, default="draft")
    brief: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    script: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    alternatives: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    qa_state: Mapped[str] = mapped_column(String, default="PENDING_REVIEW")
    approved_revision: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    workflow_draft_id: Mapped[str | None] = mapped_column(String, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ProductionPlanModel(Base):
    __tablename__ = "production_plans"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    workflow_draft_id: Mapped[str] = mapped_column(String, index=True)
    project_id: Mapped[str] = mapped_column(String, index=True)
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    variant_factors: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    variants: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    budget: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    cost_estimate: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class ProductionRunModel(Base):
    __tablename__ = "production_runs"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    plan_id: Mapped[str] = mapped_column(String, index=True)
    project_id: Mapped[str] = mapped_column(String, index=True)
    revision: Mapped[int] = mapped_column(BigInteger, default=1)
    state: Mapped[str] = mapped_column(String, default="WAITING_DEVICE")
    job_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    locked_shots: Mapped[list[str]] = mapped_column(JSON, default=list)
    artifacts: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    quality_findings: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    feedback_records: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class IdempotencyModel(Base):
    __tablename__ = "idempotency_keys"
    key: Mapped[str] = mapped_column(String, primary_key=True)
    request_hash: Mapped[str] = mapped_column(String, nullable=False)
    response_body: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class EventLogModel(Base):
    __tablename__ = "event_logs"
    id: Mapped[int] = mapped_column(BigInteger().with_variant(Integer, "sqlite"), primary_key=True, autoincrement=True)
    event_type: Mapped[str] = mapped_column(String, nullable=False)
    project_id: Mapped[str | None] = mapped_column(String, nullable=True)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class PairingTokenModel(Base):
    __tablename__ = "pairing_tokens"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    worker_public_id: Mapped[str] = mapped_column(String, index=True)
    token_sha256: Mapped[str] = mapped_column(String, nullable=False)
    revoked: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)


class FlowBatchModel(Base):
    """Persisted batch workflow orchestration with bounded concurrency & per-item retry (A20-11)."""

    __tablename__ = "flow_batches"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String, index=True)
    workflow_id: Mapped[str] = mapped_column(String, nullable=False)
    max_concurrency: Mapped[int] = mapped_column(Integer, default=4)
    state: Mapped[str] = mapped_column(String, default="running", index=True)
    items: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)


class FlowScheduleModel(Base):
    """Persisted cron workflow schedule with timezone & overlap policy (A20-26)."""

    __tablename__ = "flow_schedules"
    id: Mapped[str] = mapped_column(String, primary_key=True, default=_uuid)
    project_id: Mapped[str] = mapped_column(String, index=True)
    workflow_id: Mapped[str] = mapped_column(String, nullable=False)
    name: Mapped[str] = mapped_column(String, default="")
    cron: Mapped[str] = mapped_column(String, nullable=False)
    timezone: Mapped[str] = mapped_column(String, default="UTC")
    overlap_policy: Mapped[str] = mapped_column(String, default="skip")
    enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    inputs: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    next_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_run_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow)
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=_utcnow, onupdate=_utcnow)
