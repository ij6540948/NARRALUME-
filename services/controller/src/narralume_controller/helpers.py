"""Shared controller helpers: idempotency, revision guards, SSE events, domain schema validation."""
from __future__ import annotations

import hashlib
import json
import uuid
from datetime import datetime, timezone
from fractions import Fraction
from typing import Any

import jsonschema
from fastapi import HTTPException
from sqlalchemy.orm import Session

from .models import EventLogModel, IdempotencyModel, ProjectModel, RevisionModel, ShotModel
from .paths import find_resource


def canonical_sha256(payload: Any) -> str:
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, default=str).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()


def check_idempotency(db: Session, scope: str, key: str | None, payload: Any) -> dict[str, Any] | None:
    if not key:
        return None
    full_key = f"{scope}:{key}"
    req_hash = canonical_sha256(payload)
    existing = db.get(IdempotencyModel, full_key)
    if existing:
        if existing.request_hash != req_hash:
            raise HTTPException(
                status_code=409,
                detail={"code": "idempotency_mismatch", "message": f"idempotency_key `{key}` reused with different payload"},
            )
        return existing.response_body
    return None


def save_idempotency(db: Session, scope: str, key: str | None, payload: Any, response: dict[str, Any]) -> None:
    if not key:
        return
    full_key = f"{scope}:{key}"
    if db.get(IdempotencyModel, full_key) is None:
        db.add(
            IdempotencyModel(
                key=full_key,
                request_hash=canonical_sha256(payload),
                response_body=response,
            )
        )


def emit_event(db: Session, event_type: str, payload: dict[str, Any], project_id: str | None = None) -> EventLogModel:
    ev = EventLogModel(event_type=event_type, project_id=project_id, payload=payload)
    db.add(ev)
    db.flush()
    return ev


def load_config(name: str) -> dict[str, Any]:
    return json.loads(find_resource("config", name).read_text(encoding="utf-8"))


def project_fps(project: ProjectModel) -> Fraction:
    fps = (project.settings or {}).get("fps") or load_config("platform.json")["project_defaults"]["fps"]
    return Fraction(fps["num"], fps["den"])


def default_timeline(project: ProjectModel, shots: list[ShotModel] | None = None) -> dict[str, Any]:
    """Build single-source timeline synchronized with project shots."""
    cfg = {**load_config("platform.json")["project_defaults"], **(project.settings or {})}
    fps = project_fps(project)
    time_base = {"num": fps.denominator, "den": fps.numerator}
    v1_clips = []
    t1_clips = []
    cursor = 0
    for idx, s in enumerate(shots or [], start=1):
        dur = max(1, s.duration_frames)
        v1_clips.append(
            {
                "id": f"clip-v1-{idx}",
                "shot_id": s.id,
                "asset_id": s.ref_asset_ids[0] if s.ref_asset_ids else None,
                "label": s.title or f"镜头 {idx}",
                "timeline_start_frame": cursor,
                "timeline_duration_frames": dur,
                "source_pts": 0,
                "source_time_base": time_base,
                "speed": {"num": 1, "den": 1, "reverse": False},
                "effects": [],
                "transitions": [],
                "keyframes": [],
                "preview_url": s.preview_url,
            }
        )
        for n, line in enumerate(s.sound_cues or [], start=1):
            t1_clips.append(
                {
                    "id": f"clip-t1-{idx}-{n}",
                    "asset_id": None,
                    "label": line["text"][:28],
                    "text": line["text"],
                    "timeline_start_frame": cursor + round(line["at"] * fps),
                    "timeline_duration_frames": max(1, round(line["seconds"] * fps)),
                    "source_pts": 0,
                    "source_time_base": time_base,
                    "speed": {"num": 1, "den": 1, "reverse": False},
                    "effects": [],
                    "transitions": [],
                    "keyframes": [],
                }
            )
        cursor += dur

    data = {
        "id": f"tl-{project.id[:8]}",
        "revision_id": project.current_revision,
        "fps": {"num": fps.numerator, "den": fps.denominator},
        "audio_sample_rate": cfg["audio_sample_rate"],
        "color_config": {
            **cfg["color_config"],
            "exposure": 0.0,
            "contrast": 0.0,
            "highlights": 0.0,
            "shadows": 0.0,
            "saturation": 0.0,
        },
        "markers": [],
        "tracks": [
            {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": []},
            {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": v1_clips},
            {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": t1_clips},
            {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "locked": False, "muted": False, "clips": []},
            {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": []},
        ],
    }
    data["render_hash"] = canonical_sha256(data)
    return data


def record_revision(db: Session, project: ProjectModel, command: str, delta: dict[str, Any], author_id: str = "creator") -> RevisionModel:
    parent = project.current_revision
    new_rev_id = str(uuid.uuid4())
    project.current_revision = new_rev_id
    project.updated_at = datetime.now(timezone.utc)
    snapshot = {
        "title": project.title,
        "prompt": project.prompt,
        "active_mode": project.active_mode,
        "guided_step": project.guided_step,
        "settings": project.settings,
        "script_data": project.script_data,
        "timeline_data": project.timeline_data,
    }
    rev = RevisionModel(
        id=new_rev_id,
        project_id=project.id,
        parent_id=parent,
        author_id=author_id,
        command=command,
        delta=delta,
        snapshot=snapshot,
        digest=canonical_sha256(snapshot),
    )
    db.add(rev)
    db.flush()
    return rev


def assert_expected_revision(project: ProjectModel, expected_revision: str | None) -> None:
    if expected_revision and expected_revision != project.current_revision:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "revision_conflict",
                "message": "项目版本已更新，请刷新后重试",
                "expected_revision": expected_revision,
                "current_revision": project.current_revision,
            },
        )


def _load_domain_schema() -> dict[str, Any]:
    from .paths import find_spec_file

    cand = find_spec_file("验收基线", "specialist", "domain.schema.json")
    if cand and cand.is_file():
        return json.loads(cand.read_text(encoding="utf-8"))
    return {"$defs": {}}


_DOMAIN_SCHEMA = _load_domain_schema()


def validate_domain_def(def_name: str, instance: dict[str, Any]) -> list[str]:
    """Validate an instance against spec/验收基线/specialist/domain.schema.json $defs."""
    if def_name not in _DOMAIN_SCHEMA.get("$defs", {}):
        return [f"unknown schema definition: {def_name}"]
    schema = {"$schema": _DOMAIN_SCHEMA.get("$schema"), "$defs": _DOMAIN_SCHEMA["$defs"], "$ref": f"#/$defs/{def_name}"}
    validator = jsonschema.Draft202012Validator(schema)
    return [f"{'.'.join(str(p) for p in err.path) or '<root>'}: {err.message}" for err in validator.iter_errors(instance)]
