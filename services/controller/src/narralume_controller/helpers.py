"""Shared controller helpers: idempotency, revision guards, SSE events, domain schema validation."""
from __future__ import annotations

import hashlib
import json
import logging
import socket
import threading
import uuid
from datetime import UTC, datetime
from fractions import Fraction
from pathlib import Path
from typing import Any

import jsonschema
import structlog
from fastapi import HTTPException
from sqlalchemy import insert, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session
from zeroconf import ServiceInfo, Zeroconf

from . import plugins, quant_policy
from .config import settings
from .models import (
    EventLogModel,
    IdempotencyModel,
    ProjectModel,
    RevisionModel,
    ShotModel,
    TakeModel,
)
from .paths import find_resource

_STRUCTLOG_CONFIGURED = False


def redact_text(text: str) -> str:
    """Delegate text redaction to the single-source quant_policy module (A26-08)."""
    return quant_policy.redact_text(text)


def strip_secrets(obj: Any) -> Any:
    """Delegate recursive secret stripping to quant_policy (A26-08 / A27-14)."""
    return quant_policy.strip_secrets(obj)


def _redact_structlog_event(_logger: Any, _method_name: str, event_dict: dict[str, Any]) -> dict[str, Any]:
    return quant_policy.redact_sensitive(event_dict)


def configure_logging() -> structlog.stdlib.BoundLogger:
    """Configure structlog structured logging with mandatory quant_policy secret redaction."""
    global _STRUCTLOG_CONFIGURED
    if not _STRUCTLOG_CONFIGURED:
        structlog.configure(
            processors=[
                structlog.processors.TimeStamper(fmt="iso", utc=True),
                structlog.processors.add_log_level,
                _redact_structlog_event,
                structlog.processors.JSONRenderer(ensure_ascii=False),
            ],
            wrapper_class=structlog.stdlib.BoundLogger,
            logger_factory=structlog.stdlib.LoggerFactory(),
            cache_logger_on_first_use=True,
        )
        root_logger = logging.getLogger()
        if not any(isinstance(f, RedactSecretsFilter) for f in root_logger.filters):
            root_logger.addFilter(RedactSecretsFilter())
        _STRUCTLOG_CONFIGURED = True
    return structlog.get_logger("narralume.controller")


class RedactSecretsFilter(logging.Filter):
    """Logging filter blocking credentials from entering log files via quant_policy."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = quant_policy.redact_text(record.msg)
        if isinstance(record.args, dict):
            record.args = {k: quant_policy.redact_text(v) if isinstance(v, str) else v for k, v in record.args.items()}
        elif isinstance(record.args, tuple):
            record.args = tuple(quant_policy.redact_text(a) if isinstance(a, str) else a for a in record.args)
        return True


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
    if db.get(IdempotencyModel, full_key) is not None:
        return
    try:
        with db.begin_nested():
            db.execute(
                insert(IdempotencyModel.__table__).values(
                    key=full_key,
                    request_hash=canonical_sha256(payload),
                    response_body=response,
                )
            )
    except IntegrityError:
        if db.get(IdempotencyModel, full_key) is None:
            raise
        return


def enforce_idempotent_human_action(
    db: Session,
    action_key: str,
    confirmation_token: str | None,
    payload: Any,
    *,
    require_token: bool = True,
) -> dict[str, Any] | None:
    """Guard non-replayable human actions with one-time receipt & row lock (A26-11)."""
    token = (confirmation_token or "").strip()
    if require_token and not token:
        raise HTTPException(status_code=422, detail={"code": "missing_confirmation_token", "message": "不可自动重做的人工作业必须提供一次性确认凭证 confirmation_token"})
    req_hash = canonical_sha256(payload)
    action_lock, token_key = f"human_action:{action_key}", f"human_token:{action_key}:{token}" if token else f"human_action:{action_key}"
    if (hit := db.scalar(select(IdempotencyModel).where(IdempotencyModel.key == token_key).with_for_update())) is not None:
        if hit.request_hash != req_hash:
            raise HTTPException(status_code=409, detail={"code": "confirmation_token_conflict", "message": "一次性确认凭证已被用于不同载荷，禁止覆盖重放"})
        return hit.response_body
    if (prior := db.scalar(select(IdempotencyModel).where(IdempotencyModel.key == action_lock).with_for_update())) is not None:
        if prior.request_hash == req_hash:
            return prior.response_body
        raise HTTPException(status_code=409, detail={"code": "already_decided", "message": "该人工确认操作已完成，禁止静默重复执行或覆盖结果"})
    return None


def record_human_action_result(db: Session, action_key: str, confirmation_token: str | None, payload: Any, response: dict[str, Any]) -> None:
    """Persist committed human-action receipt & one-time confirmation token (A26-11)."""
    req_hash = canonical_sha256(payload)
    for k in {f"human_action:{action_key}", *([f"human_token:{action_key}:{confirmation_token.strip()}"] if (confirmation_token or "").strip() else [])}:
        if db.get(IdempotencyModel, k) is None:
            db.add(IdempotencyModel(key=k, request_hash=req_hash, response_body=response))


def emit_event(db: Session, event_type: str, payload: dict[str, Any], project_id: str | None = None) -> EventLogModel:
    clean_payload = quant_policy.redact_sensitive(payload or {})
    ev = EventLogModel(event_type=event_type, project_id=project_id, payload=clean_payload)
    db.add(ev)
    db.flush()
    try:
        plugins.dispatch_event(event_type, clean_payload, project_id)
    except Exception as exc:
        logging.getLogger("narralume.plugins").warning("plugin on_event hook error: %s", exc)
    return ev


_preferences = threading.Lock()  # 正在存的时候别人不能读到半截，两处同时存也不会互相冲掉


def _preference_file(name: str) -> Path:
    return settings.resolved_data_dir() / "preferences" / name


def _merge(base: dict[str, Any], change: dict[str, Any]) -> dict[str, Any]:
    return {**base, **{k: _merge(base[k], v) if isinstance(v, dict) and isinstance(base.get(k), dict) else v for k, v in change.items()}}


def load_config(name: str) -> dict[str, Any]:
    """随软件带的配置，加上用户在设置里改过的；升级软件不会冲掉用户的选择。"""
    base, mine = json.loads(find_resource("config", name).read_text(encoding="utf-8")), _preference_file(name)
    with _preferences:
        return _merge(base, json.loads(mine.read_text(encoding="utf-8"))) if mine.is_file() else base


def save_preference(name: str, change: dict[str, Any]) -> None:
    file = _preference_file(name)
    file.parent.mkdir(parents=True, exist_ok=True)
    with _preferences:
        file.write_text(json.dumps(_merge(json.loads(file.read_text(encoding="utf-8")) if file.is_file() else {}, change), ensure_ascii=False, indent=2), encoding="utf-8")


def migrate_preferences(name: str, defaults: dict[str, Any] | None = None) -> dict[str, Any]:
    """Upgrade-safe preference merge: preserves user overrides and archives legacy keys (F17)."""
    base = defaults if defaults is not None else json.loads(find_resource("config", name).read_text(encoding="utf-8"))
    file = _preference_file(name)
    if not file.is_file():
        return base
    with _preferences:
        raw = json.loads(file.read_text(encoding="utf-8"))
        legacy = dict(raw.get("_migrated_legacy") or {})
        active = {k: v for k, v in raw.items() if k != "_migrated_legacy" and k in base}
        for k, v in raw.items():
            if k != "_migrated_legacy" and k not in base:
                legacy[k] = v
        persisted = {**active, **({"_migrated_legacy": legacy} if legacy else {})}
        file.write_text(json.dumps(persisted, ensure_ascii=False, indent=2), encoding="utf-8")
        return {**_merge(base, active), **({"_migrated_legacy": legacy} if legacy else {})}


_mdns_lock = threading.Lock()
_mdns_state: dict[str, Any] = {"zc": None, "info": None, "meta": None}


def start_mdns_advertiser(port: int, version: str, *, host_ip: str | None = None) -> dict[str, Any]:
    """Advertise `_narralume._tcp.local.` via python-zeroconf without any secrets (A22-01)."""
    with _mdns_lock:
        if _mdns_state["zc"] is not None:
            return dict(_mdns_state["meta"] or {})
        hostname = socket.gethostname()
        ip_str = host_ip or "127.0.0.1"
        if not host_ip:
            try:
                with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
                    s.connect(("10.255.255.255", 1))
                    ip_str = s.getsockname()[0]
            except OSError:
                ip_str = "127.0.0.1"
        stype = "_narralume._tcp.local."
        sname = f"narralume-{hostname}.{stype}"
        props = {"version": str(version), "schema_version": str(settings.schema_version), "fingerprint": str(settings.controller_fingerprint), "hostname": hostname, "port": str(port)}
        info = ServiceInfo(stype, sname, addresses=[socket.inet_aton(ip_str)], port=int(port), properties=props, server=f"{hostname}.local.")
        zc = Zeroconf()
        zc.register_service(info)
        meta = {"service_type": stype, "service_name": sname, "ip": ip_str, "port": int(port), "properties": props}
        _mdns_state.update(zc=zc, info=info, meta=meta)
        return dict(meta)


def stop_mdns_advertiser() -> None:
    """Stop mDNS advertisement cleanly on shutdown."""
    with _mdns_lock:
        zc, info = _mdns_state.get("zc"), _mdns_state.get("info")
        _mdns_state.update(zc=None, info=None, meta=None)
    if zc is not None:
        try:
            if info is not None:
                zc.unregister_service(info)
        finally:
            zc.close()


def project_fps(project: ProjectModel) -> Fraction:
    fps = (project.settings or {}).get("fps") or load_config("platform.json")["project_defaults"]["fps"]
    return Fraction(fps["num"], fps["den"])


def pace_of(line: dict[str, Any]) -> float:
    """这句配音放快到几倍才塞得进留给它的时间，有上限。"""
    return min(load_config("sound.json")["fastest"], max(1.0, line["say"]["seconds"] / line["seconds"]))


def default_timeline(project: ProjectModel, shots: list[ShotModel] | None = None) -> dict[str, Any]:
    """Build single-source timeline synchronized with project shots."""
    cfg = {**load_config("platform.json")["project_defaults"], **(project.settings or {})}
    fps = project_fps(project)
    time_base = {"num": fps.denominator, "den": fps.numerator}
    v1_clips = []
    t1_clips = []
    said, noises, music = [], [], []
    cursor = 0
    sound = load_config("sound.json")

    def laid(clip_id: str, shot_id: str | None, asset_id: str, label: str, start: int, frames: int, **extra: Any) -> dict[str, Any]:
        return {"id": clip_id, "shot_id": shot_id, "asset_id": asset_id, "label": label, "timeline_start_frame": start, "timeline_duration_frames": max(1, frames), "source_pts": 0, "source_time_base": time_base, "speed": {"num": 1, "den": 1, "reverse": False}, "effects": [], "transitions": [], "keyframes": [], **extra}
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
                **({"volume_db": sound["original"][s.camera["own_sound"]]} if (s.camera or {}).get("own_sound") in sound["original"] else {}),
            }
        )
        if foley := (s.camera or {}).get("foley"):
            noises.append(laid(f"foley-{s.id}", s.id, foley["asset_id"], f"{s.title or idx} 音效", cursor, min(dur, round(foley["seconds"] * fps)), volume_db=sound["foley_db"]))
        for n, line in enumerate(s.sound_cues or [], start=1):
            say = line.get("say")
            if say:  # 念得比画面长一点就稍微快些，快过头听着怪，就不再快
                pace = pace_of(line)
                said.append(laid(f"say-{s.id}-{n}", s.id, say["asset_id"], line["text"][:28], cursor + round(line["at"] * fps), round(say["seconds"] / pace * fps), speed={"num": round(pace * 1000), "den": 1000, "reverse": False}))
            t1_clips.append(
                {
                    "id": f"clip-t1-{idx}-{n}",
                    "shot_id": s.id,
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
    if tune := (project.settings or {}).get("music"):
        music.append(laid("music", None, tune["asset_id"], "配乐", 0, min(cursor, round(tune["seconds"] * fps)), volume_db=sound["music_db"], fade_in=round(fps), fade_out=round(2 * fps), duck=True))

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
            {"id": "A1", "name": "对话轨", "kind": "audio", "role": "dialogue", "order": 3, "locked": False, "muted": False, "clips": said},
            {"id": "A2", "name": "音乐轨", "kind": "audio", "role": "music", "order": 4, "locked": False, "muted": False, "clips": music},
            *([{"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "locked": False, "muted": False, "clips": noises}] if noises else []),
        ],
    }
    data["render_hash"] = canonical_sha256(data)
    return data


def sync_timeline(project: ProjectModel, shots: list[ShotModel]) -> None:
    """镜头增删、排序、改时长后，时间线跟着变。用户亲手剪过的就保留剪法，只去掉删了的、补上新加的。"""
    old = project.timeline_data or {}
    fresh = default_timeline(project, shots)
    media = {c["shot_id"]: c for t in old.get("tracks", []) if t["kind"] == "video" for c in t["clips"] if c.get("shot_id")}
    ids = {s.id for s in shots}
    for track in fresh["tracks"]:
        if track["kind"] == "video":
            for clip in track["clips"]:
                if clip["shot_id"] in media:
                    clip.update({k: media[clip["shot_id"]].get(k) for k in ("asset_id", "preview_url")})
    if old.get("edited"):
        there = {(t["id"], c.get("shot_id")) for t in old["tracks"] for c in t["clips"]}
        added = {t["id"]: [c for c in t["clips"] if c.get("shot_id") not in media and (t["id"], c.get("shot_id")) not in there] for t in fresh["tracks"]}
        tracks = [{**t, "clips": [c for c in t["clips"] if not c.get("shot_id") or c["shot_id"] in ids]} for t in old["tracks"]]
        first = min((c["timeline_start_frame"] for c in added.get("V1", [])), default=0)
        end = max((c["timeline_start_frame"] + c["timeline_duration_frames"] for t in tracks if t["kind"] == "video" for c in t["clips"]), default=0)
        for track in tracks:
            for clip in added.get(track["id"], []):
                track["clips"].append({**clip, "id": str(uuid.uuid4()), "timeline_start_frame": clip["timeline_start_frame"] - first + end})
        fresh = {**old, "tracks": tracks}
    fresh["render_hash"] = canonical_sha256(fresh)
    project.timeline_data = fresh


def lay_sounds(project: ProjectModel, shots: list[ShotModel]) -> None:
    """配音、音效、配乐有了新的就摆上时间线；用户亲手剪过的，只换声音，位置跟着镜头现在在哪。"""
    old = project.timeline_data or {}
    if not old.get("edited"):
        sync_timeline(project, shots)
        return
    fresh, tracks = default_timeline(project, shots), json.loads(json.dumps(old["tracks"]))
    where = lambda t: {c["shot_id"]: c for x in reversed(t) if x["kind"] == "video" for c in reversed(x["clips"]) if c.get("shot_id")}  # noqa: E731
    now, then = where(tracks), where(fresh["tracks"])
    for shot_id, clip in now.items():
        if shot_id in then and "volume_db" in then[shot_id]:
            clip["volume_db"] = then[shot_id]["volume_db"]
    ours = lambda c: c["id"] == "music" or c["id"].startswith(("say-", "foley-"))  # noqa: E731
    for new in (t for t in fresh["tracks"] if t["kind"] == "audio"):
        track = next((t for t in tracks if t["id"] == new["id"]), None)
        if track is None:
            track = {**new, "clips": [], "order": 1 + max(t["order"] for t in tracks)}
            tracks.append(track)
        had = {c["id"]: c for c in track["clips"]}
        placed = []
        for c in new["clips"]:
            if c["shot_id"] and c["shot_id"] not in now:
                continue
            move = now[c["shot_id"]]["timeline_start_frame"] - then[c["shot_id"]]["timeline_start_frame"] if c["shot_id"] else 0
            fresh_clip = {**c, "timeline_start_frame": c["timeline_start_frame"] + move}
            was = had.get(c["id"])
            placed.append({**was, **{k: c[k] for k in ("asset_id", "timeline_duration_frames", "speed", "source_pts")}} if was and was["asset_id"] != c["asset_id"] else was or fresh_clip)
        track["clips"] = [*(c for c in track["clips"] if not ours(c)), *placed]
    data = {**old, "tracks": tracks}
    data["render_hash"] = canonical_sha256(data)
    project.timeline_data = data


def _rows(db: Session, stmt: Any) -> list[dict[str, Any]]:
    return [{c.key: getattr(row, c.key) for c in row.__table__.columns if c.key != "created_at"} for row in db.scalars(stmt)]


def restore_shots(db: Session, project: ProjectModel, snapshot: dict[str, Any]) -> None:
    """镜头和它的各个版本一起回到快照时的样子。"""
    keep = {s["id"] for s in snapshot["shots"]}
    for shot in db.scalars(select(ShotModel).where(ShotModel.project_id == project.id, ShotModel.id.not_in(keep))).all():
        drop_shot(db, shot)
    for model, rows in ((ShotModel, snapshot["shots"]), (TakeModel, snapshot["takes"])):
        for row in rows:
            db.merge(model(**row))
        db.flush()


def drop_shot(db: Session, shot: ShotModel) -> None:
    for take in db.scalars(select(TakeModel).where(TakeModel.shot_id == shot.id)).all():
        db.delete(take)
    db.flush()
    db.delete(shot)


def record_revision(db: Session, project: ProjectModel, command: str, delta: dict[str, Any], author_id: str = "creator") -> RevisionModel:
    db.flush()
    parent = project.current_revision or None
    new_rev_id = str(uuid.uuid4())
    project.current_revision = new_rev_id
    project.updated_at = datetime.now(UTC)
    snapshot = {
        "title": project.title,
        "prompt": project.prompt,
        "active_mode": project.active_mode,
        "guided_step": project.guided_step,
        "settings": project.settings,
        "script_data": project.script_data,
        "timeline_data": project.timeline_data,
        "shots": _rows(db, select(ShotModel).where(ShotModel.project_id == project.id)),
        "takes": _rows(db, select(TakeModel).join(ShotModel).where(ShotModel.project_id == project.id)),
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

_COGNITION_ROLE_SCHEMAS: dict[str, dict[str, Any]] = {
    "ShotList": {
        "type": "object",
        "required": ["shots"],
        "properties": {
            "project_id": {"type": "string"},
            "logline": {"type": "string"},
            "shots": {
                "type": "array",
                "minItems": 1,
                "items": {
                    "type": "object",
                    "anyOf": [
                        {"required": ["shot_id"]},
                        {"required": ["title"]},
                        {"required": ["prompt"]},
                    ],
                },
            },
        },
    },
    "SceneAnalysis": {
        "anyOf": [
            {"$ref": "#/$defs/Analysis"},
            {
                "type": "object",
                "required": ["scenes"],
                "properties": {
                    "summary": {"type": "string"},
                    "scenes": {
                        "type": "array",
                        "minItems": 1,
                        "items": {"type": "object"},
                    },
                },
            },
        ],
    },
    "MarketBrief": {
        "anyOf": [
            {"$ref": "#/$defs/AdaptationBrief"},
            {
                "type": "object",
                "required": ["target_market", "summary"],
                "properties": {
                    "target_market": {"type": "string", "minLength": 1},
                    "summary": {"type": "string", "minLength": 1},
                    "insights": {"type": "array", "items": {"type": "string"}},
                    "audience": {"type": "string"},
                },
            },
        ],
    },
    "QualityReport": {
        "anyOf": [
            {"$ref": "#/$defs/QualityFinding"},
            {
                "type": "object",
                "required": ["findings"],
                "properties": {
                    "overall_pass": {"type": "boolean"},
                    "score": {"type": "number"},
                    "summary": {"type": "string"},
                    "findings": {
                        "type": "array",
                        "minItems": 1,
                        "items": {"type": "object"},
                    },
                },
            },
        ],
    },
}


def validate_domain_def(def_name: str, instance: dict[str, Any]) -> list[str]:
    """Validate an instance against spec/验收基线/specialist/domain.schema.json $defs or cognition role schemas."""
    defs = {**(_DOMAIN_SCHEMA.get("$defs") or {}), **_COGNITION_ROLE_SCHEMAS}
    if def_name not in defs:
        return [f"unknown schema definition: {def_name}"]
    schema = {"$schema": _DOMAIN_SCHEMA.get("$schema") or "https://json-schema.org/draft/2020-12/schema", "$defs": defs, "$ref": f"#/$defs/{def_name}"}
    validator = jsonschema.Draft202012Validator(schema)
    return [f"{'.'.join(str(p) for p in err.path) or '<root>'}: {err.message}" for err in validator.iter_errors(instance)]
