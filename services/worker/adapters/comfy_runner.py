"""Thin editable-JSON-template ComfyUI workflow instantiator for RTX 50-series video/image pool.

ZERO hardcoded ComfyUI node graphs or model name lists: every workflow loads from editable
`config/workflow_templates/comfyui_*.json` and submits via `comfy_http` (`/prompt`, `/history/`, `/view`).
"""
from __future__ import annotations

from typing import Any

from .comfy_http import (
    _comfy_cfg,
    discover_comfyui,
    submit_and_wait_comfyui,
    upload_image_to_comfyui,
    upload_video_to_comfyui,
)
from .workflow_loader import (
    load_workflow_template,
    pick_by_patterns as _pick,
    render_template_obj,
)


def _apply_step_tuning(base_steps: int, *, is_distilled: bool = False, quality_tier: str | None = None, steps_boost: bool = False) -> int:
    steps = int(base_steps)
    tier = str(quality_tier or "").strip().lower()
    if tier in {"fast", "draft", "efficiency_draft_then_upscale"} and not is_distilled:
        steps = max(8, int(round(steps * 0.75)))
    elif tier in {"quality", "high", "direct_hd", "cinema", "cinema_direct_hd"}:
        steps = max(steps + 2, int(round(steps * 1.25))) if not is_distilled else (steps + 2)
    if steps_boost:
        steps = steps + (2 if is_distilled else 6)
    return max(1, steps)


def build_live_image_workflow(
    prompt: str,
    catalog: dict[str, Any],
    width: int = 1024,
    height: int = 576,
    seed: int = 42,
    negative_prompt: str | None = None,
    model_override: str | None = None,
    quality_tier: str | None = None,
    steps_boost: bool = False,
    override_workflow: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], str]:
    """Instantiate external `comfyui_image_flux.json` or `comfyui_image_unet.json` template."""
    cfg = _comfy_cfg()
    neg = negative_prompt or str(cfg.get("default_negative_prompt") or "blurry, distorted, low quality")
    w, h = max(256, (int(width) // 16) * 16), max(256, (int(height) // 16) * 16)
    checkpoints, unets = catalog.get("checkpoints", []), catalog.get("unets", [])
    explicit = str(model_override).strip() if model_override else ""
    if explicit and explicit not in checkpoints and explicit not in unets:
        raise RuntimeError(f"WAITING_MODEL: 显式指定的图像模型 `{explicit}` 不在本机 ComfyUI 可用目录中，禁止静默替换")
    tpl_ckpt = load_workflow_template("comfyui_image_flux", override_workflow=override_workflow)
    ckpt_pats = (tpl_ckpt.get("model_selectors") or {}).get("checkpoints") or []
    ckpt = (explicit if explicit and explicit in checkpoints else None) or (
        None if (explicit and explicit in unets) else (_pick(checkpoints, ckpt_pats) or (checkpoints[0] if checkpoints else None))
    )
    if ckpt:
        is_schnell = "schnell" in ckpt.lower()
        steps = _apply_step_tuning(4 if is_schnell else 20, is_distilled=is_schnell, quality_tier=quality_tier, steps_boost=steps_boost)
        tokens = {
            "__CHECKPOINT__": ckpt, "__PROMPT__": prompt, "__NEGATIVE_PROMPT__": neg,
            "__LATENT_NODE__": "EmptySD3LatentImage" if "flux" in ckpt.lower() else "EmptyLatentImage",
            "__WIDTH__": w, "__HEIGHT__": h, "__SEED__": int(seed),
            "__STEPS__": steps, "__CFG__": 1.0 if is_schnell else 5.0,
            "__SAGE_MODE__": str(cfg.get("sage_attention_mode") or "sageattn_qk_int8_pv_fp16_cuda"),
        }
        wf = render_template_obj(tpl_ckpt["workflow"], tokens)
        if catalog.get("has_sage_kj") and tpl_ckpt.get("sage_patch_node"):
            sp = render_template_obj(tpl_ckpt["sage_patch_node"], tokens)
            nid = str(sp["node_id"])
            wf[nid] = {k: v for k, v in sp.items() if k not in {"node_id", "rebind_sampler_node"}}
            wf[str(sp["rebind_sampler_node"])]["inputs"]["model"] = [nid, 0]
        return wf, ckpt

    tpl_u = load_workflow_template("comfyui_image_unet", override_workflow=override_workflow)
    sels = tpl_u.get("model_selectors") or {}
    unet = (explicit if explicit and explicit in unets else _pick(unets, sels.get("unets") or []))
    clip, vae = _pick(catalog.get("clips", []), sels.get("clips") or []), _pick(catalog.get("vaes", []), sels.get("vaes") or [])
    if unet and clip and vae:
        wf_u = render_template_obj(tpl_u["workflow"], {"__UNET__": unet, "__CLIP__": clip, "__CLIP_TYPE__": "lumina2" if "z_image" in unet.lower() else "qwen_image", "__VAE__": vae, "__PROMPT__": prompt, "__NEGATIVE_PROMPT__": neg, "__WIDTH__": w, "__HEIGHT__": h, "__SEED__": int(seed)})
        if (quality_tier or steps_boost) and isinstance(wf_u.get("7"), dict) and isinstance(wf_u["7"].get("inputs"), dict):
            wf_u["7"]["inputs"]["steps"] = _apply_step_tuning(int(wf_u["7"]["inputs"].get("steps", 8)), is_distilled=True, quality_tier=quality_tier, steps_boost=steps_boost)
        return wf_u, unet
    raise RuntimeError("本机 ComfyUI 未检测到可用的图像 Checkpoint 或 UNET 模型，请先运行 scripts/install_gpu_50xx_engines.ps1")


def build_minimax_h3_video_workflow(
    prompt: str,
    catalog: dict[str, Any],
    *,
    start_image_name: str | None = None,
    end_image_name: str | None = None,
    ref_image_names: list[str] | None = None,
    guide_keyframes: list[tuple[int, str]] | None = None,
    width: int = 832,
    height: int = 480,
    duration_seconds: float = 5.0,
    seed: int = 42,
    quality_tier: str | None = None,
    steps_boost: bool = False,
    override_workflow: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], str]:
    """Instantiate external `comfyui_video_minimax_h3.json` template (FL2VA / Ref2VA / AddGuide)."""
    tpl = load_workflow_template("comfyui_video_minimax_h3", override_workflow=override_workflow)
    sels, opts = tpl.get("model_selectors") or {}, tpl.get("optional_nodes") or {}
    w, h = max(256, (int(width) // 32) * 32), max(256, (int(height) // 32) * 32)
    raw_f = max(5, int(round(duration_seconds * 24.0)))
    length = raw_f + (5 - (raw_f % 17)) % 17
    use_ref = bool(ref_image_names and catalog.get("has_minimax_h3_ref"))
    unet = _pick(catalog.get("unets", []), sels.get("unets_ref" if use_ref else "unets_fl2v") or [])
    clip = _pick(catalog.get("clips", []), sels.get("clips") or [])
    v_vae = _pick(catalog.get("vaes", []), sels.get("video_vaes") or [])
    a_vae = _pick(catalog.get("vaes", []), sels.get("audio_vaes") or [])
    lora = _pick(catalog.get("loras", []), sels.get("loras_ref" if use_ref else "loras_fl2v") or [])
    if not (unet and clip and v_vae and a_vae):
        raise RuntimeError("本机 ComfyUI 缺少 MiniMax H3 权重（UNET/Qwen3VL-CLIP/Video-VAE/Audio-VAE）")

    model_ref: list[Any] = ["1", 0]
    extra: dict[str, Any] = {}
    base_steps = 8 if (lora and "8step" in lora.lower()) else (4 if lora else 20)
    steps = _apply_step_tuning(base_steps, is_distilled=bool(lora), quality_tier=quality_tier, steps_boost=steps_boost)
    if lora:
        ln = render_template_obj(opts["lora"], {"__MODEL_REF__": model_ref, "__LORA__": lora})
        extra[str(ln.pop("node_id"))], model_ref = ln, ["5", 0]

    cond_tpl = render_template_obj(opts["ref_cond" if use_ref else "fl2v_cond"], {"__PROMPT__": prompt, "__WIDTH__": w, "__HEIGHT__": h, "__FRAMES__": length})
    if use_ref:
        for r_idx, r_name in enumerate((ref_image_names or [])[:9]):
            rnid = str(40 + r_idx)
            extra[rnid] = render_template_obj(opts["load_image"], {"__IMAGE__": r_name})
            cond_tpl["inputs"][f"ref_images.ref_image_{r_idx}"] = [rnid, 0]
    else:
        if start_image_name:
            extra["10"] = render_template_obj(opts["load_image"], {"__IMAGE__": start_image_name})
            cond_tpl["inputs"]["first_frame"] = ["10", 0]
        if end_image_name:
            extra["11"] = render_template_obj(opts["load_image"], {"__IMAGE__": end_image_name})
            cond_tpl["inputs"]["last_frame"] = ["11", 0]
    extra["6"] = cond_tpl

    cond_ref: list[Any] = ["6", 0]
    if guide_keyframes and catalog.get("has_minimax_add_guide", True):
        for g_idx, (frame_idx, img_name) in enumerate(guide_keyframes[:5]):
            lid, gid = str(30 + g_idx * 2), str(31 + g_idx * 2)
            extra[lid] = render_template_obj(opts["load_image"], {"__IMAGE__": img_name})
            extra[gid] = render_template_obj(opts["add_guide"], {"__COND_REF__": cond_ref, "__GUIDE_IMG_REF__": [lid, 0], "__FRAME_IDX__": int(frame_idx)})
            cond_ref = [gid, 0]

    v_lat_ref, a_lat_ref = (["18", 0], ["18", 1]) if catalog.get("has_separate_av", True) else (["13", 0], ["13", 0])
    if catalog.get("has_separate_av", True):
        sep = render_template_obj(opts["separate_av"], {})
        extra[str(sep.pop("node_id"))] = sep

    wf = render_template_obj(tpl["workflow"], {
        "__UNET__": unet, "__CLIP__": clip, "__VIDEO_VAE__": v_vae, "__AUDIO_VAE__": a_vae,
        "__FINAL_MODEL_REF__": model_ref, "__FINAL_COND_REF__": cond_ref,
        "__SEED__": int(seed), "__STEPS__": steps, "__V_LATENT_REF__": v_lat_ref, "__A_LATENT_REF__": a_lat_ref,
    })
    wf.update(extra)
    return wf, f"{unet}:{'ref2va' if use_ref else 'fl2va'}"


def _resolve_ref_strength(ref_strength: float | None, ref_weights: dict[str, Any] | None) -> float | None:
    if ref_strength is not None:
        return round(max(0.1, min(1.5, float(ref_strength))), 3)
    vals = [float(v) for v in (ref_weights or {}).values() if isinstance(v, (int, float))] if isinstance(ref_weights, dict) else []
    return round(max(0.1, min(1.5, max(vals))), 3) if vals else None


def _build_alt_video_workflow(family: str, prompt: str, catalog: dict[str, Any], *, width: int, height: int, frames: int, fps: float, seed: int, negative_prompt: str, model_override: str | None = None, quality_tier: str | None = None, steps_boost: bool = False, override_workflow: dict[str, Any] | None = None) -> tuple[dict[str, Any], str]:
    """Instantiate external `comfyui_video_hunyuan15.json` or `comfyui_video_ltx23.json` templates."""
    tpl = load_workflow_template("comfyui_video_hunyuan15" if family == "hunyuan15" else "comfyui_video_ltx23", override_workflow=override_workflow)
    raw_wf = tpl["workflow"] if isinstance(tpl.get("workflow"), dict) else {k: v for k, v in tpl.items() if not k.startswith("_") and isinstance(v, dict)}
    sels, explicit, clips = tpl.get("model_selectors") or {}, str(model_override or "").strip(), catalog.get("clips", [])
    is_file = any(explicit.lower().endswith(e) for e in (".safetensors", ".ckpt", ".gguf", ".pt"))
    steps = _apply_step_tuning(20, is_distilled=False, quality_tier=quality_tier, steps_boost=steps_boost)
    toks: dict[str, Any] = {"{{prompt}}": prompt, "__PROMPT__": prompt, "{{negative_prompt}}": negative_prompt, "__NEGATIVE_PROMPT__": negative_prompt, "{{seed}}": int(seed), "__SEED__": int(seed), "{{steps}}": steps, "__STEPS__": steps, "{{fps}}": float(fps), "__FPS__": float(fps), "__FILENAME_PREFIX__": f"video/narralume_{family}", "{{filename_prefix}}": f"video/narralume_{family}"}
    if family == "hunyuan15":
        unets, vaes = catalog.get("unets", []), catalog.get("vaes", [])
        if is_file and explicit not in unets:
            raise RuntimeError(f"WAITING_MODEL: 显式指定的 HunyuanVideo 模型 `{explicit}` 不在本机 ComfyUI 可用目录中，禁止静默替换")
        unet = (explicit if explicit in unets else None) or _pick(unets, sels.get("unets") or ("hunyuan",))
        c1 = _pick(clips, sels.get("clips1") or ("llava", "qwen", "t5", "clip_l")) or (clips[0] if clips else None)
        c2 = _pick(clips, sels.get("clips2") or ("clip_l", "clip_g", "llava")) or (clips[1] if len(clips) > 1 else c1)
        vae = _pick(vaes, sels.get("vaes") or ("hunyuan", "vae")) or (vaes[0] if vaes else None)
        if not (unet and c1 and c2 and vae):
            raise RuntimeError("WAITING_MODEL: 本机 ComfyUI 缺少 HunyuanVideo 1.5 所需权重（UNET / DualCLIP / VAE）")
        w, h, length = max(256, (int(width) // 16) * 16), max(256, (int(height) // 16) * 16), max(17, ((int(frames) - 1) // 4) * 4 + 1)
        toks.update({"{{unet_name}}": unet, "__UNET__": unet, "{{clip_name1}}": c1, "__CLIP1__": c1, "{{clip_name2}}": c2, "__CLIP2__": c2, "{{vae_name}}": vae, "__VAE__": vae, "{{width}}": w, "__WIDTH__": w, "{{height}}": h, "__HEIGHT__": h, "{{frames}}": length, "__FRAMES__": length})
        return render_template_obj(raw_wf, toks), f"{unet}:hunyuan15"
    all_ltx = list(catalog.get("checkpoints", [])) + list(catalog.get("unets", []))
    if is_file and explicit not in all_ltx:
        raise RuntimeError(f"WAITING_MODEL: 显式指定的 LTX-2.3 模型 `{explicit}` 不在本机 ComfyUI 可用目录中，禁止静默替换")
    ckpt = (explicit if explicit in all_ltx else None) or _pick(all_ltx, sels.get("checkpoints") or sels.get("unets") or ("ltx",))
    clip = _pick(clips, sels.get("clips") or ("t5xxl", "t5", "ltx", "gemma")) or (clips[0] if clips else None)
    if not (ckpt and clip):
        raise RuntimeError("WAITING_MODEL: 本机 ComfyUI 缺少 LTX-2.3 所需权重（Checkpoint / LTXV CLIP）")
    w, h, length = max(256, (int(width) // 32) * 32), max(256, (int(height) // 32) * 32), max(9, ((int(frames) - 1) // 8) * 8 + 1)
    toks.update({"{{ltx_checkpoint}}": ckpt, "__LTX_CHECKPOINT__": ckpt, "__CHECKPOINT__": ckpt, "{{clip_name}}": clip, "__CLIP__": clip, "{{width}}": w, "__WIDTH__": w, "{{height}}": h, "__HEIGHT__": h, "{{frames}}": length, "__FRAMES__": length})
    return render_template_obj(raw_wf, toks), f"{ckpt}:ltx23"


def build_live_video_workflow(prompt: str, catalog: dict[str, Any], start_image_name: str | None = None, end_image_name: str | None = None, camera: dict[str, Any] | None = None, lora_name: str | None = None, width: int = 832, height: int = 480, frames: int = 33, fps: float = 16.0, seed: int = 42, negative_prompt: str | None = None, model_override: str | None = None, quality_tier: str | None = None, steps_boost: bool = False, override_workflow: dict[str, Any] | None = None, engine: str | None = None, ref_strength: float | None = None, ref_weights: dict[str, Any] | None = None) -> tuple[dict[str, Any], str]:
    """Instantiate external `comfyui_video_wan22_i2v.json`, `comfyui_video_hunyuan15.json`, or `comfyui_video_ltx23.json`."""
    cfg = _comfy_cfg()
    neg = str(negative_prompt or cfg.get("default_negative_prompt") or "blurry, static, distorted")
    meta_tid = str(((override_workflow or {}).get("_meta") or {}).get("template_id") or "") if isinstance(override_workflow, dict) else ""
    hint = f"{engine or ''} {model_override or ''} {meta_tid}".lower()
    if "hunyuan" in hint or "ltx" in hint:
        return _build_alt_video_workflow("hunyuan15" if "hunyuan" in hint else "ltx23", prompt, catalog, width=width, height=height, frames=frames, fps=fps, seed=seed, negative_prompt=neg, model_override=model_override, quality_tier=quality_tier, steps_boost=steps_boost, override_workflow=override_workflow)
    tpl = load_workflow_template("comfyui_video_wan22_i2v", override_workflow=override_workflow)
    sels, opts = tpl.get("model_selectors") or {}, tpl.get("optional_nodes") or {}
    w, h = max(256, (int(width) // 16) * 16), max(256, (int(height) // 16) * 16)
    length = max(17, ((int(frames) - 1) // 4) * 4 + 1)
    unets = catalog.get("unets", [])
    explicit_v = str(model_override).strip() if model_override else ""
    if explicit_v and explicit_v not in unets:
        raise RuntimeError(f"WAITING_MODEL: 显式指定的视频模型 `{explicit_v}` 不在本机 ComfyUI 可用目录中，禁止静默替换")
    wan_unet = explicit_v or _pick(unets, sels.get("unets") or [])
    wan_clip = _pick(catalog.get("clips", []), sels.get("clips") or [])
    wan_vae = _pick(catalog.get("vaes", []), sels.get("vaes") or [])
    wan_lora = _pick(catalog.get("loras", []), sels.get("loras_low" if (wan_unet and "low_noise" in wan_unet.lower()) else "loras_high") or [])
    if not (wan_unet and wan_clip and wan_vae and catalog.get("has_wan_i2v") and catalog.get("has_create_video") and catalog.get("has_save_video")):
        raise RuntimeError("本机 ComfyUI 缺少 Wan 2.2 / UMT5 / Wan2.1 VAE 或 SaveVideo 节点，请先运行 scripts/install_gpu_50xx_engines.ps1")
    model_ref, extra, eff_ref_str = ["1", 0], {}, _resolve_ref_strength(ref_strength, ref_weights)
    base_steps, cfg_val = (4, 1.0) if wan_lora else (16, 5.0)
    steps = _apply_step_tuning(base_steps, is_distilled=bool(wan_lora), quality_tier=quality_tier, steps_boost=steps_boost)
    for flag, opt_key, tok in (
        (bool(wan_lora), "distill_lora", {"__DISTILL_LORA__": wan_lora}),
        (bool(lora_name and lora_name in (catalog.get("loras") or [])), "char_lora", {"__CHAR_LORA__": lora_name}),
        (bool(catalog.get("has_sage_kj")), "sage_kj", {"__SAGE_MODE__": str(cfg.get("sage_attention_mode") or "sageattn_qk_int8_pv_fp16_cuda")}),
    ):
        if flag:
            node = render_template_obj(opts[opt_key], {"__MODEL_REF__": model_ref, **tok})
            if opt_key == "char_lora" and eff_ref_str is not None:
                node["inputs"]["strength_model"] = eff_ref_str
            nid = str(node.pop("node_id"))
            extra[nid], model_ref = node, [nid, 0]
    cam_pose = (cfg.get("camera_pose_to_wan") or {}).get(str(camera.get("movement") or camera.get("motion") or "").lower().strip()) if isinstance(camera, dict) else None
    cond_key, mode_tag, cond_extra = "i2v", "i2v", {}
    if start_image_name:
        node = render_template_obj(opts["start_image"], {"__START_IMAGE__": start_image_name})
        nid = str(node.pop("node_id"))
        extra[nid], cond_extra["start_image"] = node, [nid, 0]
    if start_image_name and end_image_name and catalog.get("has_wan_fl2v"):
        node = render_template_obj(opts["end_image"], {"__END_IMAGE__": end_image_name})
        nid = str(node.pop("node_id"))
        extra[nid], cond_extra["end_image"], cond_key, mode_tag = node, [nid, 0], "fl2v", "fl2v"
    elif cam_pose and catalog.get("has_wan_camera") and not end_image_name:
        node = render_template_obj(opts["camera_embed"], {"__CAMERA_POSE__": cam_pose, "__WIDTH__": w, "__HEIGHT__": h, "__FRAMES__": length, "__CAMERA_SPEED__": float((camera or {}).get("speed", 1.0))})
        nid = str(node.pop("node_id"))
        extra[nid], cond_extra["camera_conditions"], cond_key, mode_tag = node, [nid, 0], "camera", f"cam:{cam_pose}"
    wf = render_template_obj(tpl["workflow"], {
        "__UNET__": wan_unet, "__CLIP__": wan_clip, "__VAE__": wan_vae,
        "__PROMPT__": prompt, "__NEGATIVE_PROMPT__": neg,
        "__VIDEO_COND_NODE__": (tpl.get("video_cond_nodes") or {}).get(cond_key, "WanImageToVideo"),
        "__WIDTH__": w, "__HEIGHT__": h, "__FRAMES__": length,
        "__FINAL_MODEL_REF__": model_ref, "__SEED__": int(seed), "__STEPS__": steps, "__CFG__": cfg_val,
        "__FPS__": float(fps), "__FILENAME_PREFIX__": f"video/narralume_wan22_{mode_tag.replace(':', '_')}",
    })
    wf["6"]["inputs"].update(cond_extra)
    wf.update(extra)
    if eff_ref_str is not None:
        for nd in wf.values():
            if isinstance(nd, dict) and "ipadapter" in str(nd.get("class_type") or "").lower() and isinstance(nd.get("inputs"), dict) and "weight" in nd["inputs"]:
                nd["inputs"]["weight"] = eff_ref_str
    return wf, f"{wan_unet}:{mode_tag}"


__all__ = [
    "discover_comfyui",
    "_pick",
    "upload_image_to_comfyui",
    "upload_video_to_comfyui",
    "build_live_image_workflow",
    "build_minimax_h3_video_workflow",
    "build_live_video_workflow",
    "submit_and_wait_comfyui",
]
