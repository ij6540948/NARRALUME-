"""Workbench Library Adapter: Real visual auto-tagging (A03-15), @asset/@pack mention resolution (A03-08/A14-04),
ReferencePack serialization (A03-11..14, A09, A28-01/02), and AI Director auto-organize (A14-09).
"""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.cognition_router import invoke_cognition_json
from narralume_controller.models import AssetModel, ReferencePackModel


def _inspect_image_forensics(img: Any) -> dict[str, Any]:
    """Compute real resolution, orientation, color temperature, brightness, and face count from PIL image."""
    import numpy as np

    w, h = img.size
    arr = np.asarray(img.convert("RGB"), dtype=np.float32)
    r_mean, g_mean, b_mean = float(arr[:, :, 0].mean()), float(arr[:, :, 1].mean()), float(arr[:, :, 2].mean())
    luma = 0.299 * r_mean + 0.587 * g_mean + 0.114 * b_mean

    ratio = w / max(1, h)
    orientation = "横屏16:9" if ratio > 1.2 else ("竖屏9:16" if ratio < 0.85 else "方屏1:1")
    tone = "暖色调" if (r_mean - b_mean) > 15 else ("冷色调" if (b_mean - r_mean) > 15 else "中性色调")
    lighting = "夜景/暗调" if luma < 75 else ("高亮/日景" if luma > 175 else "自然光")
    res_tier = "4K高清" if max(w, h) >= 3200 else ("1080p高清" if max(w, h) >= 1000 else "标清/预览")

    faces = 0
    try:
        import cv2
        from adapters.character_consistency import _load_face_engines

        det, _, _ = _load_face_engines()
        if det is not None:
            bgr = cv2.cvtColor(arr.astype(np.uint8), cv2.COLOR_RGB2BGR)
            if isinstance(det, tuple) and det[0] == "haar":
                gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY)
                found = det[1].detectMultiScale(gray, 1.1, 4)
                faces = int(len(found))
            else:
                det.setInputSize((w, h))
                _, found = det.detect(bgr)
                faces = 0 if found is None else int(len(found))
    except Exception:
        pass

    return {
        "width": w,
        "height": h,
        "orientation": orientation,
        "tone": tone,
        "lighting": lighting,
        "resolution_tier": res_tier,
        "faces_detected": faces,
        "luma_mean": round(luma, 1),
    }


def auto_tag_asset_media(
    file_path: Path | None,
    mime: str,
    original_name: str,
    media_info: dict[str, Any] | None = None,
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Real automated media forensic classification & tagging with optional VLM enrichment (A03-15)."""
    tags: list[str] = []
    forensics: dict[str, Any] = {}
    collection = "未分类素材"

    low_name = (original_name or "").lower()
    if mime.startswith("image/"):
        tags.append("图片")
        collection = "视觉参考图"
        if file_path and file_path.is_file():
            try:
                from PIL import Image

                with Image.open(file_path) as im:
                    forensics = _inspect_image_forensics(im)
                tags.extend([forensics["orientation"], forensics["tone"], forensics["lighting"], forensics["resolution_tier"]])
                if forensics["faces_detected"] > 0:
                    tags.append("人物人像")
                    collection = "人物参考"
            except Exception:
                pass
        if any(k in low_name for k in ("logo", "brand", "徽标", "商标")):
            tags.append("品牌Logo")
            collection = "品牌素材"
        elif any(k in low_name for k in ("scene", "bg", "环境", "场景", "灯塔", "海岸")):
            tags.append("场景参考")
            collection = "场景参考"
        elif any(k in low_name for k in ("product", "item", "商品", "道具")):
            tags.append("商品道具")
            collection = "商品道具"
    elif mime.startswith("video/"):
        tags.append("视频")
        collection = "分镜视频"
        dur = float((media_info or {}).get("duration_s") or 0.0)
        if dur > 0:
            tags.append("短镜头" if dur <= 8.0 else ("中长片段" if dur <= 30.0 else "长片素材"))
            forensics["duration_s"] = round(dur, 2)
        if file_path and file_path.is_file():
            try:
                import av

                with av.open(str(file_path)) as container:
                    vs = next((s for s in container.streams if s.type == "video"), None)
                    if vs is not None:
                        for frame in container.decode(vs):
                            f_info = _inspect_image_forensics(frame.to_image())
                            forensics.update(f_info)
                            tags.extend([f_info["orientation"], f_info["tone"], f_info["lighting"]])
                            if f_info["faces_detected"] > 0:
                                tags.append("含人物画面")
                            break
            except Exception:
                pass
    elif mime.startswith("audio/"):
        tags.append("音频")
        collection = "配音与音乐"
        if any(k in low_name for k in ("bgm", "music", "score", "配乐", "音乐")):
            tags.append("背景音乐")
        elif any(k in low_name for k in ("sfx", "fx", "音效", "海浪", "风声")):
            tags.append("环境音效")
        else:
            tags.append("人声对白")

    # Optional VLM/LLM enrichment when live cognition is actually available
    vlm_summary = ""
    from adapters.ai_qc_triage import is_live_cognition_ready

    if is_live_cognition_ready(active_provider):
        from adapters.agent_registry import run_specialist_agent

        res = run_specialist_agent(
            "asset_librarian",
            f"文件名：{original_name}，类型：{mime}，实测画面指标：{forensics}",
            active_provider=active_provider,
            image_paths=[file_path] if (file_path and file_path.is_file() and mime.startswith("image/")) else None,
            required_keys=["tags", "collection"],
        )
        if res.get("ok") and isinstance(res.get("data"), dict):
            extra_tags = res["data"].get("tags") or []
            if isinstance(extra_tags, list):
                tags.extend(str(t).strip() for t in extra_tags if str(t).strip())
            if res["data"].get("collection"):
                collection = str(res["data"]["collection"]).strip()
            vlm_summary = str(res["data"].get("summary") or "").strip()

    dedup_tags = list(dict.fromkeys(t for t in tags if t))
    return {
        "tags": dedup_tags,
        "collection": collection,
        "forensics": forensics,
        "summary": vlm_summary,
        "manual_override_allowed": True,
    }


def serialize_reference_pack(pack: ReferencePackModel) -> dict[str, Any]:
    return {
        "id": pack.id,
        "project_id": pack.project_id,
        "pack_type": pack.pack_type,
        "name": pack.name,
        "description": pack.description,
        "ref_asset_ids": list(pack.ref_asset_ids or []),
        "ref_weights": dict(pack.ref_weights or {}),
        "attributes": dict(pack.attributes or {}),
        "shot_states": list(pack.shot_states or []),
        "created_at": pack.created_at.isoformat() if pack.created_at else None,
        "updated_at": pack.updated_at.isoformat() if pack.updated_at else None,
    }


def resolve_mentions_in_prompt(db: Session, project_id: str | None, prompt_text: str) -> dict[str, Any]:
    """Resolve `@name` and `@[name](id)` mentions to concrete AssetModel and ReferencePackModel entities (A03-08/A14-04)."""
    if not prompt_text or "@" not in prompt_text:
        return {"assets": [], "reference_packs": [], "resolved_asset_ids": []}

    bracket_matches = re.findall(r"@\[([^\]]+)\]\(([^)]+)\)", prompt_text)
    bracket_name_only = re.findall(r"@\[([^\]]+)\](?!\()", prompt_text)
    bare_matches = re.findall(r"@(?!\[)([^\s，。！？,;:()]+)", prompt_text)

    q_assets = select(AssetModel)
    q_packs = select(ReferencePackModel)
    if project_id:
        q_assets = q_assets.where((AssetModel.project_id == project_id) | (AssetModel.project_id.is_(None)))
        q_packs = q_packs.where((ReferencePackModel.project_id == project_id) | (ReferencePackModel.project_id.is_(None)))
    assets = db.scalars(q_assets).all()
    packs = db.scalars(q_packs).all()

    matched_assets: dict[str, dict[str, Any]] = {}
    matched_packs: dict[str, dict[str, Any]] = {}

    for _label, ref_id in bracket_matches:
        for a in assets:
            if a.id == ref_id:
                matched_assets[a.id] = {"id": a.id, "name": a.original_name, "mime": a.mime, "sha256": a.sha256}
        for p in packs:
            if p.id == ref_id:
                matched_packs[p.id] = serialize_reference_pack(p)

    for token in [*bracket_name_only, *bare_matches]:
        tl = token.lower()
        for a in assets:
            if tl in (a.original_name or "").lower() or tl == a.id.lower():
                matched_assets[a.id] = {"id": a.id, "name": a.original_name, "mime": a.mime, "sha256": a.sha256}
        for p in packs:
            if tl in (p.name or "").lower() or tl == p.id.lower():
                matched_packs[p.id] = serialize_reference_pack(p)

    resolved_ids = list(matched_assets.keys())
    for p in matched_packs.values():
        for aid in p.get("ref_asset_ids") or []:
            if aid not in resolved_ids:
                resolved_ids.append(aid)

    return {
        "assets": list(matched_assets.values()),
        "reference_packs": list(matched_packs.values()),
        "resolved_asset_ids": resolved_ids,
    }


def auto_organize_project_assets(
    db: Session,
    project_id: str,
    vault: AssetVault,
    active_provider: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """AI Director tool to auto-classify and organize all project assets into collections (A14-09)."""
    assets = db.scalars(select(AssetModel).where(AssetModel.project_id == project_id)).all()
    organized: list[dict[str, Any]] = []
    collection_counts: dict[str, int] = {}
    for a in assets:
        src_meta = dict(a.source or {})
        file_path = vault.object_path(a.sha256)
        result = auto_tag_asset_media(file_path, a.mime, a.original_name, a.media_info, active_provider=active_provider)
        existing_tags = list(src_meta.get("tags") or [])
        merged_tags = list(dict.fromkeys([*existing_tags, *result["tags"]]))
        col = src_meta.get("collection") or result["collection"]
        src_meta["tags"] = merged_tags
        src_meta["collection"] = col
        src_meta["auto_classification"] = result
        a.source = src_meta
        collection_counts[col] = collection_counts.get(col, 0) + 1
        organized.append({"asset_id": a.id, "name": a.original_name, "collection": col, "tags": merged_tags})
    return {
        "project_id": project_id,
        "organized_count": len(organized),
        "collections": collection_counts,
        "items": organized,
    }
