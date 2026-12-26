"""Wave 2 Unified Image & Video Generation, Editing, Non-Destructive Crop & Preset APIs (A04–A08, A27-07/08, A28-04).

Directly consumes Wave 1 ReferencePacks and `@asset`/`@pack` mention resolution!
"""
from __future__ import annotations

import copy
import uuid
from typing import Any

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session
from sqlalchemy.orm.attributes import flag_modified

from adapters.asset_vault import AssetVault
from adapters.route_admission import is_gpu_only_task
from adapters.workbench_library import resolve_mentions_in_prompt

from ..config import settings
from ..db import get_db
from ..helpers import canonical_sha256, emit_event, record_revision, resolve_capability_engine_or_422
from ..models import AssetModel, JobModel, ProjectModel, ReferencePackModel, ShotModel, TakeModel, WorkerModel

router = APIRouter(prefix="/api/v1", tags=["v3-studio-media"])


def _vault() -> AssetVault:
    return AssetVault(settings.resolved_data_dir() / "vault")


def _resolve_pack_assets(db: Session, pack_ids: list[str]) -> tuple[list[str], list[str], dict[str, float], list[dict[str, Any]]]:
    asset_ids: list[str] = []
    prompt_notes: list[str] = []
    ref_weights: dict[str, float] = {}
    ref_roles: list[dict[str, Any]] = []
    if not pack_ids:
        return asset_ids, prompt_notes, ref_weights, ref_roles
    packs = db.scalars(select(ReferencePackModel).where(ReferencePackModel.id.in_(pack_ids))).all()
    for p in packs:
        p_weights = dict(p.ref_weights or {})
        for aid in p.ref_asset_ids or []:
            w_val = float(p_weights.get(aid, 1.0)) if aid in p_weights else 1.0
            if aid not in asset_ids:
                asset_ids.append(aid)
                ref_weights[aid] = w_val
                ref_roles.append({"asset_id": aid, "pack_id": p.id, "pack_type": p.pack_type, "pack_name": p.name, "weight": w_val})
        if p.description:
            prompt_notes.append(f"[{p.pack_type}:{p.name}] {p.description}")
    return asset_ids, prompt_notes, ref_weights, ref_roles


def _dims_from_aspect(aspect: str, resolution: str = "hd") -> tuple[int, int]:
    from adapters.studio_config import load_studio_settings

    cfg = load_studio_settings()
    presets = cfg.get("resolution_presets") or {}
    low = (resolution or "draft").strip().lower()

    def _pair_from_tier(tier_key: str, fallback: tuple[int, int]) -> tuple[int, int]:
        tier = presets.get(tier_key)
        if isinstance(tier, dict):
            pair = tier.get(aspect) or tier.get("16:9")
            if isinstance(pair, (list, tuple)) and len(pair) >= 2:
                return int(pair[0]), int(pair[1])
        return fallback

    if low in presets and isinstance(presets[low], dict):
        return _pair_from_tier(low, (1280, 720))

    if low in {"draft", "fast_draft", "fast_draft_then_upscale", "lowres_fast", "low"}:
        return _pair_from_tier("fast_draft_then_upscale", (640, 384))

    if low in {"4k", "uhd", "ultra_hd", "ultra", "2k", "qhd"}:
        for custom_key in (low, "ultra_hd", "4k", "2k"):
            if isinstance(presets.get(custom_key), dict):
                return _pair_from_tier(custom_key, (2048, 1152))
        base_w, base_h = _pair_from_tier("direct_hd", (1280, 720))
        long_edge = max(base_w, base_h, 1)
        scale = max(1.0, 2048.0 / float(long_edge))
        w = max(64, int(round((base_w * scale) / 64.0)) * 64)
        h = max(64, int(round((base_h * scale) / 64.0)) * 64)
        return (w, h)

    if low in {"hd", "720p", "1080p", "fhd", "high", "quality", "direct_hd", "hd_direct"}:
        return _pair_from_tier("direct_hd", (1280, 720))

    # Standard 480p / balanced resolution
    return _pair_from_tier("standard_480p", (832, 480))


# 1. Unified Image Studio Generation (A04-01..14, A27-07)
class ImageStudioGenReq(BaseModel):
    prompt: str
    negative_prompt: str = "blurry, distorted, low quality, watermark, text"
    aspect: str = "16:9"
    resolution: str = "hd"
    width: int | None = None
    height: int | None = None
    batch_count: int = 1
    seed: int | None = None
    quality_tier: str = "quality"  # quality | fast
    reference_pack_ids: list[str] = Field(default_factory=list)
    ref_asset_ids: list[str] = Field(default_factory=list)
    shot_id: str | None = None
    preset_name: str | None = None


@router.post("/projects/{project_id}/images/generate")
def studio_generate_images(project_id: str, req: ImageStudioGenReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    mentions = resolve_mentions_in_prompt(db, project_id, req.prompt)
    pack_assets, pack_notes, ref_weights, ref_roles = _resolve_pack_assets(db, req.reference_pack_ids)
    all_refs = list(dict.fromkeys([*req.ref_asset_ids, *pack_assets, *mentions["resolved_asset_ids"]]))
    max_img_refs = 3
    applied_refs = all_refs[:max_img_refs]
    dropped_refs = all_refs[max_img_refs:]
    capacity_warning = (
        f"当前图像多参考上限为 {max_img_refs} 张，共提供 {len(all_refs)} 张，已按优先级保留前 {max_img_refs} 张并提示截断"
        if dropped_refs
        else None
    )
    w, h = (req.width, req.height) if (req.width and req.height) else _dims_from_aspect(req.aspect, req.resolution)
    full_prompt = req.prompt + (f" | {' ; '.join(pack_notes)}" if pack_notes else "")
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    state = "queued" if workers or not is_gpu_only_task("image.generate") else "WAITING_DEVICE"

    count = max(1, min(4, int(req.batch_count)))
    base_seed = int(req.seed) if req.seed is not None else int(uuid.uuid4().int % 2_000_000_000)
    jobs_out: list[dict[str, Any]] = []
    for i in range(count):
        s_i = base_seed + i
        img_res = resolve_capability_engine_or_422("image.generate", project_settings=proj.settings)
        params = {
            **(img_res["engine_spec"].get("default_params") or {}),
            "prompt": full_prompt,
            "negative_prompt": req.negative_prompt,
            "width": int(w),
            "height": int(h),
            "aspect": req.aspect,
            "seed": s_i,
            "quality_tier": req.quality_tier,
            "reference_pack_ids": req.reference_pack_ids,
            "ref_weights": ref_weights,
            "ref_roles": ref_roles,
            "multi_ref": len(applied_refs) > 0,
            "shot_id": req.shot_id,
            "preset_name": req.preset_name,
            "engine_spec": img_res["engine_spec"],
        }
        job = JobModel(
            project_id=project_id,
            kind="image.generate",
            input_digest=canonical_sha256(params),
            input_assets=applied_refs,
            model_ids=img_res["model_ids"],
            seed=s_i,
            params=params,
            budget={"gpu_seconds": 120, "retries": 2},
            state=state,
            wait_reason=None if state == "queued" else "等待 50 系算力机上线执行图像生成",
            idempotency_key=f"img-{project_id}-{uuid.uuid4().hex[:10]}",
        )
        db.add(job)
        db.flush()
        if req.shot_id:
            db.add(TakeModel(shot_id=req.shot_id, job_id=job.id, input_digest=job.input_digest, params=params, actual_seed=s_i, model_lock_ids=job.model_ids))
        jobs_out.append({"job_id": job.id, "seed": s_i, "state": job.state, "ref_count": len(applied_refs), "total_refs_supplied": len(all_refs)})
    emit_event(db, "studio.images_queued", {"count": len(jobs_out), "refs": len(applied_refs), "dropped_refs": len(dropped_refs), "quality_tier": req.quality_tier}, project_id=project_id)
    db.commit()
    return {
        "project_id": project_id,
        "queued_count": len(jobs_out),
        "resolved_refs": all_refs,
        "applied_ref_ids": applied_refs,
        "dropped_ref_ids": dropped_refs,
        "ref_weights": ref_weights,
        "capacity_warning": capacity_warning,
        "jobs": jobs_out,
    }


# 2. Unified Image Edit Studio (Inpaint, Add/Remove/Replace, Outpaint, Non-Destructive Crop, Batch & Multi-Turn) (A05-01..24, A28-04)
class ImageStudioEditReq(BaseModel):
    operation: str = "natural_edit"  # natural_edit | inpaint | add_object | remove_object | replace_object | replace_bg | wardrobe | pose_expression | lighting_color | style_transfer | outpaint | upscale | crop
    source_asset_id: str
    mask_asset_id: str | None = None
    prompt: str = ""
    negative_prompt: str = "blurry, distorted, artifacts, watermark"
    denoise: float = 0.72
    seed: int | None = None
    crop_box: dict[str, float | int] | None = None  # {x, y, w, h, canvas_w?, canvas_h?, nx?, ny?, nw?, nh?}
    outpaint_pad: dict[str, int] | None = None  # {left, top, right, bottom, feathering}
    batch_asset_ids: list[str] = Field(default_factory=list)
    conversation_turn: int = 1
    protect_unmasked: bool = True
    shot_id: str | None = None


@router.post("/projects/{project_id}/images/edit")
def studio_edit_image(project_id: str, req: ImageStudioEditReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    src_asset = db.get(AssetModel, req.source_asset_id)
    if not src_asset:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "源图片素材不存在"})

    # Instant deterministic non-destructive crop right on controller (A05-18, A05-24)
    if req.operation == "crop":
        box = req.crop_box or {}
        vault = _vault()
        src_path = vault.object_path(src_asset.sha256)
        if not src_path.is_file():
            raise HTTPException(status_code=422, detail={"code": "missing_file", "message": "源图片尚未落盘"})
        from PIL import Image
        import io

        with Image.open(src_path) as im:
            iw, ih = im.size
            has_norm = all(box.get(k) is not None for k in ("nx", "ny", "nw", "nh"))
            canvas_w = float(box.get("canvas_w") or 0)
            canvas_h = float(box.get("canvas_h") or 0)
            if has_norm:
                nx = max(0.0, min(1.0, float(box["nx"])))
                ny = max(0.0, min(1.0, float(box["ny"])))
                nw = max(0.0, min(1.0 - nx, float(box["nw"])))
                nh = max(0.0, min(1.0 - ny, float(box["nh"])))
                raw_x = int(round(nx * iw))
                raw_y = int(round(ny * ih))
                raw_w = int(round(nw * iw))
                raw_h = int(round(nh * ih))
            elif canvas_w > 0 and canvas_h > 0:
                scale_x = iw / canvas_w
                scale_y = ih / canvas_h
                raw_x = int(round(float(box.get("x", 0)) * scale_x))
                raw_y = int(round(float(box.get("y", 0)) * scale_y))
                raw_w = int(round(float(box.get("w", canvas_w)) * scale_x))
                raw_h = int(round(float(box.get("h", canvas_h)) * scale_y))
            else:
                raw_x = int(round(float(box.get("x", 0))))
                raw_y = int(round(float(box.get("y", 0))))
                raw_w = int(round(float(box.get("w", iw - raw_x))))
                raw_h = int(round(float(box.get("h", ih - raw_y))))
            min_edge_x = min(16, iw)
            min_edge_y = min(16, ih)
            x = max(0, min(iw - min_edge_x, raw_x))
            y = max(0, min(ih - min_edge_y, raw_y))
            cw = max(min_edge_x, min(iw - x, raw_w))
            ch = max(min_edge_y, min(ih - y, raw_h))
            cropped = im.crop((x, y, x + cw, y + ch))
            buf = io.BytesIO()
            cropped.save(buf, format="PNG")
            raw = buf.getvalue()
        _, size, sha = vault.store_bytes(raw)
        vault.generate_thumbnail(sha, "image/png")
        new_asset = AssetModel(
            project_id=project_id,
            sha256=sha,
            size=size,
            mime="image/png",
            original_name=f"crop_{src_asset.original_name.rsplit('.', 1)[0]}.png",
            media_info={"width": cw, "height": ch, "crop_box": {"x": x, "y": y, "w": cw, "h": ch}},
            source={"origin": "non_destructive_crop", "parent_asset_id": src_asset.id, "tags": ["非破坏裁剪"], "collection": "视觉参考图"},
        )
        db.add(new_asset)
        db.flush()
        new_asset.media_info = {**(new_asset.media_info or {}), "thumb_url": f"/api/v1/assets/{new_asset.id}/thumbnail"}
        emit_event(db, "studio.image_cropped", {"source_asset_id": src_asset.id, "output_asset_id": new_asset.id, "box": {"x": x, "y": y, "w": cw, "h": ch}}, project_id=project_id)
        db.commit()
        return {
            "status": "succeeded",
            "operation": "crop",
            "source_asset_id": src_asset.id,
            "output_asset_id": new_asset.id,
            "preview_url": f"/api/v1/assets/{new_asset.id}/content",
            "preserved_original": True,
        }

    targets = list(dict.fromkeys([req.source_asset_id, *req.batch_asset_ids]))
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    state = "queued" if workers else "WAITING_DEVICE"
    base_seed = int(req.seed) if req.seed is not None else int(uuid.uuid4().int % 2_000_000_000)
    jobs_out: list[dict[str, Any]] = []
    for idx, aid in enumerate(targets):
        in_assets = [aid]
        if req.mask_asset_id:
            in_assets.append(req.mask_asset_id)
        edit_cap = "enhance.video" if req.operation == "upscale" else "image.edit"
        edit_res = resolve_capability_engine_or_422(edit_cap, project_settings=proj.settings)
        params = {
            **(edit_res["engine_spec"].get("default_params") or {}),
            "edit_mode": req.operation,
            "prompt": req.prompt,
            "negative_prompt": req.negative_prompt,
            "denoise": req.denoise,
            "seed": base_seed + idx,
            "protect_unmasked": req.protect_unmasked,
            "outpaint_pad": req.outpaint_pad,
            "conversation_turn": req.conversation_turn,
            "parent_asset_id": aid,
            "mask_asset_id": req.mask_asset_id,
            "shot_id": req.shot_id,
            "engine_spec": edit_res["engine_spec"],
        }
        job = JobModel(
            project_id=project_id,
            kind="enhance.video" if req.operation == "upscale" else "image.generate",
            input_digest=canonical_sha256(params),
            input_assets=in_assets,
            model_ids=edit_res["model_ids"],
            seed=base_seed + idx,
            params=params,
            budget={"gpu_seconds": 120, "retries": 2},
            state=state,
            wait_reason=None if state == "queued" else "等待 50 系算力机上线执行图像编辑",
            idempotency_key=f"imgedit-{project_id}-{uuid.uuid4().hex[:10]}",
        )
        db.add(job)
        db.flush()
        jobs_out.append({"job_id": job.id, "source_asset_id": aid, "state": job.state, "operation": req.operation})
    emit_event(db, "studio.image_edit_queued", {"operation": req.operation, "count": len(jobs_out), "has_mask": bool(req.mask_asset_id)}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "operation": req.operation, "queued_count": len(jobs_out), "jobs": jobs_out}


# 3. Unified Video Studio Generation (MiniMax H3 Sync AV/Ref2VA, Wan 2.2, WanGP, Camera, Motion Track, Presets) (A06-01..21, A08, A27-08)
class VideoStudioGenReq(BaseModel):
    prompt: str
    engine: str = "auto"  # auto | minimax_h3 | wan2.2 | wangp
    sync_audio: bool = False
    aspect: str = "16:9"
    resolution: str = "draft"  # Studio default: draft (640x384 fast gen -> post upscale) | 480p | direct_hd | 1080p
    post_upscale_on_export: bool = True
    duration_seconds: float = 5.0
    fps: float = 16.0
    batch_count: int = 1
    seed: int | None = None
    quality_tier: str = "fast"  # fast (studio draft default) | quality (direct HD)
    first_frame_asset_id: str | None = None
    last_frame_asset_id: str | None = None
    keyframe_asset_ids: list[str] = Field(default_factory=list)  # >2 multi-keyframe anchors (A06-07)
    control_signal_type: str | None = None  # motion_track | canny_edge | depth_proxy | pose_silhouette (A28-07)
    control_signal_asset_id: str | None = None
    reference_pack_ids: list[str] = Field(default_factory=list)
    ref_asset_ids: list[str] = Field(default_factory=list)
    camera: dict[str, Any] = Field(default_factory=dict)
    motion_track_coords: list[dict[str, Any]] = Field(default_factory=list)
    shot_id: str | None = None


@router.post("/projects/{project_id}/videos/generate")
def studio_generate_videos(project_id: str, req: VideoStudioGenReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    mentions = resolve_mentions_in_prompt(db, project_id, req.prompt)
    pack_assets, pack_notes, ref_weights, ref_roles = _resolve_pack_assets(db, req.reference_pack_ids)
    input_assets: list[str] = []
    if req.first_frame_asset_id:
        input_assets.append(req.first_frame_asset_id)
    if req.last_frame_asset_id:
        input_assets.append(req.last_frame_asset_id)
    for aid in [*req.keyframe_asset_ids, *([req.control_signal_asset_id] if req.control_signal_asset_id else []), *req.ref_asset_ids, *pack_assets, *mentions["resolved_asset_ids"]]:
        if aid and aid not in input_assets:
            input_assets.append(aid)

    w, h = _dims_from_aspect(req.aspect, req.resolution)
    override_vid = None
    if req.sync_audio or req.engine == "minimax_h3":
        override_vid = "minimax-h3-nvfp4"
    elif req.engine == "wangp":
        override_vid = "wangp-wan2.2-i2v"
    elif req.engine == "wan2.2":
        override_vid = "wan-2.2-14b-nvfp4-lightx2v"
    elif req.engine not in {"", "auto"}:
        override_vid = req.engine
    vid_res = resolve_capability_engine_or_422("video.generate", override_id=override_vid, project_settings=proj.settings)
    spec_default_params = dict(vid_res["engine_spec"].get("default_params") or {})
    spec_default_engine = str(spec_default_params.get("engine") or "").strip()
    if req.sync_audio or req.engine == "minimax_h3" or vid_res["model_id"] == "minimax-h3-nvfp4":
        effective_engine = "minimax_h3"
    elif spec_default_engine:
        effective_engine = spec_default_engine
    elif req.engine not in {"", "auto"}:
        effective_engine = req.engine
    else:
        effective_engine = str(vid_res["model_id"])
    requested_model_id = str(vid_res["model_id"]) if req.engine in {"", "auto"} else str(req.engine)
    full_prompt = req.prompt + (f" | {' ; '.join(pack_notes)}" if pack_notes else "")
    vid_pool = str(vid_res["engine_spec"].get("pool") or "video")
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == vid_pool, WorkerModel.health == "online")).all()
    state = "queued" if workers else "WAITING_DEVICE"
    frames = max(17, ((int(round(req.duration_seconds * req.fps)) - 1) // 4) * 4 + 1)
    base_seed = int(req.seed) if req.seed is not None else int(uuid.uuid4().int % 2_000_000_000)

    jobs_out: list[dict[str, Any]] = []
    for i in range(max(1, min(4, int(req.batch_count)))):
        s_i = base_seed + i
        params = {
            **spec_default_params,
            "prompt": full_prompt,
            "engine": effective_engine,
            "requested_model_id": requested_model_id,
            "sync_audio": req.sync_audio or effective_engine == "minimax_h3",
            "character_ref": bool(req.reference_pack_ids or mentions["reference_packs"]),
            "width": w,
            "height": h,
            "generation_resolution": req.resolution,
            "post_upscale_on_export": req.post_upscale_on_export,
            "frames": frames,
            "fps": 24.0 if effective_engine == "minimax_h3" else req.fps,
            "target_duration_seconds": req.duration_seconds,
            "seed": s_i,
            "quality_tier": req.quality_tier,
            "camera": req.camera,
            "motion_track_coords": req.motion_track_coords,
            "first_frame_asset_id": req.first_frame_asset_id,
            "last_frame_asset_id": req.last_frame_asset_id,
            "keyframe_asset_ids": req.keyframe_asset_ids,
            "ref_weights": ref_weights,
            "ref_roles": ref_roles,
            "control_signal_type": req.control_signal_type,
            "control_signal_asset_id": req.control_signal_asset_id,
            "shot_id": req.shot_id,
            "engine_spec": vid_res["engine_spec"],
        }
        job = JobModel(
            project_id=project_id,
            kind="video.generate",
            input_digest=canonical_sha256(params),
            input_assets=input_assets,
            model_ids=vid_res["model_ids"],
            seed=s_i,
            params=params,
            budget={"gpu_seconds": 360, "retries": 2},
            state=state,
            wait_reason=None if state == "queued" else "等待 6×16GB RTX 50 系算力机上线执行视频生成",
            idempotency_key=f"vid-{project_id}-{uuid.uuid4().hex[:10]}",
        )
        db.add(job)
        db.flush()
        if req.shot_id:
            db.add(TakeModel(shot_id=req.shot_id, job_id=job.id, input_digest=job.input_digest, params=params, actual_seed=s_i, model_lock_ids=job.model_ids))
        jobs_out.append({"job_id": job.id, "seed": s_i, "engine": effective_engine, "state": job.state})
    kf_cap = 5 if effective_engine == "minimax_h3" else 2
    kf_warning = f"当前引擎 `{effective_engine}` 最多支持 {kf_cap} 个时序关键帧，收到 {len(req.keyframe_asset_ids)} 个" if len(req.keyframe_asset_ids) > kf_cap else None
    emit_event(db, "studio.videos_queued", {"count": len(jobs_out), "engine": effective_engine, "sync_audio": req.sync_audio}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "engine": effective_engine, "queued_count": len(jobs_out), "ref_weights": ref_weights, "keyframe_capacity_warning": kf_warning, "jobs": jobs_out}


# 4. Unified Video Edit Studio (Localized Retake, MiniMaxRemover Object Removal, Motion Transfer, Text Replace, Batch) (A07-01..22)
class VideoStudioEditReq(BaseModel):
    edit_mode: str = "retake_range"  # retake_range | remove_object | replace_object | replace_bg | motion_transfer | replace_text | lighting_weather | style_transfer
    source_video_asset_id: str
    mask_asset_id: str | None = None
    drive_video_asset_id: str | None = None
    ref_image_asset_id: str | None = None
    prompt: str = ""
    replacement_text: str | None = None
    edit_start_s: float = 0.0
    edit_end_s: float = 2.0
    bbox: dict[str, float | int] | None = None
    mask_keyframes: list[dict[str, Any]] = Field(default_factory=list)  # per-timestamp occlusion corrections (A28-06)
    feather_sigma: int = 8
    batch_video_asset_ids: list[str] = Field(default_factory=list)
    conversation_turn: int = 1
    session_id: str | None = None
    shot_id: str | None = None


@router.post("/projects/{project_id}/videos/edit")
def studio_edit_video(project_id: str, req: VideoStudioEditReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    if not db.get(AssetModel, req.source_video_asset_id):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "源视频素材不存在"})

    targets = list(dict.fromkeys([req.source_video_asset_id, *req.batch_video_asset_ids]))
    workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
    state = "queued" if workers else "WAITING_DEVICE"
    jobs_out: list[dict[str, Any]] = []
    for vid_id in targets:
        in_assets = [vid_id]
        for extra in (req.mask_asset_id, req.drive_video_asset_id, req.ref_image_asset_id):
            if extra and extra not in in_assets:
                in_assets.append(extra)
        retake_res = resolve_capability_engine_or_422("video.retake", project_settings=proj.settings)
        params = {
            **(retake_res["engine_spec"].get("default_params") or {}),
            "edit_mode": req.edit_mode,
            "prompt": req.prompt,
            "replacement_text": req.replacement_text,
            "edit_start_s": req.edit_start_s,
            "edit_end_s": req.edit_end_s,
            "bbox": req.bbox,
            "mask_keyframes": req.mask_keyframes,
            "feather_sigma": req.feather_sigma,
            "conversation_turn": req.conversation_turn,
            "session_id": req.session_id,
            "source_video_asset_id": vid_id,
            "mask_asset_id": req.mask_asset_id,
            "drive_video_asset_id": req.drive_video_asset_id,
            "ref_image_asset_id": req.ref_image_asset_id,
            "shot_id": req.shot_id,
            "engine_spec": retake_res["engine_spec"],
        }
        job = JobModel(
            project_id=project_id,
            kind="video.retake",
            input_digest=canonical_sha256(params),
            input_assets=in_assets,
            model_ids=retake_res["model_ids"],
            seed=int(uuid.uuid4().int % 2_000_000_000),
            params=params,
            budget={"gpu_seconds": 300, "retries": 2},
            state=state,
            wait_reason=None if state == "queued" else "等待 50 系算力机上线执行视频局部编辑",
            idempotency_key=f"videdit-{project_id}-{uuid.uuid4().hex[:10]}",
        )
        db.add(job)
        db.flush()
        jobs_out.append({"job_id": job.id, "source_video_asset_id": vid_id, "edit_mode": req.edit_mode, "state": job.state})
    emit_event(db, "studio.video_edit_queued", {"edit_mode": req.edit_mode, "count": len(jobs_out)}, project_id=project_id)
    db.commit()
    return {"project_id": project_id, "edit_mode": req.edit_mode, "queued_count": len(jobs_out), "jobs": jobs_out}


# 5. Parameter Presets Save & Reuse (A04-13, A06-21, A21-22)
class CreationPresetReq(BaseModel):
    name: str
    kind: str = "video"  # image | video
    config: dict[str, Any] = Field(default_factory=dict)


@router.get("/projects/{project_id}/presets")
def list_creation_presets(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    presets = list((proj.settings or {}).get("creation_presets") or [])
    return {"items": presets, "total": len(presets)}


@router.post("/projects/{project_id}/presets")
def save_creation_preset(project_id: str, req: CreationPresetReq, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    s = dict(proj.settings or {})
    presets = [p for p in (s.get("creation_presets") or []) if p.get("name") != req.name]
    entry = {"id": f"pre-{uuid.uuid4().hex[:8]}", "name": req.name.strip() or "自定义预设", "kind": req.kind, "config": req.config}
    presets.insert(0, entry)
    s["creation_presets"] = presets[:30]
    proj.settings = s
    record_revision(db, proj, "project.save_preset", {"name": entry["name"], "kind": req.kind})
    db.commit()
    return entry


# 6. Multi-Turn Conversational Image & Video Edit Sessions (A05-22, A07-18)
class MediaEditTurnReq(BaseModel):
    media_kind: str = "image"  # image | video
    session_id: str | None = None
    source_asset_id: str | None = None
    reset_to_root: bool = False
    operation: str = "natural_edit"
    instruction: str
    mask_asset_id: str | None = None
    mask_keyframes: list[dict[str, Any]] = Field(default_factory=list)
    edit_start_s: float = 0.0
    edit_end_s: float = 2.0
    shot_id: str | None = None


@router.get("/projects/{project_id}/media-sessions")
def list_media_edit_sessions(project_id: str, db: Session = Depends(get_db)):
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    sessions = list((proj.settings or {}).get("media_edit_sessions") or [])
    return {"items": sessions, "total": len(sessions)}


@router.post("/projects/{project_id}/media-sessions/turn")
def submit_conversational_media_turn(project_id: str, req: MediaEditTurnReq, db: Session = Depends(get_db)):
    """Execute one turn of multi-turn conversational image or video editing, chaining from prior succeeded output by default (A05-22, A07-18)."""
    proj = db.get(ProjectModel, project_id)
    if not proj:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    s = copy.deepcopy(proj.settings or {})
    sessions: list[dict[str, Any]] = list(s.get("media_edit_sessions") or [])
    sid = req.session_id or f"msess-{uuid.uuid4().hex[:8]}"
    sess = next((x for x in sessions if x.get("id") == sid), None)
    if sess is None:
        if not req.source_asset_id:
            raise HTTPException(status_code=422, detail={"code": "missing_source", "message": "首次多轮编辑必须指定 source_asset_id"})
        sess = {"id": sid, "media_kind": req.media_kind, "root_asset_id": req.source_asset_id, "turns": []}
        sessions.insert(0, sess)
    turn_no = len(sess["turns"]) + 1
    chained_from_turn: int | None = None
    effective_source = req.source_asset_id or str(sess.get("root_asset_id") or "")
    if not req.reset_to_root and sess["turns"] and (not req.source_asset_id or req.source_asset_id == sess.get("root_asset_id")):
        for prev in reversed(sess["turns"]):
            pjid = prev.get("job_id")
            if pjid and (pjob := db.get(JobModel, str(pjid))) is not None and pjob.state == "succeeded" and pjob.outputs:
                p_outs = pjob.outputs if isinstance(pjob.outputs, list) else (pjob.outputs.get("output_asset_ids") if isinstance(pjob.outputs, dict) else [])
                if p_outs:
                    effective_source = str(p_outs[0])
                    chained_from_turn = int(prev.get("turn") or 0)
                    break
    if not effective_source:
        raise HTTPException(status_code=422, detail={"code": "missing_source", "message": "未解析到有效编辑源素材"})
    history_prompt = " -> ".join([str(t.get("instruction", "")) for t in sess["turns"][-3:]] + [req.instruction])

    if req.media_kind == "video":
        res = studio_edit_video(
            project_id,
            VideoStudioEditReq(
                edit_mode=req.operation,
                source_video_asset_id=effective_source,
                mask_asset_id=req.mask_asset_id,
                mask_keyframes=req.mask_keyframes,
                prompt=history_prompt,
                edit_start_s=req.edit_start_s,
                edit_end_s=req.edit_end_s,
                conversation_turn=turn_no,
                session_id=sid,
                shot_id=req.shot_id,
            ),
            db,
        )
    else:
        res = studio_edit_image(
            project_id,
            ImageStudioEditReq(
                operation=req.operation,
                source_asset_id=effective_source,
                mask_asset_id=req.mask_asset_id,
                prompt=history_prompt,
                conversation_turn=turn_no,
                shot_id=req.shot_id,
            ),
            db,
        )
    turn_rec = {
        "turn": turn_no,
        "instruction": req.instruction,
        "operation": req.operation,
        "source_asset_id": effective_source,
        "requested_source_asset_id": req.source_asset_id,
        "shot_id": req.shot_id,
        "chained_from_turn": chained_from_turn,
        "job_id": (res.get("jobs") or [{}])[0].get("job_id") if isinstance(res, dict) else None,
    }
    sess["turns"] = [*sess["turns"], turn_rec]
    s["media_edit_sessions"] = sessions[:30]
    proj.settings = s
    flag_modified(proj, "settings")
    db.commit()
    return {"session": sess, "turn": turn_rec, "dispatch": res}


# 7. Control Signal Extraction (Canny / Depth Proxy / Pose Silhouette) & Optical-Flow Motion Smoothness Compare (A28-07, A28-08)
class ControlSignalReq(BaseModel):
    source_asset_id: str
    signal_type: str = "canny_edge"  # canny_edge | depth_proxy | pose_silhouette


@router.post("/projects/{project_id}/control-signals/extract")
def extract_control_signal(project_id: str, req: ControlSignalReq, db: Session = Depends(get_db)):
    from adapters.motion_qc import extract_control_signal_png

    src = db.get(AssetModel, req.source_asset_id)
    if not src:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "源素材不存在"})
    vault = _vault()
    p = vault.object_path(src.sha256)
    if not p.is_file():
        raise HTTPException(status_code=422, detail={"code": "missing_file", "message": "源文件尚未落盘"})
    png_bytes, meta = extract_control_signal_png(p, req.signal_type)
    _, sz, sha = vault.store_bytes(png_bytes)
    vault.generate_thumbnail(sha, "image/png")
    asset = AssetModel(
        project_id=project_id,
        sha256=sha,
        size=sz,
        mime="image/png",
        original_name=f"ctrl_{req.signal_type}_{src.original_name.rsplit('.', 1)[0]}.png",
        media_info=meta,
        source={"origin": "control_signal", "parent_asset_id": src.id, "signal_type": req.signal_type, "tags": ["控制信号", req.signal_type], "collection": "控制信号"},
    )
    db.add(asset)
    db.flush()
    asset.media_info = {**meta, "thumb_url": f"/api/v1/assets/{asset.id}/thumbnail"}
    db.commit()
    return {"asset_id": asset.id, "preview_url": f"/api/v1/assets/{asset.id}/content", "meta": meta}


class MotionCompareReq(BaseModel):
    video_asset_ids: list[str]


@router.post("/projects/{project_id}/qc/motion-compare")
def compare_videos_motion_smoothness(project_id: str, req: MotionCompareReq, db: Session = Depends(get_db)):
    """Compare real Farneback optical-flow smoothness, jitter & flicker across candidate video takes (A28-08)."""
    from adapters.motion_qc import analyze_video_motion_smoothness

    vault = _vault()
    ranked: list[dict[str, Any]] = []
    for aid in req.video_asset_ids[:8]:
        a = db.get(AssetModel, aid)
        if not a:
            continue
        p = vault.object_path(a.sha256)
        if not p.is_file():
            continue
        metrics = analyze_video_motion_smoothness(p)
        ranked.append({"asset_id": a.id, "original_name": a.original_name, **metrics})
    ranked.sort(key=lambda x: float(x.get("smoothness_score", 0.0)), reverse=True)
    return {
        "project_id": project_id,
        "recommended_asset_id": ranked[0]["asset_id"] if ranked else None,
        "candidates": ranked,
    }


@router.get("/audio/dictation-status")
def voice_dictation_status(db: Session = Depends(get_db)):
    """Report real available local/cloud speech-to-text backends for microphone dictation."""
    from adapters.voice_dictation import get_dictation_capabilities

    return get_dictation_capabilities(db)


@router.post("/audio/transcribe")
async def voice_dictation_transcribe(
    file: UploadFile = File(...),
    language: str = Form("zh"),
    db: Session = Depends(get_db),
):
    """Transcribe recorded studio microphone voice notes via locked faster-whisper or connected AI."""
    from adapters.voice_dictation import transcribe_voice_audio

    raw = await file.read()
    if not raw:
        raise HTTPException(status_code=400, detail={"code": "empty_audio", "message": "未收到有效音频内容"})
    return transcribe_voice_audio(
        audio_bytes=raw,
        filename=file.filename or "dictation.webm",
        mime=file.content_type or "audio/webm",
        language=language,
        db=db,
    )
