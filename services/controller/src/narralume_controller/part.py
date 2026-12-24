"""只重做其中几秒：把那几秒的首尾两帧（或那一小段）交给模型，做好后由 FFmpeg 接回原片，前后一帧不动。"""
from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path
from typing import Any

from adapters.media_engine import find_ffmpeg_binary
from fastapi import HTTPException
from sqlalchemy.orm import Session

from . import production
from .models import AssetModel, JobModel, TakeModel


def check(asset: AssetModel, part: tuple[float, float] | None, rule: dict[str, Any]) -> tuple[float, float]:
    """框的范围要在片子里，也不能太短太长。"""
    long = (asset.media_info or {}).get("duration_s") or 0
    if part is None:
        raise HTTPException(status_code=422, detail={"code": "no_part", "message": "先框住要重做的那几秒"})
    start, end = max(0.0, part[0]), min(long, part[1])
    if not rule["least"] <= round(end - start, 2) <= rule["most"]:
        raise HTTPException(status_code=422, detail={"code": "part_length", "message": f"一次重做 {rule['least']} 到 {rule['most']} 秒"})
    return round(start, 3), round(end, 3)


def cut_out(vault: Any, db: Session, asset: AssetModel, start: float, end: float, fps: int | None = None) -> AssetModel:
    """把这几秒单独存成一小段，给“只改里面的东西”和“照着片段拍”用。fps：模型要求固定帧率时写明。"""
    rate = ["-r", str(fps)] if fps else []
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "part.mp4"
        subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", "-ss", str(start), "-i", str(vault.object_path(asset.sha256)), "-t", str(end - start), *rate, "-c:v", "libx264", "-crf", "14", "-pix_fmt", "yuv420p", "-c:a", "aac", str(out)], check=True, timeout=300)
        _, size, digest = vault.store_bytes(out.read_bytes())
    piece = AssetModel(project_id=asset.project_id, sha256=digest, size=size, mime="video/mp4", media_info={"bytes": size, "duration_s": end - start, "video": (asset.media_info or {}).get("video")}, source={"origin": "touchup", "from": asset.id}, original_name=f"{Path(asset.original_name).stem} 其中几秒.mp4")
    db.add(piece)
    db.flush()
    return piece


def on_job_done(db: Session, job: JobModel) -> list[JobModel]:
    """那几秒做好了，接回原片；从镜头上做的，接好的就是新一版。"""
    part = (job.params or {}).get("part")
    if not part or not job.outputs:
        return []
    source, made = db.get(AssetModel, part["source"]), db.get(AssetModel, job.outputs[0])
    picture, seconds = source.media_info["video"], part["to"] - part["from"]
    long = made.media_info.get("duration_s") or seconds
    both = part["sound"] == "new" and source.media_info.get("audio") and made.media_info.get("audio")
    params = {
        "mode": "splice_sound" if both else "splice", "from": part["from"], "to": part["to"], "seconds": round(seconds, 3), "slower": round(seconds / long, 5), "faster": round(long / seconds, 5),
        "width": picture["width"], "height": picture["height"], "fps": picture["fps"], "touchup": "join_part", "source_asset": source.id, "title": "接回原片",
    }
    joined = production.add_job(db, job.project_id, "media.proxy", params, asset_ids=[source.id, made.id], as_is=True)
    if part.get("shot_id"):
        db.add(TakeModel(shot_id=part["shot_id"], job_id=joined.id, input_digest=joined.input_digest, params={"source": "touchup", "touchup": job.params["touchup"]}, model_lock_ids=job.model_ids))
    return [joined]
