"""Baseline 49 REST/SSE contracts (/api/v1/*) + Series/Episode/Character short-drama API."""
from __future__ import annotations

import asyncio
import hashlib
import inspect
import json
import os
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, Header, HTTPException, Query, Request, Response
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import desc, func, select, update
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.asset_vault import AssetVault
from adapters.capability_registry import resolve_capability_engine
from adapters.auto_pipeline import (
    _aspect_to_dims,
    advance_runs_on_job_complete,
    control_run_child_jobs,
    dispatch_auto_generation_jobs,
    execute_auto_preproduction,
    plan_video_generation_frames,
    sync_shots_to_timeline,
)
from adapters.cluster_ops import rank_candidates_for_worker, reap_stale_workers_and_leases, should_defer_yielded_job, worker_tier_score
from adapters.cognition_router import probe_provider_capabilities
from adapters.dag_engine import compute_downstream_nodes, execute_dag_frontier, validate_and_toposort_dag
from adapters.director_graph import list_screenwriting_skills, run_director_turn
from adapters.media_engine import find_ffmpeg_binary, probe_media, render_timeline_headless, transcode_proxy
from adapters.model_registry import merge_catalog_with_live_workers, verify_imported_model
from adapters.orchestrator_bridge import dispatch_durable_workflow, probe_orchestrator_health, resolve_task_queue
from adapters.timeline_compositor import build_subtitle_text
from adapters.route_admission import (
    allowed_pools_for_task,
    bundled_spec_status,
    check_admission,
    default_commercial_models,
    is_gpu_only_task,
    load_route_policy,
)
from adapters.timeline_exchange import export_otio_file, import_otio_file
from adapters.vector_index import SemanticVectorIndex, vector_backend_status
from adapters.viral_breakdown import merge_reference_aux_result, render_video_md_blueprint, vendor_engine_status

from .. import config as ctrl_config
from ..config import settings
from ..db import get_db
from ..helpers import (
    assert_expected_revision,
    canonical_sha256,
    check_idempotency,
    default_timeline,
    emit_event,
    record_revision,
    resolve_capability_engine_or_422,
    safe_filename_part,
    save_idempotency,
)
from ..models import (
    AgentPlanModel,
    AgentSessionModel,
    AssetModel,
    CharacterBibleModel,
    ClusterPolicyModel,
    EventLogModel,
    JobModel,
    PairingTokenModel,
    ProjectModel,
    ProviderConnectionModel,
    QualificationModel,
    ReferencePackModel,
    RevisionModel,
    SeriesModel,
    ShotModel,
    TakeModel,
    UploadSessionModel,
    WorkerModel,
    WorkflowDefModel,
    WorkflowRunModel,
)

router = APIRouter(prefix="/api/v1", tags=["v1-core"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _vector_index() -> SemanticVectorIndex:
    return SemanticVectorIndex(settings.resolved_data_dir() / "vector_index" / "index.json")


def _project_characters(db: Session, proj: ProjectModel | None) -> list[CharacterBibleModel]:
    if not proj:
        return []
    cond = (
        (CharacterBibleModel.project_id == proj.id) | (CharacterBibleModel.series_id == proj.series_id)
        if proj.series_id
        else (CharacterBibleModel.project_id == proj.id)
    )
    rows = db.scalars(select(CharacterBibleModel).where(cond)).all()
    by_name: dict[str, CharacterBibleModel] = {}
    ordered: list[CharacterBibleModel] = []
    for c in rows:
        key = (c.name or "").strip().lower()
        if key and key in by_name:
            if c.project_id == proj.id:
                ordered[ordered.index(by_name[key])] = c
                by_name[key] = c
        else:
            if key:
                by_name[key] = c
            ordered.append(c)
    return ordered


def _project_authorized_assets(db: Session, proj: ProjectModel) -> list[AssetModel]:
    from adapters.series_continuity import authorized_asset_ids_for_project

    auth_ids = list(authorized_asset_ids_for_project(db, proj))
    out: list[AssetModel] = []
    for i in range(0, len(auth_ids), 500):
        out.extend(db.scalars(select(AssetModel).where(AssetModel.id.in_(auth_ids[i : i + 500]))).all())
    return out


def _resolve_project_ref_assets(
    db: Session,
    proj: ProjectModel,
    chars: list[CharacterBibleModel],
    explicit_pack_ids: list[str] | None = None,
) -> tuple[list[str], list[str], list[str], list[dict[str, Any]], list[str]]:
    from adapters.series_continuity import authorized_asset_ids_for_project, resolve_effective_reference_packs

    auth_ids = authorized_asset_ids_for_project(db, proj)
    packs = list(resolve_effective_reference_packs(db, proj))
    seen_pids = {pk.id for pk in packs}
    if explicit_pack_ids:
        for epk in db.scalars(select(ReferencePackModel).where(ReferencePackModel.id.in_(list(explicit_pack_ids)))).all():
            if epk.id not in seen_pids:
                packs.append(epk)
                seen_pids.add(epk.id)

    def _ok(aid: str) -> bool:
        a = db.get(AssetModel, aid)
        return a is None or aid in auth_ids

    char_ref_ids: list[str] = []
    pack_ref_ids: list[str] = []
    pack_notes: list[str] = []
    ref_roles: list[dict[str, Any]] = []
    for c in chars:
        for raw_aid in c.ref_asset_ids or []:
            aid = str(raw_aid or "").strip()
            if aid and aid not in char_ref_ids and _ok(aid):
                a_row = db.get(AssetModel, aid)
                if a_row and (a_row.mime or "").lower().startswith("audio/"):
                    continue
                char_ref_ids.append(aid)
                ref_roles.append({"asset_id": aid, "pack_type": "character", "character_id": c.id, "pack_name": c.name, "weight": 1.0})
    for pk in packs:
        p_weights = dict(pk.ref_weights or {})
        for raw_aid in pk.ref_asset_ids or []:
            aid = str(raw_aid or "").strip()
            if aid and aid not in pack_ref_ids and _ok(aid):
                pack_ref_ids.append(aid)
                if not any(r.get("asset_id") == aid for r in ref_roles):
                    ref_roles.append({"asset_id": aid, "pack_id": pk.id, "pack_type": pk.pack_type, "pack_name": pk.name, "weight": float(p_weights.get(aid, 1.0))})
        if pk.description or pk.name:
            pack_notes.append(f"[{pk.pack_type}:{pk.name}] {pk.description or ''}".strip())
    return char_ref_ids, pack_ref_ids, pack_notes, ref_roles, [pk.id for pk in packs]


def _apply_render_range(tl: dict[str, Any], rng: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(rng, dict) or not rng:
        return tl
    r_start_raw = rng.get("start_frame", rng.get("in_frame", rng.get("start")))
    r_end_raw = rng.get("end_frame", rng.get("out_frame", rng.get("end")))
    if r_start_raw is None and r_end_raw is None:
        return tl
    r_start = max(0, int(r_start_raw or 0))
    r_end = int(r_end_raw) if r_end_raw is not None else None
    if r_end is not None and r_end <= r_start:
        return tl
    out = json.loads(json.dumps(tl))
    out["render_range"] = {"start_frame": r_start, **({"end_frame": r_end} if r_end is not None else {})}
    for trk in out.get("tracks", []):
        new_clips: list[dict[str, Any]] = []
        for c in trk.get("clips", []):
            cs = max(0, int(c.get("timeline_start_frame", 0)))
            cd = max(1, int(c.get("timeline_duration_frames", 72)))
            ce = cs + cd
            if ce <= r_start or (r_end is not None and cs >= r_end):
                continue
            clipped_s = max(cs, r_start)
            clipped_e = min(ce, r_end) if r_end is not None else ce
            if clipped_e <= clipped_s:
                continue
            nc = dict(c)
            nc["timeline_start_frame"] = clipped_s - r_start
            nc["timeline_duration_frames"] = clipped_e - clipped_s
            nc["source_pts"] = max(0, int(c.get("source_pts", 0))) + (clipped_s - cs)
            new_clips.append(nc)
        trk["clips"] = new_clips
    return out


def _is_temporal_unavailable_error(exc: BaseException | str) -> bool:
    msg = str(exc)
    return any(
        tok in msg
        for tok in (
            "TEMPORAL_UNAVAILABLE",
            "禁止静默降级",
            "正式 Temporal Server",
            "Temporal runtime failed to start",
            "Timed out waiting for Temporal",
        )
    )


def _serialize_project(p: ProjectModel, shots: list[ShotModel] | None = None) -> dict[str, Any]:
    out = {
        "id": p.id,
        "series_id": p.series_id,
        "episode_number": p.episode_number,
        "title": p.title,
        "prompt": p.prompt,
        "status": p.status,
        "active_mode": p.active_mode,
        "guided_step": p.guided_step,
        "current_revision": p.current_revision,
        "settings": p.settings,
        "script_data": p.script_data,
        "timeline_data": p.timeline_data,
        "style_bible_id": p.style_bible_id,
        "cover_url": p.cover_url,
        "created_at": p.created_at.isoformat() if p.created_at else None,
        "updated_at": p.updated_at.isoformat() if p.updated_at else None,
    }
    if shots is not None:
        out["shots"] = [_serialize_shot(s) for s in shots]
    return out


def _serialize_shot(s: ShotModel) -> dict[str, Any]:
    import re
    from sqlalchemy.orm import object_session

    asset_id: str | None = None
    sess = object_session(s)
    if sess is not None:
        try:
            if s.selected_take_id:
                tk = sess.get(TakeModel, s.selected_take_id)
                if tk:
                    if tk.output_asset_ids:
                        asset_id = str(tk.output_asset_ids[0])
                    elif tk.job_id:
                        job = sess.get(JobModel, tk.job_id)
                        if job and job.outputs:
                            asset_id = str(job.outputs[0])
            if not asset_id:
                takes = sess.scalars(
                    select(TakeModel)
                    .where(TakeModel.shot_id == s.id)
                    .order_by(desc(TakeModel.created_at))
                ).all()
                for cand in takes:
                    if cand.output_asset_ids:
                        asset_id = str(cand.output_asset_ids[0])
                        break
                    if cand.job_id:
                        job = sess.get(JobModel, cand.job_id)
                        if job and job.outputs:
                            asset_id = str(job.outputs[0])
                            break
        except Exception:
            pass
    if not asset_id and s.preview_url:
        m = re.search(r"/api/v1/assets/([^/?#]+)/content", str(s.preview_url))
        if m:
            asset_id = m.group(1)
    return {
        "id": s.id,
        "project_id": s.project_id,
        "scene_id": s.scene_id,
        "order": s.order_index,
        "title": s.title,
        "duration_frames": s.duration_frames,
        "prompt": s.prompt,
        "negative_prompt": s.negative_prompt,
        "ref_asset_ids": s.ref_asset_ids,
        "character_states": s.character_states,
        "camera": s.camera,
        "selected_take_id": s.selected_take_id,
        "asset_id": asset_id,
        "locked": s.locked,
        "sound_cues": s.sound_cues,
        "preview_url": s.preview_url,
        "status": s.status,
    }


def _serialize_job(j: JobModel) -> dict[str, Any]:
    return {
        "id": j.id,
        "project_id": j.project_id,
        "kind": j.kind,
        "input_digest": j.input_digest,
        "input_assets": j.input_assets,
        "workflow_sha": j.workflow_sha,
        "model_ids": j.model_ids,
        "seed": j.seed,
        "params": j.params,
        "budget": j.budget,
        "priority": j.priority,
        "state": j.state,
        "wait_reason": j.wait_reason,
        "attempt_id": j.attempt_id,
        "worker_id": j.worker_id,
        "fence": j.fence,
        "progress": j.progress,
        "idempotency_key": j.idempotency_key,
        "outputs": j.outputs,
        "events": j.events,
        "created_at": j.created_at.isoformat() if j.created_at else None,
        "updated_at": j.updated_at.isoformat() if j.updated_at else None,
    }


def _create_default_shots(db: Session, project: ProjectModel, prompt_text: str) -> list[ShotModel]:
    base = prompt_text.strip() or project.title
    short = (project.title or base)[:14]
    templates = [
        (f"镜 01 · 开场建立（{short}）", 144, f"开场广角远景，3 秒建立视觉钩子与情绪基调：{base}"),
        (f"镜 02 · 主体推进（{short}）", 192, f"中景平滑跟拍主体进入核心行动与环境层次：{base}"),
        (f"镜 03 · 情绪特写（{short}）", 120, f"人物或关键细节特写推镜，放大微表情与戏剧张力：{base}"),
        (f"镜 04 · 反转收束（{short}）", 168, f"远景与核心视觉意象呼应，收束本段并留下悬念：{base}"),
    ]
    created: list[ShotModel] = []
    for idx, (stitle, frames, sprompt) in enumerate(templates, start=1):
        shot = ShotModel(
            project_id=project.id,
            scene_id="scene-01",
            order_index=idx,
            title=stitle,
            duration_frames=frames,
            prompt=sprompt,
            camera={"shot_size": ["wide", "medium", "closeup", "wide"][idx - 1], "movement": ["static", "tracking", "push_in", "pan"][idx - 1], "is_placeholder_default": True},
            status="storyboard_ready",
        )
        db.add(shot)
        created.append(shot)
    db.flush()
    return created


# 1. GET /api/v1/health
def _detect_lan_access_urls() -> dict[str, Any]:
    import os
    import socket

    port = int(os.getenv("NARRALUME_PORT", str(ctrl_config.settings.port or 8000)))
    bind_host = os.getenv("NARRALUME_HOST", ctrl_config.settings.host or "0.0.0.0")
    ips: list[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))
            primary = s.getsockname()[0]
            if primary and not primary.startswith("127.") and not primary.startswith("169.254."):
                ips.append(primary)
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = str(info[4][0])
            if ip and not ip.startswith("127.") and not ip.startswith("169.254.") and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    urls = [f"http://{ip}:{port}" for ip in ips]
    return {
        "bind_host": bind_host,
        "port": port,
        "lan_enabled": bind_host in {"0.0.0.0", "::", ""},
        "lan_ips": ips,
        "urls": urls,
        "primary_url": urls[0] if urls else f"http://127.0.0.1:{port}",
    }


@router.get("/health")
async def get_health(db: Session = Depends(get_db)):
    orch = await probe_orchestrator_health()
    workers = db.scalars(select(WorkerModel)).all()
    video_workers = [w for w in workers if w.pool == "video" and w.health == "online"]
    aux_cuda_workers = [w for w in workers if w.pool == "aux_cuda" and w.health == "online"]
    aux_amd_workers = [w for w in workers if w.pool == "aux_amd" and w.health == "online"]
    active_conn = db.scalar(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True)))
    from ..helpers import _DOMAIN_SCHEMA
    from ..paths import find_static_dir

    spec_status = bundled_spec_status()
    from ..models import LanSessionModel

    active_lan_sessions = 0
    try:
        now_u = datetime.now(timezone.utc)
        for ls in db.scalars(select(LanSessionModel).where(LanSessionModel.revoked.is_(False))).all():
            exp = ls.expires_at if ls.expires_at.tzinfo else ls.expires_at.replace(tzinfo=timezone.utc)
            if exp > now_u:
                active_lan_sessions += 1
    except Exception:
        pass
    sec_path = settings.resolved_data_dir() / "system_security.json"
    lan_req = True
    if sec_path.is_file():
        try:
            lan_req = bool(json.loads(sec_path.read_text(encoding="utf-8")).get("lan_session_required", True))
        except Exception:
            pass
    lan_info = {**_detect_lan_access_urls(), "lan_auth_required": lan_req, "active_sessions": active_lan_sessions}
    try:
        storage_st = {**_vault().storage_info(), "vault_available": True}
    except RuntimeError as exc:
        if "VAULT_UNAVAILABLE" in str(exc):
            storage_st = {"backend": "external_vault_offline", "vault_available": False, "vault_error": str(exc)}
        else:
            raise
    return {
        "status": "ok",
        "brand": "NARRALUME · 叙光",
        "version": "3.8.0",
        "schema_version": ctrl_config.settings.schema_version,
        "offline_mode": ctrl_config.settings.offline_mode,
        "mode": ctrl_config.settings.mode,
        "lan_access": lan_info,
        "orchestrator": orch,
        "cognition": probe_provider_capabilities(active_conn.provider_id if active_conn else None, db=db),
        "vendor_engines": vendor_engine_status(),
        "vector_index": vector_backend_status(),
        "screenwriting_skills_count": len(list_screenwriting_skills()),
        "bundled_resources": {
            **spec_status,
            "domain_schema_ok": bool(_DOMAIN_SCHEMA.get("$defs")),
            "static_ui_ok": find_static_dir() is not None,
            "ffmpeg_ok": find_ffmpeg_binary("ffmpeg") is not None,
            "melt_ok": find_ffmpeg_binary("melt") is not None,
        },
        "storage": storage_st,
        "hardware_honesty": {
            "video_50xx_online": len(video_workers),
            "aux_3050_online": len(aux_cuda_workers),
            "aux_amd_online": len(aux_amd_workers),
            "gpu_generation_ready": len(video_workers) > 0,
            "notice": "已就绪" if video_workers else "WAITING_DEVICE：尚未接入 6×16GB RTX 50 系算力机，本地视频生成任务将真实排队等待硬件上线",
        },
    }


def _load_ux_capability_map_cfg() -> dict[str, Any]:
    from ..paths import find_resource

    p = find_resource("config", "ux_capability_map.json")
    if p and p.is_file():
        try:
            return json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            pass
    return {"schema_version": "narralume-ux-map/v1", "creation_modes": [], "standalone_quick_tasks": [], "starter_recipes": [], "contextual_actions": {}, "effect_previews": {}, "module_ux_presentations": {}}


@router.get("/ux/capability-map")
def get_ux_capability_map(db: Session = Depends(get_db)):
    """Serve config-driven 584-to-UX capability presentation map merged with LIVE honest host availability."""
    from adapters.voice_dictation import get_dictation_capabilities

    cfg = _load_ux_capability_map_cfg()
    workers = db.scalars(select(WorkerModel)).all()
    video_workers = [w for w in workers if w.pool == "video" and w.health == "online"]
    aux_cuda_workers = [w for w in workers if w.pool == "aux_cuda" and w.health == "online"]
    aux_amd_workers = [w for w in workers if w.pool == "aux_amd" and w.health == "online"]
    aux_workers = [*aux_cuda_workers, *aux_amd_workers]
    dict_cap = get_dictation_capabilities(db)
    active_conn = db.scalar(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True)))
    cog = probe_provider_capabilities(active_conn.provider_id if active_conn else None, db=db)
    has_video_gpu = len(video_workers) > 0
    has_aux_cuda = len(aux_cuda_workers) > 0
    has_aux_amd = len(aux_amd_workers) > 0
    has_asr = bool(dict_cap.get("faster_whisper_local") or dict_cap.get("server_asr_ready"))
    has_ai_brain = bool(cog.get("live_llm_available"))

    live_availability = {
        "always_ready": {"ready": True, "label": "本机立即可用", "detail": "无需额外算力机或模型权重，打开即可直接操作"},
        "image_generation": {
            "ready": has_video_gpu,
            "label": f"本机 GPU 就绪（{len(video_workers)} 台）" if has_video_gpu else "待接入主力 GPU",
            "detail": "本机已连入主力算力节点（需启动 ComfyUI 推理引擎后出图）" if has_video_gpu else "当前无在线主力显卡节点，任务提交后将真实排队等待上线",
        },
        "video_generation": {
            "ready": has_video_gpu,
            "label": f"主力视频卡在线（{len(video_workers)} 台）" if has_video_gpu else "待接入主力 GPU",
            "detail": "主力显卡在线，支持 MiniMax H3 / Wan 2.2 等引擎出片（需 ComfyUI 就绪）" if has_video_gpu else "待接入 RTX 50 系算力机或使用云端订阅出片通道",
        },
        "video_enhance": {
            "ready": has_video_gpu or has_aux_amd,
            "label": (
                f"超分/补帧就绪（主力 {len(video_workers)} 台 + AMD 辅助 {len(aux_amd_workers)} 台）"
                if (has_video_gpu and has_aux_amd)
                else ("超分/补帧就绪" if has_video_gpu else f"AMD 辅助补帧/画质增强就绪（{len(aux_amd_workers)} 台，视频超分待接入主力卡）")
                if (has_video_gpu or has_aux_amd)
                else "待接入主力显卡或 AMD 辅助节点"
            ),
            "detail": (
                "主力显卡负责 SeedVR2 视频超分，AMD 辅助节点负责 RIFE Vulkan 补帧与图片超分"
                if (has_video_gpu and has_aux_amd)
                else (
                    "支持 4K 超分增强与 60fps 流畅补帧（需主力显卡引擎就绪）"
                    if has_video_gpu
                    else (
                        "AMD 辅助节点在线，可分担 RIFE 智能补帧与图片超分（视频级 SeedVR2 超分需主力 RTX 50 系显卡）"
                        if has_aux_amd
                        else "需主力显卡或 AMD 辅助节点在线后执行"
                    )
                )
            ),
        },
        "audio_studio": {
            "ready": has_aux_cuda or has_asr,
            "label": "专业音频辅助节点在线" if has_aux_cuda else "基础配音与离线字幕就绪（高级克隆/口型待接入音频节点）",
            "detail": "独立音频辅助算力节点在线，支持神经声音克隆、口型同步与 AI 配乐" if has_aux_cuda else "本机已支持语音口述、离线语音转字幕、基础配音与人声降噪；高级情绪克隆、人物口型同步与 AI 配乐需部署音频辅助节点",
        },
        "asr_local": {
            "ready": has_asr,
            "label": "本机离线语音识别已就绪" if has_asr else "待安装本地语音识别引擎",
            "detail": "支持离线高精度中文/多语语音识别与 SRT 字幕生成" if has_asr else "尚未检测到本机离线语音识别引擎",
        },
        "sam3_or_image_edit": {
            "ready": has_video_gpu,
            "label": "局部涂抹改图就绪（智能点选待补齐分割模型）" if has_video_gpu else "待接入主力显卡",
            "detail": "画笔遮罩改图、换装、扩图可用；一键悬停智能点选物体需额外补齐分割模型权重",
        },
        "sam3_or_video_edit": {
            "ready": has_video_gpu,
            "label": "视频局部编辑就绪（自动追踪待补齐分割模型）" if has_video_gpu else "待接入主力显卡",
            "detail": "支持首尾帧控制、区间重拍、末帧续写与动作迁移；全自动物体追踪遮罩需补齐分割模型权重",
        },
        "lora_or_ref_pack": {
            "ready": True,
            "label": "参考资产包立即可用（自定义微调待装训练组件）",
            "detail": "角色/服装/场景参考包零训练立即可锁脸；自定义数字分身微调训练需在主力显卡安装训练组件",
        },
        "cluster_6gpu": {
            "ready": len(video_workers) >= 2,
            "label": f"当前 {len(video_workers)} 台主力卡 + {len(aux_workers)} 台辅助卡在线",
            "detail": "多机并发与 10GbE 集群压测将在接入多台算力机后自动解锁全速并行",
        },
        "ai_brain": {
            "ready": has_ai_brain,
            "label": f"已连接 AI 大脑 ({cog.get('active_provider_id') or 'LLM'})" if has_ai_brain else "本地模式（可随时在设置连接外接 AI 订阅）",
            "detail": "已连接实时外接 AI 编剧/导演大脑" if has_ai_brain else "当前支持本地规则编剧、离线交接包及全部剪辑/渲染能力",
        },
    }
    return {
        **cfg,
        "live_availability": live_availability,
        "summary": {
            "video_50xx_online": len(video_workers),
            "aux_3050_online": len(aux_cuda_workers),
            "aux_amd_online": len(aux_amd_workers),
            "asr_local_ready": has_asr,
            "ai_brain_ready": has_ai_brain,
        },
    }


@router.post("/ux/starter-recipes/{recipe_id}/clone")
def clone_starter_recipe(recipe_id: str, payload: dict[str, Any] | None = None, db: Session = Depends(get_db)):
    """Safely clone an editable starter template project from config/ux_capability_map.json (never fakes media)."""
    cfg = _load_ux_capability_map_cfg()
    recipe = next((r for r in (cfg.get("starter_recipes") or []) if str(r.get("id")) == recipe_id), None)
    if not recipe:
        raise HTTPException(status_code=404, detail={"code": "starter_recipe_not_found", "message": f"未找到教学样板 {recipe_id}"})
    req_body = payload or {}
    target_mode = str(req_body.get("mode") or recipe.get("recommended_mode") or "guided")
    if target_mode not in {"guided", "assisted", "manual", "auto"}:
        target_mode = "guided"
    aspect = str(recipe.get("aspect") or "16:9")
    w, h = (1080, 1920) if aspect == "9:16" else (1920, 1080)
    scenes = list(recipe.get("scenes") or [])
    rev_id = str(uuid.uuid4())
    total_f = max(96, len(scenes) * 96)

    proj = ProjectModel(
        title=f"[样板副本] {recipe.get('title', '教学样板')[:28]}",
        prompt=str(recipe.get("prompt") or ""),
        active_mode=target_mode,
        status="draft",
        current_revision=rev_id,
        settings={
            "fps": {"num": 24, "den": 1},
            "aspect": aspect,
            "width": w,
            "height": h,
            "duration_seconds": 30 if (total_f // 24) <= 35 else 60,
            "audio_sample_rate": 48000,
            "starter_recipe_id": recipe_id,
            "is_starter_template_copy": True,
        },
        script_data={"logline": str(recipe.get("prompt") or ""), "scenes": scenes},
    )
    db.add(proj)
    db.flush()

    created_shots: list[ShotModel] = []
    v1_clips: list[dict[str, Any]] = []
    t1_clips: list[dict[str, Any]] = []
    cursor_f = 0
    for idx, sc in enumerate(scenes, start=1):
        dur_f = 96
        title_s = str(sc.get("title") or f"镜 {idx:02d}")
        summary_s = str(sc.get("summary") or "")
        dlg_list = [str(x) for x in (sc.get("dialogue") or []) if str(x).strip()]
        shot_row = ShotModel(
            project_id=proj.id,
            scene_id=str(sc.get("scene_id") or f"scene-{idx:02d}"),
            order_index=idx,
            title=title_s,
            duration_frames=dur_f,
            prompt=f"{summary_s} {recipe.get('prompt', '')}".strip(),
            camera={"shot_size": "MS" if idx % 2 else "CU", "movement": "push_in" if idx == 1 else "static", "lens_mm": 35},
            locked=False,
            status="draft",
        )
        db.add(shot_row)
        db.flush()
        created_shots.append(shot_row)
        v1_clips.append({
            "id": f"clip-v1-{idx}",
            "shot_id": shot_row.id,
            "asset_id": shot_row.id,
            "label": title_s,
            "timeline_start_frame": cursor_f,
            "timeline_duration_frames": dur_f,
            "source_pts": 0,
            "transitions": ["dissolve"] if idx < len(scenes) else [],
            "effects": [],
            "keyframes": [],
        })
        if dlg_list:
            t1_clips.append({
                "id": f"clip-t1-{idx}",
                "asset_id": f"sub-{idx}",
                "label": dlg_list[0][:18],
                "text": dlg_list[0],
                "timeline_start_frame": cursor_f + 4,
                "timeline_duration_frames": dur_f - 8,
                "source_pts": 0,
                "transitions": [],
                "effects": [],
                "keyframes": [],
            })
        cursor_f += dur_f

    proj.timeline_data = {
        "id": f"tl-{uuid.uuid4().hex[:8]}",
        "revision_id": rev_id,
        "fps": {"num": 24, "den": 1},
        "audio_sample_rate": 48000,
        "color_config": {"ocio_profile": "ACEScg-Rec709", "exposure": 0, "contrast": 0, "highlights": 0, "shadows": 0, "saturation": 0},
        "audio_config": {"loudness_lufs": -14, "sidechain_ducking": True, "dialogue_eq": True},
        "markers": [],
        "tracks": [
            {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "muted": False, "locked": False, "clips": []},
            {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "muted": False, "locked": False, "clips": v1_clips},
            {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "muted": False, "locked": False, "clips": t1_clips},
            {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "muted": False, "locked": False, "clips": []},
            {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "muted": False, "locked": False, "clips": []},
            {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "muted": False, "locked": False, "clips": []},
        ],
    }
    db.add(
        RevisionModel(
            id=rev_id,
            project_id=proj.id,
            parent_id=None,
            command="ux.starter_recipe.clone",
            delta={"recipe_id": recipe_id, "mode": target_mode},
            snapshot={"title": proj.title, "prompt": proj.prompt, "settings": proj.settings, "script_data": proj.script_data, "timeline_data": proj.timeline_data},
            digest=canonical_sha256({"title": proj.title, "recipe_id": recipe_id, "shots": len(created_shots)}),
        )
    )
    emit_event(db, "ux.starter_recipe.cloned", {"project_id": proj.id, "recipe_id": recipe_id, "mode": target_mode}, project_id=proj.id)
    db.commit()
    db.refresh(proj)
    return _serialize_project(proj, created_shots)


# 2. POST /api/v1/pairing/issue & POST /api/v1/pairing/redeem (One-Time SHA-256 TTL Pairing Codes)
def _pairing_codes_path() -> Path:
    p = settings.resolved_data_dir() / "pairing_codes.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _load_pairing_codes() -> list[dict[str, Any]]:
    fp = _pairing_codes_path()
    if fp.is_file():
        try:
            raw = json.loads(fp.read_text(encoding="utf-8"))
            if isinstance(raw, list):
                return raw
        except Exception:
            pass
    return []


def _save_pairing_codes(items: list[dict[str, Any]]) -> None:
    _pairing_codes_path().write_text(json.dumps(items[-64:], ensure_ascii=False, indent=2), encoding="utf-8")


@router.post("/pairing/issue")
def pairing_issue(request: Request, db: Session = Depends(get_db)):
    """Issue a cryptographically random one-time pairing code with configurable TTL (owner-only)."""
    if getattr(request.state, "auth_role", "host_owner") not in {"host_owner", "owner"}:
        raise HTTPException(status_code=403, detail={"code": "owner_scope_required", "message": "仅主控所有者可签发一次性设备配对码"})
    from adapters.studio_config import load_studio_settings

    sec_cfg = dict(load_studio_settings().get("security") or {})
    ttl_s = max(60, min(3600, int(sec_cfg.get("pairing_ttl_seconds") or 300)))
    code = f"NARRALUME-PAIR-{secrets.token_hex(4).upper()}"
    now = datetime.now(timezone.utc)
    expires_at = now + timedelta(seconds=ttl_s)
    items = [c for c in _load_pairing_codes() if not c.get("consumed")]
    items.append({
        "code_sha256": hashlib.sha256(code.encode("utf-8")).hexdigest(),
        "issued_at": now.isoformat(),
        "expires_at": expires_at.isoformat(),
        "consumed": False,
    })
    _save_pairing_codes(items)
    emit_event(db, "worker.pairing_issued", {"ttl_seconds": ttl_s})
    db.commit()
    return {"pairing_code": code, "expires_at": expires_at.isoformat(), "ttl_seconds": ttl_s, "one_time": True}


class PairingRedeemReq(BaseModel):
    pairing_code: str
    worker_public_id: str
    nonce: str


@router.post("/pairing/redeem")
def pairing_redeem(req: PairingRedeemReq, request: Request, db: Session = Depends(get_db)):
    code = (req.pairing_code or "").strip()
    code_sha = hashlib.sha256(code.encode("utf-8")).hexdigest()
    now = datetime.now(timezone.utc)
    client_host = (request.client.host if request.client else "") or ""
    is_loopback = client_host in {"127.0.0.1", "::1", "localhost", "testclient"}

    authorized = False
    # 1. Check issued one-time pairing code (valid from LAN or loopback)
    codes = _load_pairing_codes()
    for entry in codes:
        if entry.get("consumed"):
            continue
        if entry.get("code_sha256") == code_sha:
            try:
                exp = datetime.fromisoformat(str(entry.get("expires_at") or ""))
                if exp.tzinfo is None:
                    exp = exp.replace(tzinfo=timezone.utc)
            except Exception:
                exp = now - timedelta(seconds=1)
            if exp >= now:
                entry["consumed"] = True
                entry["consumed_by"] = req.worker_public_id
                entry["consumed_at"] = now.isoformat()
                _save_pairing_codes(codes)
                authorized = True
                break
    # 2. Check cloud GPU bridge pre-issued PairingTokenModel
    if not authorized:
        pre_tok = db.scalar(select(PairingTokenModel).where(PairingTokenModel.token_sha256 == code_sha, PairingTokenModel.revoked.is_(False)))
        if pre_tok is not None:
            pre_tok.revoked = True
            authorized = True
    # 3. Allow configured local default_pairing_code strictly on loopback host
    if not authorized and is_loopback and code == settings.default_pairing_code:
        authorized = True

    if not authorized:
        raise HTTPException(status_code=401, detail={"code": "unauthenticated", "message": "无效、已过期或已使用的一次性配对码"})
    raw_token = f"nrlm_{secrets.token_urlsafe(24)}"
    tok = PairingTokenModel(
        worker_public_id=req.worker_public_id,
        token_sha256=hashlib.sha256(raw_token.encode("utf-8")).hexdigest(),
    )
    db.add(tok)
    emit_event(db, "worker.paired", {"worker_public_id": req.worker_public_id, "loopback": is_loopback})
    db.commit()
    return {"worker_token": raw_token, "controller_fingerprint": settings.controller_fingerprint}


# Multi-episode Series & Character Bible endpoints (first-class short-drama support)
class SeriesCreateReq(BaseModel):
    title: str
    logline: str = ""
    genre: str = "short_drama"
    story_bible: dict[str, Any] = Field(default_factory=dict)


@router.get("/series")
def list_series(db: Session = Depends(get_db)):
    items = db.scalars(select(SeriesModel).order_by(desc(SeriesModel.updated_at))).all()
    return {
        "items": [
            {"id": s.id, "title": s.title, "logline": s.logline, "genre": s.genre, "story_bible": s.story_bible, "created_at": s.created_at.isoformat()}
            for s in items
        ]
    }


@router.post("/series")
def create_series(req: SeriesCreateReq, db: Session = Depends(get_db)):
    s = SeriesModel(title=req.title, logline=req.logline, genre=req.genre, story_bible=req.story_bible)
    db.add(s)
    db.commit()
    return {"id": s.id, "title": s.title, "logline": s.logline, "genre": s.genre, "story_bible": s.story_bible}


@router.delete("/series/{series_id}")
def delete_series(series_id: str, db: Session = Depends(get_db)):
    from ..models import SeriesContinuityEntryModel

    ser = db.get(SeriesModel, series_id)
    if not ser:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "系列剧集不存在"})
    linked_projects = db.scalars(select(ProjectModel).where(ProjectModel.series_id == series_id)).all()
    for p in linked_projects:
        p.series_id = None
    linked_chars = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.series_id == series_id)).all()
    for ch in linked_chars:
        if ch.project_id:
            ch.series_id = None
        else:
            db.delete(ch)
    ledger_rows = db.scalars(select(SeriesContinuityEntryModel).where(SeriesContinuityEntryModel.series_id == series_id)).all()
    for row in ledger_rows:
        db.delete(row)
    db.flush()
    db.delete(ser)
    emit_event(db, "series.deleted", {"series_id": series_id, "unbound_projects": len(linked_projects), "cleared_continuity": len(ledger_rows)})
    db.commit()
    return {"deleted": True, "series_id": series_id, "unbound_projects": len(linked_projects), "cleared_continuity": len(ledger_rows)}


class CharacterCreateReq(BaseModel):
    series_id: str | None = None
    project_id: str | None = None
    name: str
    role: str = "lead"
    appearance: str = ""
    costume: str = ""
    voice_profile: dict[str, Any] | str = Field(default_factory=dict)
    ref_asset_ids: list[str] = Field(default_factory=list)


class CharacterUpdateReq(BaseModel):
    name: str | None = None
    role: str | None = None
    appearance: str | None = None
    costume: str | None = None
    voice_profile: dict[str, Any] | str | None = None
    ref_asset_ids: list[str] | None = None


def _normalize_voice_profile(vp: Any) -> dict[str, Any]:
    if isinstance(vp, dict):
        return dict(vp)
    if vp:
        return {"speaker": str(vp)}
    return {}


def _serialize_character(c: CharacterBibleModel) -> dict[str, Any]:
    vp = c.voice_profile if isinstance(c.voice_profile, dict) else {}
    return {
        "id": c.id,
        "series_id": c.series_id,
        "project_id": c.project_id,
        "name": c.name,
        "role": c.role,
        "appearance": c.appearance,
        "costume": c.costume,
        "voice_profile": vp,
        "ref_asset_ids": c.ref_asset_ids,
        "lora_lock_id": c.lora_lock_id,
        "lora_asset_id": vp.get("lora_asset_id"),
    }


@router.get("/characters")
def list_characters(project_id: str | None = None, series_id: str | None = None, db: Session = Depends(get_db)):
    q = select(CharacterBibleModel)
    if project_id:
        q = q.where(CharacterBibleModel.project_id == project_id)
    if series_id:
        q = q.where(CharacterBibleModel.series_id == series_id)
    rows = db.scalars(q).all()
    return {"items": [_serialize_character(c) for c in rows]}


@router.post("/characters")
def create_character(req: CharacterCreateReq, db: Session = Depends(get_db)):
    data = req.model_dump()
    data["voice_profile"] = _normalize_voice_profile(req.voice_profile)
    c = CharacterBibleModel(**data)
    db.add(c)
    db.commit()
    return _serialize_character(c)


@router.patch("/characters/{character_id}")
def update_character(character_id: str, req: CharacterUpdateReq, db: Session = Depends(get_db)):
    c = db.get(CharacterBibleModel, character_id)
    if not c:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "角色不存在"})
    if req.name is not None and req.name.strip():
        c.name = req.name.strip()
    if req.role is not None:
        c.role = req.role
    if req.appearance is not None:
        c.appearance = req.appearance
    if req.costume is not None:
        c.costume = req.costume
    if req.ref_asset_ids is not None:
        c.ref_asset_ids = list(dict.fromkeys(str(aid) for aid in req.ref_asset_ids if aid))
        flag_modified(c, "ref_asset_ids")
    if req.voice_profile is not None:
        c.voice_profile = _normalize_voice_profile(req.voice_profile)
        flag_modified(c, "voice_profile")
    emit_event(db, "character.updated", {"character_id": c.id, "name": c.name}, project_id=c.project_id)
    db.commit()
    return _serialize_character(c)


# 3. GET /api/v1/projects
@router.get("/projects")
def list_projects(
    cursor: str | None = None,
    query: str | None = None,
    filters: str | None = None,
    db: Session = Depends(get_db),
):
    stmt = select(ProjectModel).order_by(desc(ProjectModel.updated_at))
    rows = db.scalars(stmt).all()
    if query:
        ql = query.lower()
        rows = [r for r in rows if ql in r.title.lower() or ql in (r.prompt or "").lower()]
    return {"items": [_serialize_project(r) for r in rows], "next_cursor": None, "total": len(rows)}


# 4. POST /api/v1/projects
class ProjectCreateReq(BaseModel):
    title: str
    prompt: str = ""
    active_mode: str = "guided"
    series_id: str | None = None
    episode_number: int = 1
    settings: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects")
def create_project(req: ProjectCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "create_project", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached

    default_settings = {
        "fps": {"num": 24, "den": 1},
        "width": 1920,
        "height": 1080,
        "aspect": "16:9",
        "duration_seconds": 60,
        "audio_sample_rate": 48000,
        "color_config": {"ocio_profile": "ACEScg-Rec709"},
        "locale": "zh-CN",
        "confirm_storyboard_before_generate": True,
        **req.settings,
    }
    rev_id = str(uuid.uuid4())
    proj = ProjectModel(
        title=req.title.strip() or "未命名作品",
        prompt=req.prompt,
        active_mode=req.active_mode,
        series_id=req.series_id,
        episode_number=req.episode_number,
        current_revision=rev_id,
        settings=default_settings,
        script_data={
            "logline": req.prompt or req.title,
            "outline": [
                {"scene_id": "scene-01", "title": f"第一场 · {req.title[:12]}开场", "summary": req.prompt or req.title},
                {"scene_id": "scene-02", "title": "第二场 · 冲突推进与高潮", "summary": f"围绕「{(req.prompt or req.title)[:36]}」展开冲突升级与情绪收束"},
            ],
        },
    )
    db.add(proj)
    db.flush()
    shots = _create_default_shots(db, proj, req.prompt)
    proj.timeline_data = default_timeline(proj.id, rev_id, proj.title, shots)

    rev = RevisionModel(
        id=rev_id,
        project_id=proj.id,
        parent_id=None,
        command="project.create",
        delta={"title": proj.title, "prompt": proj.prompt},
        snapshot={
            "title": proj.title,
            "prompt": proj.prompt,
            "active_mode": proj.active_mode,
            "guided_step": proj.guided_step,
            "settings": proj.settings,
            "script_data": proj.script_data,
            "timeline_data": proj.timeline_data,
            "shots": [
                {
                    "id": s.id,
                    "scene_id": s.scene_id,
                    "order_index": s.order_index,
                    "title": s.title,
                    "duration_frames": s.duration_frames,
                    "prompt": s.prompt,
                    "camera": s.camera,
                    "locked": s.locked,
                    "preview_url": s.preview_url,
                    "status": s.status,
                }
                for s in shots
            ],
        },
        digest=canonical_sha256({"title": proj.title, "prompt": proj.prompt}),
    )
    db.add(rev)
    emit_event(db, "project.created", {"project_id": proj.id, "title": proj.title}, project_id=proj.id)
    resp = _serialize_project(proj, shots)
    save_idempotency(db, "create_project", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    try:
        _vector_index().upsert(f"project:{proj.id}", "project", f"{proj.title} {proj.prompt}", {"project_id": proj.id})
    except Exception:
        pass
    return resp


# 5. GET /api/v1/projects/{project_id}
@router.get("/projects/{project_id}")
def get_project(project_id: str, revision_id: str | None = None, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    if revision_id and revision_id != proj.current_revision:
        rev = db.get(RevisionModel, revision_id)
        if not rev or rev.project_id != project_id:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "指定版本不存在"})
        snap = _serialize_project(proj, shots)
        snap["requested_revision"] = revision_id
        snap["revision_snapshot"] = rev.snapshot
        return snap
    return _serialize_project(proj, shots)


# 6. POST /api/v1/projects/{project_id}/commands
class ProjectCommandReq(BaseModel):
    expected_revision: str | None = None
    command: str
    payload: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/commands")
def project_command(project_id: str, req: ProjectCommandReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"project_cmd:{project_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assert_expected_revision(proj, req.expected_revision)

    cmd = req.command
    p = req.payload
    if cmd == "update_meta":
        if "title" in p:
            proj.title = str(p["title"])
        if "prompt" in p:
            proj.prompt = str(p["prompt"])
        if "active_mode" in p:
            proj.active_mode = str(p["active_mode"])
        if "guided_step" in p:
            proj.guided_step = int(p["guided_step"])
        settings_upd: dict[str, Any] = dict(p["settings"]) if isinstance(p.get("settings"), dict) else {}
        for sk in ("duration_seconds", "aspect", "genre", "style_mood", "width", "height"):
            if sk in p and sk not in settings_upd:
                settings_upd[sk] = p[sk]
        if settings_upd:
            if "aspect" in settings_upd and "width" not in settings_upd and "height" not in settings_upd:
                asp_dims = {"9:16": (1080, 1920), "1:1": (1080, 1080), "4:3": (1440, 1080), "21:9": (2520, 1080)}.get(str(settings_upd["aspect"]), (1920, 1080))
                settings_upd["width"], settings_upd["height"] = asp_dims
            proj.settings = {**(proj.settings or {}), **settings_upd}
            flag_modified(proj, "settings")
    elif cmd == "update_settings":
        settings_patch = dict(p["settings"]) if isinstance(p.get("settings"), dict) else dict(p)
        if "aspect" in settings_patch and "width" not in settings_patch and "height" not in settings_patch:
            asp_dims = {"9:16": (1080, 1920), "1:1": (1080, 1080), "4:3": (1440, 1080), "21:9": (2520, 1080)}.get(str(settings_patch["aspect"]), (1920, 1080))
            settings_patch["width"], settings_patch["height"] = asp_dims
        proj.settings = {**(proj.settings or {}), **settings_patch}
        flag_modified(proj, "settings")
    elif cmd == "update_script":
        patch = p.get("script_data") if isinstance(p.get("script_data"), dict) else p
        merged = {**(proj.script_data or {}), **patch}
        if "outline" in patch and "scenes" not in patch and isinstance(patch["outline"], list):
            prev_scenes = list((proj.script_data or {}).get("scenes") or [])
            synced_scenes = []
            for idx, item in enumerate(patch["outline"]):
                if isinstance(item, dict):
                    prev = prev_scenes[idx] if idx < len(prev_scenes) and isinstance(prev_scenes[idx], dict) else {}
                    synced_scenes.append({**prev, **item, "scene_no": int(item.get("scene_no") or prev.get("scene_no") or idx + 1)})
            merged["scenes"] = synced_scenes
        elif "scenes" in patch and "outline" not in patch and isinstance(patch["scenes"], list):
            merged["outline"] = [dict(s) for s in patch["scenes"] if isinstance(s, dict)]
        proj.script_data = merged
        flag_modified(proj, "script_data")
    elif cmd in {"add_shot", "shot.add"}:
        shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)).all()
        shot = ShotModel(
            project_id=project_id,
            scene_id=p.get("scene_id", "scene-01"),
            order_index=len(shots) + 1,
            title=p.get("title", f"镜头 {len(shots) + 1}"),
            duration_frames=int(p.get("duration_frames", 144)),
            prompt=p.get("prompt", ""),
            camera=p.get("camera", {"shot_size": "medium", "movement": "tracking"}),
            status="storyboard_ready",
        )
        db.add(shot)
        db.flush()
    elif cmd in {"update_shot", "shot.update"}:
        shot = db.get(ShotModel, p.get("shot_id", ""))
        if not shot or shot.project_id != project_id:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
        for field in (
            "title",
            "prompt",
            "negative_prompt",
            "duration_frames",
            "camera",
            "locked",
            "status",
            "character_states",
            "ref_asset_ids",
            "sound_cues",
        ):
            if field in p:
                setattr(shot, field, p[field])
                if field in {"camera", "character_states", "ref_asset_ids", "sound_cues"}:
                    flag_modified(shot, field)
        if "selected_take_id" in p:
            raw_tid = p.get("selected_take_id")
            if raw_tid in {None, ""}:
                shot.selected_take_id = None
            else:
                tk = db.get(TakeModel, str(raw_tid))
                if not tk or tk.shot_id != shot.id:
                    raise HTTPException(status_code=422, detail={"code": "invalid_selected_take", "message": "selected_take_id 不存在或不属于该镜头"})
                shot.selected_take_id = tk.id
                if tk.output_asset_ids:
                    shot.preview_url = f"/api/v1/assets/{tk.output_asset_ids[0]}/content"
        if isinstance(shot.camera, dict) and shot.camera.get("is_placeholder_default"):
            shot.camera = {k: v for k, v in shot.camera.items() if k != "is_placeholder_default"}
    elif cmd in {"delete_shot", "shot.delete"}:
        shot = db.get(ShotModel, p.get("shot_id", ""))
        if shot and shot.project_id == project_id:
            for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == shot.id)).all():
                db.delete(tk)
            db.flush()
            db.delete(shot)
    elif cmd == "reorder_shots":
        order_ids: list[str] = p.get("shot_ids", [])
        for idx, sid in enumerate(order_ids, start=1):
            shot = db.get(ShotModel, sid)
            if shot and shot.project_id == project_id:
                shot.order_index = idx
    else:
        proj.settings = {**proj.settings, f"last_cmd_{cmd}": p}

    db.flush()
    shots_now = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    rev = record_revision(db, proj, cmd, p)
    proj.timeline_data = {**proj.timeline_data, "revision_id": rev.id}
    emit_event(db, "project.updated", {"project_id": project_id, "revision": rev.id, "command": cmd}, project_id=project_id)
    resp = {
        "revision": {"id": rev.id, "parent_id": rev.parent_id, "command": rev.command, "digest": rev.digest, "created_at": rev.created_at.isoformat()},
        "diff": p,
        "project": _serialize_project(proj, shots_now),
    }
    save_idempotency(db, f"project_cmd:{project_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 7. GET /api/v1/projects/{project_id}/revisions
@router.get("/projects/{project_id}/revisions")
def list_revisions(project_id: str, cursor: str | None = None, db: Session = Depends(get_db)):
    rows = db.scalars(select(RevisionModel).where(RevisionModel.project_id == project_id).order_by(desc(RevisionModel.created_at))).all()
    return {
        "items": [
            {
                "id": r.id,
                "project_id": r.project_id,
                "parent_id": r.parent_id,
                "author_id": r.author_id,
                "command": r.command,
                "delta": r.delta,
                "digest": r.digest,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
        "next_cursor": None,
    }


# 8. POST /api/v1/projects/{project_id}/restore
class RestoreReq(BaseModel):
    expected_revision: str | None = None
    target_revision: str
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/restore")
def restore_project(project_id: str, req: RestoreReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assert_expected_revision(proj, req.expected_revision)
    target = db.get(RevisionModel, req.target_revision)
    if not target or target.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "目标版本不存在"})
    snap = target.snapshot or {}
    for k in ("title", "prompt", "active_mode", "guided_step", "settings", "script_data", "timeline_data"):
        if k in snap:
            setattr(proj, k, snap[k])
    if isinstance(snap.get("shots"), list):
        existing_by_id = {
            s.id: s for s in db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)).all()
        }
        snap_ids = {str(sd.get("id")) for sd in snap["shots"] if sd.get("id")}
        to_delete_shots = [old_sh for old_id, old_sh in existing_by_id.items() if old_id not in snap_ids]
        for old_sh in to_delete_shots:
            for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == old_sh.id)).all():
                db.delete(tk)
        if to_delete_shots:
            db.flush()
            for old_sh in to_delete_shots:
                db.delete(old_sh)
            db.flush()
        for idx, sd in enumerate(snap["shots"], start=1):
            sid = str(sd.get("id") or uuid.uuid4())
            target_sh = existing_by_id.get(sid)
            if target_sh:
                target_sh.scene_id = str(sd.get("scene_id", "scene-01"))
                target_sh.order_index = int(sd.get("order_index", idx))
                target_sh.title = str(sd.get("title", f"镜头 {idx}"))
                target_sh.duration_frames = int(sd.get("duration_frames", 144))
                target_sh.prompt = str(sd.get("prompt", ""))
                target_sh.negative_prompt = sd.get("negative_prompt")
                target_sh.ref_asset_ids = list(sd.get("ref_asset_ids") or [])
                target_sh.character_states = list(sd.get("character_states") or [])
                target_sh.camera = dict(sd.get("camera") or {})
                target_sh.selected_take_id = sd.get("selected_take_id")
                target_sh.locked = bool(sd.get("locked", False))
                target_sh.sound_cues = list(sd.get("sound_cues") or [])
                target_sh.preview_url = sd.get("preview_url")
                target_sh.status = str(sd.get("status", "storyboard_ready"))
            else:
                db.add(
                    ShotModel(
                        id=sid,
                        project_id=project_id,
                        scene_id=str(sd.get("scene_id", "scene-01")),
                        order_index=int(sd.get("order_index", idx)),
                        title=str(sd.get("title", f"镜头 {idx}")),
                        duration_frames=int(sd.get("duration_frames", 144)),
                        prompt=str(sd.get("prompt", "")),
                        negative_prompt=sd.get("negative_prompt"),
                        ref_asset_ids=list(sd.get("ref_asset_ids") or []),
                        character_states=list(sd.get("character_states") or []),
                        camera=dict(sd.get("camera") or {}),
                        selected_take_id=sd.get("selected_take_id"),
                        locked=bool(sd.get("locked", False)),
                        sound_cues=list(sd.get("sound_cues") or []),
                        preview_url=sd.get("preview_url"),
                        status=str(sd.get("status", "storyboard_ready")),
                    )
                )
        db.flush()
    rev = record_revision(db, proj, "project.restore", {"restored_from": req.target_revision})
    db.commit()
    return {"id": rev.id, "project_id": proj.id, "parent_id": rev.parent_id, "command": rev.command, "digest": rev.digest}


# 9. GET /api/v1/assets
@router.get("/assets")
def list_assets(
    project_id: str | None = None,
    cursor: str | None = None,
    filters: str | None = None,
    query: str | None = None,
    tag: str | None = None,
    collection: str | None = None,
    mime_prefix: str | None = None,
    favorite: bool | None = None,
    db: Session = Depends(get_db),
):
    q = select(AssetModel).order_by(desc(AssetModel.created_at))
    if project_id:
        q = q.where(AssetModel.project_id == project_id)
    rows = db.scalars(q).all()
    if query:
        ql = query.lower()
        rows = [
            r for r in rows
            if ql in r.original_name.lower()
            or ql in r.mime.lower()
            or any(ql in str(t).lower() for t in ((r.source or {}).get("tags") or []))
            or ql in str((r.source or {}).get("collection") or "").lower()
        ]
    if tag:
        tl = tag.lower()
        rows = [r for r in rows if any(tl == str(t).lower() for t in ((r.source or {}).get("tags") or []))]
    if collection:
        rows = [r for r in rows if str((r.source or {}).get("collection") or "未分类素材") == collection]
    if mime_prefix:
        rows = [r for r in rows if r.mime.startswith(mime_prefix)]
    if favorite is not None:
        rows = [r for r in rows if bool((r.source or {}).get("favorite", False)) is favorite]
    vault = _vault()
    items = []
    for a in rows:
        on_disk = vault.object_path(a.sha256).is_file()
        items.append(
            {
                "id": a.id,
                "project_id": a.project_id,
                "sha256": a.sha256,
                "size": a.size,
                "mime": a.mime,
                "media_info": a.media_info,
                "source": a.source,
                "immutable": a.immutable,
                "proxy_ids": a.proxy_ids,
                "original_name": a.original_name,
                "file_available": on_disk,
                "thumb_url": (a.media_info or {}).get("thumb_url") or (
                    f"/api/v1/assets/{a.id}/thumbnail"
                    if a.mime.startswith(("image/", "video/")) and on_disk
                    else None
                ),
                "content_url": f"/api/v1/assets/{a.id}/content" if on_disk else None,
                "tags": list((a.source or {}).get("tags") or []),
                "collection": (a.source or {}).get("collection") or "未分类素材",
                "favorite": bool((a.source or {}).get("favorite", False)),
                "deduplicated": bool((a.source or {}).get("deduplicated", False)),
                "created_at": a.created_at.isoformat(),
            }
        )
    return {
        "items": items,
        "next_cursor": None,
    }


# 9b. GET /api/v1/assets/search (Cross-project semantic & multimodal vector search)
@router.get("/assets/search")
def search_assets_semantic(
    query: str,
    kind: str | None = None,
    project_id: str | None = None,
    top_k: int = 10,
    db: Session = Depends(get_db),
):
    idx = _vector_index()
    # Incrementally sync any newly created DB projects/assets into the vector index (batch save once)
    existing_ids = {r.get("id") for r in (idx.records.values() if isinstance(idx.records, dict) else idx.records) if isinstance(r, dict)} if idx.records else set()
    if isinstance(idx.records, dict):
        existing_ids |= set(idx.records.keys())
    dirty = False
    for p in db.scalars(select(ProjectModel)).all():
        key = f"project:{p.id}"
        if key not in existing_ids:
            idx.upsert(key, "project", f"{p.title} {p.prompt}", {"project_id": p.id}, defer_save=True)
            dirty = True
    for a in db.scalars(select(AssetModel)).all():
        key = f"asset:{a.id}"
        if key not in existing_ids:
            tags_txt = " ".join(str(t) for t in ((a.source or {}).get("tags") or []))
            idx.upsert(key, "asset", f"{a.original_name} {a.mime} {tags_txt}".strip(), {"asset_id": a.id, "project_id": a.project_id}, defer_save=True)
            dirty = True
    if dirty:
        idx.save()
    return {"query": query, "project_id": project_id, "results": idx.search(query, top_k=top_k, kind=kind, project_id=project_id), "backend": vector_backend_status()}


# 10. POST /api/v1/assets/uploads
class UploadCreateReq(BaseModel):
    sha256: str
    size: int
    media_type: str
    filename: str
    idempotency_key: str | None = None


@router.post("/assets/uploads")
def create_upload(req: UploadCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "asset_upload", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    _vault()  # Fail fast with HTTP 503 VAULT_UNAVAILABLE if external file-server vault is unreachable
    sess = UploadSessionModel(
        sha256=req.sha256.lower(),
        size=req.size,
        media_type=req.media_type,
        filename=Path(req.filename).name,
        received_ranges=[],
    )
    db.add(sess)
    db.flush()
    resp = {"upload_id": sess.id, "chunk_size": sess.chunk_size, "received_ranges": sess.received_ranges}
    save_idempotency(db, "asset_upload", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 11. PUT /api/v1/assets/uploads/{upload_id}/chunks/{index}
@router.put("/assets/uploads/{upload_id}/chunks/{index}")
async def put_upload_chunk(
    upload_id: str,
    index: int,
    request: Request,
    x_chunk_sha256: str | None = Header(default=None),
    db: Session = Depends(get_db),
):
    sess = db.get(UploadSessionModel, upload_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "上传会话不存在"})
    body = await request.body()
    try:
        info = _vault().write_chunk(upload_id, index, body, expected_sha256=x_chunk_sha256)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail={"code": "invalid_schema", "message": str(exc)}) from exc
    ranges = sorted(set([*(sess.received_ranges or []), index]))
    sess.received_ranges = ranges
    db.commit()
    return {"received_range": ranges, **info}


# 12. POST /api/v1/assets/uploads/{upload_id}/commit
class UploadCommitReq(BaseModel):
    sha256: str
    project_id: str | None = None
    idempotency_key: str | None = None


@router.post("/assets/uploads/{upload_id}/commit")
def commit_upload(upload_id: str, req: UploadCommitReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"upload_commit:{upload_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    sess = db.get(UploadSessionModel, upload_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "上传会话不存在"})
    vault = _vault()
    try:
        final_path, total, digest = vault.commit_upload(upload_id, req.sha256)
    except (FileNotFoundError, ValueError) as exc:
        raise HTTPException(status_code=400, detail={"code": "invalid_schema", "message": str(exc)}) from exc
    if sess.media_type.startswith(("video/", "audio/")):
        media_info = probe_media(final_path)
    elif sess.media_type.startswith("image/"):
        media_info = {"bytes": total}
        try:
            from PIL import Image

            with Image.open(final_path) as im:
                iw, ih = im.size
                media_info.update({"width": int(iw), "height": int(ih), "format": str(im.format or "").lower()})
        except Exception:
            pass
    else:
        media_info = {"bytes": total}
    thumb_path = vault.generate_thumbnail(digest, sess.media_type)
    dup_q = select(AssetModel).where(AssetModel.sha256 == digest)
    if req.project_id:
        dup_q = dup_q.where(AssetModel.project_id == req.project_id)
    existing_dup = db.scalar(dup_q)
    src_meta: dict[str, Any] = {
        "origin": "local_upload",
        "tags": [],
        "collection": "视觉参考图" if sess.media_type.startswith("image/") else ("分镜视频" if sess.media_type.startswith("video/") else "配音与音乐"),
        "favorite": False,
        "deduplicated": existing_dup is not None,
    }
    if existing_dup is not None:
        src_meta["duplicate_of_asset_id"] = existing_dup.id
    asset = AssetModel(
        project_id=req.project_id,
        sha256=digest,
        size=total,
        mime=sess.media_type,
        media_info=media_info,
        source=src_meta,
        immutable=True,
        original_name=sess.filename,
    )
    sess.committed = True
    db.add(asset)
    db.flush()
    if thumb_path is not None:
        asset.media_info = {**(asset.media_info or {}), "thumb_url": f"/api/v1/assets/{asset.id}/thumbnail"}
    _vector_index().upsert(
        f"asset:{asset.id}",
        "asset",
        f"{asset.original_name} {asset.mime} {src_meta['collection']}",
        {"asset_id": asset.id, "project_id": asset.project_id},
    )
    resp = {
        "id": asset.id,
        "project_id": asset.project_id,
        "sha256": asset.sha256,
        "size": asset.size,
        "mime": asset.mime,
        "media_info": asset.media_info,
        "thumb_url": (asset.media_info or {}).get("thumb_url"),
        "content_url": f"/api/v1/assets/{asset.id}/content",
        "tags": src_meta["tags"],
        "collection": src_meta["collection"],
        "favorite": False,
        "deduplicated": existing_dup is not None,
        "duplicate_of_asset_id": existing_dup.id if existing_dup is not None else None,
        "immutable": True,
        "original_name": asset.original_name,
    }
    save_idempotency(db, f"upload_commit:{upload_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 13. GET /api/v1/assets/{asset_id}/content
@router.get("/assets/{asset_id}/content")
def get_asset_content(
    asset_id: str,
    variant: str = "original",
    range_header: str | None = Header(default=None, alias="Range"),
    db: Session = Depends(get_db),
):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    vault = _vault()
    served_variant = "original"
    path = vault.object_path(asset.sha256)
    if (variant or "original").lower() == "proxy":
        proxy_cand: Path | None = None
        for pid in reversed(list(asset.proxy_ids or [])):
            cand = vault.proxies_dir / Path(str(pid)).name
            if cand.is_file():
                proxy_cand = cand
                break
        if proxy_cand is None:
            matches = sorted(vault.proxies_dir.glob(f"{asset.id}_*.mp4"), key=lambda p: p.stat().st_mtime, reverse=True)
            if matches:
                proxy_cand = matches[0]
        if proxy_cand is not None:
            path = proxy_cand
            served_variant = "proxy"
    if not path.is_file():
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材文件尚未落盘"})
    size = path.stat().st_size
    if range_header and range_header.startswith("bytes="):
        if size <= 0:
            raise HTTPException(status_code=416, detail={"code": "range_not_satisfiable", "message": "空文件无法按范围读取"})
        first_range = range_header[6:].split(",", 1)[0].strip()
        start_s, sep, end_s = first_range.partition("-")
        if not sep:
            raise HTTPException(status_code=416, detail={"code": "range_not_satisfiable", "message": "无效 Range 请求头"})
        try:
            if not start_s and end_s:
                suffix = int(end_s)
                if suffix <= 0:
                    raise ValueError("suffix<=0")
                start = max(0, size - suffix)
                end = size - 1
            else:
                start = int(start_s) if start_s else 0
                end = int(end_s) if end_s else size - 1
        except ValueError as exc:
            raise HTTPException(status_code=416, detail={"code": "range_not_satisfiable", "message": "Range 数值格式无效"}) from exc
        if start < 0 or start >= size or end < start:
            raise HTTPException(status_code=416, detail={"code": "range_not_satisfiable", "message": "请求字节范围超出文件长度"}, headers={"Content-Range": f"bytes */{size}"})
        end = min(end, size - 1)
        with path.open("rb") as f:
            f.seek(start)
            data = f.read(end - start + 1)
        return Response(
            content=data,
            status_code=206,
            media_type="video/mp4" if served_variant == "proxy" else asset.mime,
            headers={
                "Content-Range": f"bytes {start}-{end}/{size}",
                "Accept-Ranges": "bytes",
                "ETag": f'"{asset.sha256}"',
                "X-Asset-SHA256": asset.sha256,
                "X-Asset-Variant": served_variant,
            },
        )
    return FileResponse(path, media_type="video/mp4" if served_variant == "proxy" else asset.mime, headers={"ETag": f'"{asset.sha256}"', "X-Asset-SHA256": asset.sha256, "X-Asset-Variant": served_variant})


# 14. POST /api/v1/assets/{asset_id}/proxy
class ProxyReq(BaseModel):
    preset: str = "720p_h264"
    idempotency_key: str | None = None


@router.post("/assets/{asset_id}/proxy")
def create_asset_proxy(asset_id: str, req: ProxyReq, db: Session = Depends(get_db)):
    asset = db.get(AssetModel, asset_id)
    if not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "素材不存在"})
    src = _vault().object_path(asset.sha256)
    safe_preset = safe_filename_part(req.preset, fallback="720p_h264", max_len=32)
    dst = _vault().proxies_dir / f"{asset.id}_{safe_preset}.mp4"
    job = JobModel(
        project_id=asset.project_id or "global",
        kind="media.proxy",
        input_assets=[asset.id],
        params={"preset": req.preset},
        budget={"gpu_seconds": 0, "retries": 2},
        idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        state="queued",
    )
    if src.is_file() and asset.mime.startswith("video/"):
        try:
            res = transcode_proxy(src, dst, req.preset)
            job.state = "succeeded"
            job.progress = 1.0
            job.events = [{"seq": 1, "state": "succeeded", "detail": res["engine"]}]
            if dst.is_file():
                pids = list(asset.proxy_ids or [])
                if dst.name not in pids:
                    pids.append(dst.name)
                asset.proxy_ids = pids
        except Exception as exc:
            job.state = "retry_wait"
            job.wait_reason = str(exc)
    else:
        job.state = "WAITING_DEVICE"
        job.wait_reason = "等待辅助机/本地视频素材就绪后由 FFmpeg 转码代理"
    db.add(job)
    db.commit()
    return _serialize_job(job)


# 15. GET /api/v1/capabilities
@router.get("/capabilities")
def list_capabilities(engine: str | None = None, device: str | None = None, quality: str | None = None):
    policy = load_route_policy()
    items = []
    for cap_id, pools in policy.get("concrete_task_routes", {}).items():
        eng = "comfyui_wangp" if "video" in pools else ("aux_media_audio" if "aux_cuda" in pools else "controller_cpu")
        if engine and engine != eng:
            continue
        if device and device not in pools:
            continue
        items.append(
            {
                "id": cap_id,
                "engine_id": eng,
                "engine_lock": "2026-12-22-locked-mature-oss",
                "schema_version": settings.schema_version,
                "allowed_pools": pools,
                "task_queue": resolve_task_queue(cap_id),
                "offline": True,
            }
        )
    return {"items": items, "total": len(items)}


# 16. GET /api/v1/models
@router.get("/models")
def list_models(capability: str | None = None, device: str | None = None, query: str | None = None, db: Session = Depends(get_db)):
    workers = db.scalars(select(WorkerModel)).all()
    models = merge_catalog_with_live_workers(default_commercial_models(), workers)
    if device:
        models = [m for m in models if m.get("device_pool") == device]
    if query:
        ql = query.lower()
        models = [m for m in models if ql in m["id"].lower() or ql in m["family"].lower()]
    return {"items": models, "total": len(models)}


# 17. POST /api/v1/models/import
class ModelImportReq(BaseModel):
    registered_source_id: str
    revision: str
    sha256: str
    files: list[dict[str, Any]] = Field(default_factory=list)
    idempotency_key: str | None = None


@router.post("/models/import")
def import_model(req: ModelImportReq, db: Session = Depends(get_db)):
    manifest = verify_imported_model(req.registered_source_id, req.revision, req.sha256, req.files)
    emit_event(db, "model.imported", manifest)
    db.commit()
    return manifest


# 18. POST /api/v1/models/download
class ModelDownloadReq(BaseModel):
    approved_manifest_id: str
    repo_id: str | None = None
    filename: str | None = None
    local_dir: str | None = None
    idempotency_key: str | None = None


@router.post("/models/download")
def download_model(req: ModelDownloadReq, db: Session = Depends(get_db)):
    online_workers = db.scalars(select(WorkerModel).where(WorkerModel.health == "online")).all()
    j_state = "queued" if online_workers else "WAITING_DEVICE"
    job = JobModel(
        project_id="system",
        kind="media.ingest",
        model_ids=["default"],
        params={
            "approved_manifest_id": req.approved_manifest_id,
            "repo_id": req.repo_id or req.approved_manifest_id,
            "filename": req.filename or "model.safetensors",
            "local_dir": req.local_dir,
            "downloader": "huggingface_hub",
            "resumable": True,
        },
        budget={"retries": 3},
        idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        state=j_state,
        wait_reason=None if online_workers else "等待目标算力节点认领权重断点下载（权重不重复下到主控机）",
    )
    db.add(job)
    db.commit()
    return _serialize_job(job)


# 19. POST /api/v1/workers/register
class WorkerRegisterReq(BaseModel):
    worker_id: str
    version: str = "1.0.0"
    capability_manifest: dict[str, Any] = Field(default_factory=dict)
    hardware: dict[str, Any] = Field(default_factory=dict)


@router.post("/workers/register")
def register_worker(req: WorkerRegisterReq, db: Session = Depends(get_db)):
    hw = req.hardware
    pool = hw.get("pool", "cpu")
    w = db.get(WorkerModel, req.worker_id)
    if w is None:
        w = WorkerModel(id=req.worker_id)
        db.add(w)
    w.version = req.version
    w.pool = pool
    w.gpu_uuid = str(hw.get("gpu_uuid", "CPU-ONLY"))
    w.gpu_name = str(hw.get("gpu_name", "CPU"))
    w.vram_bytes = int(hw.get("vram_bytes", 0))
    w.ram_bytes = int(hw.get("ram_bytes", 0))
    w.disk_free_bytes = int(hw.get("disk_free_bytes", 0))
    w.driver = str(hw.get("driver", "none"))
    w.local_engines = list(hw.get("local_engines", []))
    w.capability_manifest = req.capability_manifest
    w.health = "online"
    w.last_seen = datetime.now(timezone.utc)
    emit_event(db, "worker.registered", {"worker_id": w.id, "pool": w.pool, "gpu_name": w.gpu_name})
    db.commit()
    return {"registration_id": w.registration_id, "worker_id": w.id, "pool": w.pool}


# 20. POST /api/v1/workers/{worker_id}/heartbeat
class WorkerHeartbeatReq(BaseModel):
    version: str = "1.0.0"
    metrics: dict[str, Any] = Field(default_factory=dict)
    active_attempt: str | None = None
    attempt_fence: int | None = None
    available_models: list[str] = Field(default_factory=list)


@router.post("/workers/{worker_id}/heartbeat")
def worker_heartbeat(worker_id: str, req: WorkerHeartbeatReq, db: Session = Depends(get_db)):
    w = db.get(WorkerModel, worker_id)
    if not w:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点未注册"})
    w.version = req.version
    prev_metrics = dict(w.metrics) if isinstance(w.metrics, dict) else {}
    merged_metrics = {**prev_metrics, **(req.metrics or {})}
    for _ctrl_key in ("last_model_id", "last_model_used", "last_task_kind", "measured_fps"):
        if _ctrl_key in prev_metrics and prev_metrics[_ctrl_key] not in (None, ""):
            merged_metrics[_ctrl_key] = prev_metrics[_ctrl_key]
    w.metrics = merged_metrics
    w.health = "online"
    w.last_seen = datetime.now(timezone.utc)
    commands: list[dict[str, Any]] = []
    renewed: list[str] = []
    if req.active_attempt:
        active_job = db.scalar(select(JobModel).where(JobModel.attempt_id == req.active_attempt))
        if not active_job:
            # Attempt was cancelled, paused, reaped, or reassigned to another worker (Redline #2)
            commands.append({"type": "cancel_attempt", "attempt_id": req.active_attempt, "reason": "lease_revoked_or_cancelled"})
            w.active_attempt = None
        elif active_job.state not in {"leased", "running"} or (req.attempt_fence is not None and int(active_job.fence or 0) != int(req.attempt_fence)):
            commands.append({"type": "cancel_attempt", "attempt_id": req.active_attempt, "job_id": active_job.id, "reason": f"state={active_job.state}"})
            w.active_attempt = None
        else:
            w.active_attempt = req.active_attempt
            renewed.append(req.active_attempt)
    else:
        w.active_attempt = None
    db.commit()
    return {
        "lease_renewals": renewed,
        "commands": commands,
        "lease_seconds": settings.lease_seconds,
    }


# 21. POST /api/v1/workers/{worker_id}/lease
class WorkerLeaseReq(BaseModel):
    supported_schema: str = "1.0.0"
    free_resources: dict[str, Any] = Field(default_factory=dict)
    cache_keys: list[str] = Field(default_factory=list)


@router.post("/workers/{worker_id}/lease")
def worker_lease(worker_id: str, req: WorkerLeaseReq, db: Session = Depends(get_db)):
    reap_info = reap_stale_workers_and_leases(db, lease_timeout_s=settings.lease_seconds * 2)
    if reap_info.get("reaped_workers"):
        db.commit()
    w = db.get(WorkerModel, worker_id)
    if not w:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "算力节点未注册"})
    # Enforce latest applied ClusterPolicyModel (thermal throttle & paused pools) so policies actively govern leasing!
    active_policy = db.scalar(select(ClusterPolicyModel).where(ClusterPolicyModel.applied.is_(True)).order_by(desc(ClusterPolicyModel.created_at)))
    if active_policy and isinstance(active_policy.policy_data, dict):
        pdata = active_policy.policy_data
        paused_pools = set(pdata.get("paused_pools") or [])
        if w.pool in paused_pools:
            return None
        max_temp = pdata.get("max_gpu_temp_c")
        live_temp = (w.metrics or {}).get("gpu_temp_c") or (w.metrics or {}).get("temp_celsius") or (w.metrics or {}).get("temp_c")
        if max_temp is not None and live_temp is not None and float(live_temp) >= float(max_temp):
            return None
    quals = db.scalars(select(QualificationModel).where(QualificationModel.device_uuid == w.gpu_uuid, QualificationModel.enabled.is_(True))).all()
    qualified_map: dict[str, set[tuple[str, str, str, str]]] = {w.gpu_uuid: set()}
    for q in quals:
        qualified_map[w.gpu_uuid].add((q.pool, q.task_type, q.workflow_sha, q.model_lock))
    active_leases = {w.gpu_uuid} if w.active_attempt else set()

    candidates = db.scalars(
        select(JobModel).where(JobModel.state.in_(["queued", "WAITING_DEVICE"])).order_by(desc(JobModel.priority), JobModel.created_at)
    ).all()
    candidates = rank_candidates_for_worker(db, w, list(candidates))
    for job in candidates:
        if should_defer_yielded_job(db, w, job):
            continue
        model_sha = job.model_ids[0] if job.model_ids else "default"
        effective_model_sha = model_sha
        q_set = qualified_map.get(w.gpu_uuid, set())
        eng_spec = (job.params or {}).get("engine_spec")
        if w.pool == "aux_amd" and job.kind == "enhance.video":
            mode_l = str((job.params or {}).get("mode") or "").strip().lower()
            if mode_l == "interpolate" and (w.pool, job.kind, job.workflow_sha, "rife-ncnn-vulkan") in q_set:
                effective_model_sha = "rife-ncnn-vulkan"
            elif mode_l == "upscale" and (w.pool, job.kind, job.workflow_sha, "upscayl-vulkan") in q_set:
                first_aid = (job.input_assets or [None])[0]
                in_asset = db.get(AssetModel, first_aid) if first_aid else None
                if in_asset and str(in_asset.mime or "").lower().startswith("image/"):
                    effective_model_sha = "upscayl-vulkan"
        op_name = str((job.params or {}).get("operation") or "")
        if (
            (w.pool, job.kind, job.workflow_sha, effective_model_sha) not in q_set
            and (w.pool, job.kind, job.workflow_sha, "default") in q_set
            and (
                (isinstance(eng_spec, dict) and (w.pool != "aux_amd" or str(eng_spec.get("pool") or "") == w.pool))
                or (w.pool == "video" and op_name in {"decompose_layers", "digital_human", "element_swap"})
            )
        ):
            effective_model_sha = "default"
        try:
            check_admission(
                job={"id": job.id, "kind": job.kind, "workflow_sha": job.workflow_sha, "model_sha": effective_model_sha},
                worker={"uuid": w.gpu_uuid, "pool": w.pool, "healthy": w.health == "online"},
                qualified=qualified_map,
                active_leases=active_leases,
            )
        except ValueError:
            continue
        # Atomic compare-and-swap lease: only ONE worker can win a given (state, fence) snapshot of this job
        prev_state, prev_fence, new_attempt = job.state, int(job.fence or 0), str(uuid.uuid4())
        cas = db.execute(
            update(JobModel)
            .where(JobModel.id == job.id, JobModel.state == prev_state, func.coalesce(JobModel.fence, 0) == prev_fence)
            .values(state="leased", worker_id=w.id, attempt_id=new_attempt, fence=prev_fence + 1, wait_reason=None)
            .execution_options(synchronize_session=False)
        )
        if cas.rowcount != 1:
            db.expire(job)
            continue
        db.expire(job)
        w.active_attempt = new_attempt
        db.commit()
        db.refresh(job)
        return {
            "job_id": job.id,
            "attempt_id": job.attempt_id,
            "worker_id": w.id,
            "fence": job.fence,
            "expiry": (datetime.now(timezone.utc) + timedelta(seconds=settings.lease_seconds)).isoformat(),
            "job_snapshot": _serialize_job(job),
            "download_refs": [f"/api/v1/assets/{aid}/content" for aid in job.input_assets],
        }
    return None


# 22. POST /api/v1/jobs
class JobCreateReq(BaseModel):
    project_id: str
    capability: str
    params: dict[str, Any] = Field(default_factory=dict)
    asset_ids: list[str] = Field(default_factory=list)
    model_selection: list[str] = Field(default_factory=list)
    budget: dict[str, Any] = Field(default_factory=lambda: {"gpu_seconds": 300, "retries": 3, "max_outputs": 4})
    idempotency_key: str | None = None


@router.post("/jobs")
async def create_job(req: JobCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, "create_job", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    pools = allowed_pools_for_task(req.capability)
    if not pools:
        raise HTTPException(status_code=422, detail={"code": "unsupported_capability", "message": f"未在 route_policy 中注册的任务类型: {req.capability}"})

    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all()
    if is_gpu_only_task(req.capability) and not workers:
        state = "WAITING_DEVICE"
        wait_reason = "等待 6×16GB RTX 50 系算力机上线（严禁伪造生成进度或降级至 RTX 3050）"
    elif not workers and "cpu" not in pools:
        state = "WAITING_DEVICE"
        wait_reason = f"等待具备 {pools} 能力的算力节点上线"
    else:
        state = "queued"
        wait_reason = None

    proj = db.get(ProjectModel, req.project_id)
    req_engine = req.params.get("engine")
    req_engine_str = str(req_engine).strip() if req_engine not in {None, ""} else ""
    explicit_override = (
        req.model_selection[0]
        if req.model_selection
        else (req_engine_str if req_engine_str and req_engine_str != "auto" else None)
    )
    try:
        cap_res = resolve_capability_engine(
            req.capability,
            override_id=explicit_override,
            project_settings=proj.settings if proj else None,
        )
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "invalid_or_disabled_model", "message": str(exc)}) from exc
    default_params = dict(cap_res["engine_spec"].get("default_params") or {})
    merged_params = {**default_params, **req.params}
    spec_id = str(cap_res["engine_spec"].get("id") or "")
    if req_engine_str and req_engine_str != "auto":
        merged_params["requested_model_id"] = req_engine_str
    elif spec_id:
        merged_params.setdefault("requested_model_id", spec_id)
    if default_params.get("engine") and (req_engine_str == spec_id or req_engine_str in {"", "auto"}):
        merged_params["engine"] = default_params["engine"]
    merged_params.setdefault("engine_spec", cap_res["engine_spec"])

    resolved_asset_ids: list[str] = [str(aid).strip() for aid in (req.asset_ids or []) if str(aid or "").strip()]
    if not resolved_asset_ids:
        for _ak in (
            "video_asset_id",
            "audio_asset_id",
            "voice_clone_ref_asset_id",
            "source_asset_id",
            "parent_asset_id",
            "mask_asset_id",
        ):
            _av = req.params.get(_ak)
            if isinstance(_av, str) and _av.strip() and _av.strip() not in resolved_asset_ids:
                resolved_asset_ids.append(_av.strip())

    raw_seed = req.params.get("seed")
    try:
        parsed_seed = int(raw_seed) if raw_seed not in {None, ""} else 0
    except (TypeError, ValueError):
        parsed_seed = 0

    chained_tts_job: JobModel | None = None
    lip_text = str(req.params.get("text") or "").strip()
    if req.capability == "audio.lip" and len(resolved_asset_ids) == 1 and lip_text and not req.params.get("audio_asset_id"):
        only_asset = db.get(AssetModel, resolved_asset_ids[0])
        is_audio_only = bool(only_asset and (only_asset.mime or "").lower().startswith("audio/"))
        if not is_audio_only:
            tts_res = resolve_capability_engine_or_422("audio.tts", project_settings=proj.settings if proj else None)
            tts_pools = allowed_pools_for_task("audio.tts") or ["aux_cuda"]
            tts_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(tts_pools), WorkerModel.health == "online")).all()
            tts_state = "queued" if (tts_workers or "cpu" in tts_pools) else "WAITING_DEVICE"
            tts_params = {
                **(tts_res["engine_spec"].get("default_params") or {}),
                "text": lip_text,
                "speaker": str(req.params.get("speaker") or "Vivian"),
                "language": str(req.params.get("language") or "zh-CN"),
                "shot_id": req.params.get("shot_id"),
                "for_operation": "audio.lip",
                "engine_spec": tts_res["engine_spec"],
            }
            chained_tts_job = JobModel(
                project_id=req.project_id,
                kind="audio.tts",
                input_digest=canonical_sha256(tts_params),
                input_assets=[str(req.params["voice_clone_ref_asset_id"])] if req.params.get("voice_clone_ref_asset_id") else [],
                model_ids=tts_res["model_ids"],
                seed=parsed_seed,
                params=tts_params,
                budget={"retries": 2},
                state=tts_state,
                wait_reason=None if tts_state == "queued" else "等待音频辅助算力节点上线执行前置语音合成",
                idempotency_key=f"lip-tts-{req.project_id}-{uuid.uuid4().hex[:10]}",
                events=[{"seq": 0, "state": tts_state, "ts": datetime.now(timezone.utc).isoformat(), "detail": "前置语音合成已入队"}],
            )
            db.add(chained_tts_job)
            db.flush()
            merged_params["tts_job_id"] = chained_tts_job.id
            merged_params["depends_on_job_id"] = chained_tts_job.id
            state = "WAITING_DEPENDENCY"
            wait_reason = f"等待前置语音合成任务 {chained_tts_job.id} 完成后自动驱动口型同步"

    job = JobModel(
        project_id=req.project_id,
        kind=req.capability,
        input_digest=canonical_sha256({"params": req.params, "assets": resolved_asset_ids}),
        input_assets=resolved_asset_ids,
        model_ids=req.model_selection or cap_res["model_ids"],
        seed=parsed_seed,
        params=merged_params,
        budget=req.budget,
        state=state,
        wait_reason=wait_reason,
        progress=None,
        idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        events=[{"seq": 0, "state": state, "ts": datetime.now(timezone.utc).isoformat(), "detail": wait_reason or "已入队"}],
    )
    db.add(job)
    db.flush()
    if chained_tts_job is not None:
        chained_tts_job.params = {**(chained_tts_job.params or {}), "downstream_lipsync_job_id": job.id}
        flag_modified(chained_tts_job, "params")
    emit_event(db, "job.created", {"job_id": job.id, "kind": job.kind, "state": job.state, **({"tts_job_id": chained_tts_job.id} if chained_tts_job else {})}, project_id=req.project_id)
    resp = _serialize_job(job)
    if chained_tts_job is not None:
        resp["tts_job_id"] = chained_tts_job.id
        resp["chained_tts"] = True
    save_idempotency(db, "create_job", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 23. GET /api/v1/jobs/{job_id}
@router.get("/jobs/{job_id}")
def get_job(job_id: str, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    return {**_serialize_job(job), "attempts": [{"attempt_id": job.attempt_id, "fence": job.fence, "worker_id": job.worker_id}] if job.attempt_id else []}


# 24. GET /api/v1/jobs
@router.get("/jobs")
def list_jobs(project_id: str | None = None, state: str | None = None, cursor: str | None = None, db: Session = Depends(get_db)):
    q = select(JobModel).order_by(desc(JobModel.created_at))
    if project_id:
        q = q.where(JobModel.project_id == project_id)
    if state:
        q = q.where(JobModel.state == state)
    rows = db.scalars(q).all()
    return {"items": [_serialize_job(r) for r in rows], "next_cursor": None, "total": len(rows)}


# 25. POST /api/v1/jobs/{job_id}/cancel
class JobReasonReq(BaseModel):
    reason: str = "user_requested"
    idempotency_key: str | None = None


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str, req: JobReasonReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    if job.worker_id and (w := db.get(WorkerModel, job.worker_id)) and w.active_attempt == job.attempt_id:
        w.active_attempt = None
    job.state = "cancelled"
    job.fence = int(job.fence or 0) + 1
    job.attempt_id = None
    job.wait_reason = req.reason
    job.events = [*(job.events or []), {"seq": len(job.events or []) + 1, "state": "cancelled", "detail": req.reason}]
    emit_event(db, "job.cancelled", {"job_id": job.id, "reason": req.reason}, project_id=job.project_id)
    db.commit()
    return _serialize_job(job)


# 26. POST /api/v1/jobs/{job_id}/retry
@router.post("/jobs/{job_id}/retry")
def retry_job(job_id: str, req: JobReasonReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    pools = allowed_pools_for_task(job.kind) or ["video"]
    has_worker = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
    job.fence = int(job.fence or 0) + 1
    job.attempt_id = None
    job.worker_id = None
    job.state = "queued" if (has_worker or not is_gpu_only_task(job.kind)) else "WAITING_DEVICE"
    job.wait_reason = None if job.state == "queued" else "重试排队中，等待算力机认领"
    job.events = [*(job.events or []), {"seq": len(job.events or []) + 1, "state": job.state, "detail": req.reason}]
    db.commit()
    return _serialize_job(job)


# 27. POST /api/v1/workers/{worker_id}/jobs/{job_id}/events
class WorkerJobEventReq(BaseModel):
    attempt_id: str
    fence: int
    seq: int
    state: str
    progress: float | None = None
    log_delta: str = ""


@router.post("/workers/{worker_id}/jobs/{job_id}/events")
def worker_job_events(worker_id: str, job_id: str, req: WorkerJobEventReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job or job.state in {"cancelled", "succeeded"} or job.fence != req.fence or job.attempt_id != req.attempt_id or (job.worker_id and job.worker_id != worker_id):
        raise HTTPException(status_code=409, detail={"code": "fence_mismatch", "message": "租约已失效、任务已终态、fence 不匹配或任务不属于该算力节点"})
    if req.state == "succeeded":
        raise HTTPException(status_code=422, detail={"code": "commit_required", "message": "成功状态必须通过 commit 接口携带有效产物提交，事件接口不接受成功状态"})
    job.state = req.state
    if req.progress is not None:
        job.progress = max(0.0, min(1.0, float(req.progress)))
    job.events = [*(job.events or []), req.model_dump()]
    if req.state in {"failed", "retry_wait", "cancelled", "succeeded"}:
        w = db.get(WorkerModel, worker_id)
        if w and w.active_attempt == req.attempt_id:
            w.active_attempt = None
        if req.state == "failed":
            job.wait_reason = req.log_delta
            db.flush()
            advance_runs_on_job_complete(db, job)
    emit_event(db, "job.progress", {"job_id": job.id, "state": job.state, "progress": job.progress}, project_id=job.project_id)
    db.commit()
    if req.state == "failed" and (wf_rid := (job.params or {}).get("workflow_run_id")):
        if (wf_r := db.get(WorkflowRunModel, str(wf_rid))) is not None:
            from adapters.temporal_facade import notify_temporal_on_run_update
            notify_temporal_on_run_update(wf_r)
    return {"ack": True, "seq": req.seq}


# 28. POST /api/v1/workers/{worker_id}/jobs/{job_id}/commit
class WorkerJobCommitReq(BaseModel):
    attempt_id: str
    fence: int
    output_asset_ids: list[str] = Field(default_factory=list)
    output_hashes: list[str] = Field(default_factory=list)
    metrics: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


def _validate_commit_artifacts(db: Session, job: JobModel, req: "WorkerJobCommitReq") -> str | None:
    """A job may only become `succeeded` when it carries real, persisted, non-empty, hash-consistent artifacts."""
    if not req.output_asset_ids:
        return "提交结果不含任何产物资产"
    vault = _vault()
    for i, aid in enumerate(req.output_asset_ids):
        a = db.get(AssetModel, aid)
        if not a:
            return f"产物资产 {aid} 不存在"
        if a.project_id and job.project_id and a.project_id != job.project_id:
            return f"产物资产 {aid} 不属于该任务所在项目"
        if int(a.size or 0) <= 0 or not vault.object_path(a.sha256).is_file():
            return f"产物资产 {aid} 文件为空或未落盘"
        if i < len(req.output_hashes) and req.output_hashes[i] and req.output_hashes[i] != a.sha256:
            return f"产物资产 {aid} 哈希与提交不一致"
    return None


@router.post("/workers/{worker_id}/jobs/{job_id}/commit")
def worker_job_commit(worker_id: str, job_id: str, req: WorkerJobCommitReq, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job or job.state in {"cancelled", "succeeded"} or job.fence != req.fence or job.attempt_id != req.attempt_id or (job.worker_id and job.worker_id != worker_id):
        raise HTTPException(status_code=409, detail={"code": "fence_mismatch", "message": "租约已失效、任务已取消、fence 不匹配或任务不属于该算力节点"})
    artifact_error = _validate_commit_artifacts(db, job, req)
    if artifact_error:
        w_bad = db.get(WorkerModel, worker_id)
        if w_bad and w_bad.active_attempt == req.attempt_id:
            w_bad.active_attempt = None
        job.state, job.wait_reason, job.progress = "failed", f"产物校验未通过：{artifact_error}", None
        job.events = [*(job.events or []), {"seq": len(job.events or []) + 1, "state": "failed", "detail": job.wait_reason}]
        db.flush()
        advance_runs_on_job_complete(db, job)
        db.commit()
        if (wf_rid := (job.params or {}).get("workflow_run_id")) and (wf_r := db.get(WorkflowRunModel, str(wf_rid))):
            from adapters.temporal_facade import notify_temporal_on_run_update
            notify_temporal_on_run_update(wf_r)
        raise HTTPException(status_code=422, detail={"code": "invalid_artifacts", "message": job.wait_reason})
    commit_metrics = {k: req.metrics.get(k) for k in ("model_used", "oom_resolution_downscale", "artifact_count") if req.metrics.get(k) is not None}
    if commit_metrics:
        job.params = {**(job.params or {}), "commit_metrics": commit_metrics}
    job.outputs = req.output_asset_ids
    job.state = "succeeded"
    job.progress = 1.0
    w = db.get(WorkerModel, worker_id)
    if w:
        w.active_attempt = None
        last_model_id = str((job.model_ids[0] if job.model_ids else "") or (job.params or {}).get("engine") or req.metrics.get("model_used") or "").strip()
        last_model_used = str(req.metrics.get("model_used") or "").strip()
        if last_model_id or last_model_used:
            w.metrics = {
                **(w.metrics or {}),
                "last_model_id": last_model_id,
                "last_model_used": last_model_used,
                "last_task_kind": job.kind,
            }

    # Automatically link real generated outputs back to Take, Shot, Audio/Video Timeline, and Advance Runs
    if req.output_asset_ids:
        first_asset_id = req.output_asset_ids[0]
        first_asset = db.get(AssetModel, first_asset_id)
        preview_url = f"/api/v1/assets/{first_asset_id}/content"
        take = db.scalar(select(TakeModel).where(TakeModel.job_id == job.id))
        shot_id = (job.params or {}).get("shot_id") or (take.shot_id if take else None)
        if take:
            take.output_asset_ids = req.output_asset_ids
            if req.metrics.get("model_used"):
                take.model_lock_ids = [str(req.metrics["model_used"])]
        is_pure_audio = job.kind.startswith("audio.") and job.kind != "audio.lip"
        wf_run_ref = db.get(WorkflowRunModel, str((job.params or {}).get("workflow_run_id") or "")) if (job.params or {}).get("workflow_run_id") else None
        is_superseded_job = bool(wf_run_ref and job.id in set((wf_run_ref.outputs or {}).get("superseded_job_ids") or []))
        shot_obj = db.get(ShotModel, shot_id) if shot_id else None
        is_locked_shot = bool(shot_obj and shot_obj.locked)
        can_update_active_view = (not is_superseded_job) and (not is_locked_shot)
        if shot_obj and can_update_active_view and not is_pure_audio and not job.kind.startswith(("asr.", "ocr.")):
            shot_obj.preview_url = preview_url
            shot_obj.status = "generated"
            if take:
                shot_obj.selected_take_id = take.id
            if first_asset_id not in (shot_obj.ref_asset_ids or []):
                shot_obj.ref_asset_ids = [first_asset_id, *(shot_obj.ref_asset_ids or [])]
        proj = db.get(ProjectModel, job.project_id)
        if proj and can_update_active_view and isinstance(proj.timeline_data, dict):
            tl = json.loads(json.dumps(proj.timeline_data))
            fps_obj = tl.get("fps") or {"num": 24, "den": 1}
            tl_fps = max(1.0, float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1)))) if isinstance(fps_obj, dict) else 24.0
            probed_dur_s: float | None = None
            if first_asset:
                probed_dur_s = (first_asset.media_info or {}).get("duration_s")
                if probed_dur_s is None:
                    asset_file = _vault().object_path(first_asset.sha256)
                    if asset_file.is_file():
                        p_info = probe_media(asset_file)
                        probed_dur_s = p_info.get("duration_s")
                        if p_info and not first_asset.media_info:
                            first_asset.media_info = p_info
            updated = False
            if is_pure_audio:
                target_tid = (job.params or {}).get("track_id") or ("A1" if job.kind in {"audio.tts", "audio.lip"} else ("A3" if job.kind == "audio.sfx" else "A2"))
                if not any(t.get("id") == target_tid for t in tl.get("tracks", [])):
                    tname = "音效轨" if target_tid == "A3" else ("音乐轨" if target_tid == "A2" else "对话轨")
                    tl.setdefault("tracks", []).append({"id": target_tid, "name": tname, "kind": "audio", "order": len(tl.get("tracks", [])), "locked": False, "muted": False, "clips": []})
                shot_start_frame = (job.params or {}).get("timeline_start_frame")
                shot_dur_frames = (job.params or {}).get("target_duration_frames")
                if shot_start_frame is None and shot_id:
                    for vtrk in tl.get("tracks", []):
                        if vtrk.get("kind") == "video":
                            vclip = next((c for c in vtrk.get("clips", []) if c.get("shot_id") == shot_id), None)
                            if vclip:
                                shot_start_frame = int(vclip.get("timeline_start_frame", 0))
                                shot_dur_frames = shot_dur_frames or int(vclip.get("timeline_duration_frames", 144))
                                break
                cue_idx = (job.params or {}).get("cue_index")
                speaker_name = (job.params or {}).get("speaker")
                voice_hint = (job.params or {}).get("voice_hint")
                actual_frames = max(1, int(round(float(probed_dur_s) * tl_fps))) if (probed_dur_s and float(probed_dur_s) > 0) else int(shot_dur_frames or 144)
                for trk in tl.get("tracks", []):
                    if trk.get("id") == target_tid:
                        clips = list(trk.get("clips") or [])
                        if shot_id:
                            if cue_idx is not None:
                                # Only replace the SAME cue_index inside this shot so multi-character lines never overwrite each other!
                                clips = [
                                    c for c in clips
                                    if not (c.get("shot_id") == shot_id and c.get("kind", job.kind) == job.kind and c.get("cue_index") == cue_idx)
                                ]
                            else:
                                clips = [
                                    c for c in clips
                                    if not (c.get("shot_id") == shot_id and c.get("kind", job.kind) == job.kind and c.get("cue_index") is None)
                                ]
                        elif job.kind == "audio.music":
                            clips = [c for c in clips if c.get("kind") != "audio.music"]
                        tail = max((c.get("timeline_start_frame", 0) + c.get("timeline_duration_frames", 0) for c in clips), default=0)
                        start_f = 0 if job.kind == "audio.music" else (int(shot_start_frame) if shot_start_frame is not None else tail)
                        clips.append(
                            {
                                "id": f"clip-{target_tid}-{job.id[:6]}",
                                "shot_id": shot_id,
                                "cue_index": cue_idx,
                                "speaker": speaker_name,
                                "voice_hint": voice_hint,
                                "kind": job.kind,
                                "asset_id": first_asset_id,
                                "label": (f"{speaker_name}: {first_asset.original_name}" if (speaker_name and first_asset) else (first_asset.original_name if first_asset else job.kind)),
                                "timeline_start_frame": start_f,
                                "timeline_duration_frames": actual_frames,
                                "actual_duration_s": probed_dur_s,
                                "source_pts": 0,
                                "loop": bool((job.params or {}).get("loop", False)),
                                "preview_url": preview_url,
                                "effects": [],
                                "transitions": [],
                                "keyframes": [],
                            }
                        )
                        clips.sort(key=lambda c: int(c.get("timeline_start_frame", 0)))
                        trk["clips"] = clips
                        updated = True
                        break
            elif job.kind in {"asr.transcribe", "asr.diarize"} and not (job.params or {}).get("reference_id"):
                asr_asset = next(
                    (
                        a
                        for aid in req.output_asset_ids
                        if (a := db.get(AssetModel, aid)) is not None
                        and ((a.mime or "").lower().startswith("application/json") or (a.original_name or "").lower().endswith(".json"))
                    ),
                    first_asset,
                )
                asr_file = _vault().object_path(asr_asset.sha256) if asr_asset else None
                if asr_asset and asr_file and asr_file.is_file():
                    try:
                        asr_payload = json.loads(asr_file.read_text(encoding="utf-8"))
                    except Exception:
                        asr_payload = {}
                    segments = asr_payload.get("segments") if isinstance(asr_payload, dict) else None
                    if isinstance(segments, list) and segments:
                        base_frame = (job.params or {}).get("timeline_start_frame")
                        if base_frame is None and shot_id:
                            for vtrk in tl.get("tracks", []):
                                if vtrk.get("kind") == "video":
                                    vclip = next((c for c in vtrk.get("clips", []) if c.get("shot_id") == shot_id), None)
                                    if vclip:
                                        base_frame = int(vclip.get("timeline_start_frame", 0))
                                        break
                        base_f = max(0, int(base_frame or 0))
                        t1_trk = next((t for t in tl.get("tracks", []) if t.get("id") == "T1"), None) or next(
                            (t for t in tl.get("tracks", []) if t.get("kind") == "subtitle"), None
                        )
                        if t1_trk is None:
                            t1_trk = {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": []}
                            tl.setdefault("tracks", []).append(t1_trk)
                        t1_clips = [c for c in list(t1_trk.get("clips") or []) if c.get("source_job_id") != job.id]
                        added_sub = False
                        for s_idx, seg in enumerate(segments, start=1):
                            if not isinstance(seg, dict):
                                continue
                            seg_text = str(seg.get("text") or "").strip()
                            if not seg_text:
                                continue
                            seg_start_s = max(0.0, float(seg.get("start") or 0.0))
                            seg_end_s = max(seg_start_s + 0.1, float(seg.get("end") or (seg_start_s + 2.0)))
                            t1_clips.append(
                                {
                                    "id": f"clip-t1-asr-{job.id[:6]}-{s_idx}",
                                    "shot_id": shot_id,
                                    "asset_id": asr_asset.id,
                                    "kind": "subtitle",
                                    "source_job_id": job.id,
                                    "speaker": seg.get("speaker"),
                                    "label": seg_text[:28],
                                    "text": seg_text,
                                    "timeline_start_frame": base_f + int(round(seg_start_s * tl_fps)),
                                    "timeline_duration_frames": max(1, int(round((seg_end_s - seg_start_s) * tl_fps))),
                                    "source_pts": 0,
                                    "source_time_base": {"num": 1, "den": int(round(tl_fps))},
                                    "speed": {"num": 1, "den": 1, "reverse": False},
                                    "effects": [],
                                    "transitions": [],
                                    "keyframes": [],
                                }
                            )
                            added_sub = True
                        if added_sub:
                            t1_clips.sort(key=lambda c: int(c.get("timeline_start_frame", 0)))
                            t1_trk["clips"] = t1_clips
                            updated = True
            elif not job.kind.startswith(("asr.", "ocr.")):
                op_name = str((job.params or {}).get("operation") or "")
                if op_name != "decompose_layers" and not (op_name in {"digital_human", "element_swap"} and not shot_id):
                    for trk in tl.get("tracks", []):
                        if trk.get("kind") == "video":
                            for clip in trk.get("clips", []):
                                if shot_id and clip.get("shot_id") == shot_id:
                                    clip["asset_id"] = first_asset_id
                                    clip["preview_url"] = preview_url
                                    if probed_dur_s is not None:
                                        clip["actual_duration_s"] = probed_dur_s
                                    updated = True
                                    break
            if updated:
                tl["render_hash"] = canonical_sha256(tl)
                proj.timeline_data = tl
                flag_modified(proj, "timeline_data")
                if not proj.cover_url and not job.kind.startswith(("audio.", "asr.", "ocr.")):
                    proj.cover_url = preview_url

    # Merge committed ASR / OCR analysis back into ReferenceModel.analysis_data & VIDEO.md
    ref_id = (job.params or {}).get("reference_id")
    if ref_id and job.kind in {"asr.transcribe", "ocr.extract"} and req.output_asset_ids:
        from ..models import ReferenceModel

        ref_obj = db.get(ReferenceModel, ref_id)
        out_asset = db.get(AssetModel, req.output_asset_ids[0])
        if ref_obj and out_asset:
            out_file = _vault().object_path(out_asset.sha256)
            if out_file.is_file():
                try:
                    aux_payload = json.loads(out_file.read_text(encoding="utf-8"))
                except Exception:
                    aux_payload = {"text": out_file.read_text(encoding="utf-8", errors="ignore")}
                merged = merge_reference_aux_result(ref_obj.analysis_data or {}, job.kind, aux_payload, out_asset.id)
                ref_obj.analysis_revision = (ref_obj.analysis_revision or 1) + 1
                merged["revision"] = ref_obj.analysis_revision
                ref_obj.analysis_data = merged
                ref_obj.video_md = render_video_md_blueprint(ref_obj.id, merged)

    # Bind trained Character LoRA (installed lora_name + vault asset_id) back to CharacterBibleModel upon lora.train commit
    if job.kind == "lora.train" and (job.params or {}).get("character_id") and req.output_asset_ids:
        char = db.get(CharacterBibleModel, job.params["character_id"])
        out_a = db.get(AssetModel, req.output_asset_ids[0])
        weights_aid = str(req.output_asset_ids[1]) if len(req.output_asset_ids) > 1 else str(req.output_asset_ids[0])
        if char and out_a and (p := _vault().object_path(out_a.sha256)).is_file():
            lmeta: dict[str, Any] = {}
            try:
                parsed = json.loads(p.read_text(encoding="utf-8"))
                if isinstance(parsed, dict):
                    lmeta = parsed
            except Exception:
                lmeta = {}
            raw_lora_path = str(lmeta.get("lora_path") or "").strip()
            installed_name = str(
                lmeta.get("lora_name")
                or lmeta.get("installed_lora_name")
                or (Path(raw_lora_path).name if raw_lora_path else "")
                or (job.params or {}).get("trigger_word")
                or weights_aid
            )
            char.lora_lock_id = installed_name
            vp = dict(char.voice_profile or {}) if isinstance(char.voice_profile, dict) else {}
            vp["lora_name"] = installed_name
            vp["lora_asset_id"] = weights_aid
            if raw_lora_path:
                vp["lora_path"] = raw_lora_path
            char.voice_profile = vp
            flag_modified(char, "voice_profile")
            out_a.source = {**(out_a.source or {}), "lora_name": installed_name, "lora_asset_id": weights_aid}
            flag_modified(out_a, "source")

    db.flush()
    advance_runs_on_job_complete(db, job)
    emit_event(db, "job.succeeded", {"job_id": job.id, "outputs": job.outputs, "kind": job.kind}, project_id=job.project_id)
    db.commit()
    if (wf_rid := (job.params or {}).get("workflow_run_id")) and (wf_r := db.get(WorkflowRunModel, str(wf_rid))):
        from adapters.temporal_facade import notify_temporal_on_run_update
        notify_temporal_on_run_update(wf_r)
    return _serialize_job(job)


# 29. GET /api/v1/events (Real Persistent SSE Stream with Keepalive Heartbeats)
@router.get("/events")
async def sse_events(
    request: Request,
    cursor: int = 0,
    last_event_id: str | None = Header(default=None, alias="Last-Event-ID"),
    once: bool = Query(default=False),
    db: Session = Depends(get_db),
):
    from ..db import SessionLocal

    start_id = int(last_event_id) if (last_event_id and last_event_id.isdigit()) else cursor
    initial_rows = db.scalars(select(EventLogModel).where(EventLogModel.id > start_id).order_by(EventLogModel.id).limit(50)).all()
    initial_payloads = [
        (ev.id, ev.event_type, json.dumps({"id": ev.id, "type": ev.event_type, "project_id": ev.project_id, "payload": ev.payload}, ensure_ascii=False))
        for ev in initial_rows
    ]

    async def gen():
        cur = start_id
        for eid, etype, data in initial_payloads:
            cur = max(cur, eid)
            yield f"id: {eid}\nevent: {etype}\ndata: {data}\n\n"
        yield f"event: heartbeat\ndata: {json.dumps({'ts': datetime.now(timezone.utc).isoformat(), 'cursor': cur})}\n\n"
        if once:
            return
        idle_ticks = 0
        while not await request.is_disconnected():
            await asyncio.sleep(1.0)
            with SessionLocal() as poll_db:
                fresh = poll_db.scalars(select(EventLogModel).where(EventLogModel.id > cur).order_by(EventLogModel.id).limit(50)).all()
                fresh_items = [
                    (ev.id, ev.event_type, json.dumps({"id": ev.id, "type": ev.event_type, "project_id": ev.project_id, "payload": ev.payload}, ensure_ascii=False))
                    for ev in fresh
                ]
            if fresh_items:
                idle_ticks = 0
                for eid, etype, data in fresh_items:
                    cur = max(cur, eid)
                    yield f"id: {eid}\nevent: {etype}\ndata: {data}\n\n"
            else:
                idle_ticks += 1
                if idle_ticks >= 15:
                    idle_ticks = 0
                    yield f"event: heartbeat\ndata: {json.dumps({'ts': datetime.now(timezone.utc).isoformat(), 'cursor': cur})}\n\n"

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


# 30. GET /api/v1/projects/{project_id}/shots
@router.get("/projects/{project_id}/shots")
def list_shots(project_id: str, revision_id: str | None = None, db: Session = Depends(get_db)):
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
    return {"items": [_serialize_shot(s) for s in shots]}


# 31. POST /api/v1/projects/{project_id}/shots/{shot_id}/takes
class TakeCreateReq(BaseModel):
    expected_revision: str | None = None
    capability: str = "video.generate"
    params: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/shots/{shot_id}/takes")
async def create_shot_take(project_id: str, shot_id: str, req: TakeCreateReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    shot = db.get(ShotModel, shot_id)
    if not proj or not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})
    assert_expected_revision(proj, req.expected_revision)

    chars = _project_characters(db, proj)
    char_ref_ids, pack_ref_ids, pack_notes, ref_roles, pack_ids = _resolve_project_ref_assets(
        db,
        proj,
        chars,
        explicit_pack_ids=list(req.params.get("reference_pack_ids") or []) or None,
    )
    char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in chars)
    lora_locks = [c.lora_lock_id for c in chars if c.lora_lock_id]
    aspect = str((proj.settings or {}).get("aspect", "16:9"))
    res_mode = req.params.get("generation_resolution_mode") or (proj.settings or {}).get("generation_resolution_mode")
    w, h = _aspect_to_dims(aspect, res_mode)
    enriched_prompt = req.params.get("prompt") or shot.prompt
    if char_ctx and char_ctx not in enriched_prompt:
        enriched_prompt = f"{enriched_prompt} | 角色一致：{char_ctx}"
    if pack_notes:
        p_note_str = "；".join(pack_notes)
        if p_note_str not in enriched_prompt:
            enriched_prompt = f"{enriched_prompt} | 资产参考：{p_note_str}"
    seed = int(req.params.get("seed") or (uuid.uuid4().int % 2_000_000_000))
    fplan = plan_video_generation_frames(shot.duration_frames, explicit_frames=int(req.params["frames"]) if req.params.get("frames") else None)
    merged_assets = list(dict.fromkeys([*(req.params.get("asset_ids") or []), *(shot.ref_asset_ids or []), *char_ref_ids, *pack_ref_ids]))
    merged_params = {
        "shot_id": shot_id,
        "prompt": enriched_prompt,
        "width": w,
        "height": h,
        "frames": fplan["frames"],
        "target_frames": fplan["target_frames"],
        "extend_segments": fplan["extend_segments"],
        "fps": fplan["gen_fps"],
        "target_duration_seconds": fplan["target_duration_seconds"],
        "target_timeline_frames": shot.duration_frames,
        "camera": shot.camera or {},
        "seed": seed,
        "character_ref": bool(char_ref_ids or pack_ref_ids),
        "character_ref_asset_ids": char_ref_ids,
        "reference_pack_ids": pack_ids,
        "ref_roles": ref_roles,
        **({"lora_name": lora_locks[0]} if lora_locks else {}),
        **req.params,
    }

    job_resp = await create_job(
        JobCreateReq(
            project_id=project_id,
            capability=req.capability,
            params=merged_params,
            asset_ids=merged_assets,
            idempotency_key=req.idempotency_key,
        ),
        db=db,
    )
    take = TakeModel(
        shot_id=shot_id,
        job_id=job_resp["id"],
        input_digest=job_resp["input_digest"],
        params=merged_params,
        actual_seed=seed,
        model_lock_ids=job_resp["model_ids"],
    )
    shot.status = "waiting_device" if job_resp["state"] == "WAITING_DEVICE" else "queued"
    db.add(take)
    db.commit()
    return {"job": job_resp, "take_id": take.id}


# 32. POST /api/v1/projects/{project_id}/shots/{shot_id}/select
class TakeSelectReq(BaseModel):
    expected_revision: str | None = None
    take_id: str
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/shots/{shot_id}/select")
def select_shot_take(project_id: str, shot_id: str, req: TakeSelectReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    shot = db.get(ShotModel, shot_id)
    if not proj or not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或镜头不存在"})
    assert_expected_revision(proj, req.expected_revision)
    shot.selected_take_id = req.take_id
    tk = db.get(TakeModel, req.take_id)
    if tk and tk.output_asset_ids:
        aid = tk.output_asset_ids[0]
        shot.preview_url = f"/api/v1/assets/{aid}/content"
        if isinstance(proj.timeline_data, dict):
            tl = json.loads(json.dumps(proj.timeline_data))
            for trk in tl.get("tracks", []):
                if trk.get("kind") == "video":
                    for clip in trk.get("clips", []):
                        if clip.get("shot_id") == shot_id:
                            clip["asset_id"] = aid
                            clip["preview_url"] = shot.preview_url
            proj.timeline_data = tl
    rev = record_revision(db, proj, "shot.select_take", {"shot_id": shot_id, "take_id": req.take_id})
    db.commit()
    return {"id": rev.id, "project_id": proj.id, "command": rev.command, "digest": rev.digest, "preview_url": shot.preview_url}


# 33. GET /api/v1/projects/{project_id}/timeline
@router.get("/projects/{project_id}/timeline")
def get_timeline(project_id: str, revision_id: str | None = None, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if not proj.timeline_data:
        shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project_id).order_by(ShotModel.order_index)).all()
        proj.timeline_data = default_timeline(proj.id, proj.current_revision, proj.title, shots)
        db.commit()
    return proj.timeline_data


# 34. POST /api/v1/projects/{project_id}/timeline/commands
class TimelineCommandReq(BaseModel):
    expected_revision: str | None = None
    command: str
    payload: dict[str, Any] = Field(default_factory=dict)
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/timeline/commands")
def timeline_command(project_id: str, req: TimelineCommandReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"tl_cmd:{project_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assert_expected_revision(proj, req.expected_revision)

    tl = dict(proj.timeline_data or default_timeline(proj.id, proj.current_revision, proj.title))
    tracks = [dict(t, clips=[dict(c) for c in t.get("clips", [])]) for t in tl.get("tracks", [])]
    p = req.payload
    if req.command == "replace_tracks" and isinstance(p.get("tracks"), list):
        old_clips_by_id: dict[str, dict[str, Any]] = {}
        old_v2_tracks: list[dict[str, Any]] = []
        for ot in tracks:
            if (ot.get("id") == "V2" or ot.get("kind") == "graphic") and bool(ot.get("clips")):
                old_v2_tracks.append(ot)
            for oc in ot.get("clips") or []:
                if oc.get("id"):
                    old_clips_by_id[str(oc["id"])] = oc
        incoming_tracks: list[dict[str, Any]] = []
        has_v2 = False
        preserve_keys = ("effects", "transitions", "keyframes", "transform", "pip", "color_config", "gain", "fade_in_s", "fade_out_s", "speed", "loop")
        for nt in p["tracks"]:
            if not isinstance(nt, dict):
                continue
            nt_copy = dict(nt)
            if nt_copy.get("id") == "V2" or nt_copy.get("kind") == "graphic":
                has_v2 = True
            merged_clips: list[dict[str, Any]] = []
            for nc in nt_copy.get("clips") or []:
                if not isinstance(nc, dict):
                    continue
                nc_copy = dict(nc)
                prev_c = old_clips_by_id.get(str(nc_copy.get("id") or ""))
                if prev_c:
                    for pk in preserve_keys:
                        if pk not in nc_copy and pk in prev_c:
                            nc_copy[pk] = prev_c[pk]
                merged_clips.append(nc_copy)
            nt_copy["clips"] = merged_clips
            incoming_tracks.append(nt_copy)
        if not has_v2 and old_v2_tracks:
            incoming_tracks = [*old_v2_tracks, *incoming_tracks]
        tracks = incoming_tracks
        for tl_k in ("markers", "subtitle_font_size", "subtitle_font_name", "audio_config", "color_config"):
            if tl_k in p and p[tl_k] is not None:
                tl[tl_k] = p[tl_k]
    elif req.command == "update_color" and isinstance(p.get("color_config"), dict):
        tl["color_config"] = {**tl.get("color_config", {}), **p["color_config"]}
    elif req.command in {"split_clip", "delete_clip", "retime_clip", "remove_gaps"}:
        from adapters.openreel_bridge import apply_openreel_timeline_command

        fps_obj = tl.get("fps") or {"num": 24, "den": 1}
        fps_val = float(fps_obj.get("num", 24)) / max(1.0, float(fps_obj.get("den", 1))) if isinstance(fps_obj, dict) else 24.0
        try:
            tracks, _nle_eng = apply_openreel_timeline_command(req.command, tracks, p, fps=fps_val)
        except RuntimeError as exc:
            status_code = int(getattr(exc, "status_code", 503))
            err_code = str(getattr(exc, "code", "OPENREEL_RUNTIME_ERROR"))
            raise HTTPException(status_code=status_code, detail={"code": err_code, "message": str(exc)}) from exc
        tl["nle_edit_engine"] = _nle_eng
    elif req.command == "toggle_track":
        tid = p.get("track_id")
        for trk in tracks:
            if trk["id"] == tid:
                if "muted" in p:
                    trk["muted"] = bool(p["muted"])
                if "locked" in p:
                    trk["locked"] = bool(p["locked"])
    elif req.command == "update_clip":
        cid = p.get("clip_id")
        for trk in tracks:
            for clip in trk.get("clips", []):
                if clip.get("id") == cid:
                    for field in ("timeline_start_frame", "timeline_duration_frames", "source_pts", "speed", "effects", "transitions", "keyframes", "transform", "pip", "gain", "fade_in_s", "fade_out_s", "color_config", "loop", "text", "label"):
                        if field in p:
                            clip[field] = p[field]
    elif req.command == "update_audio_config":
        ac = dict(tl.get("audio_config") or {})
        for k in ("loudness_lufs", "sidechain_ducking", "dialogue_eq"):
            if k in p:
                ac[k] = p[k]
        tl["audio_config"] = ac
    elif req.command == "add_marker":
        markers = list(tl.get("markers") or [])
        markers.append({"frame": max(0, int(p.get("frame", 0))), "label": str(p.get("label") or f"M{len(markers) + 1}")})
        tl["markers"] = markers
    elif req.command == "remove_marker":
        idx = p.get("index")
        markers = list(tl.get("markers") or [])
        if isinstance(idx, int) and 0 <= idx < len(markers):
            markers.pop(idx)
        elif "frame" in p:
            markers = [m for m in markers if int(m.get("frame", -1)) != int(p["frame"])]
        tl["markers"] = markers

    tl["tracks"] = tracks
    rev = record_revision(db, proj, f"timeline.{req.command}", p)
    tl["revision_id"] = rev.id
    tl["render_hash"] = canonical_sha256(tl)
    proj.timeline_data = dict(tl)
    flag_modified(proj, "timeline_data")
    resp = {"revision": {"id": rev.id, "command": rev.command, "digest": rev.digest}, "diff": p, "timeline": tl}
    save_idempotency(db, f"tl_cmd:{project_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 34b. POST /api/v1/projects/{project_id}/timeline/import-otio (Round-trip OTIO import)
class OtioImportReq(BaseModel):
    otio_content: str


@router.post("/projects/{project_id}/timeline/import-otio")
def import_project_otio(project_id: str, req: OtioImportReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    tmp_otio = _vault().exports_dir / f"import_{project_id}.otio"
    tmp_otio.write_text(req.otio_content, encoding="utf-8")
    imported = import_otio_file(tmp_otio)
    tl = dict(proj.timeline_data or {})
    tl["tracks"] = imported["tracks"]
    if isinstance(imported.get("color_config"), dict) and imported["color_config"]:
        tl["color_config"] = {**(tl.get("color_config") or {}), **imported["color_config"]}
    if isinstance(imported.get("audio_config"), dict) and imported["audio_config"]:
        tl["audio_config"] = {**(tl.get("audio_config") or {}), **imported["audio_config"]}
    if isinstance(imported.get("markers"), list) and imported["markers"]:
        tl["markers"] = list(imported["markers"])
    if imported.get("fps"):
        tl["fps"] = imported["fps"]
    tl["render_hash"] = canonical_sha256(tl)
    proj.timeline_data = tl
    flag_modified(proj, "timeline_data")
    rev = record_revision(db, proj, "timeline.import_otio", {"track_count": len(imported["tracks"])})
    db.commit()
    return {"revision": {"id": rev.id, "digest": rev.digest}, "timeline": tl, "engine": imported["engine"]}


# 35. POST /api/v1/projects/{project_id}/renders
class RenderReq(BaseModel):
    timeline_revision: str | None = None
    preset: str = "1080p_h264"
    container: str = "mp4"
    color_space: str | None = None
    loudness_lufs: float = -14.0
    burn_subtitles: bool = False
    range: dict[str, int] | None = None
    execution_mode: str = "auto"  # auto | worker | local
    async_mode: bool = False
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/renders")
async def create_render(project_id: str, req: RenderReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    vault = _vault()
    assets = _project_authorized_assets(db, proj)
    asset_map = {a.id: a for a in assets}
    resolver = {a.id: vault.object_path(a.sha256) for a in assets}
    ext = req.container.lower() if req.container.lower() in {"mp4", "mov", "webm"} else "mp4"
    mime_map = {"mp4": "video/mp4", "mov": "video/quicktime", "webm": "video/webm"}

    base_tl: dict[str, Any] = dict(proj.timeline_data or {})
    if req.timeline_revision and req.timeline_revision != proj.current_revision:
        rev_row = db.get(RevisionModel, req.timeline_revision)
        if rev_row and rev_row.project_id == project_id and isinstance((rev_row.snapshot or {}).get("timeline_data"), dict):
            base_tl = dict(rev_row.snapshot["timeline_data"])
    render_plan = _apply_render_range(base_tl, req.range)
    if req.timeline_revision:
        render_plan = {**render_plan, "requested_timeline_revision": req.timeline_revision}
    if req.color_space:
        render_plan = {
            **render_plan,
            "color_config": {**(render_plan.get("color_config") or {}), "output_space": req.color_space, "color_space": req.color_space},
        }

    # Collect ordered real timeline asset IDs for aux-worker render offload
    tl_asset_ids: list[str] = []
    for trk in render_plan.get("tracks", []):
        if trk.get("muted"):
            continue
        for clip in trk.get("clips", []):
            aid = str(clip.get("asset_id", ""))
            if aid in asset_map and aid not in tl_asset_ids:
                tl_asset_ids.append(aid)

    aux_render_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(["aux_cuda", "aux_amd", "cpu"]), WorkerModel.health == "online")).all()
    aux_gpu_workers = [w for w in aux_render_workers if w.pool in {"aux_amd", "aux_cuda"}]
    should_offload = bool(tl_asset_ids) and (
        req.execution_mode == "worker" or (req.execution_mode == "auto" and req.async_mode and bool(aux_gpu_workers))
    )
    if should_offload:
        j_state = "queued" if aux_render_workers else "WAITING_DEVICE"
        job = JobModel(
            project_id=project_id,
            kind="render.final",
            input_digest=canonical_sha256({"tl": render_plan.get("render_hash"), "rev": req.timeline_revision, "preset": req.preset, "container": ext, "color_space": req.color_space, "lufs": req.loudness_lufs, "burn": req.burn_subtitles, "range": req.range}),
            input_assets=tl_asset_ids,
            model_ids=["default"],
            params={
                "preset": req.preset,
                "container": ext,
                "color_space": req.color_space,
                "timeline_revision": req.timeline_revision,
                "loudness_lufs": req.loudness_lufs,
                "burn_subtitles": req.burn_subtitles,
                "range": req.range,
                "render_plan": render_plan,
                "asset_id_order": tl_asset_ids,
                "offloaded_to_aux_queue": True,
            },
            budget={"gpu_seconds": 0, "retries": 2},
            state=j_state,
            wait_reason=None if aux_render_workers else "等待 RTX 3050 / AMD 辅助渲染节点上线承接多轨合成导出",
            idempotency_key=req.idempotency_key or str(uuid.uuid4()),
            events=[{"seq": 0, "state": j_state, "ts": datetime.now(timezone.utc).isoformat(), "detail": "已卸载至辅助机多轨渲染队列"}],
        )
        db.add(job)
        db.commit()
        emit_event(db, "render.queued_aux", {"job_id": job.id, "project_id": project_id, "preset": req.preset}, project_id=project_id)
        db.commit()
        return _serialize_job(job)

    safe_preset = safe_filename_part(req.preset, fallback="1080p_rec709", max_len=32)
    out_file = vault.exports_dir / f"{project_id}_{safe_preset}.{ext}"
    result = await asyncio.to_thread(
        render_timeline_headless,
        render_plan,
        out_file,
        resolver,
        preset=req.preset,
        loudness_lufs=req.loudness_lufs,
        burn_subtitles=req.burn_subtitles,
    )
    output_asset_ids: list[str] = []
    download_url: str | None = None
    download_filename: str | None = None
    is_degraded = (result.get("status") == "DEGRADED_PREVIEW") or bool(result.get("degraded"))
    if result["status"] in {"SUCCEEDED", "DEGRADED_PREVIEW"} and out_file.is_file():
        _, fsize, fsha = vault.store_bytes(out_file.read_bytes())
        export_asset = AssetModel(
            project_id=project_id,
            sha256=fsha,
            size=fsize,
            mime=mime_map[ext],
            original_name=out_file.name,
            media_info=result.get("probe") or {},
            source={"origin": "headless_degraded_preview" if is_degraded else "headless_export", "engine": result.get("engine"), "preset": req.preset, "degraded": is_degraded, "degraded_reason": result.get("degraded_reason"), "features_applied": result.get("features_applied")},
        )
        db.add(export_asset)
        db.flush()
        output_asset_ids.append(export_asset.id)
        download_url = f"/api/v1/assets/{export_asset.id}/content"
        download_filename = out_file.name
    job_state = "succeeded" if result["status"] == "SUCCEEDED" else ("degraded_preview" if is_degraded else "WAITING_DEVICE")
    job = JobModel(
        project_id=project_id,
        kind="render.final",
        params={"preset": req.preset, "container": ext, "color_space": req.color_space, "timeline_revision": req.timeline_revision, "range": req.range, "engine_result": result, "degraded": is_degraded, "deliverable": not is_degraded and result["status"] == "SUCCEEDED"},
        outputs=output_asset_ids,
        state=job_state,
        wait_reason=None if result["status"] == "SUCCEEDED" else (result.get("degraded_reason") if is_degraded else result.get("detail")),
        progress=1.0 if result["status"] in {"SUCCEEDED", "DEGRADED_PREVIEW"} else None,
        idempotency_key=req.idempotency_key or str(uuid.uuid4()),
    )
    db.add(job)
    db.commit()
    payload = _serialize_job(job)
    payload["degraded"] = is_degraded
    payload["deliverable"] = (result["status"] == "SUCCEEDED" and not is_degraded)
    if is_degraded:
        payload["degraded_reason"] = result.get("degraded_reason")
    if download_url:
        payload["download_url"] = download_url
        payload["download_filename"] = download_filename
        payload["download_mime"] = mime_map[ext]
    return payload


# 36. POST /api/v1/projects/{project_id}/exports
class ExportReq(BaseModel):
    timeline_revision: str | None = None
    format: str = "otio"
    preset: str = "1080p_rec709"
    color_space: str = "Rec.709"
    loudness_lufs: float = -14.0
    burn_subtitles: bool = False
    range: dict[str, int] | None = None
    execution_mode: str = "auto"  # auto | worker | local
    async_mode: bool = False
    idempotency_key: str | None = None


@router.post("/projects/{project_id}/exports")
async def create_export(project_id: str, req: ExportReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    vault = _vault()
    base_tl: dict[str, Any] = dict(proj.timeline_data or {})
    if req.timeline_revision and req.timeline_revision != proj.current_revision:
        rev_row = db.get(RevisionModel, req.timeline_revision)
        if rev_row and rev_row.project_id == project_id and isinstance((rev_row.snapshot or {}).get("timeline_data"), dict):
            base_tl = dict(rev_row.snapshot["timeline_data"])
    export_tl = _apply_render_range(base_tl, req.range)
    if req.timeline_revision:
        export_tl = {**export_tl, "requested_timeline_revision": req.timeline_revision}
    if req.color_space:
        export_tl = {
            **export_tl,
            "color_config": {**(export_tl.get("color_config") or {}), "output_space": req.color_space, "color_space": req.color_space},
        }
    fmt = req.format.lower()
    if fmt in {"otio", "edl", "fcpxml", "resolve", "premiere"}:
        out_otio = vault.exports_dir / f"{project_id}.otio"
        otio_res = export_otio_file(proj.title, export_tl, out_otio)
        actual_path, actual_ext, actual_mime = out_otio, "otio", "application/json"
        adapter_note = "opentimelineio"
        if fmt in {"edl", "fcpxml", "resolve", "premiere"} and out_otio.is_file():
            try:
                import opentimelineio as otio  # type: ignore

                tl_obj = otio.adapters.read_from_file(str(out_otio))
                if fmt == "edl":
                    edl_path = vault.exports_dir / f"{project_id}.edl"
                    otio.adapters.write_to_file(tl_obj, str(edl_path), adapter_name="cmx_3600")
                    actual_path, actual_ext, actual_mime, adapter_note = edl_path, "edl", "text/plain;charset=utf-8", "otio:cmx_3600"
                elif fmt in {"fcpxml", "resolve", "premiere"}:
                    xml_path = vault.exports_dir / f"{project_id}.fcpxml"
                    otio.adapters.write_to_file(tl_obj, str(xml_path), adapter_name="fcp_xml")
                    actual_path, actual_ext, actual_mime, adapter_note = xml_path, "fcpxml", "application/xml;charset=utf-8", "otio:fcp_xml"
            except Exception as exc:
                adapter_note = f"otio_fallback:{type(exc).__name__}"
        job = JobModel(
            project_id=project_id,
            kind="render.final",
            params={"format": req.format, "actual_format": actual_ext, "adapter": adapter_note, "preset": req.preset, "color_space": req.color_space, "loudness_lufs": req.loudness_lufs, "timeline_revision": req.timeline_revision, "range": req.range, "otio": otio_res},
            state="succeeded",
            progress=1.0,
            idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        )
        db.add(job)
        db.commit()
        payload = _serialize_job(job)
        payload["download_filename"] = f"{project_id}.{actual_ext}"
        payload["download_mime"] = actual_mime
        payload["download_content"] = actual_path.read_text(encoding="utf-8", errors="ignore") if actual_path.exists() else ""
        return payload
    if fmt in {"srt", "vtt", "ass"}:
        sub_text, count = build_subtitle_text(export_tl, fallback_title=proj.title, fmt=fmt)
        out_sub = vault.exports_dir / f"{project_id}.{fmt}"
        out_sub.write_text(sub_text, encoding="utf-8")
        job = JobModel(
            project_id=project_id,
            kind="render.final",
            params={"format": fmt, "preset": req.preset, "timeline_revision": req.timeline_revision, "range": req.range, "path": str(out_sub), "subtitle_count": count},
            state="succeeded",
            progress=1.0,
            idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        )
        db.add(job)
        db.commit()
        payload = _serialize_job(job)
        payload["download_filename"] = f"{project_id}.{fmt}"
        payload["download_mime"] = "text/vtt;charset=utf-8" if fmt == "vtt" else "text/plain;charset=utf-8"
        payload["download_content"] = sub_text
        return payload
    if fmt == "mlt":
        from adapters.mlt_exporter import export_mlt_xml, find_missing_timeline_assets

        assets = _project_authorized_assets(db, proj)
        resolver = {a.id: vault.object_path(a.sha256) for a in assets}
        missing_mlt = find_missing_timeline_assets(export_tl, resolver)
        out_mlt = vault.exports_dir / f"{project_id}.mlt"
        export_mlt_xml(
            export_tl,
            resolver,
            out_mlt,
            title=proj.title,
            burn_subtitles=req.burn_subtitles,
            loudness_lufs=req.loudness_lufs,
            allow_missing_assets=True,
        )
        mlt_text = out_mlt.read_text(encoding="utf-8") if out_mlt.exists() else ""
        job = JobModel(
            project_id=project_id,
            kind="render.final",
            params={"format": "mlt", "preset": req.preset, "timeline_revision": req.timeline_revision, "range": req.range, "path": str(out_mlt), "engine": "shotcut-mlt-xml", "missing_assets_count": len(missing_mlt)},
            state="succeeded",
            progress=1.0,
            idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        )
        db.add(job)
        db.commit()
        payload = _serialize_job(job)
        payload["download_filename"] = f"{project_id}.mlt"
        payload["download_mime"] = "application/xml;charset=utf-8"
        payload["download_content"] = mlt_text
        payload["missing_assets"] = missing_mlt
        return payload
    if fmt in {"jianying", "capcut", "jianying_zip"}:
        from adapters.jianying_exporter import export_jianying_draft_zip

        assets = _project_authorized_assets(db, proj)
        resolver = {a.id: vault.object_path(a.sha256) for a in assets}
        meta = {a.id: {"original_name": a.original_name, "mime": a.mime} for a in assets}
        aspect = str((proj.settings or {}).get("aspect") or "16:9")
        out_zip = vault.exports_dir / f"{project_id}_{uuid.uuid4().hex[:8]}_jianying.zip"
        jy_res = export_jianying_draft_zip(proj.title, export_tl, resolver, meta, out_zip, aspect=aspect)
        _, sz, digest = vault.store_bytes(out_zip.read_bytes())
        download_filename = f"{safe_filename_part(proj.title, project_id)}_jianying_draft.zip"
        a = AssetModel(
            project_id=project_id,
            sha256=digest,
            size=sz,
            mime="application/zip",
            media_info={"draft_name": jy_res["draft_name"], "compatibility_report": jy_res["compatibility_report"]},
            source={"kind": "export.jianying", "library": "pyJianYingDraft"},
            original_name=download_filename,
        )
        db.add(a)
        db.flush()
        job = JobModel(
            project_id=project_id,
            kind="render.final",
            params={"format": fmt, "preset": req.preset, "timeline_revision": req.timeline_revision, "range": req.range, "draft_name": jy_res["draft_name"], "compatibility_report": jy_res["compatibility_report"]},
            state="succeeded",
            progress=1.0,
            outputs=[a.id],
            idempotency_key=req.idempotency_key or str(uuid.uuid4()),
        )
        db.add(job)
        db.commit()
        payload = _serialize_job(job)
        payload["asset_id"] = a.id
        payload["download_url"] = f"/api/v1/assets/{a.id}/content"
        payload["download_filename"] = download_filename
        payload["download_mime"] = "application/zip"
        payload["compatibility_report"] = jy_res["compatibility_report"]
        return payload
    container = fmt if fmt in {"mp4", "mov", "webm"} else "mp4"
    return await create_render(
        project_id,
        RenderReq(
            timeline_revision=req.timeline_revision,
            preset=req.preset,
            container=container,
            color_space=req.color_space,
            loudness_lufs=req.loudness_lufs,
            burn_subtitles=req.burn_subtitles,
            range=req.range,
            execution_mode=req.execution_mode,
            async_mode=req.async_mode,
            idempotency_key=req.idempotency_key,
        ),
        db=db,
    )


# 37. POST /api/v1/agent/sessions
class AgentSessionCreateReq(BaseModel):
    project_id: str
    mode: str = "assisted"
    idempotency_key: str | None = None


@router.post("/agent/sessions")
def create_agent_session(req: AgentSessionCreateReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, req.project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    sess = AgentSessionModel(project_id=req.project_id, mode=req.mode, messages=[])
    db.add(sess)
    db.commit()
    return {"id": sess.id, "project_id": sess.project_id, "mode": sess.mode, "messages": sess.messages}


# 38. POST /api/v1/agent/sessions/{session_id}/messages
class AgentMessageReq(BaseModel):
    text: str
    asset_ids: list[str] = Field(default_factory=list)
    planning_depth: str = "normal"  # normal | deep
    idempotency_key: str | None = None


@router.post("/agent/sessions/{session_id}/messages")
def send_agent_message(session_id: str, req: AgentMessageReq, db: Session = Depends(get_db)):
    sess = db.get(AgentSessionModel, session_id)
    if not sess:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "导演会话不存在"})
    proj = db.get(ProjectModel, sess.project_id)
    chars = _project_characters(db, proj)
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == sess.project_id).order_by(ShotModel.order_index)).all()
    assets = _project_authorized_assets(db, proj) if proj else db.scalars(select(AssetModel).where(AssetModel.project_id == sess.project_id)).all()
    from ..helpers import resolve_active_cognition_provider
    from adapters.workbench_library import resolve_mentions_in_prompt

    mentions = resolve_mentions_in_prompt(db, sess.project_id, req.text)
    mentioned_ids = [str(aid).strip() for aid in (mentions.get("resolved_asset_ids") or []) if str(aid or "").strip()]
    attached_ids = list(dict.fromkeys([*(str(aid).strip() for aid in (req.asset_ids or []) if str(aid or "").strip()), *mentioned_ids]))
    attached_set = set(attached_ids)
    project_assets_payload = [
        {"id": a.id, "original_name": a.original_name, "sha256": a.sha256, "mime": a.mime, "attached": a.id in attached_set}
        for a in assets
    ]
    seen_payload_ids = {str(p["id"]) for p in project_assets_payload}
    for ma in mentions.get("assets") or []:
        if isinstance(ma, dict) and str(ma.get("id") or "") and str(ma["id"]) not in seen_payload_ids:
            project_assets_payload.append({
                "id": str(ma["id"]),
                "original_name": ma.get("original_name") or ma.get("name") or str(ma["id"]),
                "sha256": ma.get("sha256") or "",
                "mime": ma.get("mime") or "",
                "attached": True,
            })
            seen_payload_ids.add(str(ma["id"]))
    turn_params = inspect.signature(run_director_turn).parameters
    dir_kwargs: dict[str, Any] = {
        "project_title": proj.title if proj else "未命名项目",
        "project_prompt": proj.prompt if proj else "",
        "creative_instructions": str(((proj.settings if proj else None) or {}).get("creative_instructions") or ""),
        "reference_packs": mentions.get("reference_packs") or [],
        "user_prompt": req.text,
        "character_bible": [{"name": c.name, "role": c.role, "appearance": c.appearance, "costume": c.costume} for c in chars],
        "existing_shots": [_serialize_shot(s) for s in shots],
        "project_assets": project_assets_payload,
        "history": list(sess.messages or []),
        "planning_depth": req.planning_depth,
        "active_provider": resolve_active_cognition_provider(db, role="director"),
    }
    if "resolved_mentions" in turn_params:
        dir_kwargs["resolved_mentions"] = mentions
    if "asset_ids" in turn_params:
        dir_kwargs["asset_ids"] = attached_ids
    elif attached_set:
        missing_mentions = [aid for aid in attached_ids if aid and f"@{aid}" not in req.text]
        if missing_mentions:
            dir_kwargs["user_prompt"] = f"{req.text} {' '.join(f'@{aid}' for aid in missing_mentions)}".strip()
    turn = run_director_turn(**dir_kwargs)
    ref_assets_out = list(turn.get("referenced_assets") or [])
    if attached_set:
        seen_ref_ids = {str(r.get("id")) for r in ref_assets_out if isinstance(r, dict)}
        for a in assets:
            if a.id in attached_set and a.id not in seen_ref_ids:
                ref_assets_out.append({"id": a.id, "name": a.original_name, "sha256": a.sha256, "mime": a.mime})
                seen_ref_ids.add(a.id)
        for ma in mentions.get("assets") or []:
            if isinstance(ma, dict) and str(ma.get("id") or "") and str(ma["id"]) not in seen_ref_ids:
                ref_assets_out.append({"id": str(ma["id"]), "name": ma.get("original_name") or ma.get("name") or str(ma["id"]), "sha256": ma.get("sha256") or "", "mime": ma.get("mime") or ""})
                seen_ref_ids.add(str(ma["id"]))
    plan = AgentPlanModel(
        session_id=sess.id,
        project_id=sess.project_id,
        proposals=turn["proposals"],
        diff_preview={
            "intent": turn.get("intent"),
            "critic_warnings": turn.get("critic_warnings", []),
            "referenced_assets": ref_assets_out,
            "route_source": turn["route_source"],
        },
    )
    db.add(plan)
    db.flush()
    user_msg = {"role": "user", "text": req.text, "asset_ids": req.asset_ids, "planning_depth": req.planning_depth, "ts": datetime.now(timezone.utc).isoformat()}
    ai_msg = {
        "role": "director",
        "agent_role": turn.get("agent_role", "director"),
        "agent_title": turn.get("agent_title"),
        "text": turn["reply"],
        "plan_id": plan.id,
        "intent": turn.get("intent"),
        "proposals": turn["proposals"],
        "critic_warnings": turn.get("critic_warnings", []),
        "route_source": turn["route_source"],
        "skill_refs": turn["skill_refs"],
        "ts": datetime.now(timezone.utc).isoformat(),
    }
    sess.messages = [*(sess.messages or []), user_msg, ai_msg]
    emit_event(db, "agent.plan.proposed", {"session_id": sess.id, "plan_id": plan.id, "intent": turn.get("intent"), "route_source": turn["route_source"]}, project_id=sess.project_id)
    db.commit()
    return {"agent_role": turn.get("agent_role", "director"), "message": ai_msg, "plan_id": plan.id, "plan_proposals": turn["proposals"], "critic_warnings": turn.get("critic_warnings", []), "engines": turn["engines"]}


# 39. POST /api/v1/agent/plans/{plan_id}/preview
class PlanPreviewReq(BaseModel):
    expected_revision: str | None = None
    option_id: str | None = None


@router.post("/agent/plans/{plan_id}/preview")
def preview_agent_plan(plan_id: str, req: PlanPreviewReq, db: Session = Depends(get_db)):
    plan = db.get(AgentPlanModel, plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "方案不存在"})
    proj = db.get(ProjectModel, plan.project_id)
    if proj:
        assert_expected_revision(proj, req.expected_revision)
    chosen = next((o for o in plan.proposals if o.get("option_id") == req.option_id), plan.proposals[0] if plan.proposals else {})
    ops = chosen.get("operations") or [{"op": "append_shot", "title": chosen.get("title"), "prompt": chosen.get("description")}]
    return {
        "plan_id": plan.id,
        "diff": {
            "action": ops[0].get("op", "append_shot"),
            "operations": ops,
            "proposal": chosen,
            "critic_warnings": (plan.diff_preview or {}).get("critic_warnings", []),
        },
        "estimates": {"gpu_pool": "video", "operation_count": len(ops), "requires_human_approval": True},
    }


# 40. POST /api/v1/agent/plans/{plan_id}/apply
class PlanApplyReq(BaseModel):
    expected_revision: str | None = None
    approval_id: str
    option_id: str | None = None
    idempotency_key: str | None = None


class PlanRejectReq(BaseModel):
    option_id: str | None = None
    reason: str = ""


def _resolve_plan_shot(db: Session, proj_id: str, op: dict[str, Any], *, fallback_shot: ShotModel | None = None) -> ShotModel | None:
    import re

    raw_sid = str(op.get("shot_id") or "").strip()
    if raw_sid:
        sh = db.get(ShotModel, raw_sid)
        if sh and sh.project_id == proj_id:
            return sh
    proj_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj_id).order_by(ShotModel.order_index)).all()
    if raw_sid:
        m = re.fullmatch(r"(?:shot[-_#\s]*|第\s*)?(\d+)(?:\s*镜)?", raw_sid, flags=re.IGNORECASE)
        if m:
            idx = int(m.group(1))
            by_order = next((s for s in proj_shots if int(s.order_index or 0) == idx), None)
            if by_order:
                return by_order
            if 1 <= idx <= len(proj_shots):
                return proj_shots[idx - 1]
    if op.get("shot_index") is not None and str(op.get("shot_index")).isdigit():
        idx = int(op["shot_index"])
        by_order = next((s for s in proj_shots if int(s.order_index or 0) == idx), None)
        if by_order:
            return by_order
        if 1 <= idx <= len(proj_shots):
            return proj_shots[idx - 1]
    return fallback_shot


@router.post("/agent/plans/{plan_id}/reject")
def reject_agent_plan(plan_id: str, req: PlanRejectReq | None = Body(default=None), db: Session = Depends(get_db)):
    plan = db.get(AgentPlanModel, plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "方案不存在"})
    if plan.applied:
        raise HTTPException(status_code=409, detail={"code": "plan_already_applied", "message": "该导演方案已执行，无法再标记拒绝"})
    body = req or PlanRejectReq()
    ts = datetime.now(timezone.utc).isoformat()
    dp = dict(plan.diff_preview or {})
    dp.update({"rejected": True, "rejected_reason": body.reason, "rejected_option_id": body.option_id, "rejected_at": ts})
    plan.diff_preview = dp
    flag_modified(plan, "diff_preview")
    emit_event(db, "agent.plan.rejected", {"plan_id": plan.id, "option_id": body.option_id, "reason": body.reason}, project_id=plan.project_id)
    db.commit()
    return {"plan_id": plan.id, "rejected": True, "option_id": body.option_id, "reason": body.reason, "rejected_at": ts}


@router.post("/agent/plans/{plan_id}/apply")
def apply_agent_plan(plan_id: str, req: PlanApplyReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"agent_apply:{plan_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    plan = db.get(AgentPlanModel, plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "方案不存在"})
    if plan.applied:
        raise HTTPException(status_code=409, detail={"code": "plan_already_applied", "message": "该导演方案已应用过，禁止重复执行"})
    if (plan.diff_preview or {}).get("rejected"):
        raise HTTPException(status_code=409, detail={"code": "plan_rejected", "message": "该导演方案已被拒绝，无法应用"})
    proj = db.get(ProjectModel, plan.project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    assert_expected_revision(proj, req.expected_revision)
    chosen = next((o for o in plan.proposals if o.get("option_id") == req.option_id), plan.proposals[0] if plan.proposals else {})
    ops = chosen.get("operations") or [
        {"op": "append_shot", "title": chosen.get("title", "新镜头"), "duration_frames": int(chosen.get("duration_frames", 144)), "prompt": chosen.get("description", ""), "camera": {"plan": chosen.get("camera_plan", "")}}
    ]
    executed: list[dict[str, Any]] = []
    warnings: list[str] = []
    last_shot: ShotModel | None = None
    aspect = str((proj.settings or {}).get("aspect", "16:9"))
    res_mode = (proj.settings or {}).get("generation_resolution_mode")
    gen_w, gen_h = _aspect_to_dims(aspect, res_mode)

    def _enqueue_plan_shot(sh: ShotModel, cap: str, op_cfg: dict[str, Any]) -> dict[str, Any]:
        chars_now = _project_characters(db, proj)
        char_ref_ids, pack_ref_ids, pack_notes, ref_roles, pack_ids = _resolve_project_ref_assets(
            db,
            proj,
            chars_now,
            explicit_pack_ids=list(op_cfg.get("reference_pack_ids") or []) or None,
        )
        char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in chars_now)
        lora_lock = next((c.lora_lock_id for c in chars_now if c.lora_lock_id), None)
        gen_prompt = str(op_cfg.get("prompt") or sh.prompt)
        if char_ctx and char_ctx not in gen_prompt:
            gen_prompt = f"{gen_prompt} | 角色一致：{char_ctx}"
        if pack_notes:
            p_note_str = "；".join(pack_notes)
            if p_note_str not in gen_prompt:
                gen_prompt = f"{gen_prompt} | 资产参考：{p_note_str}"
        merged_refs = list(dict.fromkeys([*(op_cfg.get("ref_asset_ids") or []), *(sh.ref_asset_ids or []), *char_ref_ids, *pack_ref_ids]))
        fplan = plan_video_generation_frames(sh.duration_frames)
        cap_res = resolve_capability_engine_or_422(
            cap,
            override_id=op_cfg.get("model_id") or op_cfg.get("engine_id"),
            project_settings=proj.settings,
        )
        pools = allowed_pools_for_task(cap) or ["video"]
        avail_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all()
        j_state = "queued" if (avail_workers or not is_gpu_only_task(cap)) else "WAITING_DEVICE"
        j_seed = int(op_cfg.get("seed") or (uuid.uuid4().int % 2_000_000_000))
        j_params = {
            **(cap_res["engine_spec"].get("default_params") or {}),
            "shot_id": sh.id,
            "prompt": gen_prompt,
            "width": gen_w,
            "height": gen_h,
            "frames": fplan["frames"],
            "target_frames": fplan["target_frames"],
            "extend_segments": fplan["extend_segments"],
            "fps": fplan["gen_fps"],
            "target_duration_seconds": fplan["target_duration_seconds"],
            "camera": sh.camera or {},
            "seed": j_seed,
            "character_ref": bool(char_ref_ids or pack_ref_ids),
            "character_ref_asset_ids": char_ref_ids,
            "reference_pack_ids": pack_ids,
            "ref_roles": ref_roles,
            **({"lora_name": lora_lock} if lora_lock else {}),
            "engine_spec": cap_res["engine_spec"],
        }
        job = JobModel(
            project_id=proj.id,
            kind=cap,
            input_digest=canonical_sha256({"shot_id": sh.id, "cap": cap, "prompt": gen_prompt, "assets": merged_refs, "target_frames": fplan["target_frames"], "model": cap_res["model_id"], "seed": j_seed}),
            input_assets=merged_refs,
            model_ids=cap_res["model_ids"],
            seed=j_seed,
            params=j_params,
            budget={"gpu_seconds": 300, "retries": 3},
            state=j_state,
            wait_reason=None if j_state == "queued" else "等待 6×16GB RTX 50 系算力机上线",
            idempotency_key=f"agent-{plan.id}-{sh.id}-{uuid.uuid4().hex[:6]}",
        )
        db.add(job)
        db.flush()
        db.add(TakeModel(shot_id=sh.id, job_id=job.id, input_digest=job.input_digest, params=job.params, actual_seed=j_seed, model_lock_ids=job.model_ids))
        sh.status = "queued" if j_state == "queued" else "waiting_device"
        return {"op": "queue_generation", "shot_id": sh.id, "job_id": job.id, "capability": cap, "state": j_state}

    for op in ops:
        kind = op.get("op")
        if kind == "append_shot":
            cur_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id)).all()
            ns = ShotModel(
                project_id=proj.id,
                scene_id=str(op.get("scene_id") or "scene-01"),
                order_index=len(cur_shots) + 1,
                title=str(op.get("title") or chosen.get("title") or f"镜头 {len(cur_shots) + 1}"),
                duration_frames=int(op.get("duration_frames") or chosen.get("duration_frames") or 144),
                prompt=str(op.get("prompt") or chosen.get("description") or ""),
                ref_asset_ids=list(op.get("ref_asset_ids") or []),
                camera=dict(op.get("camera") or {"plan": chosen.get("camera_plan", "")}),
                status="approved_for_generation",
            )
            db.add(ns)
            db.flush()
            last_shot = ns
            executed.append({"op": "append_shot", "shot_id": ns.id, "title": ns.title})
        elif kind == "update_shot":
            target = _resolve_plan_shot(db, proj.id, op)
            if not target:
                warnings.append(f"未找到目标镜头 {op.get('shot_id') or op.get('shot_index')}，已跳过 update_shot")
            elif target.locked:
                warnings.append(f"目标镜头「{target.title}」({target.id}) 已锁定，已跳过 update_shot")
            else:
                if op.get("prompt"):
                    target.prompt = str(op["prompt"])
                if op.get("title"):
                    target.title = str(op["title"])
                if op.get("duration_frames"):
                    target.duration_frames = max(24, int(op["duration_frames"]))
                if isinstance(op.get("camera"), dict):
                    target.camera = {**(target.camera or {}), **op["camera"]}
                if isinstance(op.get("ref_asset_ids"), list) and op["ref_asset_ids"]:
                    target.ref_asset_ids = list(dict.fromkeys([*op["ref_asset_ids"], *(target.ref_asset_ids or [])]))
                last_shot = target
                executed.append({"op": "update_shot", "shot_id": target.id})
        elif kind == "delete_shot":
            target = _resolve_plan_shot(db, proj.id, op)
            if not target:
                warnings.append(f"未找到目标镜头 {op.get('shot_id') or op.get('shot_index')}，已跳过 delete_shot")
            elif target.locked:
                warnings.append(f"目标镜头「{target.title}」({target.id}) 已锁定，已跳过 delete_shot")
            else:
                for tk in db.scalars(select(TakeModel).where(TakeModel.shot_id == target.id)).all():
                    db.delete(tk)
                db.flush()
                del_id = target.id
                db.delete(target)
                executed.append({"op": "delete_shot", "shot_id": del_id})
        elif kind == "add_character":
            ch = CharacterBibleModel(
                project_id=proj.id,
                series_id=proj.series_id,
                name=str(op.get("name") or "新角色"),
                role=str(op.get("role") or "角色"),
                appearance=str(op.get("appearance") or ""),
                costume=str(op.get("costume") or ""),
                ref_asset_ids=list(op.get("ref_asset_ids") or []),
            )
            db.add(ch)
            db.flush()
            executed.append({"op": "add_character", "character_id": ch.id, "name": ch.name})
        elif kind == "update_color" and isinstance(op.get("color_config"), dict):
            tl = dict(proj.timeline_data or default_timeline(proj.id, proj.current_revision, proj.title))
            tl["color_config"] = {**(tl.get("color_config") or {}), **op["color_config"]}
            tl["render_hash"] = canonical_sha256(tl)
            proj.timeline_data = tl
            flag_modified(proj, "timeline_data")
            executed.append({"op": "update_color", "color_config": op["color_config"]})
        elif kind == "queue_generation":
            cap = str(op.get("capability") or "video.generate")
            sh = _resolve_plan_shot(db, proj.id, op, fallback_shot=last_shot)
            if not sh:
                warnings.append(f"未找到目标镜头 {op.get('shot_id') or op.get('shot_index')}，已跳过 queue_generation")
            elif sh.locked:
                warnings.append(f"目标镜头「{sh.title}」({sh.id}) 已锁定，已跳过 queue_generation")
            else:
                executed.append(_enqueue_plan_shot(sh, cap, op))
        elif kind == "batch_generate":
            cap = str(op.get("capability") or "video.generate")
            skip_gen = bool(op.get("skip_generated", False))
            filter_ids = {str(x) for x in (op.get("shot_ids") or []) if x}
            cand_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
            queued_ids: list[str] = []
            for sh in cand_shots:
                if filter_ids and sh.id not in filter_ids:
                    continue
                if sh.locked:
                    warnings.append(f"跳过已锁定镜头「{sh.title}」({sh.id})")
                    continue
                if skip_gen and sh.status == "generated":
                    continue
                item = _enqueue_plan_shot(sh, cap, op)
                queued_ids.append(item["job_id"])
            if queued_ids:
                executed.append({"op": "batch_generate", "capability": cap, "queued_count": len(queued_ids), "job_ids": queued_ids})
            else:
                warnings.append("batch_generate 未匹配到可生成的未锁定镜头")

    db.flush()
    all_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
    sync_shots_to_timeline(proj, all_shots)
    flag_modified(proj, "timeline_data")
    if executed:
        plan.applied = True
    rev = record_revision(db, proj, "agent.apply_plan", {"plan_id": plan.id, "approval_id": req.approval_id, "executed": executed})
    emit_event(db, "agent.plan.applied", {"plan_id": plan.id, "executed": executed, "warnings": warnings}, project_id=proj.id)
    resp: dict[str, Any] = {
        "revision": {"id": rev.id, "command": rev.command, "digest": rev.digest},
        "shot": _serialize_shot(last_shot) if last_shot else (_serialize_shot(all_shots[-1]) if all_shots else None),
        "executed": executed,
        "warnings": warnings,
        "project": _serialize_project(proj, all_shots),
    }
    if not executed:
        resp["warning"] = warnings[0] if warnings else "该方案未产生任何可执行变更（目标镜头可能已锁定或不存在）"
    save_idempotency(db, f"agent_apply:{plan_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 41. POST /api/v1/workflows
class WorkflowCreateReq(BaseModel):
    model_config = {"populate_by_name": True}
    workflow_schema: dict[str, Any] = Field(default_factory=dict, alias="schema")
    version: str = "1.0.0"
    idempotency_key: str | None = None


@router.get("/workflows")
def list_workflows(db: Session = Depends(get_db)):
    rows = db.scalars(select(WorkflowDefModel).order_by(desc(WorkflowDefModel.created_at))).all()
    return {"items": [{"id": r.id, "version": r.version, "schema": r.schema_data, "digest": r.digest} for r in rows], "total": len(rows)}


@router.patch("/workflows/{workflow_id}")
def update_workflow(workflow_id: str, req: WorkflowCreateReq, db: Session = Depends(get_db)):
    wf = db.get(WorkflowDefModel, workflow_id)
    if not wf:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "工作流定义不存在"})
    if req.workflow_schema.get("nodes"):
        try:
            validate_and_toposort_dag(req.workflow_schema)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"code": "invalid_dag", "message": str(exc)})
    wf.schema_data = req.workflow_schema
    wf.version = req.version
    wf.digest = canonical_sha256(req.workflow_schema)
    db.commit()
    return {"id": wf.id, "version": wf.version, "schema": wf.schema_data, "digest": wf.digest}


@router.post("/workflows")
def create_workflow(req: WorkflowCreateReq, db: Session = Depends(get_db)):
    if req.workflow_schema.get("nodes"):
        try:
            validate_and_toposort_dag(req.workflow_schema)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail={"code": "invalid_dag", "message": str(exc)}) from exc
    wf = WorkflowDefModel(version=req.version, schema_data=req.workflow_schema, digest=canonical_sha256(req.workflow_schema))
    db.add(wf)
    db.commit()
    return {"id": wf.id, "version": wf.version, "digest": wf.digest, "schema": wf.schema_data}


# 42. POST /api/v1/workflows/{workflow_id}/runs
class WorkflowRunCreateReq(BaseModel):
    version: str = "1.0.0"
    project_id: str
    inputs: dict[str, Any] = Field(default_factory=dict)
    budget: dict[str, Any] = Field(default_factory=lambda: {"gpu_seconds": 600, "retries": 3})
    idempotency_key: str | None = None


@router.post("/workflows/{workflow_id}/runs")
async def start_workflow_run(workflow_id: str, req: WorkflowRunCreateReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"wf_run:{workflow_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    proj = db.get(ProjectModel, req.project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    confirm_before = bool(proj.settings.get("confirm_storyboard_before_generate", True)) and not bool(req.inputs.get("auto_approve", False))
    try:
        orch = await dispatch_durable_workflow(f"nrlm-run-{uuid.uuid4().hex[:10]}", "video.generate", {"project_id": req.project_id, "workflow_id": workflow_id})
    except RuntimeError as exc:
        if _is_temporal_unavailable_error(exc):
            raise HTTPException(status_code=503, detail={"code": "TEMPORAL_UNAVAILABLE", "message": str(exc)}) from exc
        raise
    if orch.get("dispatched") is False and _is_temporal_unavailable_error(str(orch.get("error") or "")):
        raise HTTPException(status_code=503, detail={"code": "TEMPORAL_UNAVAILABLE", "message": str(orch.get("error"))})

    run = WorkflowRunModel(
        workflow_id=workflow_id,
        project_id=req.project_id,
        version=req.version,
        state="RUNNING",
        inputs=req.inputs,
        budget=req.budget,
        steps=[],
        logs=[{"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"持久化自动制片流水线启动，调度引擎: {orch['engine']}"}],
        outputs={},
        orchestrator_meta=orch,
    )
    db.add(run)
    db.commit()
    run_id_str = run.id

    wf_def = db.get(WorkflowDefModel, workflow_id)
    from adapters.orchestrator_bridge import build_canonical_autofilm_dag_schema, execute_step_via_temporal
    from adapters.studio_config import load_studio_settings

    step_traces: list[dict[str, Any]] = []
    try:
        if wf_def and (wf_def.schema_data or {}).get("nodes"):
            orch_backend = str((load_studio_settings().get("orchestrator") or {}).get("backend") or "temporal").lower()
            explicit_driver = str((req.inputs or {}).get("driver") or "").lower()
            in_sync_test_fallback = (
                explicit_driver != "temporal_dag"
                and (
                    orch_backend == "prefect3"
                    or bool(os.getenv("PYTEST_CURRENT_TEST"))
                    or os.getenv("NARRALUME_TEST_MODE") == "1"
                )
            )
            if in_sync_test_fallback:
                # Test/fallback single-driver mode: run durable dag.frontier ONLY (never dual-drive with NarralumeDagWorkflow!)
                _, tr = execute_step_via_temporal(
                    run_id_str,
                    "dag_frontier",
                    "video.generate",
                    {"project_id": req.project_id, "workflow_id": workflow_id, "workflow_run_id": run_id_str},
                    "dag.frontier",
                )
                step_traces.append(tr)
                db.expire_all()
                run = db.get(WorkflowRunModel, run_id_str) or run
            else:
                # Production authoritative single-driver mode: NarralumeDagWorkflow owns frontier evaluation & node dispatch!
                from adapters.temporal_facade import start_dag_temporal_workflow

                run.outputs = {**(run.outputs or {}), "dag_mode": True, "orchestrator": "temporal_native_dag"}
                db.commit()
                dag_wf = start_dag_temporal_workflow(run_id_str, workflow_id, req.project_id)
                db.expire_all()
                run = db.get(WorkflowRunModel, run_id_str) or run
                run.orchestrator_meta = {
                    **(run.orchestrator_meta or {}),
                    "temporal_workflow_id": dag_wf["temporal_workflow_id"],
                    "temporal_run_id": dag_wf["temporal_run_id"],
                    "dag_temporal_workflow_id": dag_wf["temporal_workflow_id"],
                    "dag_temporal_run_id": dag_wf["temporal_run_id"],
                }
                if not (run.outputs or {}).get("dag_temporal_workflow_id"):
                    run.outputs = {**(run.outputs or {}), "dag_temporal_workflow_id": dag_wf["temporal_workflow_id"]}
        else:
            # Built-in auto-film-v1 executes via stateless crash-recoverable Temporal Activities (no custom DAG workflow!)
            pre_out, tr_pre = execute_step_via_temporal(
                run_id_str,
                "auto_preproduction",
                "cognition.script",
                {"project_id": req.project_id, "workflow_id": workflow_id, "workflow_run_id": run_id_str},
                "autofilm.preproduction",
            )
            step_traces.append(tr_pre)
            db.expire_all()
            run = db.get(WorkflowRunModel, run_id_str) or run
            run.steps = list((pre_out or {}).get("steps") or run.steps or [])
            run.outputs = {**(run.outputs or {}), "canonical_dag": build_canonical_autofilm_dag_schema(confirm_before)}
            if run.state == "WAITING_AI_HANDOFF":
                pass
            elif confirm_before:
                run.state = "WAITING_APPROVAL"
                run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": "分镜已生成完毕，按人工门禁等待创作者审批后派发算力机"}]
            else:
                db.commit()
                _, tr_disp = execute_step_via_temporal(
                    run_id_str,
                    "auto_dispatch_jobs",
                    "video.generate",
                    {"project_id": req.project_id, "workflow_id": workflow_id, "workflow_run_id": run_id_str},
                    "autofilm.dispatch_jobs",
                )
                step_traces.append(tr_disp)
                db.expire_all()
                run = db.get(WorkflowRunModel, run_id_str) or run
    except RuntimeError as exc:
        if _is_temporal_unavailable_error(exc):
            run = db.get(WorkflowRunModel, run_id_str) or run
            run.state = "FAILED"
            run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "error", "message": str(exc)}]
            db.commit()
            raise HTTPException(status_code=503, detail={"code": "TEMPORAL_UNAVAILABLE", "message": str(exc)}) from exc
        raise
    run.orchestrator_meta = {**(run.orchestrator_meta or {}), "step_traces": step_traces, "unified_execution": True}

    emit_event(db, "workflow.run.started", {"run_id": run.id, "state": run.state}, project_id=req.project_id)
    resp = {
        "id": run.id,
        "workflow_id": run.workflow_id,
        "project_id": run.project_id,
        "state": run.state,
        "steps": run.steps,
        "logs": run.logs,
        "outputs": run.outputs,
        "orchestrator": run.orchestrator_meta,
    }
    save_idempotency(db, f"wf_run:{workflow_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 43. GET /api/v1/runs/{run_id}
@router.get("/runs/{run_id}")
def get_workflow_run(run_id: str, db: Session = Depends(get_db)):
    run = db.get(WorkflowRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "运行实例不存在"})
    return {
        "id": run.id,
        "workflow_id": run.workflow_id,
        "project_id": run.project_id,
        "state": run.state,
        "steps": run.steps,
        "logs": run.logs,
        "outputs": run.outputs,
        "orchestrator": run.orchestrator_meta,
    }


@router.get("/projects/{project_id}/runs")
def list_project_workflow_runs(project_id: str, limit: int = 20, db: Session = Depends(get_db)):
    """Return latest workflow runs for a project so browser refresh immediately re-attaches active automation."""
    rows = db.scalars(
        select(WorkflowRunModel)
        .where(WorkflowRunModel.project_id == project_id)
        .order_by(desc(WorkflowRunModel.updated_at))
        .limit(max(1, min(100, limit)))
    ).all()
    return {
        "items": [
            {
                "id": r.id,
                "workflow_id": r.workflow_id,
                "project_id": r.project_id,
                "state": r.state,
                "steps": r.steps,
                "logs": r.logs,
                "outputs": r.outputs,
                "orchestrator": r.orchestrator_meta,
                "created_at": r.created_at.isoformat() if r.created_at else None,
                "updated_at": r.updated_at.isoformat() if r.updated_at else None,
            }
            for r in rows
        ]
    }


# 44. POST /api/v1/runs/{run_id}/pause
class IdemOnlyReq(BaseModel):
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/pause")
def pause_run(run_id: str, req: IdemOnlyReq, db: Session = Depends(get_db)):
    run = db.get(WorkflowRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "运行实例不存在"})
    paused_cnt = control_run_child_jobs(db, list((run.outputs or {}).get("dispatched_job_ids") or []), "pause")
    run.state = "WAITING_MANUAL"
    run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"已由创作者手动暂停（同步暂停 {paused_cnt} 个排队作业）"}]
    flag_modified(run, "logs")
    db.commit()
    from adapters.temporal_facade import signal_temporal_workflow

    if (dag_wf := (run.orchestrator_meta or {}).get("dag_temporal_workflow_id") or (run.outputs or {}).get("dag_temporal_workflow_id")):
        signal_temporal_workflow(str(dag_wf), "pause_dag")
    if (ep_wf := (run.orchestrator_meta or {}).get("episode_temporal_workflow_id") or (run.outputs or {}).get("episode_temporal_workflow_id")):
        signal_temporal_workflow(str(ep_wf), "pause")
    return {
        "id": run.id,
        "workflow_id": run.workflow_id,
        "project_id": run.project_id,
        "state": run.state,
        "steps": run.steps,
        "logs": run.logs,
        "outputs": run.outputs,
        "orchestrator": run.orchestrator_meta,
        "paused_jobs": paused_cnt,
    }


@router.post("/runs/{run_id}/cancel")
def cancel_run(run_id: str, req: IdemOnlyReq | None = Body(default=None), db: Session = Depends(get_db)):
    run = db.get(WorkflowRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "运行实例不存在"})
    outs = dict(run.outputs or {})
    job_ids = list(
        dict.fromkeys([
            *(outs.get("dispatched_job_ids") or []),
            *(outs.get("audio_job_ids") or []),
            *(outs.get("qc_rework_job_ids") or []),
            *(outs.get("downstream_rework_job_ids") or []),
        ])
    )
    cancelled_cnt = control_run_child_jobs(db, job_ids, "cancel")
    terminal_states = {"SUCCEEDED", "FAILED", "CANCELLED", "CANCELED"}
    if isinstance(outs.get("node_states"), dict):
        outs["node_states"] = {
            nid: ("CANCELLED" if str(st).upper() not in terminal_states else st)
            for nid, st in outs["node_states"].items()
        }
        run.outputs = outs
        flag_modified(run, "outputs")
    if run.steps:
        run.steps = [
            ({**st, "state": "CANCELLED"} if str(st.get("state") or "").upper() not in terminal_states else st)
            for st in (run.steps or [])
        ]
        flag_modified(run, "steps")
    run.state = "CANCELLED"
    run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "warn", "message": f"已由创作者取消运行（同步取消 {cancelled_cnt} 个未完成子作业）"}]
    flag_modified(run, "logs")
    emit_event(db, "workflow.run.cancelled", {"run_id": run.id, "cancelled_jobs": cancelled_cnt}, project_id=run.project_id)
    db.commit()
    from adapters.temporal_facade import signal_temporal_workflow

    if (dag_wf := (run.orchestrator_meta or {}).get("dag_temporal_workflow_id") or outs.get("dag_temporal_workflow_id")):
        signal_temporal_workflow(str(dag_wf), "cancel_dag")
    if (ep_wf := (run.orchestrator_meta or {}).get("episode_temporal_workflow_id") or outs.get("episode_temporal_workflow_id")):
        signal_temporal_workflow(str(ep_wf), "cancel_episode")
    return {
        "id": run.id,
        "workflow_id": run.workflow_id,
        "project_id": run.project_id,
        "state": run.state,
        "steps": run.steps,
        "logs": run.logs,
        "outputs": run.outputs,
        "orchestrator": run.orchestrator_meta,
        "cancelled_jobs": cancelled_cnt,
    }


# 45. POST /api/v1/runs/{run_id}/resume
class RunResumeReq(BaseModel):
    expected_revision: str | None = None
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/resume")
def resume_run(run_id: str, req: RunResumeReq, db: Session = Depends(get_db)):
    run = db.get(WorkflowRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "运行实例不存在"})
    resumed_cnt = control_run_child_jobs(db, list((run.outputs or {}).get("dispatched_job_ids") or []), "resume")
    if (run.outputs or {}).get("dag_mode"):
        dag_wf = (run.orchestrator_meta or {}).get("dag_temporal_workflow_id") or (run.outputs or {}).get("dag_temporal_workflow_id")
        if dag_wf:
            run.state = "RUNNING"
            run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"恢复 Temporal DAG 执行（释放 {resumed_cnt} 个暂停作业）"}]
            flag_modified(run, "logs")
            db.commit()
            from adapters.temporal_facade import signal_temporal_workflow

            signal_temporal_workflow(str(dag_wf), "resume_dag")
            return {
                "id": run.id,
                "workflow_id": run.workflow_id,
                "project_id": run.project_id,
                "state": run.state,
                "steps": run.steps,
                "logs": run.logs,
                "outputs": run.outputs,
                "orchestrator": run.orchestrator_meta,
                "resumed_jobs": resumed_cnt,
            }
        wf_def = db.get(WorkflowDefModel, run.workflow_id)
        proj = db.get(ProjectModel, run.project_id)
        if wf_def and proj:
            execute_dag_frontier(db, proj, wf_def, run)
            db.commit()
            return {
                "id": run.id,
                "workflow_id": run.workflow_id,
                "project_id": run.project_id,
                "state": run.state,
                "steps": run.steps,
                "logs": run.logs,
                "outputs": run.outputs,
                "orchestrator": run.orchestrator_meta,
                "resumed_jobs": resumed_cnt,
            }
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    run.state = "RUNNING" if workers else "WAITING_DEVICE"
    run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"恢复执行（释放 {resumed_cnt} 个暂停作业）-> {run.state}"}]
    flag_modified(run, "logs")
    db.commit()
    if (ep_wf := (run.orchestrator_meta or {}).get("episode_temporal_workflow_id") or (run.outputs or {}).get("episode_temporal_workflow_id")):
        from adapters.temporal_facade import signal_temporal_workflow

        signal_temporal_workflow(str(ep_wf), "resume")
    return {
        "id": run.id,
        "workflow_id": run.workflow_id,
        "project_id": run.project_id,
        "state": run.state,
        "steps": run.steps,
        "logs": run.logs,
        "outputs": run.outputs,
        "orchestrator": run.orchestrator_meta,
        "resumed_jobs": resumed_cnt,
    }


# 46. POST /api/v1/runs/{run_id}/approve
class RunApproveReq(BaseModel):
    step_id: str | None = None
    decision: str
    reason: str = ""
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/approve")
def approve_run(run_id: str, req: RunApproveReq, db: Session = Depends(get_db)):
    cached = check_idempotency(db, f"wf_approve:{run_id}", req.idempotency_key, req.model_dump())
    if cached is not None:
        return cached
    run = db.get(WorkflowRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "运行实例不存在"})
    proj = db.get(ProjectModel, run.project_id)
    from adapters.orchestrator_bridge import execute_step_via_temporal

    if (run.outputs or {}).get("dag_mode") and proj:
        wf_def = db.get(WorkflowDefModel, run.workflow_id)
        outs = dict(run.outputs or {})
        nstates = dict(outs.get("node_states") or {})
        dag_wf = (run.orchestrator_meta or {}).get("dag_temporal_workflow_id") or outs.get("dag_temporal_workflow_id")
        target_step = req.step_id
        if not target_step or target_step == "video_gen" or target_step not in nstates:
            waiting_node = next((nid for nid, st in nstates.items() if st == "WAITING_APPROVAL"), None)
            if waiting_node:
                target_step = waiting_node
        target_step = target_step or "video_gen"
        if req.decision == "approve" and wf_def:
            if nstates.get(target_step) != "SUCCEEDED":
                nstates[target_step] = "SUCCEEDED"
                outs["node_states"] = nstates
                run.outputs = outs
                flag_modified(run, "outputs")
                db.commit()
                if dag_wf:
                    from adapters.temporal_facade import signal_temporal_workflow

                    signal_temporal_workflow(str(dag_wf), "approve_node", target_step)
                else:
                    try:
                        _, tr_dag = execute_step_via_temporal(run.id, f"dag_approve_{target_step}", "video.generate", {"project_id": proj.id, "workflow_id": wf_def.id, "workflow_run_id": run.id}, "dag.frontier")
                    except RuntimeError as exc:
                        if _is_temporal_unavailable_error(exc):
                            raise HTTPException(status_code=503, detail={"code": "TEMPORAL_UNAVAILABLE", "message": str(exc)}) from exc
                        raise
                    db.expire_all()
                    run = db.get(WorkflowRunModel, run_id) or run
                    run.orchestrator_meta = {**(run.orchestrator_meta or {}), "step_traces": [*(run.orchestrator_meta or {}).get("step_traces", []), tr_dag], "unified_execution": True}
        else:
            control_run_child_jobs(db, list(outs.get("dispatched_job_ids") or []), "cancel")
            nstates[target_step] = "CANCELLED"
            outs["node_states"] = nstates
            run.outputs = outs
            flag_modified(run, "outputs")
            run.state = "CANCELLED"
            if dag_wf:
                from adapters.temporal_facade import signal_temporal_workflow

                signal_temporal_workflow(str(dag_wf), "cancel_dag")
        resp = {"id": run.id, "state": run.state, "steps": run.steps, "outputs": run.outputs, "logs": run.logs}
        save_idempotency(db, f"wf_approve:{run_id}", req.idempotency_key, req.model_dump(), resp)
        db.commit()
        return resp

    ep_wf = (run.orchestrator_meta or {}).get("episode_temporal_workflow_id")
    if req.decision == "approve" and proj:
        if run.state in {"WAITING_APPROVAL", "WAITING_MANUAL", "WAITING_AI_HANDOFF"}:
            sig_sent = False
            if ep_wf:
                from adapters.temporal_facade import signal_temporal_workflow

                sig_sent = bool(signal_temporal_workflow(str(ep_wf), "approve_gate"))
                if sig_sent:
                    run.orchestrator_meta = {**(run.orchestrator_meta or {}), "gate_approved_signal_sent": True}
            if not sig_sent:
                db.commit()
                try:
                    _, tr_disp = execute_step_via_temporal(run.id, "auto_dispatch_jobs", "video.generate", {"project_id": proj.id, "workflow_id": run.workflow_id, "workflow_run_id": run.id}, "autofilm.dispatch_jobs")
                except RuntimeError as exc:
                    if _is_temporal_unavailable_error(exc):
                        raise HTTPException(status_code=503, detail={"code": "TEMPORAL_UNAVAILABLE", "message": str(exc)}) from exc
                    raise
                db.expire_all()
                run = db.get(WorkflowRunModel, run_id) or run
                run.orchestrator_meta = {**(run.orchestrator_meta or {}), "step_traces": [*(run.orchestrator_meta or {}).get("step_traces", []), tr_disp], "unified_execution": True}
    else:
        control_run_child_jobs(db, list((run.outputs or {}).get("dispatched_job_ids") or []), "cancel")
        run.steps = [{**st, "state": "CANCELLED"} if (not req.step_id or st.get("step_id") == req.step_id) else st for st in (run.steps or [])]
        run.state = "CANCELLED"
        if ep_wf:
            from adapters.temporal_facade import signal_temporal_workflow

            signal_temporal_workflow(str(ep_wf), "cancel_episode")
    resp = {"id": run.id, "state": run.state, "steps": run.steps, "outputs": run.outputs, "logs": run.logs}
    save_idempotency(db, f"wf_approve:{run_id}", req.idempotency_key, req.model_dump(), resp)
    db.commit()
    return resp


# 47. POST /api/v1/runs/{run_id}/invalidate
class RunInvalidateReq(BaseModel):
    changed_inputs: list[str] = Field(default_factory=list)
    expected_revision: str | None = None
    idempotency_key: str | None = None


@router.post("/runs/{run_id}/invalidate")
def invalidate_run(run_id: str, req: RunInvalidateReq, db: Session = Depends(get_db)):
    run = db.get(WorkflowRunModel, run_id)
    if not run:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "运行实例不存在"})
    proj = db.get(ProjectModel, run.project_id)
    if (run.outputs or {}).get("dag_mode") and proj:
        wf_def = db.get(WorkflowDefModel, run.workflow_id)
        if wf_def:
            raw_changed = [x.split("node:", 1)[1] if x.startswith("node:") else x for x in req.changed_inputs]
            affected = compute_downstream_nodes(wf_def.schema_data or {}, raw_changed)
            outs = dict(run.outputs or {})
            nstates = dict(outs.get("node_states") or {})
            nouts = dict(outs.get("node_outputs") or {})
            natt = dict(outs.get("node_attempts") or {})
            for nid in affected:
                nstates[nid] = "QUEUED"
                nouts.pop(nid, None)
                natt.pop(nid, None)
            outs.update({"node_states": nstates, "node_outputs": nouts, "node_attempts": natt})
            run.outputs = outs
            flag_modified(run, "outputs")
            run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"DAG 局部失效重算：{raw_changed} -> 仅重算下游 {affected}，保留未受影响节点缓存"}]
            flag_modified(run, "logs")
            dag_wf = (run.orchestrator_meta or {}).get("dag_temporal_workflow_id") or outs.get("dag_temporal_workflow_id")
            sig_ok = False
            if dag_wf:
                run.state = "RUNNING"
                db.commit()
                from adapters.temporal_facade import signal_temporal_workflow

                sig_ok = bool(signal_temporal_workflow(str(dag_wf), "job_event", {"run_id": run.id, "invalidated_nodes": affected}))
            if not sig_ok:
                execute_dag_frontier(db, proj, wf_def, run)
                db.commit()
            return {"run_id": run.id, "affected_nodes": affected, "requeued_job_ids": [], "state": run.state, "node_states": (run.outputs or {}).get("node_states")}

    changed_shot_ids = [x.split("shot:", 1)[1] for x in req.changed_inputs if x.startswith("shot:")]
    changed_scene_ids = {x.split("scene:", 1)[1] for x in req.changed_inputs if x.startswith("scene:")}
    changed_char_ids = {x.split("character:", 1)[1] for x in req.changed_inputs if x.startswith("character:")}
    broad_invalidate = any(x in {"script", "style", "storyboard"} or x.startswith(("script:", "style:")) for x in req.changed_inputs)
    affected = ["video_gen", "qc", "export"] if req.changed_inputs else ["export"]
    requeued: list[str] = []
    if proj:
        from adapters.auto_pipeline import _aspect_to_dims, _project_characters, _project_fps
        from adapters.series_continuity import get_entity_locks, is_shot_protected, resolve_effective_reference_packs

        all_shots = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all()
        chars = _project_characters(db, proj)
        packs = resolve_effective_reference_packs(db, proj)
        proj_locks = get_entity_locks(db, proj)
        char_ctx = "；".join(f"{c.name}({c.appearance},{c.costume})" for c in chars)
        char_ref_ids = list(dict.fromkeys(aid for c in chars for aid in (c.ref_asset_ids or []) if aid))
        pack_ref_ids = list(dict.fromkeys(aid for pk in packs for aid in (pk.ref_asset_ids or []) if aid))
        lora_lock = next((c.lora_lock_id for c in chars if c.lora_lock_id), None)
        changed_char_names = {c.name.strip().lower() for c in chars if c.id in changed_char_ids or c.name.strip().lower() in {x.lower() for x in changed_char_ids}}

        target_shots: list[ShotModel] = []
        if changed_shot_ids:
            by_id = {s.id: s for s in all_shots}
            target_shots = [by_id[sid] for sid in changed_shot_ids if sid in by_id]
        elif changed_scene_ids or changed_char_ids or broad_invalidate:
            for sh in all_shots:
                if broad_invalidate or (changed_scene_ids and sh.scene_id in changed_scene_ids):
                    target_shots.append(sh)
                elif changed_char_names and any(nm in str(sh.prompt or "").lower() or any(nm in str(c.get("speaker", "")).lower() for c in (sh.sound_cues or []) if isinstance(c, dict)) for nm in changed_char_names):
                    target_shots.append(sh)
            if changed_char_ids and not target_shots:
                target_shots = list(all_shots)

        workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
        settings_map, run_in = proj.settings or {}, run.inputs or {}
        res_mode = str((run.outputs or {}).get("generation_resolution_mode") or run_in.get("generation_resolution_mode") or settings_map.get("generation_resolution_mode") or "fast_draft_then_upscale")
        w, h = _aspect_to_dims(str(settings_map.get("aspect", "16:9")), res_mode)
        proj_fps = _project_fps(proj)
        sb_doc = settings_map.get("shooting_style_bible") if isinstance(settings_map.get("shooting_style_bible"), dict) else {}
        sb_tags = "；".join(str(sb_doc[k]) for k in ("visual_tone", "lighting_rules", "lens_language") if sb_doc.get(k))
        sb_neg = ", ".join(str(x) for x in (sb_doc.get("forbidden_elements") or []) if x)
        cursor_map: dict[str, int] = {}
        cur_f = 0
        for s0 in all_shots:
            cursor_map[s0.id] = cur_f
            cur_f += max(24, int(s0.duration_frames or 144))

        outs = dict(run.outputs or {})
        superseded = list(outs.get("superseded_job_ids") or [])
        shot_latest = dict(outs.get("shot_latest_job") or {})
        for sh in target_shots:
            if is_shot_protected(sh, proj_locks):
                continue
            j_state = "queued" if workers else "WAITING_DEVICE"
            fplan = plan_video_generation_frames(sh.duration_frames, project_fps=proj_fps)
            vid_res = resolve_capability_engine_or_422("video.generate", project_settings=settings_map, run_inputs=run_in)
            prompt_text = f"{sh.prompt} | 角色一致：{char_ctx}" if (char_ctx and char_ctx not in sh.prompt) else sh.prompt
            if sb_tags and sb_tags not in prompt_text:
                prompt_text = f"{prompt_text} | 风格圣经：{sb_tags}"
            merged_refs = list(dict.fromkeys([*(sh.ref_asset_ids or []), *char_ref_ids, *pack_ref_ids]))
            j_seed = int(uuid.uuid4().int % 2_000_000_000)
            j_params = {
                **(vid_res["engine_spec"].get("default_params") or {}),
                "shot_id": sh.id,
                "workflow_run_id": run.id,
                "prompt": prompt_text,
                **({"negative_prompt": sb_neg} if sb_neg else {}),
                "width": w,
                "height": h,
                "generation_resolution_mode": res_mode,
                "post_upscale_recommended": bool(outs.get("post_upscale_recommended", res_mode == "fast_draft_then_upscale")),
                "frames": fplan["frames"],
                "target_frames": fplan["target_frames"],
                "extend_segments": fplan["extend_segments"],
                "fps": fplan["gen_fps"],
                "target_duration_seconds": fplan["target_duration_seconds"],
                "target_timeline_frames": int(sh.duration_frames or 144),
                "timeline_start_frame": cursor_map.get(sh.id, 0),
                "camera": sh.camera or {},
                "seed": j_seed,
                "character_ref": bool(char_ref_ids or pack_ref_ids),
                "character_ref_asset_ids": char_ref_ids,
                "reference_pack_ids": [pk.id for pk in packs],
                "engine_spec": vid_res["engine_spec"],
                **({"lora_name": lora_lock} if lora_lock else {}),
            }
            new_job = JobModel(
                project_id=proj.id,
                kind="video.generate",
                input_digest=canonical_sha256({"shot_id": sh.id, "prompt": prompt_text, "assets": merged_refs, "w": w, "h": h, "target_frames": fplan["target_frames"], "re": uuid.uuid4().hex[:6], "model": vid_res["model_id"], "seed": j_seed}),
                input_assets=merged_refs,
                model_ids=vid_res["model_ids"],
                seed=j_seed,
                params=j_params,
                budget=run.budget or {"gpu_seconds": 300, "retries": 3},
                state=j_state,
                wait_reason=None if j_state == "queued" else "局部重跑等待 50 系算力机上线",
                idempotency_key=f"inv-{run.id}-{sh.id}-{uuid.uuid4().hex[:6]}",
            )
            db.add(new_job)
            db.flush()
            db.add(TakeModel(shot_id=sh.id, job_id=new_job.id, input_digest=new_job.input_digest, params=j_params, actual_seed=j_seed, model_lock_ids=new_job.model_ids))
            sh.status = "queued" if j_state == "queued" else "waiting_device"
            if (old_jid := shot_latest.get(sh.id)) and old_jid not in superseded:
                superseded.append(old_jid)
            shot_latest[sh.id] = new_job.id
            requeued.append(new_job.id)
        if requeued:
            outs["superseded_job_ids"] = superseded
            outs["shot_latest_job"] = shot_latest
            outs["dispatched_job_ids"] = [*(outs.get("dispatched_job_ids") or []), *requeued]
            run.outputs = outs
            flag_modified(run, "outputs")
            run.state = "RUNNING" if workers else "WAITING_DEVICE"
    run.steps = [{**s, "state": "QUEUED"} if s["step_id"] in affected else s for s in (run.steps or [])]
    run.logs = [*(run.logs or []), {"ts": datetime.now(timezone.utc).isoformat(), "level": "info", "message": f"精准局部失效：{req.changed_inputs} -> 重排 {len(requeued)} 个受影响镜头作业（已锁定镜头不动，完成后自动重走质检与母版导出）"}]
    db.commit()
    return {"run_id": run.id, "state": run.state, "affected_nodes": affected, "requeued_job_ids": requeued}


# 48. POST /api/v1/providers/import
class ProviderImportReq(BaseModel):
    provider_name: str
    local_asset_ids: list[str] = Field(default_factory=list)
    source_url: str | None = None
    consent: bool = False
    idempotency_key: str | None = None


@router.post("/providers/import")
def provider_import(req: ProviderImportReq, db: Session = Depends(get_db)):
    if not req.consent:
        raise HTTPException(status_code=403, detail={"code": "forbidden", "message": "必须确认素材授权与隐私同意"})
    linked_assets: list[str] = []
    for aid in req.local_asset_ids:
        a = db.get(AssetModel, aid)
        if a:
            src = dict(a.source or {})
            src["imported_provider"] = req.provider_name
            if req.source_url:
                src["imported_source_url"] = req.source_url
            src["consent_recorded_at"] = datetime.now(timezone.utc).isoformat()
            a.source = src
            linked_assets.append(a.id)
    imp_path = settings.resolved_data_dir() / "imported_providers.json"
    imp_path.parent.mkdir(parents=True, exist_ok=True)
    history = json.loads(imp_path.read_text(encoding="utf-8")) if imp_path.is_file() else []
    rec = {
        "id": f"pimp-{uuid.uuid4().hex[:8]}",
        "provider": req.provider_name,
        "asset_refs": req.local_asset_ids,
        "linked_asset_ids": linked_assets,
        "source_url": req.source_url,
        "imported_at": datetime.now(timezone.utc).isoformat(),
    }
    history.insert(0, rec)
    imp_path.write_text(json.dumps(history[:100], ensure_ascii=False, indent=2), encoding="utf-8")
    emit_event(db, "provider.imported", {"provider": req.provider_name, "asset_ids": req.local_asset_ids, "linked_count": len(linked_assets)})
    db.commit()
    return {"provider": req.provider_name, "asset_refs": req.local_asset_ids, "linked_asset_ids": linked_assets, "source_url": req.source_url, "persisted": True, "import_id": rec["id"]}


# 49. GET /api/v1/cluster
@router.get("/cluster")
def get_cluster(db: Session = Depends(get_db)):
    reap_info = reap_stale_workers_and_leases(db, lease_timeout_s=settings.lease_seconds * 2)
    if reap_info["reaped_workers"]:
        db.commit()
    workers = db.scalars(select(WorkerModel)).all()
    active_jobs = db.scalars(select(JobModel).where(JobModel.state.in_(["queued", "leased", "running", "WAITING_DEVICE"]))).all()
    return {
        "workers": [
            {
                "id": w.id,
                "pool": w.pool,
                "gpu_uuid": w.gpu_uuid,
                "gpu_name": w.gpu_name,
                "vram_bytes": w.vram_bytes,
                "ram_bytes": w.ram_bytes,
                "disk_free_bytes": w.disk_free_bytes,
                "driver": w.driver,
                "version": w.version,
                "health": w.health,
                "tier_score": worker_tier_score(w),
                "metrics": w.metrics or {},
                "active_attempt": w.active_attempt,
                "last_seen": w.last_seen.isoformat() if w.last_seen else None,
            }
            for w in workers
        ],
        "reaper": reap_info,
        "metrics": {
            "total_workers": len(workers),
            "online_video_50xx": len([w for w in workers if w.pool == "video" and w.health == "online"]),
            "online_aux_3050": len([w for w in workers if w.pool == "aux_cuda" and w.health == "online"]),
            "online_aux_amd": len([w for w in workers if w.pool == "aux_amd" and w.health == "online"]),
            "online_cpu": len([w for w in workers if w.pool == "cpu" and w.health == "online"]),
            "active_job_count": len(active_jobs),
        },
        "active_jobs": [_serialize_job(j) for j in active_jobs],
    }
