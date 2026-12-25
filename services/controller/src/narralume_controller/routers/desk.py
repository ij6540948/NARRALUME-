"""项目墙和全站搜索：复制、放进回收站、恢复、彻底删除、归到系列、换封面，以及一处搜遍项目、镜头、素材、造型。"""
from __future__ import annotations

import json
import random
import re
import shutil
import tempfile
import uuid
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any

from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from sqlalchemy import String, cast, delete, desc, or_, select, update
from sqlalchemy.orm import Session

from adapters.project_bundle import export_project_bundle, import_project_bundle

from .. import casting, lineage, production, scheduling, series_ledger, toolbox
from ..config import settings
from ..db import get_db
from ..helpers import load_config, record_revision
from ..models import (
    AssetModel,
    Base,
    CastModel,
    CharacterBibleModel,
    JobModel,
    ProjectModel,
    SeriesModel,
    ShotModel,
    TakeModel,
    ToolboxItemModel,
    WorkflowRunModel,
)
from .core_v1 import _serialize_job, _serialize_project, _stop_run, reported

router = APIRouter(prefix="/api/v1", tags=["desk"])
DbSession = Annotated[Session, Depends(get_db)]


DESK = "desk"


def _kinds() -> list[dict[str, Any]]:
    """视频类的清晰度只写用哪几档，数值和项目里选的是同一份。"""
    shared = {s["id"]: s["megapixels"] for s in load_config("platform.json")["shot_sizes"]}
    return [{**k, "sizes": {name: shared[name] for name in k["shot_sizes"]}} if "shot_sizes" in k else k for k in load_config("quick.json")["kinds"]]


@router.get("/make/options")
def make_options():
    quick = load_config("quick.json")
    return {
        "kinds": _kinds(),
        "looks": [{"id": x["id"], "name": x["name"]} for x in casting.looks()],
        "camera_presets": list(quick.get("camera_presets") or []),
        "style_presets": list(quick.get("style_presets") or []),
    }


class MakeReq(BaseModel):
    kind: str
    text: str = Field(min_length=1, max_length=100_000)
    negative: str = ""
    say: str = ""
    lyrics: str = ""
    ratio: str = Field(default="", pattern=r"^(\d{1,2}:\d{1,2})?$")  # 不写就用设置里的默认画幅
    size: str = ""
    fps: int | None = Field(default=None, ge=1, le=240)
    seconds: float | None = Field(default=None, gt=0)
    length: str = ""  # 多图连片每一段的长短，选的是哪一档
    count: int = Field(default=1, ge=1)
    asset_ids: list[str] = Field(default_factory=list)
    look: str = ""  # 画风
    camera_preset: str = ""
    style_preset: str = ""
    replace_target: str = ""
    mask_subject: str = ""
    preserve_unmasked_pixels: bool | None = None
    edge_feather_px: int | None = Field(default=None, ge=0, le=256)
    keyframe_role: str = ""
    seed: int | None = Field(default=None, ge=0, le=2**31 - 1)
    choice: dict[str, Any] | None = None  # 照以前存下来的模型和工作流做；不写就用现在选的


def _used(kind: dict[str, Any], files: list[str]) -> str:
    return kind.get("with_files", kind["capability"]) if files else kind["capability"]


def _still_there(db: Session, capability: str, picked: dict[str, Any], files: list[str]) -> None:
    """照旧的做法再做之前，先看当时用的东西还在不在；缺什么说什么，不悄悄换别的。"""
    gone = ["参考素材"] if any(db.get(AssetModel, a) is None for a in files) else []
    for key, name in (("workflow", "工作流"), ("prompt", "提示词")):
        item = db.get(ToolboxItemModel, picked[key]) if picked.get(key) else None
        if picked.get(key) and (item is None or picked.get("workflow_version", 0) >= len(item.versions) and key == "workflow"):
            gone.append(name)
    if any(db.get(ToolboxItemModel, x) is None for x in picked.get("loras", [])):
        gone.append("画风或人物模型")
    model, entries = picked.get("model", ""), toolbox.flows(capability)
    if model and entries and model not in {e["model"] for e in entries}:
        gone.append(f"模型“{toolbox.made_with(model)}”（停用或去掉了）")
    if gone:
        raise HTTPException(status_code=409, detail={"code": "gone", "message": f"当时用的{'、'.join(gone)}已经没有了，换一个再做"})


def _now_picked(db: Session, capability: str) -> dict[str, Any]:
    """这个环节现在的选法，连同工作流是哪一版，一起记下来。"""
    picked = toolbox.choice(db, "", capability)
    flow = db.get(ToolboxItemModel, picked["workflow"]) if picked.get("workflow") else None
    return {**picked, "workflow_version": flow.current} if flow else dict(picked)


@router.post("/make")
async def make(req: MakeReq, db: DbSession):
    """不用先建项目，直接做一张图、一段视频、一句配音或一首音乐。每一份的随机数不同，做好进我的素材。"""
    quick_cfg = load_config("quick.json")
    limits = load_config("platform.json").get("studio_limits") or {}
    kind = next((k for k in _kinds() if k["id"] == req.kind), None)
    max_count = min(int(kind["max_count"]), int(limits.get("max_batch_count", kind["max_count"]))) if kind else 0
    max_dur = float(limits.get("max_duration_seconds") or 36000)
    if kind is None or req.count > max_count or len(req.asset_ids) > kind.get("max_files", 0) or (req.seconds is not None and req.seconds > max_dur):
        raise HTTPException(status_code=422, detail={"code": "unknown_choice", "message": "没有这种做法，或者一次要的太多"})
    if kind.get("needs") and not req.asset_ids:
        raise HTTPException(status_code=422, detail={"code": "need_file", "message": kind["needs"]})
    if len(req.asset_ids) < kind.get("min_files", 0):
        raise HTTPException(status_code=422, detail={"code": "need_more_files", "message": kind["needs"]})
    if any(db.get(AssetModel, a) is None for a in req.asset_ids):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "参考素材不存在"})
    if kind.get("model"):
        _still_there(db, _used(kind, req.asset_ids), {"model": kind["model"]}, [])
    look = next((x for x in casting.looks() if x["id"] == req.look), None) if kind.get("looks") else None
    if req.look and look is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_look", "message": "没有这种画风"})
    cam_preset = next((c for c in (quick_cfg.get("camera_presets") or []) if c["id"] == req.camera_preset), None) if req.camera_preset else None
    if req.camera_preset and cam_preset is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_camera_preset", "message": f"没有这种运镜预设：{req.camera_preset}"})
    sty_preset = next((s for s in (quick_cfg.get("style_presets") or []) if s["id"] == req.style_preset), None) if req.style_preset else None
    if req.style_preset and sty_preset is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_style_preset", "message": f"没有这种视觉风格预设：{req.style_preset}"})
    if req.replace_target and kind.get("replace_targets") and req.replace_target not in kind["replace_targets"]:
        raise HTTPException(status_code=422, detail={"code": "unknown_replace_target", "message": f"不支持的替换目标：{req.replace_target}"})
    params: dict[str, Any] = {"text": req.text} if kind["capability"] == "audio.tts" else {"prompt": req.text}
    extra = {
        "negative_prompt": req.negative if kind.get("negative") else "",
        "control": req.say,
        "lyrics": req.lyrics,
        "duration_s": req.seconds if "seconds" in kind else None,
        "subject": req.mask_subject or None,
        "keyframe_role": req.keyframe_role or None,
        "replace_target": (req.replace_target or (kind["replace_targets"][0] if kind.get("replace_targets") else "")) or None,
    }
    params |= {k: v for k, v in extra.items() if v}
    if kind.get("supports_mask_preserve"):
        f_min, f_max = (kind.get("edge_feather_px_range") or [0, 128])[:2]
        feather_px = int(kind.get("edge_feather_px_default", 16) if req.edge_feather_px is None else req.edge_feather_px)
        if feather_px < int(f_min) or feather_px > int(f_max):
            raise HTTPException(status_code=422, detail={"code": "invalid_edge_feather", "message": f"边缘羽化像素必须在 {f_min} 到 {f_max} 之间"})
        preserve = bool(kind.get("preserve_unmasked_pixels_default", True) if req.preserve_unmasked_pixels is None else req.preserve_unmasked_pixels)
        params |= {
            "preserve_unmasked_pixels": preserve,
            "edge_feather_px": feather_px,
            "source_asset_immutable": True,
        }
        if preserve:
            params["mask_composite"] = {
                "node_pack": "ComfyUI-Inpaint-CropAndStitch",
                "crop_node": "InpaintCropImproved",
                "stitch_node": "InpaintStitchImproved",
                "mask_blend_pixels": feather_px,
                "preserve_unmasked_pixels": True,
                "source_asset_immutable": True,
            }
    prompt_clauses: list[str] = []
    if look:
        prompt_clauses.append(look["scene"])
    if cam_preset:
        params |= {"camera_preset": cam_preset["id"], "camera_motion": cam_preset["motion"]}
        if cam_preset.get("prompt_clause"):
            prompt_clauses.append(cam_preset["prompt_clause"])
    if sty_preset:
        params["style_preset"] = sty_preset["id"]
        if sty_preset.get("prompt_clause"):
            prompt_clauses.append(sty_preset["prompt_clause"])
    if prompt_clauses and "prompt" in params:
        params |= {"original_prompt": req.text, "prompt": "\n\n".join([req.text, *prompt_clauses])}
    if "lengths" in kind:
        if req.length not in kind["lengths"]:
            raise HTTPException(status_code=422, detail={"code": "unknown_choice", "message": "没有这一档长短"})
        params["length"] = kind["lengths"][req.length]
    if "sizes" in kind:
        params |= production.frame(req.ratio or production.load_config("platform.json")["project_defaults"]["aspect"], kind["sizes"].get(req.size) or next(iter(kind["sizes"].values())))
    capability, files = _used(kind, req.asset_ids), req.asset_ids
    wf_entries = toolbox.flows(capability)
    if wf_entries and wf_entries[0].get("custom_nodes"):
        params["custom_nodes"] = list(wf_entries[0]["custom_nodes"])
    if req.fps is not None:
        valid_fps = {round(o["num"] / o["den"]) for o in load_config("platform.json").get("fps_options") or []}
        if valid_fps and req.fps not in valid_fps:
            raise HTTPException(status_code=422, detail={"code": "unknown_fps", "message": f"不支持的帧率：{req.fps} fps"})
        params["fps"] = req.fps
    scheduling.validate_resolution_for_hardware(capability, params, [kind.get("model", "default")])
    picked = req.choice if req.choice is not None else _now_picked(db, capability)
    if req.choice is not None:
        _still_there(db, capability, picked, files)
    asked = {**req.model_dump(exclude={"count", "choice"}), "choice": picked}
    if "then" in kind:  # 先配音，配好了接着拿这张照片出片
        params, files = params | {"photo": req.asset_ids[0]}, []
    jobs = [
        production.add_job(
            db,
            DESK,
            capability,
            {
                **params,
                "seed": (req.seed + i) % (2**31) if req.seed is not None else random.randrange(2**31),
                "made": req.kind,
                "asked": asked,
            },
            asset_ids=files,
            model_ids=[kind.get("model", "default")],
            kept=picked,
        )
        for i in range(req.count)
    ]
    db.commit()
    for job in jobs:
        await production.launch_job(db, job)
    return {"items": [_serialize_job(j) for j in jobs]}


@router.get("/make")
def made(db: DbSession, limit: int = 500):
    jobs = db.scalars(select(JobModel).where(JobModel.project_id == DESK, JobModel.params["made"].as_string().is_not(None), JobModel.state != "cancelled").order_by(desc(JobModel.created_at)).limit(max(1, min(limit, 200))))
    return {"items": [_serialize_job(j) for j in jobs]}


def _job(db: Session, job_id: str) -> JobModel:
    job = db.get(JobModel, job_id)
    if job is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "已经没有这一份了"})
    return job


def _model_used(job: JobModel) -> str:
    """当时真正用的模型，只认电脑交活时报的；没报就是空的，不去猜。"""
    return reported(job).get("model_used", "")


def _format_model_hash(value: Any) -> str:
    """Format blake3:, sha256:, bare hashes, or structured hash records for display."""
    if isinstance(value, dict):
        return str(value.get("hash") or value.get("sha256") or value.get("status") or "")
    return str(value or "")


@router.get("/make/{job_id}/how")
def how_it_was_made(job_id: str, db: DbSession):
    """这一份是怎么做出来的：描述、模型、设置、用到的素材，以及工作流和模型文件的校验值。"""
    job = _job(db, job_id)
    p, back = job.params or {}, reported(job)
    said = p.get("original_prompt") or p.get("prompt") or p.get("text") or ""
    flow = db.get(ToolboxItemModel, p["workflow"]["id"]) if p.get("workflow") else None
    look = next((x["name"] for x in casting.looks() if x["id"] == (p.get("asked") or {}).get("look")), "")
    rows = {
        "描述": said, "实际交给模型的描述": p.get("prompt", "") if p.get("prompt", "") != said else "", "不想出现的": p.get("negative_prompt", ""), "画风": look,
        "模型": toolbox.made_with(_model_used(job), db), "自己的工作流": f"{flow.name}，第 {p['workflow']['version'] + 1} 版" if flow else "",
        "画风和人物模型": "、".join(x.get("name") or x["filename"] for x in p.get("loras", [])),
        "尺寸": f"{p['width']}×{p['height']}" if p.get("width") else "", "帧率": f"{p['fps']} fps" if p.get("fps") else "",
        "时长": f"{p['duration_s']} 秒" if "duration_s" in p else "", **({"每段长短": p["asked"]["length"]} if "length" in p.get("asked", {}) else {}),
        **({"保留区原像素合成": "开启（原素材只读不变）" if p["preserve_unmasked_pixels"] else "关闭"} if "preserve_unmasked_pixels" in p else {}),
        **({"边缘羽化": f"{p['edge_feather_px']} px"} if "edge_feather_px" in p else {}),
        "随机数": str(p.get("seed", "")), "哪台电脑": back.get("worker_id", ""), "工作流校验值": back.get("workflow_sha", ""),
        **{f"模型文件 {k}": _format_model_hash(v) for k, v in (back.get("models") or {}).items()},
    }
    return {"id": job.id, "rows": [{"name": k, "value": v} for k, v in rows.items() if v], "asset_ids": job.input_assets or [], "asked": p.get("asked"), "outputs": job.outputs or []}


@router.post("/make/{job_id}/again")
async def make_again(job_id: str, db: DbSession):
    """原样再做一份：锁定当时的工作流快照、权重哈希、LoRA 与输入素材校验值，并标记旧产物的下游受影响。"""
    job = _job(db, job_id)
    if job.project_id != DESK:
        raise HTTPException(status_code=422, detail={"code": "not_here", "message": "片子里的镜头，到那部片子里去重拍"})
    model, bound, p, back = _model_used(job), (job.params or {}).get("workflow") or {}, job.params or {}, reported(job)
    if not model:
        raise HTTPException(status_code=409, detail={"code": "model_unrecorded", "message": "这一份没有记下当时用的模型，没法原样再做"})
    needed = [*(job.input_assets or []), *([p["photo"]] if p.get("photo") else []), *(x["asset_id"] for x in p.get("loras", []) if x.get("asset_id"))]
    snap_id = back.get("workflow_snapshot_asset_id")
    if snap_id and db.get(AssetModel, snap_id) is None:
        raise HTTPException(status_code=409, detail={"code": "gone", "message": "当时保存的工作流快照已经不存在，无法原样再做"})
    _still_there(db, job.kind, {"workflow": bound["id"], "workflow_version": bound["version"]} if bound else {"model": model.partition("@")[0]}, needed)
    input_hashes: dict[str, str] = {}
    for aid in needed:
        asset = db.get(AssetModel, aid)
        if asset is None:
            raise HTTPException(status_code=409, detail={"code": "gone", "message": "当时用的参考素材已经没有了，换一个再做"})
        prev_hash = (p.get("input_asset_hashes") or {}).get(aid)
        if prev_hash and prev_hash != asset.sha256:
            raise HTTPException(status_code=409, detail={"code": "gone", "message": "当时用的参考素材内容已变化，无法原样再做"})
        input_hashes[aid] = asset.sha256
    locked_params = dict(p)
    if wf_sha := back.get("workflow_sha"):
        locked_params["expected_workflow_sha"] = wf_sha
    if back_models := back.get("models"):
        locked_params["expected_models"] = {k: _format_model_hash(v) for k, v in back_models.items() if _format_model_hash(v) not in {"", "ambiguous", "pending_scan"}}
    if snap_id:
        locked_params["workflow_snapshot_asset_id"] = snap_id
    locked_params["input_asset_hashes"] = input_hashes
    if p.get("loras"):
        locked_params["lora_hashes"] = {x["filename"]: x["sha256"] for x in p["loras"] if x.get("filename") and x.get("sha256")}
    locked_params["regenerated_from_job_id"] = job.id
    new = production.add_job(db, DESK, job.kind, locked_params, asset_ids=job.input_assets, model_ids=[model], as_is=True)
    for old_out in job.outputs or []:
        lineage.mark_downstream_stale(db, old_out, None, reason=f"工作台任务 {job.id} 已发起原样重做", project_id=DESK)
    db.commit()
    await production.launch_job(db, new)
    return _serialize_job(new)


class PresetReq(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    asked: MakeReq


@router.get("/make/presets")
def list_presets(db: DbSession):
    return {"items": [{"id": i.id, "name": i.name, "asked": toolbox.now(i)["body"]} for i in reversed(toolbox.of_kind(db, "preset"))]}


@router.post("/make/presets")
def keep_preset(req: PresetReq, db: DbSession):
    """把现在填的存成常用做法，连同当时选的模型和工作流版本。"""
    kind = next((k for k in _kinds() if k["id"] == req.asked.kind), None)
    if kind is None:
        raise HTTPException(status_code=422, detail={"code": "unknown_choice", "message": "没有这种做法"})
    capability = _used(kind, req.asked.asset_ids)
    picked = req.asked.choice if req.asked.choice is not None else _now_picked(db, capability)
    item = toolbox.add(db, capability, "preset", req.name, {**req.asked.model_dump(), "choice": picked}, "存下来")
    db.commit()
    return {"id": item.id, "name": item.name, "asked": toolbox.now(item)["body"]}


def _projects(db: Session, ids: list[str]) -> list[ProjectModel]:
    found = [p for i in dict.fromkeys(ids) if (p := db.get(ProjectModel, i))]
    if len(found) != len(set(ids)):
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "项目不存在"})
    return found


class ProjectsReq(BaseModel):
    project_ids: list[str] = Field(min_length=1, max_length=200)


class TrashReq(ProjectsReq):
    on: bool = True


@router.post("/projects/trash")
async def trash_projects(req: TrashReq, db: DbSession):
    """放进回收站或拿回来。放进去时正在做的任务都停下，作品本身一点不动。"""
    projects = _projects(db, req.project_ids)
    if req.on:
        for run in db.scalars(select(WorkflowRunModel).where(WorkflowRunModel.project_id.in_(req.project_ids), WorkflowRunModel.state.not_in(production.RUN_ENDED))).all():
            await _stop_run(db, run)
        for job in db.scalars(select(JobModel).where(JobModel.project_id.in_(req.project_ids), JobModel.state.in_(production.ACTIVE_JOB_STATES))).all():
            await production.cancel_job(db, job, "项目放进了回收站")
    for p in projects:
        rest = {k: v for k, v in (p.settings or {}).items() if k != "trashed_at"}
        p.settings = {**rest, "trashed_at": datetime.now(UTC).isoformat()} if req.on else rest
    db.commit()
    return {"project_ids": req.project_ids, "trashed": req.on}


@router.post("/projects/purge")
def purge_projects(req: ProjectsReq, db: DbSession):
    """彻底删掉回收站里的项目。素材文件留在素材库里。"""
    projects = _projects(db, req.project_ids)
    if any("trashed_at" not in (p.settings or {}) for p in projects):
        raise HTTPException(status_code=409, detail={"code": "not_in_trash", "message": "要先放进回收站，才能彻底删掉"})
    shots = select(ShotModel.id).where(ShotModel.project_id.in_(req.project_ids))
    db.execute(delete(TakeModel).where(TakeModel.shot_id.in_(shots)).execution_options(synchronize_session=False))
    db.execute(update(AssetModel).where(AssetModel.project_id.in_(req.project_ids)).values(project_id=None).execution_options(synchronize_session=False))
    for table in reversed(Base.metadata.sorted_tables):
        if "project_id" in table.c and table is not AssetModel.__table__:
            db.execute(table.delete().where(table.c.project_id.in_(req.project_ids)))
    db.execute(delete(ProjectModel).where(ProjectModel.id.in_(req.project_ids)).execution_options(synchronize_session=False))
    db.commit()
    return {"deleted": req.project_ids}


@router.post("/projects/{project_id}/duplicate")
def duplicate_project(project_id: str, db: DbSession):
    """连同剧本、分镜、画面、时间线整部复制一份，两部互不影响。"""
    old = _projects(db, [project_id])[0]
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == old.id).order_by(ShotModel.order_index)).all()
    takes = db.scalars(select(TakeModel).where(TakeModel.shot_id.in_([s.id for s in shots]))).all()
    fresh = {x.id: str(uuid.uuid4()) for x in (old, *shots, *takes)}

    def copy(row: Any, **change: Any) -> Any:
        values = {c.key: getattr(row, c.key) for c in row.__mapper__.column_attrs if c.key not in {"created_at", "updated_at"}}
        text = json.dumps({k: v for k, v in values.items() if isinstance(v, (dict, list))}, ensure_ascii=False)
        for before, after in fresh.items():
            text = text.replace(before, after)
        return type(row)(**{**values, **json.loads(text), **change})

    chars = series_ledger.series_characters(db, old)
    char_assets = [x for c in chars for x in (*(c.ref_asset_ids or []), (c.voice_profile or {}).get("asset_id")) if isinstance(x, str) and x]
    mine = [a.id for a in db.scalars(select(AssetModel).where(AssetModel.project_id == old.id))]
    kept = {k: v for k, v in (old.settings or {}).items() if k not in {"trashed_at", "film"}}
    linked = list(dict.fromkeys([*kept.get("linked_assets", []), *mine, *char_assets]))
    new = copy(old, id=fresh[old.id], title=f"{old.title}（副本）", status="in_progress", settings={**kept, "linked_assets": linked})
    db.add(new)
    db.flush()
    rows = [copy(s, id=fresh[s.id], project_id=new.id, selected_take_id=fresh.get(s.selected_take_id or "")) for s in shots]
    db.add_all([*rows, *(copy(t, id=fresh[t.id], shot_id=fresh[t.shot_id], job_id="") for t in takes)])
    for c in chars:
        db.add(CharacterBibleModel(
            id=str(uuid.uuid4()), series_id=new.series_id, project_id=new.id,
            name=c.name, role=c.role, appearance=c.appearance, costume=c.costume,
            voice_profile=json.loads(json.dumps(c.voice_profile or {})),
            ref_asset_ids=list(c.ref_asset_ids or []), lora_lock_id=c.lora_lock_id,
        ))
    written = settings.resolved_data_dir() / "director" / old.id
    if written.is_dir():
        shutil.copytree(written, written.parent / new.id)
    record_revision(db, new, "project.duplicate", {"from": old.id})
    db.commit()
    return _serialize_project(new, rows)


class ArrangeReq(ProjectsReq):
    series_id: str | None = None  # 空字符串表示从系列里拿出来
    cover_asset_id: str | None = None


@router.post("/projects/arrange")
def arrange_projects(req: ArrangeReq, db: DbSession):
    projects = _projects(db, req.project_ids)
    if req.series_id and db.get(SeriesModel, req.series_id) is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这个系列"})
    if req.cover_asset_id is not None:
        asset = db.get(AssetModel, req.cover_asset_id)
        if asset is None or not asset.mime.startswith(("image/", "video/")):
            raise HTTPException(status_code=422, detail={"code": "not_a_picture", "message": "封面要用图片或视频"})
    for p in projects:
        if req.series_id is not None:
            p.series_id = req.series_id or None
        if req.cover_asset_id is not None:
            p.cover_url = f"/api/v1/assets/{req.cover_asset_id}/content"
    db.commit()
    return {"items": [_serialize_project(p) for p in projects]}


@router.delete("/series/{series_id}")
def delete_series(series_id: str, db: DbSession):
    """只拆掉分组，里面的片子都还在。"""
    series = db.get(SeriesModel, series_id)
    if series is None:
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "没有这个系列"})
    db.execute(update(ProjectModel).where(ProjectModel.series_id == series_id).values(series_id=None).execution_options(synchronize_session=False))
    db.execute(update(CharacterBibleModel).where(CharacterBibleModel.series_id == series_id).values(series_id=None).execution_options(synchronize_session=False))
    db.delete(series)
    db.commit()
    return {"deleted": series_id}


_SAFE_BUNDLE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


@router.post("/projects/{project_id}/bundle")
def create_project_bundle(project_id: str, db: DbSession):
    """导出单项目离线包 (.narralume.zip)：包含清单、分镜、版本历史、时间线与全部媒体。"""
    proj = _projects(db, [project_id])[0]
    bundle_id = uuid.uuid4().hex
    out = production.vault().exports_dir / "bundles" / f"{bundle_id}.narralume.zip"
    manifest = export_project_bundle(db, project_id, production.vault(), settings.resolved_data_dir() / "director", out)
    filename = f"{production._safe_file_token(proj.title)}_{bundle_id[:8]}.narralume.zip"
    return {
        "bundle_id": bundle_id,
        "filename": filename,
        "download_url": f"/api/v1/projects/{project_id}/bundle/{bundle_id}",
        "size_bytes": out.stat().st_size,
        "manifest": manifest.model_dump(),
    }


@router.get("/projects/{project_id}/bundle/{bundle_id}")
def download_project_bundle(project_id: str, bundle_id: str, db: DbSession):
    """下载已生成的离线项目包。"""
    if not _SAFE_BUNDLE_ID.fullmatch(bundle_id):
        raise HTTPException(status_code=422, detail={"code": "invalid_bundle_id", "message": "无效的项目包编号"})
    proj = _projects(db, [project_id])[0]
    path = production.vault().exports_dir / "bundles" / f"{bundle_id}.narralume.zip"
    if not path.is_file():
        raise HTTPException(status_code=404, detail={"code": "not_found", "message": "找不到对应的离线项目包"})
    filename = f"{production._safe_file_token(proj.title)}_{bundle_id[:8]}.narralume.zip"
    return FileResponse(path, media_type="application/zip", filename=filename)


@router.post("/projects/import")
async def import_project(db: DbSession, file: UploadFile = File(...)):
    """离线导入项目包：防路径穿越、逐文件核对 SHA-256 并在单事务内恢复。"""
    with tempfile.TemporaryDirectory(prefix="narralume-import-") as tmp:
        tmp_zip = Path(tmp) / "bundle.zip"
        with tmp_zip.open("wb") as out:
            while chunk := await file.read(1024 * 1024):
                out.write(chunk)
        try:
            new_proj, new_shots, summary = import_project_bundle(
                db, tmp_zip, production.vault(), settings.resolved_data_dir() / "director"
            )
            db.commit()
        except Exception:
            db.rollback()
            raise
    return {
        **_serialize_project(new_proj, new_shots),
        "import_summary": summary,
        "imported_revisions": summary["imported_revisions"],
        "imported_assets": summary["imported_assets"],
        "reused_assets": summary["reused_assets"],
    }


def _search_tools(word_low: str, limit: int) -> list[dict[str, str]]:
    """从外置配置动态检索工作台、素材处理与工具能力，不写死工具名。"""
    items: list[dict[str, str]] = []
    seen: set[str] = set()

    def _consider(item_id: str, name: str, description: str, route: str, kind: str, extra: str = "") -> None:
        if item_id in seen or len(items) >= limit:
            return
        hay = f"{item_id}\n{name}\n{description}\n{extra}".lower()
        if word_low in hay:
            seen.add(item_id)
            items.append({"id": item_id, "name": name, "description": description, "route": route, "kind": kind})

    for k in load_config("quick.json").get("kinds") or []:
        _consider(
            f"quick:{k['id']}",
            str(k.get("name") or k["id"]),
            str(k.get("hint") or k.get("needs") or ""),
            f"/studio?kind={k['id']}",
            "quick",
            str(k.get("capability") or ""),
        )
    for grp in load_config("touchup.json").get("groups") or []:
        gname = str(grp.get("name") or "")
        for it in grp.get("items") or []:
            _consider(
                f"touchup:{it['id']}",
                str(it.get("name") or it["id"]),
                str(it.get("what") or gname),
                f"/media/library?tool={it['id']}",
                "touchup",
                f"{gname} {it.get('capability') or ''}",
            )
    tools_cfg = load_config("tools.json")
    for cap_id, entries in (tools_cfg.get("capabilities") or {}).items():
        if not isinstance(entries, list):
            continue
        for entry in entries:
            if not isinstance(entry, dict) or not entry.get("name"):
                continue
            ename = str(entry["name"])
            mode = (entry.get("when") or {}).get("mode") if isinstance(entry.get("when"), dict) else ""
            desc = f"{cap_id} ({mode})" if mode else str(cap_id)
            _consider(f"tool:{cap_id}:{ename}", ename, desc, "/settings", "capability", str(cap_id))
    return items


@router.get("/search")
def search(q: str, db: DbSession, limit: int = 8):
    """顶部搜索：SQL 下推查询项目、镜头、素材（含中英文标签）、造型与工具，禁止全表拉内存。"""
    word = q.strip()
    if not word:
        return {"projects": [], "shots": [], "assets": [], "cast": [], "tools": []}
    top, like, word_low = max(1, min(limit, 30)), f"%{word}%", word.lower()
    not_trashed_proj = ProjectModel.settings["trashed_at"].as_string().is_(None)
    projects = db.scalars(
        select(ProjectModel)
        .where(not_trashed_proj, or_(ProjectModel.title.ilike(like), ProjectModel.prompt.ilike(like)))
        .order_by(desc(ProjectModel.updated_at))
        .limit(top)
    ).all()
    shot_rows = db.execute(
        select(ShotModel, ProjectModel.title)
        .join(ProjectModel, ProjectModel.id == ShotModel.project_id)
        .where(not_trashed_proj, or_(ShotModel.title.ilike(like), ShotModel.prompt.ilike(like)))
        .order_by(desc(ShotModel.created_at))
        .limit(top)
    ).all()
    cast_rows = db.scalars(
        select(CastModel).where(CastModel.name.ilike(like)).order_by(desc(CastModel.updated_at)).limit(top)
    ).all()
    not_trashed_asset = or_(
        AssetModel.source["trashed"].as_boolean().is_(None),
        AssetModel.source["trashed"].as_boolean().is_(False),
    )
    tags_sql = cast(AssetModel.source["tags"], String)
    asset_preds = [AssetModel.original_name.ilike(like), tags_sql.ilike(like)]
    if not word.isascii():
        escaped = word.encode("unicode_escape").decode("ascii")
        asset_preds.append(tags_sql.ilike(f"%{escaped}%"))
    matched_assets = db.scalars(
        select(AssetModel)
        .where(not_trashed_asset, or_(*asset_preds))
        .order_by(desc(AssetModel.created_at))
        .limit(top)
    ).all()
    kinds = {k["id"]: k["name"] for k in load_config("cast.json")["kinds"]}
    return {
        "projects": [{"id": p.id, "title": p.title, "mode": p.active_mode, "cover_url": p.cover_url} for p in projects],
        "shots": [{"id": s.id, "title": s.title, "project_id": s.project_id, "project": proj_title, "preview_url": s.preview_url} for s, proj_title in shot_rows],
        "assets": [{"id": a.id, "name": a.original_name, "mime": a.mime, "tags": (a.source or {}).get("tags", [])} for a in matched_assets],
        "cast": [{"id": c.id, "name": c.name, "kind": c.kind, "kind_name": kinds[c.kind]} for c in cast_rows],
        "tools": _search_tools(word_low, top),
    }
