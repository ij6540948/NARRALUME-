"""Shared controller helpers: idempotency, revision guards, SSE events, domain schema validation."""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import jsonschema
from fastapi import HTTPException
from sqlalchemy.orm import Session

from .models import EventLogModel, IdempotencyModel, ProjectModel, RevisionModel, ShotModel

_UNSAFE_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


def safe_filename_part(raw: Any, fallback: str = "item", max_len: int = 40) -> str:
    txt = _UNSAFE_FILENAME_RE.sub("_", str(raw or "")).strip(" ._-")
    txt = re.sub(r"\s+", "_", txt)
    txt = re.sub(r"_+", "_", txt)[:max_len].strip(" ._-")
    return txt or fallback


def resolve_capability_engine_or_422(capability: str, **kwargs: Any) -> dict[str, Any]:
    from adapters.capability_registry import resolve_capability_engine

    try:
        return resolve_capability_engine(capability, **kwargs)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail={"code": "capability_engine_invalid", "message": str(exc)}) from exc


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


def default_timeline(project_id: str, revision_id: str, title: str, shots: list[ShotModel] | None = None) -> dict[str, Any]:
    """Build single-source timeline synchronized with project shots."""
    v1_clips = []
    t1_clips = []
    cursor = 0
    for idx, s in enumerate(shots or [], start=1):
        dur = max(24, int(s.duration_frames or 144))
        v1_clips.append(
            {
                "id": f"clip-v1-{idx}",
                "shot_id": s.id,
                "asset_id": s.ref_asset_ids[0] if s.ref_asset_ids else f"shot-asset-{idx}",
                "label": s.title or f"镜头 {idx}",
                "timeline_start_frame": cursor,
                "timeline_duration_frames": dur,
                "source_pts": 0,
                "source_time_base": {"num": 1, "den": 24},
                "speed": {"num": 1, "den": 1, "reverse": False},
                "effects": [],
                "transitions": [],
                "keyframes": [],
                "preview_url": s.preview_url,
            }
        )
        if s.prompt:
            t1_clips.append(
                {
                    "id": f"clip-t1-{idx}",
                    "asset_id": f"sub-{idx}",
                    "label": s.prompt[:28],
                    "text": s.prompt,
                    "timeline_start_frame": cursor,
                    "timeline_duration_frames": dur,
                    "source_pts": 0,
                    "source_time_base": {"num": 1, "den": 24},
                    "speed": {"num": 1, "den": 1, "reverse": False},
                    "effects": [],
                    "transitions": [],
                    "keyframes": [],
                }
            )
        cursor += dur

    total_frames = max(cursor, 240)
    v2_clips: list[dict[str, Any]] = []
    data = {
        "id": f"tl-{project_id[:8]}",
        "revision_id": revision_id,
        "fps": {"num": 24, "den": 1},
        "audio_sample_rate": 48000,
        "color_config": {
            "ocio_profile": "ACEScg-Rec709",
            "exposure": 0.0,
            "contrast": 0.1,
            "highlights": -0.2,
            "shadows": 0.15,
            "saturation": 0.05,
        },
        "markers": [],
        "tracks": [
            {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": v2_clips},
            {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": v1_clips},
            {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": t1_clips},
            {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "locked": False, "muted": False, "clips": []},
            {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": []},
            {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "locked": False, "muted": False, "clips": []},
        ],
    }
    data["render_hash"] = canonical_sha256(data)
    return data


def record_revision(db: Session, project: ProjectModel, command: str, delta: dict[str, Any], author_id: str = "creator") -> RevisionModel:
    from sqlalchemy import select

    parent = project.current_revision
    new_rev_id = str(uuid.uuid4())
    project.current_revision = new_rev_id
    project.updated_at = datetime.now(timezone.utc)
    shots = db.scalars(select(ShotModel).where(ShotModel.project_id == project.id).order_by(ShotModel.order_index)).all()
    shots_snap = [
        {
            "id": s.id,
            "scene_id": s.scene_id,
            "order_index": s.order_index,
            "title": s.title,
            "duration_frames": s.duration_frames,
            "prompt": s.prompt,
            "negative_prompt": s.negative_prompt,
            "ref_asset_ids": list(s.ref_asset_ids or []),
            "character_states": list(s.character_states or []),
            "camera": dict(s.camera or {}),
            "selected_take_id": s.selected_take_id,
            "locked": bool(s.locked),
            "sound_cues": list(s.sound_cues or []),
            "preview_url": s.preview_url,
            "status": s.status,
        }
        for s in shots
    ]
    snapshot = {
        "title": project.title,
        "prompt": project.prompt,
        "active_mode": project.active_mode,
        "guided_step": project.guided_step,
        "settings": project.settings,
        "script_data": project.script_data,
        "timeline_data": project.timeline_data,
        "shots": shots_snap,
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


def load_cognition_role_routing() -> dict[str, str]:
    from adapters.agent_registry import _all_role_specs
    from . import config as ctrl_config

    defaults = {role: "auto" for role in _all_role_specs()}
    p = ctrl_config.settings.resolved_data_dir() / "cognition_role_routing.json"
    if p.is_file():
        try:
            saved = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(saved, dict):
                return {**defaults, **{str(k): str(v) for k, v in saved.items()}}
        except Exception:
            pass
    return defaults


def save_cognition_role_routing(updates: dict[str, str]) -> dict[str, str]:
    from . import config as ctrl_config

    merged = {**load_cognition_role_routing(), **{str(k): str(v) for k, v in updates.items()}}
    p = ctrl_config.settings.resolved_data_dir() / "cognition_role_routing.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    return merged


_COGNITION_VENDORS = ("google_gemini", "anthropic_claude", "openai_codex", "openai_compatible", "ollama")


def _extract_account_api_base(acct: Any) -> str | None:
    direct = getattr(acct, "api_base", None)
    if isinstance(direct, str) and direct.strip():
        return direct.strip()
    for attr in ("extra", "meta", "notes"):
        raw = getattr(acct, attr, None)
        if isinstance(raw, dict):
            base = raw.get("api_base") or raw.get("base_url")
            if isinstance(base, str) and base.strip():
                return base.strip()
        elif isinstance(raw, str) and raw.strip():
            s = raw.strip()
            if s.startswith("{"):
                try:
                    parsed = json.loads(s)
                    if isinstance(parsed, dict):
                        base = parsed.get("api_base") or parsed.get("base_url")
                        if isinstance(base, str) and base.strip():
                            return base.strip()
                except Exception:
                    pass
            m = re.search(r"(?:api_base|base_url)\s*[=:]\s*(https?://\S+)", s)
            if m:
                return m.group(1).strip().rstrip(",;\"'")
    cfg_dir = str(getattr(acct, "cli_config_dir", "") or "").strip()
    if cfg_dir.startswith(("http://", "https://")):
        return cfg_dir
    return None


def _account_runtime_creds(acct: Any) -> dict[str, Any]:
    from adapters.account_vault import to_runtime_credentials

    creds = dict(to_runtime_credentials(acct) or {})
    api_base = _extract_account_api_base(acct)
    if api_base:
        creds["api_base"] = api_base
    if acct.vendor in {"openai_compatible", "ollama"} and not creds.get("auth_mode"):
        creds["auth_mode"] = "api_key"
    return creds


def resolve_active_cognition_provider(db: Session, role: str | None = None) -> dict[str, Any] | None:
    """Resolve active single-subscription provider + role-preferred Multi-Account Vault + cross-vendor failover."""
    from sqlalchemy import select

    from adapters.account_vault import effective_quota_status

    from .models import AccountProfileModel, ProviderConnectionModel

    conn = db.scalar(select(ProviderConnectionModel).where(ProviderConnectionModel.active.is_(True)))
    all_accts = db.scalars(
        select(AccountProfileModel).where(
            AccountProfileModel.vendor.in_(list(_COGNITION_VENDORS)),
        )
    ).all()
    healthy_accts = [a for a in all_accts if effective_quota_status(a.quota_status, a.cooldown_until) not in {"exhausted", "cooldown"}]
    active_accts = [a for a in healthy_accts if a.is_active]

    role_pref = load_cognition_role_routing().get(role or "", "auto") if role else "auto"
    preferred_vendor = role_pref if role_pref in set(_COGNITION_VENDORS) else None

    chosen_acct = None
    if preferred_vendor:
        chosen_acct = next((a for a in active_accts if a.vendor == preferred_vendor), None) or next((a for a in healthy_accts if a.vendor == preferred_vendor), None)

    if chosen_acct is None:
        pool_cands = active_accts or healthy_accts
        for a in pool_cands:
            if conn and conn.provider_id:
                pid_low = conn.provider_id.lower()
                if ("google" in pid_low or "gemini" in pid_low) and a.vendor == "google_gemini":
                    chosen_acct = a
                    break
                if ("claude" in pid_low or "anthropic" in pid_low) and a.vendor == "anthropic_claude":
                    chosen_acct = a
                    break
                if ("ollama" in pid_low) and a.vendor == "ollama":
                    chosen_acct = a
                    break
                if ("compatible" in pid_low or "openai_compatible" in pid_low) and a.vendor == "openai_compatible":
                    chosen_acct = a
                    break
                if ("openai" in pid_low or "codex" in pid_low) and a.vendor == "openai_codex":
                    chosen_acct = a
                    break
            if chosen_acct is None:
                chosen_acct = a

    if not conn and not chosen_acct:
        return None
    out: dict[str, Any] = {
        "provider_id": chosen_acct.vendor if (preferred_vendor and chosen_acct) else (conn.provider_id if conn else (chosen_acct.vendor if chosen_acct else "")),
        "official_flow_id": chosen_acct.auth_mode if (preferred_vendor and chosen_acct) else (conn.official_flow_id if conn else (chosen_acct.auth_mode if chosen_acct else "api_key")),
        "role": role or "default",
    }
    if chosen_acct:
        out["account_credentials"] = _account_runtime_creds(chosen_acct)
        # Failover order: same-vendor healthy backups FIRST, then cross-vendor healthy subscriptions!
        same_vendor = [a for a in healthy_accts if a.id != chosen_acct.id and a.vendor == chosen_acct.vendor]
        cross_vendor = [a for a in healthy_accts if a.id != chosen_acct.id and a.vendor != chosen_acct.vendor]
        out["fallback_accounts"] = [_account_runtime_creds(s) for s in (*same_vendor, *cross_vendor)]
    return out
