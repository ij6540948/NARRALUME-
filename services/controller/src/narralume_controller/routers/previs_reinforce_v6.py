"""Wave 4 Visual & 3D Previs Reinforcement Router (`/api/v6/visual`).

Implements canonical locked-kind endpoints for:
- 补15: Qwen-Image-Layered multi-layer RGBA decomposition (`image.generate`, `operation="decompose_layers"`)
- 补21: Authorized Wan2.1 InfiniteTalk digital-human talking head (`video.generate`, `operation="digital_human"` + optional `audio.tts` chaining)
- 补02: Zero-modification Toonflow-app / mcp-for-blender 3D whitebox previs bridge & same-project `exportBundle` import
"""
from __future__ import annotations

import json
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.asset_vault import AssetVault
from adapters.route_admission import allowed_pools_for_task
from adapters.toonflow_previs_bridge import (
    build_toonflow_previs_packet,
    import_previs_bundle_into_project,
    probe_previs_services,
)

from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, emit_event, resolve_capability_engine_or_422
from ..models import AssetModel, CharacterBibleModel, JobModel, ProjectModel, ShotModel, WorkerModel

router = APIRouter(prefix="/api/v6/visual", tags=["v6-visual-previs"])

_IMG_EXTS = (".png", ".jpg", ".jpeg", ".webp")
_AUD_EXTS = (".wav", ".mp3", ".flac", ".ogg", ".m4a")
_FORBIDDEN_DIRS = {"/", "\\", "/etc", "/proc", "/sys", "c:\\windows", "c:/windows"}


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _is_image_asset(asset: AssetModel) -> bool:
    return (asset.mime or "").lower().startswith("image/") or (asset.original_name or "").lower().endswith(_IMG_EXTS)


def _is_audio_asset(asset: AssetModel) -> bool:
    return (asset.mime or "").lower().startswith("audio/") or (asset.original_name or "").lower().endswith(_AUD_EXTS)


class DecomposeLayersReq(BaseModel):
    source_asset_id: str
    layer_count: int = Field(default=4, ge=2, le=8)
    prompt: str | None = ""
    use_control: bool = False
    max_dimension: int = Field(default=640, ge=256, le=2048)
    seed: int | None = None
    shot_id: str | None = None


@router.post("/projects/{project_id}/decompose-layers")
def decompose_image_layers(project_id: str, req: DecomposeLayersReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    src = db.get(AssetModel, req.source_asset_id)
    if not src:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "源图片素材不存在"})
    if not _is_image_asset(src):
        raise HTTPException(status_code=422, detail={"code": "INVALID_SOURCE_IMAGE", "message": "图层拆解仅支持图片素材 (PNG/JPG/WebP)"})

    workflow_file = "image_qwen_image_layered_control.json" if req.use_control else "image_qwen_image_layered.json"
    seed = int(req.seed) if req.seed is not None else int(uuid.uuid4().int % 2_000_000_000)
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    state = "queued" if video_workers else "WAITING_DEVICE"
    params: dict[str, Any] = {
        "operation": "decompose_layers",
        "edit_mode": "decompose_layers",
        "layer_count": int(req.layer_count),
        "prompt": str(req.prompt or ""),
        "use_control": bool(req.use_control),
        "workflow_file": workflow_file,
        "parent_asset_id": req.source_asset_id,
        "max_dimension": int(req.max_dimension),
        "seed": seed,
        "shot_id": req.shot_id,
        "target_pool": "video",
    }
    job = JobModel(
        project_id=project_id,
        kind="image.generate",
        input_digest=canonical_sha256({"src": req.source_asset_id, **params}),
        input_assets=[req.source_asset_id],
        model_ids=["default"],
        seed=seed,
        params=params,
        budget={"gpu_seconds": 180, "retries": 1},
        state=state,
        wait_reason=None if state == "queued" else "等待 50 系主力显卡上线执行 Qwen-Image-Layered 图层拆解",
        idempotency_key=f"decompose-{project_id}-{uuid.uuid4().hex[:10]}",
    )
    db.add(job)
    db.flush()
    emit_event(db, "visual.decompose_layers_queued", {"job_id": job.id, "source_asset_id": req.source_asset_id, "layer_count": req.layer_count, "workflow_file": workflow_file}, project_id=project_id)
    db.commit()
    return {
        "job_id": job.id,
        "project_id": project_id,
        "kind": job.kind,
        "operation": "decompose_layers",
        "state": job.state,
        "source_asset_id": req.source_asset_id,
        "layer_count": req.layer_count,
        "workflow_file": workflow_file,
        "target_pool": "video",
    }


class DigitalHumanReq(BaseModel):
    portrait_asset_id: str
    audio_asset_id: str | None = None
    script_text: str | None = ""
    speaker: str | None = "Vivian"
    language: str | None = "zh-CN"
    prompt: str | None = "Natural realistic speaking portrait, subtle head movement and accurate lip sync"
    width: int = Field(default=832, ge=256, le=1280)
    height: int = Field(default=480, ge=256, le=1280)
    frames: int = Field(default=81, ge=17, le=241)
    audio_scale: float = Field(default=1.0, ge=0.1, le=3.0)
    seed: int | None = None
    shot_id: str | None = None
    portrait_voice_authorized: bool = False
    consent_holder: str = ""
    consent_scope: str | None = "digital_human_talking_head"
    consent_note: str | None = ""


@router.post("/projects/{project_id}/digital-human")
def create_digital_human_job(project_id: str, req: DigitalHumanReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if req.portrait_voice_authorized is not True or not (req.consent_holder or "").strip():
        raise HTTPException(
            status_code=422,
            detail={
                "code": "PORTRAIT_VOICE_CONSENT_REQUIRED",
                "message": "数字人口播必须明确勾选肖像与声音授权确认 (portrait_voice_authorized=true) 并填写授权主体 (consent_holder)",
            },
        )
    portrait = db.get(AssetModel, req.portrait_asset_id)
    if not portrait:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "肖像图片素材不存在"})
    if not _is_image_asset(portrait):
        raise HTTPException(status_code=422, detail={"code": "INVALID_PORTRAIT_ASSET", "message": "数字人肖像素材必须为图片文件"})

    if req.audio_asset_id:
        aud = db.get(AssetModel, req.audio_asset_id)
        if not aud:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "驱动音频素材不存在"})
        if not _is_audio_asset(aud):
            raise HTTPException(status_code=422, detail={"code": "INVALID_AUDIO_ASSET", "message": "驱动人声素材必须为音频文件 (WAV/MP3/FLAC/OGG)"})
    elif not (req.script_text or "").strip():
        raise HTTPException(status_code=422, detail={"code": "AUDIO_OR_SCRIPT_REQUIRED", "message": "请提供驱动音频 (audio_asset_id) 或口播台词文本 (script_text)"})

    consent_record: dict[str, Any] = {
        "authorized": True,
        "consent_holder": req.consent_holder.strip(),
        "consent_scope": (req.consent_scope or "digital_human_talking_head").strip(),
        "consent_note": (req.consent_note or "").strip(),
        "portrait_asset_id": req.portrait_asset_id,
        "audio_asset_id": req.audio_asset_id,
        "recorded_at": datetime.now(timezone.utc).isoformat(),
    }
    audit_ev = emit_event(db, "digital_human.consent_recorded", dict(consent_record), project_id=project_id)
    consent_record["audit_event_id"] = audit_ev.id

    seed = int(req.seed) if req.seed is not None else int(uuid.uuid4().int % 2_000_000_000)
    video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    tts_job_id: str | None = None
    tts_job: JobModel | None = None

    if not req.audio_asset_id:
        tts_res = resolve_capability_engine_or_422("audio.tts", project_settings=proj.settings)
        tts_pools = [p for p in (allowed_pools_for_task("audio.tts") or ["aux_cuda"]) if p != "aux_amd"]
        aux_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(tts_pools), WorkerModel.health == "online")).all()
        tts_state = "queued" if aux_workers else "WAITING_DEVICE"
        tts_params = {
            **(tts_res["engine_spec"].get("default_params") or {}),
            "text": (req.script_text or "").strip(),
            "speaker": str(req.speaker or "Vivian"),
            "language": str(req.language or "zh-CN"),
            "target_pool": "aux_cuda",
            "for_operation": "digital_human",
            "shot_id": req.shot_id,
            "engine_spec": tts_res["engine_spec"],
        }
        tts_job = JobModel(
            project_id=project_id,
            kind="audio.tts",
            input_digest=canonical_sha256(tts_params),
            input_assets=[],
            model_ids=tts_res["model_ids"],
            seed=seed,
            params=tts_params,
            budget={"retries": 2},
            state=tts_state,
            wait_reason=None if tts_state == "queued" else "等待 aux_cuda 辅助机上线执行前置语音合成",
            idempotency_key=f"dh-tts-{project_id}-{uuid.uuid4().hex[:10]}",
        )
        db.add(tts_job)
        db.flush()
        tts_job_id = tts_job.id
        dh_inputs = [req.portrait_asset_id]
        dh_state = "WAITING_DEPENDENCY"
        dh_wait = f"等待前置语音合成任务 {tts_job_id} 完成后自动驱动数字人口播"
    else:
        dh_inputs = [req.portrait_asset_id, req.audio_asset_id]
        dh_state = "queued" if video_workers else "WAITING_DEVICE"
        dh_wait = None if dh_state == "queued" else "等待 50 系主力显卡上线执行 Wan2.1 InfiniteTalk 数字人口播"

    dh_params: dict[str, Any] = {
        "operation": "digital_human",
        "workflow_file": "video_wan2_1_infinitetalk.json",
        "portrait_asset_id": req.portrait_asset_id,
        "audio_asset_id": req.audio_asset_id,
        "tts_job_id": tts_job_id,
        "depends_on_job_id": tts_job_id,
        "portrait_voice_authorized": True,
        "consent_record": consent_record,
        "prompt": str(req.prompt or "Natural realistic speaking portrait, subtle head movement and accurate lip sync"),
        "width": int(req.width),
        "height": int(req.height),
        "frames": int(req.frames),
        "audio_scale": float(req.audio_scale),
        "seed": seed,
        "shot_id": req.shot_id,
        "target_pool": "video",
    }
    dh_job = JobModel(
        project_id=project_id,
        kind="video.generate",
        input_digest=canonical_sha256({"inputs": dh_inputs, **dh_params}),
        input_assets=dh_inputs,
        model_ids=["default"],
        seed=seed,
        params=dh_params,
        budget={"gpu_seconds": 360, "retries": 1},
        state=dh_state,
        wait_reason=dh_wait,
        idempotency_key=f"dh-vid-{project_id}-{uuid.uuid4().hex[:10]}",
    )
    db.add(dh_job)
    db.flush()
    if tts_job is not None:
        tts_job.params = {**(tts_job.params or {}), "downstream_digital_human_job_id": dh_job.id}
        flag_modified(tts_job, "params")
    emit_event(db, "digital_human.job_queued", {"job_id": dh_job.id, "tts_job_id": tts_job_id, "consent_holder": consent_record["consent_holder"], "audit_event_id": audit_ev.id}, project_id=project_id)
    db.commit()
    return {
        "job_id": dh_job.id,
        "tts_job_id": tts_job_id,
        "chained_tts": tts_job_id is not None,
        "project_id": project_id,
        "kind": dh_job.kind,
        "operation": "digital_human",
        "state": dh_job.state,
        "workflow_file": "video_wan2_1_infinitetalk.json",
        "consent_recorded": True,
        "consent_record": consent_record,
    }


@router.get("/previs/status")
def get_previs_status():
    return probe_previs_services()


@router.post("/projects/{project_id}/previs/export-script")
def export_previs_script(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    cond = (CharacterBibleModel.project_id == proj.id) | (CharacterBibleModel.series_id == proj.series_id) if proj.series_id else (CharacterBibleModel.project_id == proj.id)
    chars = list(db.scalars(select(CharacterBibleModel).where(cond)).all())
    shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all())
    packet = build_toonflow_previs_packet(proj, chars, shots)
    raw = json.dumps(packet, ensure_ascii=False, indent=2).encode("utf-8")
    _, size, sha = _vault().store_bytes(raw)
    asset = AssetModel(
        project_id=proj.id,
        sha256=sha,
        size=size,
        mime="application/json",
        original_name=f"toonflow_previs_{proj.id[:8]}.json",
        source={"origin": "toonflow_previs_export", "schema": "toonflow_previs_packet.v1", "tags": ["三维白模预演", "导出脚本包"]},
    )
    db.add(asset)
    db.flush()
    emit_event(db, "previs.script_exported", {"asset_id": asset.id, "shot_count": len(shots), "character_count": len(chars)}, project_id=proj.id)
    db.commit()
    return {"project_id": proj.id, "asset_id": asset.id, "download_url": f"/api/v1/assets/{asset.id}/content", "packet": packet}


class PrevisImportBundleReq(BaseModel):
    bundle_dir: str
    shot_mapping: dict[str, str] | None = None


@router.post("/projects/{project_id}/previs/import-bundle")
def import_previs_bundle(project_id: str, req: PrevisImportBundleReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    raw_dir = (req.bundle_dir or "").strip()
    if not raw_dir or "\x00" in raw_dir:
        raise HTTPException(status_code=422, detail={"code": "INVALID_BUNDLE_DIR", "message": "bundle_dir 路径非法"})
    resolved = Path(raw_dir).expanduser().resolve()
    norm_low = resolved.as_posix().rstrip("/").lower()
    if not resolved.is_dir() or resolved == resolved.parent or norm_low in _FORBIDDEN_DIRS:
        raise HTTPException(status_code=422, detail={"code": "INVALID_BUNDLE_DIR", "message": f"预演目录不存在或不允许扫描系统根目录：{raw_dir}"})
    try:
        res = import_previs_bundle_into_project(db, proj, _vault(), bundle_dir=resolved, shot_mapping=req.shot_mapping)
    except (ValueError, FileNotFoundError) as exc:
        raise HTTPException(status_code=422, detail={"code": "PREVIS_BUNDLE_INVALID", "message": str(exc)}) from exc
    db.commit()
    return res


@router.post("/projects/{project_id}/previs/upload-bundle")
async def upload_previs_bundle(
    project_id: str,
    file: UploadFile = File(...),
    shot_mapping_json: str | None = Form(default=None),
    db: Session = Depends(get_db),
):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    zip_bytes = await file.read()
    if not zip_bytes:
        raise HTTPException(status_code=422, detail={"code": "EMPTY_BUNDLE_ZIP", "message": "上传的预演 ZIP 压缩包为空"})
    shot_mapping: dict[str, str] | None = None
    if shot_mapping_json and shot_mapping_json.strip():
        try:
            parsed = json.loads(shot_mapping_json)
            if not isinstance(parsed, dict):
                raise ValueError("shot_mapping_json 必须为 JSON 对象")
            shot_mapping = {str(k): str(v) for k, v in parsed.items()}
        except Exception as exc:
            raise HTTPException(status_code=422, detail={"code": "INVALID_SHOT_MAPPING", "message": f"shot_mapping_json 解析失败：{exc}"}) from exc
    try:
        res = import_previs_bundle_into_project(db, proj, _vault(), zip_bytes=zip_bytes, shot_mapping=shot_mapping)
    except (ValueError, zipfile.BadZipFile) as exc:
        raise HTTPException(status_code=422, detail={"code": "INVALID_PREVIS_ZIP", "message": f"预演 ZIP 包无效：{exc}"}) from exc
    db.commit()
    return res


def unlock_downstream_digital_human_on_tts(db: Session, job: JobModel) -> bool:
    """When a chained `audio.tts` job finishes, attach its output audio asset & release the waiting digital-human job."""
    dh_id = str((job.params or {}).get("downstream_digital_human_job_id") or "").strip()
    if not dh_id or job.kind != "audio.tts":
        return False
    dh_job = db.get(JobModel, dh_id)
    if not dh_job or dh_job.state != "WAITING_DEPENDENCY":
        return False
    if job.state == "succeeded" and job.outputs:
        audio_aid = str(job.outputs[0])
        inputs = list(dh_job.input_assets or [])
        if audio_aid not in inputs:
            inputs.append(audio_aid)
        dh_job.input_assets = inputs
        dh_job.params = {**(dh_job.params or {}), "audio_asset_id": audio_aid}
        flag_modified(dh_job, "params")
        video_workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
        dh_job.state = "queued" if video_workers else "WAITING_DEVICE"
        dh_job.wait_reason = None if video_workers else "前置配音已完成，等待 50 系主力显卡执行数字人口播"
        emit_event(db, "digital_human.tts_unlocked", {"tts_job_id": job.id, "digital_human_job_id": dh_job.id, "audio_asset_id": audio_aid, "state": dh_job.state}, project_id=dh_job.project_id)
        return True
    if job.state in {"failed", "cancelled"}:
        dh_job.state = "failed"
        dh_job.wait_reason = f"前置语音合成任务 {job.id[:8]} 未成功（{job.wait_reason or job.state}），无法继续生成数字人口播"
        emit_event(db, "digital_human.tts_failed", {"tts_job_id": job.id, "digital_human_job_id": dh_job.id}, project_id=dh_job.project_id)
        return True
    return False
