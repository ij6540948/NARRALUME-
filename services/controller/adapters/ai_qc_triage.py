"""Thin External AI multimodal QC & contact-sheet batch QC bridge (delegates to LangGraph `qc_inspector`)."""
from __future__ import annotations

import math
import tempfile
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from narralume_controller.models import AssetModel, CharacterBibleModel, ProjectModel


def is_live_cognition_ready(active_provider: dict[str, Any] | None = None) -> bool:
    """Return True only when a real live LLM/CLI/API-key/local server is reachable (or unit-test spy is attached)."""
    from adapters import agent_registry, agent_runner, cognition_router
    from narralume_controller import config as ctrl_config

    if (
        getattr(agent_registry, "run_specialist_agent", None) is not getattr(agent_runner, "run_specialist_agent", None)
        or getattr(agent_registry, "invoke_cognition_json", None) is not getattr(cognition_router, "invoke_cognition_json", None)
    ):
        return bool(active_provider)
    if ctrl_config.settings.offline_mode or not active_provider:
        return False
    fn = getattr(cognition_router, "is_live_cognition_available", None)
    if callable(fn):
        try:
            return bool(fn(active_provider))
        except TypeError:
            return bool(fn())
    if isinstance(active_provider, dict):
        creds = active_provider.get("account_credentials") or {}
        if isinstance(creds, dict) and creds.get("api_key"):
            return True
        if any(isinstance(fb, dict) and fb.get("api_key") for fb in (active_provider.get("fallback_accounts") or [])):
            return True
    pid = active_provider.get("provider_id") if isinstance(active_provider, dict) else None
    return bool(cognition_router.probe_provider_capabilities(pid).get("live_llm_available"))


def project_character_ref_paths(db: Session, project_id: str, vault: AssetVault) -> list[Path]:
    out: list[Path] = []
    proj = db.get(ProjectModel, project_id)
    char_cond = (CharacterBibleModel.project_id == project_id) | (CharacterBibleModel.series_id == proj.series_id) if (proj and proj.series_id) else (CharacterBibleModel.project_id == project_id)
    for ch in db.scalars(select(CharacterBibleModel).where(char_cond)).all():
        for aid in ch.ref_asset_ids or []:
            if (a := db.get(AssetModel, aid)) and (rp := vault.object_path(a.sha256)).is_file() and rp not in out:
                out.append(rp)
                if len(out) >= 2:
                    return out
    return out


def _sniff_media_ext(src_p: Path, mime: str = "") -> str:
    ext = src_p.suffix.lower()
    if ext in {".mp4", ".mov", ".webm", ".wav", ".mp3", ".m4a", ".ogg", ".flac"}:
        return ext
    m = (mime or "").strip().lower()
    mime_map = {"video/mp4": ".mp4", "video/quicktime": ".mov", "video/webm": ".webm", "audio/wav": ".wav", "audio/x-wav": ".wav", "audio/mpeg": ".mp3", "audio/mp4": ".m4a", "audio/ogg": ".ogg", "audio/flac": ".flac"}
    if m in mime_map:
        return mime_map[m]
    if src_p.is_file():
        hdr = src_p.read_bytes()[:16]
        if hdr[:4] == b"RIFF" and hdr[8:12] == b"WAVE":
            return ".wav"
        if hdr[:3] == b"ID3" or hdr[:2] == b"\xff\xfb":
            return ".mp3"
        if hdr[:4] == b"OggS":
            return ".ogg"
        if hdr[:4] == b"fLaC":
            return ".flac"
        if hdr[4:8] == b"ftyp":
            return ".mp4"
        if hdr[:4] == b"\x1a\x45\xdf\xa3":
            return ".webm"
    return ".mp4" if m.startswith("video/") else (".wav" if m.startswith("audio/") else "")


def external_ai_multimodal_qc(
    db: Session,
    media_path: Any,
    shot_prompt: str,
    ref_paths: list[Any] | None = None,
    *,
    mime: str = "",
) -> tuple[list[dict[str, Any]], str | None]:
    import shutil
    import cv2

    from adapters.agent_registry import run_specialist_agent
    from adapters.face_identity_bridge import sample_bgr_frames
    from narralume_controller import config as ctrl_config
    from narralume_controller.helpers import resolve_active_cognition_provider

    ai_prov = resolve_active_cognition_provider(db, role="qc_inspector")
    if ctrl_config.settings.offline_mode or not is_live_cognition_ready(ai_prov):
        return [], None
    src_p = Path(media_path)
    if not src_p.is_file():
        return [], None
    eff_ext = _sniff_media_ext(src_p, mime)
    is_pure_audio = eff_ext in {".wav", ".mp3", ".m4a", ".ogg", ".flac"} or (mime or "").lower().startswith("audio/")
    tmp_imgs: list[Path] = []
    staged_media: Path | None = None
    try:
        sample_src = src_p
        if eff_ext and src_p.suffix.lower() != eff_ext:
            with tempfile.NamedTemporaryFile(suffix=eff_ext, delete=False) as mf:
                staged_media = Path(mf.name)
            shutil.copyfile(src_p, staged_media)
            sample_src = staged_media
        frames = [] if is_pure_audio else sample_bgr_frames(sample_src, max_frames=2)
        if not frames and not is_pure_audio:
            return [], None
        for fr in frames[:2]:
            with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
                tp = Path(tf.name)
            cv2.imwrite(str(tp), fr)
            tmp_imgs.append(tp)
        attach = [*tmp_imgs, *[Path(rp) for rp in (ref_paths or [])[:1] if Path(rp).is_file()]]
        aud_vid = [sample_src] if (eff_ext and src_p.stat().st_size <= 16 * 1024 * 1024) else None
        res = run_specialist_agent(
            "qc_inspector", f"镜头剧本与提示词：{shot_prompt}", db=db, active_provider=ai_prov, image_paths=attach or None, media_paths=aud_vid,
            required_keys=["verdict", "score"],
            validator=lambda d: (["判定 FAIL 时必须给出可执行 retune_prompt_hint"] if str(d.get("verdict", "")).upper() == "FAIL" and not str(d.get("retune_prompt_hint") or "").strip() else []),
            timeout_s=20.0,
        )
        if not res.get("ok") or not isinstance(res.get("data"), dict):
            return [], None
        d = res["data"]
        verdict = str(d.get("verdict") or "PASS").upper()
        verdict = verdict if verdict in {"PASS", "WARN", "FAIL"} else "WARN"
        triage = str(d.get("triage_action") or ("PROMOTE_UPSCALE" if verdict == "PASS" else ("REGENERATE_RETUNE" if verdict == "FAIL" else "KEEP_WITH_WARN"))).upper()
        issues = [str(x) for x in (d.get("issues") or []) if x]
        hint = str(d.get("retune_prompt_hint") or "").strip() or None
        return [{
            "check": "ai.external_multimodal_qc", "status": verdict, "triage_action": triage, "score": d.get("score"),
            "detail": "；".join(issues) if issues else f"外接AI质检通过（{res.get('route_source')} · 调度建议={triage}）",
            "engine_lock": str(res.get("route_source") or "external-ai-qc"),
        }], (hint if verdict == "FAIL" or triage == "LOCAL_RETAKE" else None)
    finally:
        for tp in tmp_imgs:
            tp.unlink(missing_ok=True)
        if staged_media:
            staged_media.unlink(missing_ok=True)


def external_ai_batch_contact_sheet_qc(db: Session, video_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Tile up to 9 shot keyframes onto a labeled JPEG contact sheet so 1 External AI call audits 4–9 shots."""
    import cv2
    import numpy as np

    from adapters.agent_registry import run_specialist_agent
    from adapters.face_identity_bridge import sample_bgr_frames
    from narralume_controller import config as ctrl_config
    from narralume_controller.helpers import resolve_active_cognition_provider

    ai_prov = resolve_active_cognition_provider(db, role="qc_inspector")
    if ctrl_config.settings.offline_mode or not video_items or not is_live_cognition_ready(ai_prov):
        return []
    tiles: list[tuple[dict[str, Any], Any]] = []
    for item in video_items[:9]:
        if (frames := sample_bgr_frames(Path(item["path"]), max_frames=1)):
            tile = cv2.resize(frames[0], (480, 270), interpolation=cv2.INTER_AREA)
            cv2.rectangle(tile, (0, 0), (260, 28), (15, 18, 25), -1)
            cv2.putText(tile, f"#{len(tiles)+1} {str(item.get('shot_id') or item.get('job_id') or '')[:10]}", (8, 20), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (255, 255, 255), 1, cv2.LINE_AA)
            tiles.append((item, tile))
    if not tiles:
        return []
    cols = 2 if len(tiles) <= 4 else 3
    canvas = np.zeros((math.ceil(len(tiles) / cols) * 270, cols * 480, 3), dtype=np.uint8)
    for idx, (_, tile) in enumerate(tiles):
        r, c = divmod(idx, cols)
        canvas[r * 270 : (r + 1) * 270, c * 480 : (c + 1) * 480] = tile
    with tempfile.NamedTemporaryFile(suffix=".jpg", delete=False) as tf:
        sheet_path = Path(tf.name)
    try:
        cv2.imwrite(str(sheet_path), canvas, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
        manifest = "\n".join(f"#{i+1} (job={it.get('job_id')}, shot={it.get('shot_id')}): {str(it.get('prompt') or '')[:120]}" for i, (it, _) in enumerate(tiles))
        res = run_specialist_agent(
            "qc_inspector",
            f"这是一张包含 {len(tiles)} 个镜头的编号联审拼图（#1..#{len(tiles)}）。请逐格审核并返回严格JSON："
            '{"items":[{"index":1,"verdict":"PASS|WARN|FAIL","triage_action":"PROMOTE_UPSCALE|LOCAL_RETAKE|REGENERATE_RETUNE","score":0.85,"issues":[]}]}\n\n'
            f"各格剧本提示词：\n{manifest}",
            db=db, active_provider=ai_prov, image_paths=[sheet_path], required_keys=["items"], timeout_s=30.0,
        )
        if not res.get("ok") or not isinstance((res.get("data") or {}).get("items"), list):
            return []
        by_idx = {int(x.get("index", 0)): x for x in res["data"]["items"] if isinstance(x, dict)}
        findings: list[dict[str, Any]] = []
        for i, (it, _) in enumerate(tiles, start=1):
            if not (row := by_idx.get(i)):
                continue
            verdict = str(row.get("verdict") or "PASS").upper()
            verdict = verdict if verdict in {"PASS", "WARN", "FAIL"} else "WARN"
            findings.append({
                "job_id": it.get("job_id"), "shot_id": it.get("shot_id"), "asset_id": it.get("asset_id"),
                "check": "ai.external_batch_contact_sheet_qc", "status": verdict,
                "triage_action": str(row.get("triage_action") or ("PROMOTE_UPSCALE" if verdict == "PASS" else "REGENERATE_RETUNE")).upper(),
                "score": row.get("score"),
                "detail": "；".join(str(x) for x in (row.get("issues") or []) if x) or f"九宫格联审通过（单次调用审 {len(tiles)} 镜，{res.get('route_source')}）",
                "engine_lock": str(res.get("route_source") or "external-ai-contact-sheet"),
            })
        return findings
    finally:
        sheet_path.unlink(missing_ok=True)
