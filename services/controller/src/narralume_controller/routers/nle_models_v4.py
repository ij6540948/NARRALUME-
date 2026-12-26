"""Wave 10 APIs: Resumable HTTP Range Model Downloader, ComfyUI Dynamic VRAM/Cache Control,
Live Step-Preview Frames, Unattended Overnight Batch Queue, Director Media VLM Understanding & Batch Creation,
and Pro NLE Depth (Compound Clips, .cube 3D LUTs, Color Space/Transfer, Font Bundle, Shot Metadata/Focus-Pull).
Covers: A14-03/10, A17-02/03/11/12/13, A18-06/11/14, A25-04/08/09/17/18.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import threading
import uuid
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import desc, select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.ai_qc_triage import is_live_cognition_ready
from adapters.asset_vault import AssetVault
from adapters.workbench_library import auto_tag_asset_media

from .. import config as ctrl_config
from ..db import get_db
from ..helpers import canonical_sha256, emit_event, record_revision, resolve_capability_engine_or_422
from ..models import AssetModel, JobModel, ProjectModel, ShotModel, WorkerModel

router = APIRouter(prefix="/api/v1", tags=["v4-nle-models-ops"])

_DOWNLOAD_STATE_LOCK = threading.Lock()
_ACTIVE_DOWNLOADS: dict[str, dict[str, Any]] = {}


def _vault() -> AssetVault:
    return AssetVault(ctrl_config.settings.resolved_data_dir() / "vault")


def _state_file(name: str) -> Path:
    p = ctrl_config.settings.resolved_data_dir() / name
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _load_json_dict(name: str, default: dict[str, Any]) -> dict[str, Any]:
    fp = _state_file(name)
    if fp.is_file():
        try:
            return json.loads(fp.read_text(encoding="utf-8"))
        except Exception:
            pass
    return dict(default)


def _save_json_dict(name: str, data: dict[str, Any]) -> None:
    _state_file(name).write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


# --- 1. HTTP Range Resumable Model Weight Downloader (A17-02, A17-03) ---
class ModelDownloadReq(BaseModel):
    model_id: str
    url: str
    filename: str
    expected_sha256: str | None = None
    target_subdir: str = "diffusion_models"


def _run_resumable_download(dl_id: str, url: str, target: Path, expected_sha: str | None) -> None:
    part = target.with_suffix(target.suffix + ".part")
    target.parent.mkdir(parents=True, exist_ok=True)
    offset = part.stat().st_size if part.is_file() else 0
    headers = {"Range": f"bytes={offset}-"} if offset > 0 else {}
    try:
        with httpx.Client(timeout=30.0, follow_redirects=True) as client:
            with client.stream("GET", url, headers=headers) as resp:
                if resp.status_code not in (200, 206):
                    raise RuntimeError(f"HTTP {resp.status_code}")
                mode = "ab" if resp.status_code == 206 and offset > 0 else "wb"
                if mode == "wb":
                    offset = 0
                total = int(resp.headers.get("content-length") or 0) + offset
                done = offset
                with _DOWNLOAD_STATE_LOCK:
                    _ACTIVE_DOWNLOADS[dl_id].update({"state": "downloading", "bytes_done": done, "bytes_total": total, "resumed_from": offset})
                with part.open(mode) as f:
                    for chunk in resp.iter_bytes(chunk_size=1 << 18):
                        with _DOWNLOAD_STATE_LOCK:
                            if _ACTIVE_DOWNLOADS[dl_id].get("pause_requested"):
                                _ACTIVE_DOWNLOADS[dl_id]["state"] = "paused"
                                return
                        f.write(chunk)
                        done += len(chunk)
                        with _DOWNLOAD_STATE_LOCK:
                            _ACTIVE_DOWNLOADS[dl_id]["bytes_done"] = done
                            _ACTIVE_DOWNLOADS[dl_id]["progress"] = round(done / total, 4) if total > 0 else None
        h = hashlib.sha256()
        with part.open("rb") as f:
            for blk in iter(lambda: f.read(1 << 20), b""):
                h.update(blk)
        actual = h.hexdigest()
        if expected_sha and actual.lower() != expected_sha.lower():
            raise RuntimeError(f"SHA256 校验失败: expected={expected_sha[:12]} actual={actual[:12]}")
        part.replace(target)
        with _DOWNLOAD_STATE_LOCK:
            _ACTIVE_DOWNLOADS[dl_id].update({"state": "completed", "sha256": actual, "progress": 1.0, "target_path": str(target)})
    except Exception as exc:
        with _DOWNLOAD_STATE_LOCK:
            _ACTIVE_DOWNLOADS[dl_id].update({"state": "failed", "error": str(exc)})


@router.get("/models/downloads")
def list_model_downloads():
    with _DOWNLOAD_STATE_LOCK:
        items = list(_ACTIVE_DOWNLOADS.values())
    return {"items": items, "total": len(items)}


@router.post("/models/downloads/start")
def start_resumable_model_download(req: ModelDownloadReq, db: Session = Depends(get_db)):
    if ctrl_config.settings.offline_mode:
        raise HTTPException(status_code=403, detail={"code": "offline_mode", "message": "当前处于纯本地离线模式，已禁止外部权重下载（请在设置页手动导入或关闭离线保护）"})
    safe_name = Path(req.filename).name
    models_root = Path(os.getenv("NARRALUME_MODELS_DIR", str(ctrl_config.settings.resolved_data_dir() / "models")))
    target = models_root / Path(req.target_subdir).name / safe_name
    dl_id = f"dl-{uuid.uuid4().hex[:8]}"
    part = target.with_suffix(target.suffix + ".part")
    existing_part = part.stat().st_size if part.is_file() else 0
    rec = {
        "id": dl_id,
        "model_id": req.model_id,
        "url": req.url,
        "filename": safe_name,
        "target_path": str(target),
        "state": "starting",
        "bytes_done": existing_part,
        "bytes_total": 0,
        "resumed_from": existing_part,
        "progress": 0.0,
        "pause_requested": False,
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    with _DOWNLOAD_STATE_LOCK:
        _ACTIVE_DOWNLOADS[dl_id] = rec
    th = threading.Thread(target=_run_resumable_download, args=(dl_id, req.url, target, req.expected_sha256), daemon=True)
    th.start()
    emit_event(db, "models.download_started", {"download_id": dl_id, "model_id": req.model_id, "resumed_from": existing_part})
    db.commit()
    return rec


@router.post("/models/downloads/{download_id}/pause")
def pause_model_download(download_id: str):
    with _DOWNLOAD_STATE_LOCK:
        rec = _ACTIVE_DOWNLOADS.get(download_id)
        if not rec:
            raise HTTPException(status_code=404, detail={"code": "not_found", "message": "下载任务不存在"})
        rec["pause_requested"] = True
        if rec["state"] in {"starting", "downloading"}:
            rec["state"] = "paused"
        return dict(rec)


# --- 2. ComfyUI Dynamic Load/Unload, Component Sharing, Cache Policy & Cross-Model Resource Eviction (A17-11/12/13, A18-11) ---
class VramControlReq(BaseModel):
    action: str = "free_memory"  # free_memory | unload_all | update_policy
    comfy_url: str = "http://127.0.0.1:8189"
    pin_shared_components: bool | None = None  # Share CLIP / T5 / VAE across FLUX / Wan / Qwen (A17-12)
    eviction_policy: str | None = None  # lru | priority_aware | strict_single_model (A17-13, A18-11)
    max_cached_models: int | None = None


@router.get("/models/cache-status")
def get_model_cache_status():
    policy = _load_json_dict(
        "model_cache_policy.json",
        {
            "pin_shared_components": True,
            "shared_components": ["umt5_xxl_fp8", "wan_2.1_vae", "qwen_2.5_vl_7b", "ae_flux_vae"],
            "eviction_policy": "priority_aware",
            "max_cached_models": 2,
            "last_vram_action": None,
        },
    )
    return policy


@router.post("/models/vram-control")
def control_model_vram_and_cache(req: VramControlReq, db: Session = Depends(get_db)):
    policy = get_model_cache_status()
    if req.pin_shared_components is not None:
        policy["pin_shared_components"] = req.pin_shared_components
    if req.eviction_policy in {"lru", "priority_aware", "strict_single_model"}:
        policy["eviction_policy"] = req.eviction_policy
    if req.max_cached_models is not None:
        policy["max_cached_models"] = max(1, min(6, int(req.max_cached_models)))

    comfy_ack = False
    if req.action in {"free_memory", "unload_all"}:
        try:
            r = httpx.post(
                f"{req.comfy_url.rstrip('/')}/free",
                json={"unload_models": req.action == "unload_all", "free_memory": True},
                timeout=3.0,
            )
            comfy_ack = r.status_code == 200
        except Exception:
            comfy_ack = False
    policy["last_vram_action"] = {
        "action": req.action,
        "comfy_ack": comfy_ack,
        "at": datetime.now(timezone.utc).isoformat(),
    }
    _save_json_dict("model_cache_policy.json", policy)
    emit_event(db, "models.vram_control", {"action": req.action, "comfy_ack": comfy_ack, "policy": policy["eviction_policy"]})
    db.commit()
    return policy


# --- 3. Live Intermediate Step-Preview Frame Streaming for Running Jobs (T10 / A18-06) ---
def _detect_preview_image_mime(raw: bytes) -> str | None:
    if len(raw) >= 8 and raw.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if len(raw) >= 3 and raw.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(raw) >= 12 and raw.startswith(b"RIFF") and raw[8:12] == b"WEBP":
        return "image/webp"
    return None


@router.post("/jobs/{job_id}/preview-frame")
async def push_job_preview_frame(job_id: str, request: Request, step: int = 0, total_steps: int = 0, db: Session = Depends(get_db)):
    job = db.get(JobModel, job_id)
    if not job:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "任务不存在"})
    raw = await request.body()
    if not raw:
        raise HTTPException(status_code=400, detail={"code": "empty_preview", "message": "预览图像内容为空"})
    img_mime = _detect_preview_image_mime(raw)
    if not img_mime:
        raise HTTPException(status_code=400, detail={"code": "invalid_preview_image", "message": "实时预览帧必须是合法 PNG/JPEG/WEBP 图像字节"})
    prev_dir = ctrl_config.settings.resolved_data_dir() / "live_previews"
    prev_dir.mkdir(parents=True, exist_ok=True)
    out_p = prev_dir / f"{job_id}.png"
    tmp_p = prev_dir / f"{job_id}.{uuid.uuid4().hex[:6]}.png.tmp"
    tmp_p.write_bytes(raw)
    os.replace(tmp_p, out_p)
    ts_iso = datetime.now(timezone.utc).isoformat()
    meta = {
        "job_id": job_id,
        "project_id": job.project_id,
        "shot_id": (job.params or {}).get("shot_id"),
        "step": int(step),
        "total_steps": int(total_steps),
        "mime": img_mime,
        "bytes": len(raw),
        "updated_at": ts_iso,
    }
    meta_tmp = prev_dir / f"{job_id}.{uuid.uuid4().hex[:6]}.meta.tmp"
    meta_tmp.write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")
    os.replace(meta_tmp, prev_dir / f"{job_id}.meta.json")
    if total_steps > 0:
        job.progress = max(float(job.progress or 0.0), min(0.95, step / total_steps))
    db.commit()
    return {**meta, "preview_url": f"/api/v1/jobs/{job_id}/preview-frame"}


@router.get("/jobs/{job_id}/preview-frame")
def get_job_preview_frame(job_id: str):
    prev_dir = ctrl_config.settings.resolved_data_dir() / "live_previews"
    p = prev_dir / f"{job_id}.png"
    if not p.is_file():
        raise HTTPException(status_code=404, detail={"code": "no_preview", "message": "该任务暂无实时推理预览帧"})
    meta_p = prev_dir / f"{job_id}.meta.json"
    meta: dict[str, Any] = {}
    if meta_p.is_file():
        try:
            meta = json.loads(meta_p.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            meta = {}
    raw = p.read_bytes()
    mime = str(meta.get("mime") or _detect_preview_image_mime(raw) or "image/png")
    headers = {
        "Cache-Control": "no-store",
        "X-Preview-Step": str(meta.get("step", 0)),
        "X-Preview-Total-Steps": str(meta.get("total_steps", 0)),
    }
    return Response(content=raw, media_type=mime, headers=headers)


@router.get("/projects/{project_id}/live-preview")
def get_project_live_preview(project_id: str, db: Session = Depends(get_db)):
    """Honest multi-GPU active-job sampling preview metadata (backward-compatible top-level + `active_previews` list)."""
    active_jobs = db.scalars(
        select(JobModel)
        .where(JobModel.project_id == project_id, JobModel.state.in_(["running", "leased", "queued"]))
        .order_by(desc(JobModel.updated_at))
    ).all()
    prev_dir = ctrl_config.settings.resolved_data_dir() / "live_previews"
    workers_by_id = {w.id: w for w in db.scalars(select(WorkerModel)).all()}
    shots_by_id = {s.id: s for s in db.scalars(select(ShotModel).where(ShotModel.project_id == project_id)).all()}
    active_previews: list[dict[str, Any]] = []
    primary: dict[str, Any] | None = None
    for jb in active_jobs:
        p = prev_dir / f"{jb.id}.png"
        has_frame = p.is_file()
        meta: dict[str, Any] = {}
        if has_frame:
            meta_p = prev_dir / f"{jb.id}.meta.json"
            if meta_p.is_file():
                try:
                    meta = json.loads(meta_p.read_text(encoding="utf-8"))
                except (OSError, json.JSONDecodeError):
                    meta = {}
        upd = str(meta.get("updated_at") or (jb.updated_at.isoformat() if jb.updated_at else ""))
        sid = (jb.params or {}).get("shot_id")
        wk = workers_by_id.get(jb.worker_id or "")
        sh = shots_by_id.get(str(sid or ""))
        entry = {
            "has_live_preview": has_frame,
            "active_job_id": jb.id,
            "active_job_kind": jb.kind,
            "active_job_state": jb.state,
            "worker_id": jb.worker_id,
            "gpu_name": wk.gpu_name if wk else None,
            "shot_id": sid,
            "shot_title": sh.title if sh else None,
            "step": int(meta.get("step", 0)) if has_frame else 0,
            "total_steps": int(meta.get("total_steps", 0)) if has_frame else 0,
            "progress": float(jb.progress or 0.0),
            "preview_url": f"/api/v1/jobs/{jb.id}/preview-frame?t={upd}" if has_frame else None,
            "updated_at": upd or None,
            "engine_note": "实时本地渲染采样预览流" if has_frame else "任务已进入推理队列，当前阶段暂无引擎中间预览帧（完成后自动展示成片）",
        }
        active_previews.append(entry)
        if primary is None and has_frame:
            primary = entry
    if primary is not None:
        return {**primary, "active_previews": active_previews, "concurrent_jobs_count": len(active_previews)}
    if active_previews:
        return {**active_previews[0], "active_previews": active_previews, "concurrent_jobs_count": len(active_previews)}
    return {
        "has_live_preview": False,
        "active_job_id": None,
        "active_job_kind": None,
        "active_job_state": None,
        "worker_id": None,
        "gpu_name": None,
        "shot_id": None,
        "shot_title": None,
        "step": 0,
        "total_steps": 0,
        "progress": 0.0,
        "preview_url": None,
        "updated_at": None,
        "engine_note": "当前无运行中推理任务",
        "active_previews": [],
        "concurrent_jobs_count": 0,
    }


# --- 4. Unattended Overnight Batch Queue Strategy (A18-14, A20-29) ---
class UnattendedBatchReq(BaseModel):
    name: str = "夜间无人值守批跑队列"
    project_ids: list[str] = Field(default_factory=list)
    start_hour_local: int = 23
    max_gpu_temp_c: int = 82
    max_retries_per_shot: int = 2
    auto_export_master: bool = True
    enabled: bool = True


@router.get("/queues/unattended-batch")
def list_unattended_batches():
    data = _load_json_dict("unattended_batches.json", {"items": []})
    return {"items": data.get("items", []), "total": len(data.get("items", []))}


@router.post("/queues/unattended-batch")
def create_unattended_batch(req: UnattendedBatchReq, db: Session = Depends(get_db)):
    data = _load_json_dict("unattended_batches.json", {"items": []})
    entry = {
        "id": f"ubatch-{uuid.uuid4().hex[:8]}",
        "name": req.name.strip() or "夜间无人值守批跑",
        "project_ids": req.project_ids,
        "start_hour_local": max(0, min(23, int(req.start_hour_local))),
        "max_gpu_temp_c": max(65, min(90, int(req.max_gpu_temp_c))),
        "max_retries_per_shot": max(0, min(5, int(req.max_retries_per_shot))),
        "auto_export_master": req.auto_export_master,
        "enabled": req.enabled,
        "status": "scheduled" if req.enabled else "paused",
        "created_at": datetime.now(timezone.utc).isoformat(),
    }
    items = [entry, *data.get("items", [])][:30]
    _save_json_dict("unattended_batches.json", {"items": items})
    emit_event(db, "queue.unattended_batch_saved", {"batch_id": entry["id"], "projects": len(req.project_ids)})
    db.commit()
    return entry


# --- 5. AI Director Direct Media Understanding & Batch Creation (A14-03, A14-10) ---
class UnderstandMediaReq(BaseModel):
    asset_id: str
    question: str = "分析该素材的构图、光影、人物特征以及如何融入当前短剧分镜"


@router.post("/projects/{project_id}/agent/understand-media")
def director_understand_media(project_id: str, req: UnderstandMediaReq, db: Session = Depends(get_db)):
    from adapters.agent_registry import run_specialist_agent
    from adapters.media_engine import find_ffmpeg_binary
    from adapters.timeline_compositor import extract_frame_png
    from ..helpers import resolve_active_cognition_provider

    proj = db.get(ProjectModel, project_id)
    asset = db.get(AssetModel, req.asset_id)
    if not proj or not asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目或素材不存在"})
    vault = _vault()
    p = vault.object_path(asset.sha256)
    librarian_prov = resolve_active_cognition_provider(db, role="asset_librarian")
    cls_res = auto_tag_asset_media(
        p,
        asset.mime,
        asset.original_name,
        asset.media_info or {},
        active_provider=librarian_prov,
    )
    forensics = cls_res.get("forensics") or {}

    vlm_summary: str | None = None
    vlm_data: dict[str, Any] | None = None
    vision_mode = "heuristic_opencv_fallback"
    route_source = "opencv_forensics_fallback"
    ai_prov = resolve_active_cognition_provider(db, role="director")
    if is_live_cognition_ready(ai_prov) and p.is_file():
        import tempfile

        frame_path: Path | None = None
        cleanup_frame = False
        raw_media_paths: list[Path] | None = None
        cleanup_media: Path | None = None
        try:
            def _stage_typed_media(src: Path, mime_str: str, orig_name: str) -> Path:
                ext = Path(orig_name or "").suffix.lower()
                if not ext:
                    ext = {"audio/wav": ".wav", "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/ogg": ".ogg", "audio/flac": ".flac", "video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm"}.get(mime_str.lower(), ".bin")
                if src.suffix.lower() == ext and ext != ".bin":
                    return src
                with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as mf:
                    mf.write(src.read_bytes())
                    return Path(mf.name)

            if asset.mime.startswith("image/"):
                frame_path = p
            elif asset.mime.startswith("video/"):
                if p.stat().st_size <= 16 * 1024 * 1024:
                    staged = _stage_typed_media(p, asset.mime, asset.original_name)
                    raw_media_paths = [staged]
                    cleanup_media = staged if staged != p else None
                ff = find_ffmpeg_binary("ffmpeg")
                if ff:
                    with tempfile.NamedTemporaryFile(suffix=".png", delete=False) as tf:
                        frame_path = Path(tf.name)
                    extract_frame_png(ff, p, 0.5, frame_path)
                    cleanup_frame = True
            elif asset.mime.startswith("audio/") and p.stat().st_size <= 12 * 1024 * 1024:
                staged = _stage_typed_media(p, asset.mime, asset.original_name)
                raw_media_paths = [staged]
                cleanup_media = staged if staged != p else None
            if (frame_path and frame_path.is_file()) or raw_media_paths:
                vlm_res = run_specialist_agent(
                    "director",
                    f"请基于附带素材的画面与声音回答创作者问题。\n项目：《{proj.title}》\n素材：《{asset.original_name}》（{asset.mime}）\n问题：{req.question}\n基础媒体取证：{json.dumps(forensics, ensure_ascii=False)}",
                    db=db,
                    active_provider=ai_prov,
                    image_paths=[frame_path] if (frame_path and frame_path.is_file()) else None,
                    media_paths=raw_media_paths,
                    extra_rules='严格输出 JSON：{"summary":"详细视听与导演分析","composition":"构图与景别","lighting":"光影与色温","audio_mood":"声音情绪与节奏","integration_tips":["建议1"]}',
                    required_keys=["summary"],
                    timeout_s=25.0,
                )
                if vlm_res.get("ok") and isinstance(vlm_res.get("data"), dict):
                    vlm_data = vlm_res["data"]
                    vlm_summary = str(vlm_data.get("summary") or "").strip() or None
                    vision_mode = "live_multimodal_vlm"
                    route_source = str(vlm_res.get("route_source") or "live_vlm")
        finally:
            if cleanup_frame and frame_path:
                frame_path.unlink(missing_ok=True)
            if cleanup_media:
                cleanup_media.unlink(missing_ok=True)

    summary = vlm_summary or (
        f"已完成对《{asset.original_name}》的本地 OpenCV 画面特征取证（当前未连接外接多模态 VLM）："
        f"类别归属「{cls_res.get('collection')}」，特征标签 {', '.join(cls_res.get('tags') or [])}。"
        + (f" 检测到 {forensics['faces_detected']} 张清晰人脸，可直接绑定至人物参考包锁定跨镜一致性。" if forensics.get("faces_detected", 0) > 0 else "")
    )
    emit_event(db, "agent.media_understood", {"asset_id": asset.id, "tags": cls_res.get("tags"), "vision_mode": vision_mode}, project_id=project_id)
    db.commit()
    return {
        "asset_id": asset.id,
        "question": req.question,
        "summary": summary,
        "vision_mode": vision_mode,
        "route_source": route_source,
        "vlm_analysis": vlm_data,
        "classification": cls_res,
    }


class DirectorBatchCreateReq(BaseModel):
    prompts: list[str]
    kind: str = "image.generate"  # image.generate | video.generate
    aspect: str = "16:9"
    reference_pack_ids: list[str] = Field(default_factory=list)


@router.post("/projects/{project_id}/agent/batch-create")
def director_batch_create(project_id: str, req: DirectorBatchCreateReq, db: Session = Depends(get_db)):
    from ..models import CharacterBibleModel, ReferencePackModel

    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    state = "queued" if workers else "WAITING_DEVICE"
    pack_refs: list[str] = []
    pack_weights: dict[str, float] = {}
    for pack_id in req.reference_pack_ids or []:
        pack = db.get(ReferencePackModel, pack_id)
        if pack:
            for aid in pack.ref_asset_ids or []:
                if aid and str(aid) not in pack_refs:
                    pack_refs.append(str(aid))
            for k, v in (pack.ref_weights or {}).items():
                pack_weights[str(k)] = float(v)
    char_cond = (CharacterBibleModel.project_id == proj.id) | (CharacterBibleModel.series_id == proj.series_id) if proj.series_id else (CharacterBibleModel.project_id == proj.id)
    proj_chars = db.scalars(select(CharacterBibleModel).where(char_cond)).all()
    created_jobs: list[dict[str, Any]] = []
    for idx, pr in enumerate([p.strip() for p in req.prompts if p.strip()][:12], start=1):
        cap = req.kind if req.kind in {"image.generate", "video.generate"} else "image.generate"
        cap_res = resolve_capability_engine_or_422(cap, project_settings=proj.settings)
        char_refs = [str(aid) for ch in proj_chars if (not pack_refs or (ch.name and ch.name in pr)) for aid in (ch.ref_asset_ids or []) if aid]
        job_inputs = list(dict.fromkeys([*pack_refs, *char_refs]))[:6]
        params = {
            **(cap_res["engine_spec"].get("default_params") or {}),
            "prompt": pr,
            "aspect": req.aspect,
            "reference_pack_ids": req.reference_pack_ids,
            **({"ref_weights": pack_weights} if pack_weights else {}),
            "character_ref": bool(job_inputs),
            "batch_index": idx,
            "engine_spec": cap_res["engine_spec"],
        }
        j = JobModel(
            project_id=project_id,
            kind=cap,
            input_digest=canonical_sha256({**params, "input_assets": job_inputs}),
            input_assets=job_inputs,
            model_ids=cap_res["model_ids"],
            seed=int(uuid.uuid4().int % 2_000_000_000),
            params=params,
            state=state,
            wait_reason=None if state == "queued" else "等待 50 系算力机上线执行批量创作",
            idempotency_key=f"agent-batch-{project_id}-{uuid.uuid4().hex[:8]}",
        )
        db.add(j)
        db.flush()
        created_jobs.append({"job_id": j.id, "prompt": pr, "state": j.state, "input_assets": job_inputs})
    emit_event(db, "agent.batch_created", {"count": len(created_jobs), "kind": req.kind}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "queued_count": len(created_jobs), "jobs": created_jobs}


# --- 6. Pro NLE Final Depth: Compound Clips, .cube 3D LUTs, Color Space, Font Bundle, Shot Metadata (A25-04/08/09/17/18) ---
class CompoundClipReq(BaseModel):
    name: str
    clip_ids: list[str]
    substitute_asset_id: str | None = None


@router.post("/projects/{project_id}/timeline/compound-clip")
def create_compound_clip(project_id: str, req: CompoundClipReq, db: Session = Depends(get_db)):
    """Group multiple timeline clips into a non-destructive nested compound sequence / substitute clip (A25-04)."""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    tl = dict(proj.timeline_data or {})
    tracks = [dict(t) for t in (tl.get("tracks") or [])]
    v1 = next((t for t in tracks if t.get("id") == "V1"), None)
    if not v1:
        raise HTTPException(status_code=422, detail={"code": "no_v1", "message": "时间线缺少 V1 视频轨"})
    clips = list(v1.get("clips") or [])
    picked = [c for c in clips if c.get("id") in req.clip_ids]
    if not picked:
        picked = clips[:2]
    if not picked:
        raise HTTPException(status_code=422, detail={"code": "no_clips", "message": "未找到可嵌套的片段"})

    comp_id = f"comp-{uuid.uuid4().hex[:8]}"
    start_f = min(int(c.get("timeline_start_frame", 0)) for c in picked)
    tot_dur = sum(max(12, int(c.get("timeline_duration_frames", 72))) for c in picked)
    compounds = dict(tl.get("compound_clips") or {})
    compounds[comp_id] = {
        "id": comp_id,
        "name": req.name.strip() or "嵌套复合片段",
        "clips": picked,
        "substitute_asset_id": req.substitute_asset_id,
        "duration_frames": tot_dur,
    }
    picked_ids = {c.get("id") for c in picked}
    remaining = [c for c in clips if c.get("id") not in picked_ids]
    comp_aid = req.substitute_asset_id or picked[0].get("asset_id", comp_id)
    remaining.append({
        "id": f"clip-{comp_id}",
        "asset_id": comp_aid,
        "preview_url": f"/api/v1/assets/{comp_aid}/content",
        "compound_clip_id": comp_id,
        "label": f"[嵌套] {req.name.strip() or '复合序列'} ({len(picked)}镜)",
        "timeline_start_frame": start_f,
        "timeline_duration_frames": tot_dur,
        "source_pts": 0,
        "effects": [],
        "transitions": [],
        "keyframes": [],
    })
    remaining.sort(key=lambda c: int(c.get("timeline_start_frame", 0)))
    v1["clips"] = remaining
    tl["tracks"] = tracks
    tl["compound_clips"] = compounds
    tl["render_hash"] = canonical_sha256(tl)
    proj.timeline_data = tl
    flag_modified(proj, "timeline_data")
    record_revision(db, proj, "timeline.compound_clip", {"compound_id": comp_id, "merged_count": len(picked)})
    db.commit()
    return {"compound_clip": compounds[comp_id], "timeline": tl}


class LutCreateReq(BaseModel):
    name: str
    cube_content: str | None = None
    preset: str = "cinema_teal_orange"  # cinema_teal_orange | neutral_rec709 | cold_noir | warm_film
    apply_to_timeline: bool = True


def _generate_builtin_cube_lut(preset: str, size: int = 5) -> str:
    """Generate a valid Adobe .cube 3D LUT file deterministically (A25-09)."""
    lines = [f'TITLE "NARRALUME {preset}"', f"LUT_3D_SIZE {size}", "DOMAIN_MIN 0.0 0.0 0.0", "DOMAIN_MAX 1.0 1.0 1.0"]
    for b_i in range(size):
        b = b_i / (size - 1)
        for g_i in range(size):
            g = g_i / (size - 1)
            for r_i in range(size):
                r = r_i / (size - 1)
                if preset == "cold_noir":
                    ro, go, bo = min(1.0, r * 0.92), min(1.0, g * 0.97), min(1.0, b * 1.08)
                elif preset == "warm_film":
                    ro, go, bo = min(1.0, r * 1.07), min(1.0, g * 1.01), min(1.0, b * 0.91)
                elif preset == "cinema_teal_orange":
                    ro = min(1.0, r * (1.06 if r > 0.45 else 0.94))
                    go = min(1.0, g * 1.0)
                    bo = min(1.0, b * (1.07 if b < 0.55 else 0.95))
                else:
                    ro, go, bo = r, g, b
                lines.append(f"{ro:.6f} {go:.6f} {bo:.6f}")
    return "\n".join(lines) + "\n"


@router.get("/projects/{project_id}/luts")
def list_project_luts(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    luts = list((proj.settings or {}).get("luts") or [])
    return {"items": luts, "total": len(luts)}


@router.post("/projects/{project_id}/luts")
def create_or_upload_cube_lut(project_id: str, req: LutCreateReq, db: Session = Depends(get_db)):
    """Upload or generate a standard Adobe `.cube` 3D LUT and bind it to timeline color grading (A25-09)."""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    cube_txt = (req.cube_content or "").strip() or _generate_builtin_cube_lut(req.preset)
    if "LUT_3D_SIZE" not in cube_txt and "LUT_1D_SIZE" not in cube_txt:
        raise HTTPException(status_code=422, detail={"code": "invalid_cube", "message": "无效的 .cube LUT 文件（缺少 LUT_3D_SIZE 声明）"})
    luts_dir = ctrl_config.settings.resolved_data_dir() / "luts"
    luts_dir.mkdir(parents=True, exist_ok=True)
    lut_id = f"lut-{uuid.uuid4().hex[:8]}"
    lut_path = luts_dir / f"{lut_id}.cube"
    lut_path.write_text(cube_txt, encoding="utf-8")

    entry = {"id": lut_id, "name": req.name.strip() or req.preset, "preset": req.preset, "path": str(lut_path), "bytes": len(cube_txt)}
    s = dict(proj.settings or {})
    s["luts"] = [entry, *(s.get("luts") or [])][:25]
    proj.settings = s
    flag_modified(proj, "settings")
    if req.apply_to_timeline:
        tl = dict(proj.timeline_data or {})
        cc = dict(tl.get("color_config") or {})
        cc["lut_id"] = lut_id
        cc["lut_name"] = entry["name"]
        cc["lut_path"] = str(lut_path)
        tl["color_config"] = cc
        tl["render_hash"] = canonical_sha256(tl)
        proj.timeline_data = tl
        flag_modified(proj, "timeline_data")
    record_revision(db, proj, "timeline.apply_lut", {"lut_id": lut_id, "name": entry["name"]})
    db.commit()
    return {"lut": entry, "applied": req.apply_to_timeline}


class ColorSpaceReq(BaseModel):
    working_space: str = "ACEScg"  # ACEScg | Linear-sRGB | Rec.709
    output_space: str = "Rec.709"  # Rec.709 | Rec.2020 | Display-P3 | sRGB
    transfer_function: str = "bt709"  # bt709 | pq_st2084 | hlg | srgb


@router.patch("/projects/{project_id}/timeline/color-space")
def update_timeline_color_space(project_id: str, req: ColorSpaceReq, db: Session = Depends(get_db)):
    """Configure explicit working/output color space & transfer function for FFmpeg colorspace pipeline (A25-08)."""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    tl = dict(proj.timeline_data or {})
    cc = dict(tl.get("color_config") or {})
    cc.update({
        "ocio_profile": f"{req.working_space}->{req.output_space}",
        "working_space": req.working_space,
        "output_space": req.output_space,
        "transfer_function": req.transfer_function,
    })
    tl["color_config"] = cc
    tl["render_hash"] = canonical_sha256(tl)
    proj.timeline_data = tl
    flag_modified(proj, "timeline_data")
    record_revision(db, proj, "timeline.color_space", cc)
    db.commit()
    return {"project_id": project_id, "color_config": cc}


@router.post("/projects/{project_id}/exports/font-bundle")
def export_font_and_layout_bundle(project_id: str, db: Session = Depends(get_db)):
    """Package active subtitle layout manifest + referenced font metadata into a portable ZIP archive (A25-17)."""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    tl = proj.timeline_data or {}
    sub_clips = []
    for trk in tl.get("tracks") or []:
        if trk.get("kind") == "subtitle":
            sub_clips.extend(trk.get("clips") or [])
    manifest = {
        "project_id": project_id,
        "title": proj.title,
        "font_stack": ["Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", "DejaVu Sans"],
        "subtitle_count": len(sub_clips),
        "safe_area_margin_pct": 8,
        "subtitles": [{"id": c.get("id"), "start_frame": c.get("timeline_start_frame"), "duration_frames": c.get("timeline_duration_frames"), "text": c.get("text") or c.get("label")} for c in sub_clips],
    }
    buf = io.BytesIO()
    bundled_fonts: list[str] = []
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("text_layout_manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
        for fp in ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "C:/Windows/Fonts/msyh.ttc"):
            p = Path(fp)
            if p.is_file() and p.stat().st_size < 25 * 1024 * 1024:
                zf.write(p, f"fonts/{p.name}")
                bundled_fonts.append(p.name)
                break
    raw = buf.getvalue()
    vault = _vault()
    _, sz, sha = vault.store_bytes(raw)
    asset = AssetModel(
        project_id=project_id,
        sha256=sha,
        size=sz,
        mime="application/zip",
        original_name=f"{proj.title[:24]}_font_layout_bundle.zip",
        source={"origin": "font_bundle_export", "bundled_fonts": bundled_fonts},
    )
    db.add(asset)
    db.commit()
    return {"asset_id": asset.id, "download_url": f"/api/v1/assets/{asset.id}/content", "bytes": sz, "bundled_fonts": bundled_fonts}


class ShotMetadataPatchReq(BaseModel):
    lens_mm: int | None = None
    aperture: str | None = None
    iso: int | None = None
    focus_target: str | None = None
    focus_pull_s: float | None = None
    notes: str | None = None


@router.patch("/projects/{project_id}/shots/{shot_id}/metadata")
def patch_shot_metadata_and_focus(project_id: str, shot_id: str, req: ShotMetadataPatchReq, db: Session = Depends(get_db)):
    """Persist structured shot lens/aperture/ISO/focus-pull metadata on a shot (A25-18)."""
    shot = db.get(ShotModel, shot_id)
    if not shot or shot.project_id != project_id:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "镜头不存在"})
    cam = dict(shot.camera or {})
    meta = dict(cam.get("cinematography_meta") or {})
    for k, v in req.model_dump(exclude_none=True).items():
        meta[k] = v
        if k == "lens_mm":
            cam["lens_mm"] = v
    cam["cinematography_meta"] = meta
    shot.camera = cam
    db.commit()
    return {"shot_id": shot.id, "camera": shot.camera}
