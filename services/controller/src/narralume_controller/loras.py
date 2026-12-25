"""用户自己的画风、人物模型（LoRA）：从模型站的链接或本机文件导入，存进工具箱，出图出片时跟着用。

名字、底子模型、触发词、校验值都来自模型站的官方接口。下载、接进工作流由 comfy-cli 和 WanGP 做。
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import UTC, datetime
from pathlib import Path, PurePosixPath
from typing import Any
from urllib.parse import parse_qs, urlparse

import httpx
import yaml
from adapters.asset_vault import AssetVault
from huggingface_hub import HfApi, hf_hub_url
from huggingface_hub.errors import (
    GatedRepoError,
    HfHubHTTPError,
    OfflineModeIsEnabled,
    RepositoryNotFoundError,
    RevisionNotFoundError,
)
from safetensors import safe_open
from sqlalchemy import select
from sqlalchemy.orm import Session

from . import lineage, toolbox
from .config import settings
from .helpers import emit_event, load_config
from .models import (
    AssetModel,
    CastModel,
    CharacterBibleModel,
    JobModel,
    ProjectModel,
    ReferenceModel,
    ShotModel,
    ToolboxItemModel,
    WorkerModel,
)

SAFE = ".safetensors"  # 别的格式打开时能夹带程序，不收


def is_offline_mode() -> bool:
    return bool(settings.offline_mode or load_config("platform.json").get("offline_mode", False))


def rules() -> dict[str, Any]:
    return load_config("generation_workflows.json")["loras"]


def training_config() -> dict[str, Any]:
    return load_config("lora_training.json")


def _get(url: str) -> dict[str, Any]:
    if is_offline_mode():
        raise toolbox._refuse("offline_mode_enabled", "当前处于完全离线模式，已禁止访问外网模型站", 503)
    try:
        r = httpx.get(url, timeout=20, follow_redirects=True)
    except httpx.TransportError as exc:
        raise toolbox._refuse("offline", "连不上这个模型站，检查一下网络", 503) from exc
    if r.status_code in {401, 403}:
        raise toolbox._refuse("private", "这个模型要登录才能下。先在浏览器里下好，再从本机选文件")
    if not r.is_success:
        raise toolbox._refuse("not_found", "这个链接里没找到模型", 404)
    return r.json()


def verify_lora_trust(file_path: Path, expected_sha256: str = "", allowed_roots: list[Path] | None = None, *, filename: str = "") -> dict[str, Any]:
    if not file_path.exists() or not file_path.is_file():
        raise toolbox._refuse("not_found", f"找不到模型文件：{file_path.name}", 404)
    if file_path.is_symlink():
        raise toolbox._refuse("untrusted_symlink", f"拒绝加载符号链接：{file_path.name}", 403)
    resolved = file_path.resolve()
    if allowed_roots and not any(resolved.is_relative_to(r.resolve()) for r in allowed_roots):
        raise toolbox._refuse("untrusted_path", f"模型路径不在白名单目录内：{file_path.name}", 403)
    check_name = filename or resolved.name
    if Path(check_name).suffix.lower() != SAFE:
        raise toolbox._refuse("unsafe_format", f"仅允许加载 {SAFE} 格式：{check_name}", 422)
    try:
        with safe_open(str(resolved), framework="numpy") as handle:
            metadata = dict(handle.metadata() or {})
    except Exception as exc:
        raise toolbox._refuse("corrupted_safetensors", f"{resolved.name} 文件头校验失败：{exc}", 422) from exc
    with resolved.open("rb") as fh:
        digest = hashlib.file_digest(fh, "sha256").hexdigest()
    if expected_sha256 and digest.lower() != expected_sha256.lower():
        raise toolbox._refuse("sha_mismatch", f"{resolved.name} 校验值不匹配", 422)
    return {"path": str(resolved), "sha256": digest, "metadata": metadata, "trusted": True}


def _family(said: str) -> str:
    """它是在哪个底子模型上练出来的。认不出就空着，让用户自己选。"""
    return next((f["id"] for f in rules()["families"] if any(w in said.lower() for w in f["base"])), "")


def _hugging_face(path: list[str]) -> dict[str, Any]:
    repo = "/".join(path[:2])
    if not re.fullmatch(r"\w[\w.-]*/\w[\w.-]*", repo):
        raise toolbox._refuse("not_found", "这个链接里没找到模型", 404)
    if is_offline_mode():
        raise toolbox._refuse("offline_mode_enabled", "当前处于完全离线模式，已禁止访问外网模型站", 503)
    pointed = path[2:3] in (["blob"], ["resolve"]) and "/".join(path[4:])
    try:
        info = HfApi().model_info(repo, files_metadata=True)
    except OfflineModeIsEnabled as exc:
        raise toolbox._refuse("offline_mode_enabled", "当前处于完全离线模式，已禁止访问外网模型站", 503) from exc
    except GatedRepoError as exc:
        raise toolbox._refuse("private", "这个模型要登录才能下。先在浏览器里下好，再从本机选文件") from exc
    except (RepositoryNotFoundError, RevisionNotFoundError) as exc:
        raise toolbox._refuse("not_found", "这个链接里没找到模型", 404) from exc
    except HfHubHTTPError as exc:
        status = getattr(getattr(exc, "response", None), "status_code", None)
        if status in {401, 403}:
            raise toolbox._refuse("private", "这个模型要登录才能下。先在浏览器里下好，再从本机选文件") from exc
        raise toolbox._refuse("not_found", "这个链接里没找到模型", 404) from exc
    except (httpx.TransportError, OSError) as exc:
        raise toolbox._refuse("offline", "连不上这个模型站，检查一下网络", 503) from exc
    card_obj = getattr(info, "card_data", None)
    card = card_obj.to_dict() if hasattr(card_obj, "to_dict") else (card_obj if isinstance(card_obj, dict) else {})
    base = card.get("base_model") or ""
    base = "、".join(base) if isinstance(base, list) else str(base)
    revision = getattr(info, "sha", None) or "main"
    files: list[dict[str, Any]] = []
    for s in getattr(info, "siblings", None) or []:
        rfilename = str(getattr(s, "rfilename", "") or "")
        lfs = getattr(s, "lfs", None)
        sha256 = (lfs.get("sha256") if isinstance(lfs, dict) else getattr(lfs, "sha256", None)) if lfs else None
        size = getattr(s, "size", None) or ((lfs.get("size") if isinstance(lfs, dict) else getattr(lfs, "size", None)) if lfs else None)
        if rfilename.endswith(SAFE) and sha256 and pointed in (False, "", rfilename):
            files.append({
                "filename": PurePosixPath(rfilename).name,
                "url": hf_hub_url(repo, rfilename, revision=revision),
                "sha256": str(sha256),
                "size": int(size or 0),
            })
    return {"name": repo.split("/")[1], "base": base, "words": str(card.get("instance_prompt") or ""), "files": files}


def _civitai(path: list[str], query: dict[str, list[str]]) -> dict[str, Any]:
    version = next(iter(query.get("modelVersionId", [])), "") or (path[-1] if path[:3] == ["api", "download", "models"] else "")
    if not version and path[:1] == ["models"] and len(path) > 1 and path[1].isdigit():
        version = str(_get(f"https://civitai.com/api/v1/models/{path[1]}")["modelVersions"][0]["id"])
    if not version.isdigit():
        raise toolbox._refuse("not_found", "这个链接里没找到模型", 404)
    d = _get(f"https://civitai.com/api/v1/model-versions/{version}")
    if d["model"]["type"] not in rules()["types"]:
        raise toolbox._refuse("not_a_lora", "这是一整套底子模型，不是画风或人物模型")
    files = [{"filename": f["name"], "url": f["downloadUrl"], "sha256": f["hashes"]["SHA256"].lower(), "size": round(f["sizeKB"] * 1024)} for f in d["files"] if f["name"].endswith(SAFE) and f.get("hashes", {}).get("SHA256")]
    return {"name": d["model"]["name"], "base": d["baseModel"], "words": "，".join(d.get("trainedWords") or []), "files": files}


def look_up(link: str) -> dict[str, Any]:
    """看看链接里是什么：名字、底子模型、触发词、能下的文件。"""
    u = urlparse(link.strip())
    path = [p for p in u.path.split("/") if p]
    site = {"huggingface.co": lambda: _hugging_face(path), "civitai.com": lambda: _civitai(path, parse_qs(u.query))}.get((u.hostname or "").removeprefix("www."))
    if u.scheme != "https" or site is None:
        raise toolbox._refuse("unknown_site", "现在能认 huggingface.co 和 civitai.com 的链接，别处的请先下到本机再选文件")
    found = site()
    small = [f for f in found["files"] if f["size"] <= rules()["max_gb"] * 1024**3]
    if not small:
        raise toolbox._refuse("no_file", "这里没有能用的画风或人物模型文件")
    return {**found, "files": small, "page": link.strip(), "family": _family(f"{found['base']} {found['name']}")}


def _suits(family: str) -> set[str]:
    return next((set(f["models"]) for f in rules()["families"] if f["id"] == family), set())


def bring_in(db: Session, stage_id: str, *, family: str, name: str, words: str, strength: float, link: str = "", sha256: str = "", asset_id: str = "") -> ToolboxItemModel:
    if not _suits(family):
        raise toolbox._refuse("no_family", "先选它是给哪个模型用的")
    if asset_id:
        asset = db.get(AssetModel, asset_id)
        if asset is None or not (asset.original_name or "").endswith(SAFE):
            raise toolbox._refuse("wrong_file", f"只收 {SAFE} 格式的文件")
        vault = AssetVault(settings.resolved_data_dir() / "vault")
        if (obj := vault.object_path(asset.sha256)).is_file():
            verify_lora_trust(obj, expected_sha256=asset.sha256, allowed_roots=[vault.objects_dir], filename=asset.original_name)
        file, page = {"filename": asset.original_name, "asset_id": asset.id, "sha256": asset.sha256, "size": asset.size}, ""
    else:
        found = look_up(link)
        file, page = next((f for f in found["files"] if f["sha256"] == sha256), found["files"][0]), found["page"]
    body = {**file, "page": page, "family": family, "words": words.strip(), "strength": strength}
    return toolbox.add(db, stage_id, "lora", name, body, "导入")


def items(db: Session, stage_id: str) -> list[ToolboxItemModel]:
    """存在哪个环节都一样，只要这个环节的模型用得上就列出来。"""
    here = {e["model"] for e in toolbox.flows(stage_id)}
    return [i for i in toolbox.of_kind(db, "lora") if _suits(toolbox.now(i)["body"]["family"]) & here]


def character_lora_ids(db: Session, project: ProjectModel, shot: ShotModel) -> list[str]:
    if (shot.camera or {}).get("disable_character_loras"):
        return []
    names = set((shot.camera or {}).get("references") or []) | set((shot.camera or {}).get("people") or [])
    if not names:
        return []
    rows = db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == project.id, CharacterBibleModel.name.in_(names), CharacterBibleModel.lora_lock_id.is_not(None))).all()
    return list(dict.fromkeys(r.lora_lock_id for r in rows if r.lora_lock_id))


def wear(db: Session, capability: str, picked: dict[str, Any], params: dict[str, Any], model_ids: list[str], extra_lora_ids: list[str] | None = None) -> tuple[dict[str, Any], list[str]]:
    chosen_ids = list(dict.fromkeys([*(picked.get("loras") or []), *(extra_lora_ids or [])]))
    if params.get("loras") or not chosen_ids:
        return params, model_ids
    mine = [toolbox.now(i)["body"] for w in chosen_ids if (i := db.get(ToolboxItemModel, w))]
    name = model_ids[0].partition("@")[0]
    if name == "default":
        name = next((e["model"] for x in mine for e in toolbox.flows(capability) if e["model"] in _suits(x["family"])), name)
        model_ids = [name]
    fits = [x for x in mine if name in _suits(x["family"])]
    if not fits:
        return params, model_ids
    words = "，".join(x["words"] for x in fits if x["words"] and x["words"] not in params.get("prompt", ""))
    worn = [{k: x[k] for k in ("filename", "url", "asset_id", "sha256", "strength") if k in x} for x in fits]
    return {**params, "loras": worn, **({"prompt": f"{params['prompt']}\n{words}"} if words and params.get("prompt") else {})}, model_ids


def training_options(db: Session | None = None) -> dict[str, Any]:
    cfg, ready = training_config(), []
    if db is not None:
        from . import production

        min_b = int(cfg["engine"]["min_vram_gb"] * (1024**3) * 0.95)
        ready = [{"id": w.id, "gpu_name": w.gpu_name, "vram_gb": round((w.vram_bytes or 0) / (1024**3), 1)} for w in db.scalars(select(WorkerModel).where(WorkerModel.pool == cfg["engine"]["pool"])) if production.is_online(w) and (w.vram_bytes == 0 or w.vram_bytes >= min_b)]
    fams = [{"id": fid, "name": s["name"], "stage": s["stage"], "arch": s["arch"], "default_steps": s["default_steps"], "resolution": s["resolution"], "uses_comfy_models_path": bool(s.get("uses_comfy_models_path"))} for fid, s in cfg["families"].items()]
    return {"engine": cfg["engine"], "consent": cfg["consent"], "limits": cfg["limits"], "defaults": cfg["defaults"], "families": fams, "ready_workers": ready, "gpu_16gb_ready": bool(ready)}


def validate_training_samples(db: Session, asset_ids: list[str], consent: dict[str, Any]) -> list[AssetModel]:
    cfg = training_config()
    if cfg["consent"].get("require_owner_confirmed", True) and not consent.get("owner_confirmed"):
        raise toolbox._refuse("consent_required", "训练人物 LoRA 前必须明确勾选素材授权确认", 403)
    if (basis := str(consent.get("rights_basis") or "").strip()) not in cfg["consent"].get("allowed_rights_basis", []):
        raise toolbox._refuse("invalid_rights_basis", f"授权依据无效：{basis or '未填写'}", 403)
    uids, lim = list(dict.fromkeys(asset_ids)), cfg["limits"]
    if not (lim["min_samples"] <= len(uids) <= lim["max_samples"]):
        raise toolbox._refuse("invalid_sample_count", f"样本数量需在 {lim['min_samples']} 到 {lim['max_samples']} 张之间", 422)
    assets: list[AssetModel] = []
    for aid in uids:
        if (asset := db.get(AssetModel, aid)) is None:
            raise toolbox._refuse("not_found", f"训练样本不存在：{aid}", 404)
        if not (asset.mime or "").startswith("image/"):
            raise toolbox._refuse("wrong_kind", f"训练样本必须是图片：{asset.original_name}", 422)
        assets.append(asset)
    allowed_rights = [r["id"] for r in load_config("viral.json")["rights"]]
    if bad := next((a.original_name for a in assets if db.scalar(select(ReferenceModel.id).where(ReferenceModel.source_asset_id == a.id, ReferenceModel.permission.not_in(allowed_rights)).limit(1))), None):
        raise toolbox._refuse("no_rights", f"“{bad}”属于未授权公开参考素材，严禁用于人物 LoRA 训练", 403)
    return assets


def build_train_config(db: Session, *, name: str, family: str, trigger_word: str, assets: list[AssetModel], consent: dict[str, Any], character_id: str = "", cast_id: str = "", project_id: str = "", steps: int | None = None, learning_rate: float | None = None, rank: int | None = None, resume_from_job_id: str = "") -> tuple[str, dict[str, Any], AssetModel]:
    cfg = training_config()
    if family not in cfg["families"]:
        raise toolbox._refuse("unknown_family", f"不支持的底模家族：{family}", 422)
    fam, dft, lim = cfg["families"][family], cfg["defaults"], cfg["limits"]
    trig = trigger_word.strip()
    if not re.fullmatch(lim["trigger_word_pattern"], trig):
        raise toolbox._refuse("invalid_trigger_word", "触发词格式不合法", 422)
    n_steps = int(steps if steps is not None else fam.get("default_steps", lim["default_steps"]))
    n_rank = int(rank if rank is not None else fam.get("network_rank", dft["network_rank"]))
    if not (lim["min_steps"] <= n_steps <= lim["max_steps"]) or not (lim["min_rank"] <= n_rank <= lim["max_rank"]):
        raise toolbox._refuse("invalid_hyperparams", "训练步数或 rank 超出允许范围", 422)
    lr, safe = float(learning_rate if learning_rate is not None else fam.get("lr", dft["lr"])), re.sub(r"[^A-Za-z0-9_\-]+", "_", name.strip()).strip("_") or "character_lora"
    resume_checkpoint: dict[str, Any] | None = None
    if resume_from_job_id and (prev := db.get(JobModel, resume_from_job_id)) is not None:
        for ev in reversed(prev.events or []):
            cps = (ev.get("metrics") or {}).get("checkpoints") or []
            if cps and isinstance(cps[-1], dict) and cps[-1].get("filename"):
                resume_checkpoint = dict(cps[-1])
                break
        if resume_checkpoint is None:
            for aid in reversed(prev.outputs or []):
                if (cp_asset := db.get(AssetModel, aid)) is not None and (cp_asset.original_name or "").lower().endswith(SAFE):
                    resume_checkpoint = {"filename": cp_asset.original_name, "sha256": cp_asset.sha256, "asset_id": cp_asset.id}
                    break
    train_section: dict[str, Any] = {
        "batch_size": int(dft["batch_size"]), "steps": n_steps, "gradient_checkpointing": bool(dft["gradient_checkpointing"]),
        "optimizer": dft["optimizer"], "lr": lr, "dtype": dft["dtype"], "cache_text_embeddings": bool(dft["cache_text_embeddings"]),
    }
    if resume_checkpoint and resume_checkpoint.get("filename"):
        train_section["resume_from_checkpoint"] = f"{{out}}/output/{safe}/{resume_checkpoint['filename']}"
    proc = {
        "type": "sd_trainer", "training_folder": "{out}/output", "device": "cuda:0", "trigger_word": trig,
        "network": {"type": dft["network_type"], "linear": n_rank, "linear_alpha": int(fam.get("network_alpha", n_rank))},
        "save": {"dtype": dft["save_dtype"], "save_every": int(fam.get("save_every", dft["save_every"])), "max_step_saves_to_keep": int(dft["max_step_saves_to_keep"])},
        "datasets": [{"folder_path": "{out}/dataset", "caption_ext": "txt", "default_caption": trig, "resolution": list(fam.get("resolution", dft["resolution"])), "cache_latents_to_disk": bool(dft["cache_latents_to_disk"])}],
        "train": train_section,
        "model": {"name_or_path": fam["default_model_ref"], "arch": fam["arch"], "quantize": bool(fam.get("quantize", dft["quantize"])), "qtype": fam.get("qtype", dft["qtype"]), "low_vram": bool(fam.get("low_vram", dft["low_vram"]))},
    }
    yaml_text = yaml.safe_dump({"job": "extension", "config": {"name": safe, "process": [proc]}}, allow_unicode=True, sort_keys=False)
    sample_captions = {a.original_name: trig for a in assets}
    sample_asset_captions = {a.id: trig for a in assets}
    manifest = {
        "schema": "narralume-lora-train/1", "name": name.strip() or safe, "safe_name": safe, "family": family, "stage": fam["stage"],
        "arch": fam["arch"], "trigger_word": trig, "sample_captions": sample_captions, "sample_asset_captions": sample_asset_captions,
        "steps": n_steps, "learning_rate": lr, "rank": n_rank, "engine": cfg["engine"],
        "low_vram": proc["model"]["low_vram"], "quantize": proc["model"]["quantize"], "qtype": proc["model"]["qtype"],
        "consent": {"owner_confirmed": bool(consent.get("owner_confirmed")), "rights_basis": str(consent.get("rights_basis") or ""), "note": str(consent.get("note") or "")},
        "samples": [{"asset_id": a.id, "sha256": a.sha256, "filename": a.original_name, "size": a.size} for a in assets],
        "character_id": character_id, "cast_id": cast_id, "project_id": project_id, "resume_from_job_id": resume_from_job_id,
        "resume_checkpoint": resume_checkpoint,
        "created_at": datetime.now(UTC).isoformat(),
    }
    vault = AssetVault(settings.resolved_data_dir() / "vault")
    _, size, digest = vault.store_bytes(json.dumps(manifest, ensure_ascii=False, indent=2).encode("utf-8"))
    manifest_asset = AssetModel(project_id=project_id or cast_id or "lora-training", sha256=digest, size=size, mime="application/json", media_info={"bytes": size}, source={"origin": "lora_train_manifest", "family": family, "character_id": character_id, "cast_id": cast_id}, immutable=True, original_name=f"{safe}.manifest.json")
    db.add(manifest_asset)
    db.flush()
    return yaml_text, manifest, manifest_asset


def on_train_done(db: Session, job: JobModel, metrics: dict[str, Any]) -> ToolboxItemModel | None:
    if job.kind != "lora.train":
        return None
    params, manifest = job.params or {}, (job.params or {}).get("manifest") or {}
    st_assets = [a for aid in (job.outputs or []) if (a := db.get(AssetModel, aid)) is not None and (a.original_name or "").lower().endswith(SAFE)]
    if not st_assets:
        return None
    final_asset, vault = st_assets[-1], AssetVault(settings.resolved_data_dir() / "vault")
    if (obj := vault.object_path(final_asset.sha256)).is_file():
        verify_lora_trust(obj, expected_sha256=final_asset.sha256, allowed_roots=[vault.objects_dir], filename=final_asset.original_name)
    by_sha = {a.sha256.lower(): a.id for a in st_assets}
    cps = [{"step": c.get("step"), "filename": c.get("filename", ""), "sha256": str(c.get("sha256", "")).lower(), "asset_id": c.get("asset_id") or by_sha.get(str(c.get("sha256", "")).lower(), "")} for c in (metrics.get("checkpoints") or []) if isinstance(c, dict) and c.get("sha256")]
    body = {
        "filename": final_asset.original_name, "asset_id": final_asset.id, "sha256": final_asset.sha256, "size": final_asset.size,
        "page": "", "family": manifest.get("family") or "", "words": manifest.get("trigger_word", ""), "strength": float(params.get("strength", 0.85)),
        "base_model_hash": str(metrics.get("base_model_hash") or ""), "training_manifest_asset_id": params.get("manifest_asset_id", ""),
        "checkpoints": cps or [{"step": manifest.get("steps"), "filename": final_asset.original_name, "sha256": final_asset.sha256, "asset_id": final_asset.id}],
        "train_job_id": job.id, "consent": manifest.get("consent") or {}, "samples": manifest.get("samples") or [],
    }
    existing = db.get(ToolboxItemModel, params.get("existing_lora_item_id") or "")
    if existing is not None and existing.kind == "lora":
        toolbox.save(existing, body, f"重新训练（任务 {job.id[:8]}）")
        item = existing
    else:
        item = toolbox.add(db, manifest.get("stage") or "video.generate", "lora", manifest.get("name") or final_asset.original_name, body, "角色训练入库")
    if (cid := manifest.get("character_id")) and (char := db.get(CharacterBibleModel, cid)) is not None:
        char.lora_lock_id = item.id
    if (cast_id := manifest.get("cast_id")) and (cast_item := db.get(CastModel, cast_id)) is not None:
        cast_item.design = {**(cast_item.design or {}), "lora_item_id": item.id}
    lineage.record_edges(db, [s["asset_id"] for s in (manifest.get("samples") or []) if s.get("asset_id")], [a.id for a in st_assets], relation="lora_trained_from", project_id=manifest.get("project_id") or cast_id or None)
    emit_event(db, "lora.trained", {"item_id": item.id, "job_id": job.id, "version": item.current, "asset_id": final_asset.id, "sha256": final_asset.sha256, "base_model_hash": body["base_model_hash"], "character_id": manifest.get("character_id") or "", "cast_id": manifest.get("cast_id") or ""}, project_id=manifest.get("project_id") or None)
    return item
