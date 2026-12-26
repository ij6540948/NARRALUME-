"""Thin external-template ComfyUI advanced workflow bridge (image edit, track, VACE, video extend).

ZERO hardcoded ComfyUI node graphs or model name lists: all graphs live in `config/workflow_templates/comfyui_*.json`.
"""
from __future__ import annotations

import hashlib
import json as _json
import subprocess
from pathlib import Path
from typing import Any

import httpx

from adapters.aux_engines import discover_aux_engines
from adapters.comfy_runner import _apply_step_tuning, _pick, build_live_video_workflow, submit_and_wait_comfyui, upload_image_to_comfyui
from adapters.workflow_loader import load_worker_studio_settings, load_workflow_template, render_template_obj

_EDIT_MODE_DIRECTIVES: dict[str, str] = {
    "wardrobe": "change only the subject's outfit and fabric textures naturally while strictly preserving face identity, pose, lighting and background",
    "replace_wardrobe": "change only the subject's outfit and fabric textures naturally while strictly preserving face identity, pose, lighting and background",
    "pose_expression": "adjust the subject's pose and facial expression naturally while strictly preserving identity, wardrobe and background composition",
    "replace_bg": "replace the background environment seamlessly while strictly preserving the foreground subject identity, hair edges and matching key lighting",
    "remove_object": "cleanly remove the masked target object and seamlessly reconstruct consistent natural background textures and lighting with zero artifacts",
    "relight": "relight and regrade the scene with physically consistent key shadows, specular highlights and skin tone bounce light while preserving structure",
    "lighting_color": "relight and regrade the scene with physically consistent key shadows, specular highlights and skin tone bounce light while preserving structure",
    "add_object": "seamlessly insert the requested object with accurate perspective, occlusion, contact shadows and matching scene lighting",
    "replace_object": "replace only the targeted object seamlessly while preserving surrounding geometry, lighting and perspective",
    "style_transfer": "restyle the image cohesively into the target artistic direction while preserving subject identity, layout and silhouette",
    "outpaint": "seamlessly extend the scene beyond the original frame with consistent perspective, textures and lighting",
}


def _condition_image_edit_prompt(prompt: str, edit_mode: str | None) -> str:
    mode = str(edit_mode or "").strip().lower()
    if not mode or mode in {"natural_edit", "inpaint"}:
        return prompt
    custom_map = (_comfy_cfg().get("image_edit_mode_prompts") or {}) if isinstance(_comfy_cfg().get("image_edit_mode_prompts"), dict) else {}
    directive = str(custom_map.get(mode) or _EDIT_MODE_DIRECTIVES.get(mode) or "").strip()
    if not directive or directive in prompt:
        return prompt
    return f"{prompt}, {directive}" if prompt.strip() else directive


def _comfy_cfg() -> dict[str, Any]:
    return dict(load_worker_studio_settings().get("comfyui_defaults") or {})


_PREVIS_DEFAULTS: dict[str, dict[str, str]] = {
    "camera": {"fpv": "first-person POV camera perspective", "truck_left": "smooth horizontal camera trucking left", "pedestal_up": "smooth vertical camera pedestal rising upward", "pull_out": "slow cinematic dolly pull-out revealing surroundings", "pan_left": "smooth cinematic camera pan left", "pan_right": "smooth cinematic camera pan right", "pan_up": "smooth cinematic camera tilt upward", "pan_down": "smooth cinematic camera tilt downward", "acw": "counter-clockwise orbital camera arc around subject"},
    "dof": {"shallow": "shallow depth of field, creamy cinematic bokeh", "medium": "balanced cinematic depth of field", "deep": "deep focus photography, crisp foreground and background"},
    "actor_pose": {"standing": "standing conversational blocking posture", "walking": "natural walking movement blocking", "confrontation": "tense face-to-face confrontation blocking", "seated": "seated indoor dialogue posture"},
    "lighting": {"studio_3point": "balanced studio three-point key and rim lighting", "noir_contrast": "high-contrast noir hard key lighting with deep dramatic shadows", "sunset_warm": "warm golden-hour sunset cinematic rim lighting", "overcast_soft": "soft diffused overcast naturalistic lighting"},
}


def enrich_prompt_with_camera(prompt: str, camera: dict[str, Any] | None) -> str:
    if not isinstance(camera, dict) or not camera:
        return prompt
    settings = load_worker_studio_settings()
    cfg = dict(settings.get("comfyui_defaults") or {})
    previs = settings.get("previs_prompt_tokens") or cfg.get("previs_prompt_tokens") or {}
    previs = previs if isinstance(previs, dict) else {}
    cam_map = {**_PREVIS_DEFAULTS["camera"], **{k: v for k, v in previs.items() if isinstance(v, str)}}
    for sub_k in ("camera", "shot_size", "movement"):
        if isinstance(previs.get(sub_k), dict):
            cam_map.update(previs[sub_k])
    cam_map.update(cfg.get("camera_prompt_map") or {})
    tags = [str(cam_map[v]) for k in ("shot_size", "movement", "motion") if (v := str(camera.get(k) or "").strip().lower()) in cam_map]
    for fld in ("dof", "actor_pose", "lighting"):
        if (v := str(camera.get(fld) or "").strip().lower()):
            sub = previs.get(fld) if isinstance(previs.get(fld), dict) else {}
            if (tok := sub.get(v) or (previs.get(v) if isinstance(previs.get(v), str) else None) or _PREVIS_DEFAULTS[fld].get(v)):
                tags.append(str(tok))
    if camera.get("lens_mm"):
        tags.append(f"{camera['lens_mm']}mm cinematic lens")
    tags = list(dict.fromkeys(t for t in tags if t))
    return f"{prompt}, {', '.join(tags)}" if tags else prompt


def interrupt_and_free_comfyui(base_url: str) -> dict[str, bool]:
    root, ok_int, ok_free = base_url.rstrip("/"), False, False
    try:
        with httpx.Client(timeout=5.0) as client:
            ok_int = client.post(f"{root}/interrupt").status_code == 200
            ok_free = client.post(f"{root}/free", json={"unload_models": False, "free_memory": True}).status_code == 200
    except Exception:
        pass
    return {"interrupted": ok_int, "vram_freed": ok_free}


def validate_workflow_against_object_info(base_url: str, workflow: dict[str, Any]) -> list[str]:
    try:
        r = httpx.get(f"{base_url.rstrip('/')}/object_info", timeout=6.0)
        obj_info = r.json() if r.status_code == 200 else None
    except Exception:
        obj_info = None
    if not isinstance(obj_info, dict):
        return []
    return sorted({str(n.get("class_type")) for n in workflow.values() if isinstance(n, dict) and n.get("class_type") not in obj_info})


def build_image_edit_workflow(prompt: str, catalog: dict[str, Any], source_image_name: str, *, mask_image_name: str | None = None, extra_ref_image_names: list[str] | None = None, outpaint_pad: dict[str, int] | None = None, protect_unmasked: bool = True, denoise: float = 0.65, seed: int = 42, lora_name: str | None = None, negative_prompt: str | None = None, model_override: str | None = None, width: int | None = None, height: int | None = None, edit_mode: str | None = None, quality_tier: str | None = None, steps_boost: bool = False, override_workflow: dict[str, Any] | None = None, ref_strength: float | None = None) -> tuple[dict[str, Any], str]:
    cfg = _comfy_cfg()
    eff_prompt = _condition_image_edit_prompt(prompt, edit_mode)
    neg = negative_prompt if negative_prompt is not None else str(cfg.get("default_negative_prompt") or "blurry, distorted, artifacts, watermark")
    explicit = str(model_override).strip() if model_override else ""
    ckpts, unets = catalog.get("checkpoints", []), catalog.get("unets", [])
    if explicit and explicit not in ckpts and explicit not in unets:
        raise RuntimeError(f"WAITING_MODEL: 显式指定的改图模型 `{explicit}` 不在本机 ComfyUI 可用目录中，禁止静默替换")
    tpl_q = load_workflow_template("comfyui_image_edit_qwen", override_workflow=override_workflow)
    sq, oq = tpl_q.get("model_selectors") or {}, tpl_q.get("optional_nodes") or {}
    q_unet = explicit if (explicit and explicit in unets) else _pick(unets, sq.get("unets") or [])
    q_clip, q_vae, q_lora = _pick(catalog.get("clips", []), sq.get("clips") or []), _pick(catalog.get("vaes", []), sq.get("vaes") or []), _pick(catalog.get("loras", []), sq.get("loras") or [])
    force_ckpt = bool(explicit and explicit in ckpts)
    if not outpaint_pad and not force_ckpt and catalog.get("has_qwen_edit") and q_unet and q_clip and q_vae:
        extra, m_ref, lat_ref, out_ref = {}, ["1", 0], ["12", 0], ["14", 0]
        if q_lora:
            ln = render_template_obj(oq["lightning_lora"], {"__LORA__": q_lora})
            nid = str(ln.pop("node_id"))
            extra[nid], m_ref = ln, [nid, 0]
        if mask_image_name:
            lm, sn = render_template_obj(oq["load_mask"], {"__MASK_IMAGE__": mask_image_name}), render_template_obj(oq["set_noise_mask"], {})
            extra[str(lm.pop("node_id"))] = lm
            sn_id = str(sn.pop("node_id"))
            extra[sn_id], lat_ref = sn, [sn_id, 0]
            if protect_unmasked and catalog.get("has_composite_masked", True):
                cm = render_template_obj(oq["composite_masked"], {})
                cm_id = str(cm.pop("node_id"))
                extra[cm_id], out_ref = cm, [cm_id, 0]
        steps = _apply_step_tuning(4 if q_lora else 20, is_distilled=bool(q_lora), quality_tier=quality_tier, steps_boost=steps_boost)
        wf_q = render_template_obj(tpl_q["workflow"], {"__UNET__": q_unet, "__CLIP__": q_clip, "__VAE__": q_vae, "__SOURCE_IMAGE__": source_image_name, "__MODEL_REF__": m_ref, "__PROMPT__": eff_prompt, "__NEGATIVE_PROMPT__": neg, "__LATENT_REF__": lat_ref, "__SEED__": int(seed), "__STEPS__": steps, "__CFG__": 1.0 if q_lora else 4.0, "__OUT_IMAGE_REF__": out_ref})
        for r_idx, r_name in enumerate((extra_ref_image_names or [])[:2], start=2):
            nid, snid = str(20 + r_idx), str(25 + r_idx)
            extra[nid] = render_template_obj(oq["extra_ref_load"], {"__REF_IMAGE__": r_name})
            extra[snid] = render_template_obj(oq["extra_ref_scale"], {"__REF_LOAD_REF__": [nid, 0]})
            wf_q["8"]["inputs"][f"image{r_idx}"] = wf_q["9"]["inputs"][f"image{r_idx}"] = [snid, 0]
        wf_q.update(extra)
        tag = f"qwen_edit_{steps}step" + ("_masked" if mask_image_name else "") + (f"_refs{1 + len(extra_ref_image_names or [])}" if extra_ref_image_names else "")
        return wf_q, f"{q_unet}:{tag}"

    tpl_i = load_workflow_template("comfyui_image_edit_img2img", override_workflow=override_workflow)
    si, oi = tpl_i.get("model_selectors") or {}, tpl_i.get("optional_nodes") or {}
    ckpt = explicit if force_ckpt else (_pick(ckpts, si.get("checkpoints") or []) or (ckpts[0] if ckpts else None))
    if not ckpt:
        raise RuntimeError("本机 ComfyUI 未检测到可用的图像 Checkpoint 或 Qwen-Image-Edit 模型，无法执行局部编辑/图生图")

    is_schnell, extra_i, src_px_ref, mask_ref, model_ref, latent_ref, out_img_ref = "schnell" in ckpt.lower(), {}, ["4", 0], None, ["1", 0], ["5", 0], ["7", 0]
    if outpaint_pad and catalog.get("has_outpaint", True):
        op = render_template_obj(oi["outpaint"], {"__PAD_LEFT__": max(0, int(outpaint_pad.get("left", 128))), "__PAD_TOP__": max(0, int(outpaint_pad.get("top", 0))), "__PAD_RIGHT__": max(0, int(outpaint_pad.get("right", 128))), "__PAD_BOTTOM__": max(0, int(outpaint_pad.get("bottom", 0))), "__PAD_FEATHER__": max(8, int(outpaint_pad.get("feathering", 40)))})
        op_id = str(op.pop("node_id"))
        extra_i[op_id], src_px_ref, mask_ref = op, [op_id, 0], [op_id, 1]
    if lora_name and lora_name in (catalog.get("loras") or []):
        ln = render_template_obj(oi["char_lora"], {"__MODEL_REF__": model_ref, "__CHAR_LORA__": lora_name})
        if ref_strength is not None:
            ln["inputs"]["strength_model"] = round(max(0.1, min(1.5, float(ref_strength))), 3)
        ln_id = str(ln.pop("node_id"))
        extra_i[ln_id], model_ref = ln, [ln_id, 0]
    if catalog.get("has_sage_kj"):
        sg = render_template_obj(oi["sage_kj"], {"__MODEL_REF__": model_ref, "__SAGE_MODE__": str(cfg.get("sage_attention_mode") or "sageattn_qk_int8_pv_fp16_cuda")})
        sg_id = str(sg.pop("node_id"))
        extra_i[sg_id], model_ref = sg, [sg_id, 0]
    if mask_image_name and not mask_ref:
        lm = render_template_obj(oi["load_mask"], {"__MASK_IMAGE__": mask_image_name})
        lm_id = str(lm.pop("node_id"))
        extra_i[lm_id], mask_ref = lm, [lm_id, 0]
    if mask_ref:
        sn = render_template_obj(oi["set_noise_mask"], {"__MASK_REF__": mask_ref})
        sn_id = str(sn.pop("node_id"))
        extra_i[sn_id], latent_ref = sn, [sn_id, 0]
    if mask_ref and protect_unmasked and not outpaint_pad and catalog.get("has_composite_masked", True):
        cm = render_template_obj(oi["composite_masked"], {"__SRC_PX_REF__": src_px_ref, "__MASK_REF__": mask_ref})
        cm_id = str(cm.pop("node_id"))
        extra_i[cm_id], out_img_ref = cm, [cm_id, 0]
    steps_i = _apply_step_tuning(6 if is_schnell else 20, is_distilled=is_schnell, quality_tier=quality_tier, steps_boost=steps_boost)
    wf = render_template_obj(tpl_i["workflow"], {"__CHECKPOINT__": ckpt, "__PROMPT__": eff_prompt, "__NEGATIVE_PROMPT__": neg, "__SOURCE_IMAGE__": source_image_name, "__SRC_PX_REF__": src_px_ref, "__FINAL_MODEL_REF__": model_ref, "__LATENT_REF__": latent_ref, "__SEED__": int(seed), "__STEPS__": steps_i, "__CFG__": 1.0 if is_schnell else 5.5, "__DENOISE__": 1.0 if outpaint_pad else max(0.15, min(1.0, float(denoise))), "__OUT_IMAGE_REF__": out_img_ref, "__FILENAME_PREFIX__": "narralume_outpaint" if outpaint_pad else "narralume_edit"})
    wf.update(extra_i)
    return wf, f"{ckpt}:{'outpaint' if outpaint_pad else 'img2img'}"


def build_wan_motion_track_workflow(prompt: str, catalog: dict[str, Any], start_image_name: str, track_coords: list[dict[str, Any]], *, width: int = 832, height: int = 480, frames: int = 33, fps: float = 16.0, seed: int = 42) -> tuple[dict[str, Any], str]:
    tpl = load_workflow_template("comfyui_video_wan_move_track")
    sels = tpl.get("model_selectors") or {}
    wan_unet, wan_clip, wan_vae = _pick(catalog.get("unets", []), sels.get("unets") or []), _pick(catalog.get("clips", []), sels.get("clips") or []), _pick(catalog.get("vaes", []), sels.get("vaes") or [])
    if not (wan_unet and wan_clip and wan_vae and catalog.get("has_wan_move_track")):
        raise RuntimeError("本机 ComfyUI 缺少 WanMoveTrackToVideo 节点或 Wan 2.2 权重")
    coords_str = _json.dumps([[{"x": int(p.get("x", 0)), "y": int(p.get("y", 0))} for p in (track_coords or [{"x": 120, "y": 120}, {"x": 400, "y": 140}])]])
    wf = render_template_obj(tpl["workflow"], {"__UNET__": wan_unet, "__CLIP__": wan_clip, "__VAE__": wan_vae, "__PROMPT__": prompt, "__NEGATIVE_PROMPT__": str(_comfy_cfg().get("default_negative_prompt") or "blurry, distorted"), "__START_IMAGE__": start_image_name, "__TRACK_COORDS__": coords_str, "__WIDTH__": max(256, (int(width) // 16) * 16), "__HEIGHT__": max(256, (int(height) // 16) * 16), "__FRAMES__": max(17, ((int(frames) - 1) // 4) * 4 + 1), "__SEED__": int(seed), "__FPS__": float(fps)})
    return wf, f"{wan_unet}:wan_move_track"


def extract_last_frame(video_path: Path, out_png: Path) -> Path:
    ffmpeg = discover_aux_engines().get("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("FFmpeg 未就绪，无法抽取视频末帧用于续写")
    out_png.parent.mkdir(parents=True, exist_ok=True)
    res = subprocess.run([ffmpeg, "-y", "-sseof", "-0.15", "-i", str(video_path), "-update", "1", "-frames:v", "1", str(out_png)], capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_png.is_file():
        subprocess.run([ffmpeg, "-y", "-i", str(video_path), "-frames:v", "1", str(out_png)], capture_output=True, text=True, check=False)
    if not out_png.is_file():
        raise RuntimeError("视频末帧抽取失败")
    return out_png


def build_wan_vace_video_edit_workflow(prompt: str, catalog: dict[str, Any], *, edit_mode: str = "remove_object", control_video_name: str | None = None, drive_video_name: str | None = None, ref_image_name: str | None = None, mask_image_name: str | None = None, width: int = 640, height: int = 384, frames: int = 25, fps: float = 16.0, seed: int = 42, ref_strength: float | None = None) -> tuple[dict[str, Any], str]:
    tpl = load_workflow_template("comfyui_video_wan_vace")
    sels, opts = tpl.get("model_selectors") or {}, tpl.get("optional_nodes") or {}
    use_remover = edit_mode == "remove_object" and bool(catalog.get("has_minimax_remover"))
    unet = _pick(catalog.get("unets", []), sels.get("unets_remover" if use_remover else "unets_wan") or [])
    wan_clip, wan_vae = _pick(catalog.get("clips", []), sels.get("clips") or []), _pick(catalog.get("vaes", []), sels.get("vaes") or [])
    if not (unet and wan_clip and wan_vae):
        raise RuntimeError("本机 ComfyUI 缺少 Wan VACE / MiniMaxRemover 视频编辑所需权重")
    w, h, length, extra = max(256, (int(width) // 16) * 16), max(256, (int(height) // 16) * 16), max(17, ((int(frames) - 1) // 4) * 4 + 1), {}
    src_vid = drive_video_name if (edit_mode == "motion_transfer" and drive_video_name) else control_video_name
    vid_frames_ref: list[Any] | None = None
    if src_vid and "load_video" in opts and "video_frames" in opts:
        lv = render_template_obj(opts["load_video"], {"__CONTROL_VIDEO__": src_vid})
        lv_id = str(lv.pop("node_id"))
        vf = render_template_obj(opts["video_frames"], {})
        vf_id = str(vf.pop("node_id"))
        vf["inputs"]["video"] = [lv_id, 0]
        extra[lv_id], extra[vf_id], vid_frames_ref = lv, vf, [vf_id, 0]
    if edit_mode == "motion_transfer" and catalog.get("has_wan_animate") and ref_image_name:
        rn, an = render_template_obj(opts["ref_image"], {"__REF_IMAGE__": ref_image_name}), render_template_obj(opts["wan_animate"], {"__WIDTH__": w, "__HEIGHT__": h, "__FRAMES__": length})
        if vid_frames_ref:
            an["inputs"]["pose_video"] = an["inputs"]["face_video"] = vid_frames_ref
        if mask_image_name:
            mn = render_template_obj(opts["mask_image"], {"__MASK_IMAGE__": mask_image_name})
            mn_id = str(mn.pop("node_id"))
            extra[mn_id], an["inputs"]["character_mask"] = mn, [mn_id, 0]
        extra[str(rn.pop("node_id"))], extra[str(an.pop("node_id"))], tag = rn, an, "wan_animate_motion_transfer"
    else:
        vn = render_template_obj(opts["wan_vace"], {"__WIDTH__": w, "__HEIGHT__": h, "__FRAMES__": length})
        if ref_strength is not None:
            vn["inputs"]["strength"] = round(max(0.1, min(1.5, float(ref_strength))), 3)
        if vid_frames_ref:
            vn["inputs"]["control_video"] = vid_frames_ref
        if ref_image_name:
            rn = render_template_obj(opts["ref_image"], {"__REF_IMAGE__": ref_image_name})
            rn_id = str(rn.pop("node_id"))
            extra[rn_id], vn["inputs"]["reference_image"] = rn, [rn_id, 0]
        if mask_image_name:
            mn = render_template_obj(opts["mask_image"], {"__MASK_IMAGE__": mask_image_name})
            mn_id = str(mn.pop("node_id"))
            extra[mn_id], vn["inputs"]["control_masks"] = mn, [mn_id, 0]
        extra[str(vn.pop("node_id"))], tag = vn, f"{'minimax_remover' if use_remover else 'wan_vace'}_{edit_mode}"
    wf = render_template_obj(tpl["workflow"], {"__UNET__": unet, "__WEIGHT_DTYPE__": "default" if use_remover else "fp8_e4m3fn", "__CLIP__": wan_clip, "__VAE__": wan_vae, "__PROMPT__": prompt or "clean seamless video continuation", "__NEGATIVE_PROMPT__": str(_comfy_cfg().get("default_negative_prompt") or "blurry, artifacts"), "__SEED__": int(seed), "__FPS__": float(fps), "__FILENAME_PREFIX__": f"video/narralume_{tag}"})
    wf.update(extra)
    return wf, f"{unet}:{tag}"


def stitch_extended_video(orig_mp4: Path, ext_mp4: Path, out_mp4: Path, *, width: int = 832, height: int = 480, fps: float = 16.0) -> Path:
    ffmpeg = discover_aux_engines().get("ffmpeg")
    if not ffmpeg:
        return ext_mp4
    seg1, seg2 = out_mp4.parent / f"{out_mp4.stem}_part1.mp4", out_mp4.parent / f"{out_mp4.stem}_part2.mp4"
    vf = f"scale={width}:{height}:force_original_aspect_ratio=decrease,pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p"
    for src, dst in ((orig_mp4, seg1), (ext_mp4, seg2)):
        subprocess.run([ffmpeg, "-y", "-i", str(src), "-vf", vf, "-r", str(max(1, int(round(fps)))), "-c:v", "libx264", "-an", str(dst)], capture_output=True, text=True, check=False)
    if not (seg1.is_file() and seg2.is_file()):
        return ext_mp4
    lst = out_mp4.parent / f"{out_mp4.stem}_concat.txt"
    lst.write_text(f"file '{seg1.as_posix()}'\nfile '{seg2.as_posix()}'\n", encoding="utf-8")
    res = subprocess.run([ffmpeg, "-y", "-f", "concat", "-safe", "0", "-i", str(lst), "-c:v", "copy", str(out_mp4)], capture_output=True, text=True, check=False)
    return out_mp4 if res.returncode == 0 and out_mp4.is_file() else ext_mp4


def execute_video_extend(comfy: dict[str, Any], input_files: list[Path], prompt: str, params: dict[str, Any], work_dir: Path, on_progress=None, *, cancel_event=None, on_preview_frame=None) -> tuple[list[dict[str, Any]], str]:
    orig_video = next((p for p in input_files if p.suffix.lower() in {".mp4", ".mov", ".webm"}), None)
    start_img_name = upload_image_to_comfyui(comfy["url"], (last_png := extract_last_frame(orig_video, work_dir / "last_frame.png")).name, last_png.read_bytes()) if orig_video else (upload_image_to_comfyui(comfy["url"], input_files[0].name, input_files[0].read_bytes()) if (input_files and input_files[0].suffix.lower() in {".png", ".jpg", ".jpeg", ".webp"}) else None)
    w, h, fps = int(params.get("width", 832)), int(params.get("height", 480)), float(params.get("fps", 16.0))
    wf, model_used = build_live_video_workflow(prompt=enrich_prompt_with_camera(prompt, params.get("camera")), catalog=comfy, start_image_name=start_img_name, width=w, height=h, frames=int(params.get("frames", 33)), fps=fps, seed=int(params.get("seed", 42)), ref_weights=params.get("ref_weights"))
    if (missing := validate_workflow_against_object_info(comfy["url"], wf)):
        raise RuntimeError(f"ComfyUI 缺少节点，拒绝提交：{', '.join(missing)}")
    artifacts = submit_and_wait_comfyui(comfy["url"], wf, on_progress=on_progress, cancel_event=cancel_event, on_preview_frame=on_preview_frame)
    if orig_video and artifacts and artifacts[0]["filename"].endswith(".mp4") and params.get("stitch", True):
        ext_path = work_dir / "extension_only.mp4"
        ext_path.write_bytes(artifacts[0]["bytes"])
        raw = stitch_extended_video(orig_video, ext_path, work_dir / "extended_stitched.mp4", width=w, height=h, fps=fps).read_bytes()
        artifacts[0] = {**artifacts[0], "filename": "narralume_extended.mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}
    return artifacts, f"{model_used}:extend"


def execute_multi_segment_video(comfy: dict[str, Any], base_artifacts: list[dict[str, Any]], prompt: str, params: dict[str, Any], work_dir: Path, on_progress=None, *, cancel_event=None, on_preview_frame=None) -> tuple[list[dict[str, Any]], str]:
    ext_segs = [int(f) for f in (params.get("extend_segments") or []) if int(f) >= 17]
    if not ext_segs or not base_artifacts:
        return base_artifacts, ""
    w, h, fps, base_seed = int(params.get("width", 832)), int(params.get("height", 480)), float(params.get("fps", 16.0)), int(params.get("seed", 42))
    cur_path, last_model = work_dir / "seg_accum_0.mp4", ""
    cur_path.write_bytes(base_artifacts[0]["bytes"])
    for idx, seg_frames in enumerate(ext_segs, start=1):
        if cancel_event is not None and getattr(cancel_event, "is_set", lambda: False)():
            raise RuntimeError("多段视频续写已被用户取消")
        if on_progress:
            on_progress(min(0.92, 0.45 + 0.45 * (idx / (len(ext_segs) + 1))), f"按目标时长自动续写第 {idx + 1}/{len(ext_segs) + 1} 段（{seg_frames} 帧）...")
        seg_arts, last_model = execute_video_extend(comfy, [cur_path], prompt, {**params, "frames": seg_frames, "width": w, "height": h, "fps": fps, "seed": base_seed + idx * 101, "stitch": True}, work_dir / f"seg_{idx}", on_progress=on_progress, cancel_event=cancel_event, on_preview_frame=on_preview_frame)
        if not seg_arts:
            break
        cur_path = work_dir / f"seg_accum_{idx}.mp4"
        cur_path.write_bytes(seg_arts[0]["bytes"])
    raw = cur_path.read_bytes()
    return [{**base_artifacts[0], "filename": "narralume_full_shot.mp4", "bytes": raw, "sha256": hashlib.sha256(raw).hexdigest(), "size": len(raw)}], f"{last_model}:multi_seg({len(ext_segs) + 1})"
