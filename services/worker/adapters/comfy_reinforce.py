"""Unmodified Official ComfyUI Wave 4 Reinforce Workflow Compiler & Executors (补15 / 补21 / 补11)."""
from __future__ import annotations

import copy
import json
import mimetypes
from pathlib import Path
from typing import Any

import httpx

from .comfy_advanced import validate_workflow_against_object_info
from .comfy_http import submit_and_wait_comfyui, upload_image_to_comfyui, upload_video_to_comfyui
from .workflow_loader import _candidate_config_roots

_IMG_EXTS, _VID_EXTS, _AUD_EXTS = {".png", ".jpg", ".jpeg", ".webp"}, {".mp4", ".mov", ".webm", ".mkv"}, {".wav", ".mp3", ".flac", ".ogg", ".m4a"}
_SKIP_TYPES = {"MarkdownNote", "Note", "Reroute", "PreviewAny", "PreviewImage"}
_WIDGET_TYPES = {"STRING", "INT", "FLOAT", "BOOLEAN", "COMBO", "COMFY_DYNAMICCOMBO_V3"}
_WIDGET_SCHEMA: dict[str, tuple[str | None, ...]] = {
    "LoadImage": ("image", None), "LoadVideo": ("file", None), "LoadAudio": ("audio", None, None),
    "SaveImage": ("filename_prefix",), "SaveVideo": ("filename_prefix", "format", "codec"),
    "CreateVideo": ("fps", "bit_depth", "color_space", "chroma_subsampling"), "ImageScaleToMaxDimension": ("upscale_method", "largest_size"),
    "PrimitiveStringMultiline": ("value",), "PrimitiveInt": ("value", None), "PrimitiveFloat": ("value",), "PrimitiveBoolean": ("value",),
    "UNETLoader": ("unet_name", "weight_dtype"), "CLIPLoader": ("clip_name", "type", "device"), "VAELoader": ("vae_name",),
    "CLIPVisionLoader": ("clip_name",), "CheckpointLoaderSimple": ("ckpt_name",), "LoraLoaderModelOnly": ("lora_name", "strength_model"),
    "ModelPatchLoader": ("name",), "AudioEncoderLoader": ("audio_encoder_name",), "CLIPTextEncode": ("text",), "CLIPVisionEncode": ("crop",),
    "ModelSamplingAuraFlow": ("shift",), "ModelSamplingSD3": ("shift",), "EmptyQwenImageLayeredLatentImage": ("width", "height", "layers", "batch_size"),
    "LatentCut": ("dim", "index", "amount"), "LatentCutToBatch": ("dim", "slice_size"), "TrimVideoLatent": ("trim_amount",),
    "KSampler": ("seed", None, "steps", "cfg", "sampler_name", "scheduler", "denoise"), "KSamplerSelect": ("sampler_name",),
    "BasicScheduler": ("scheduler", "steps", "denoise"), "CFGGuider": ("cfg",), "RandomNoise": ("noise_seed", None),
    "SamplerCustom": ("add_noise", "noise_seed", None, "cfg"), "AudioConcat": ("direction",), "ImageFromBatch": ("batch_index", "length"),
    "ImageStitch": ("direction", "match_image_size", "spacing_width", "spacing_color"), "ColorTransfer": ("method", "source_stats", "strength"),
    "ResizeImageMaskNode": ("resize_type", "resize_type.width", "resize_type.height", "resize_type.crop", "scale_method"),
    "ComfySwitchNode": ("switch",), "ComfyMathExpression": ("expression",),
    "ContextWindowsManual": ("context_length", "context_overlap", "context_schedule", "context_stride", "closed_loop", "fuse_method", "dim", "freenoise", "cond_retain_index_list", "split_conds_to_windows", "latent_retain_index_list", "causal_window_fix"),
    "WanInfiniteTalkToVideo": ("mode", "width", "height", "length", "motion_frame_count", "audio_scale"),
    "WanAnimate2ToVideo": ("width", "height", "length", "batch_size", "video_frame_offset", "pose_strength", "pose_start_percent", "pose_end_percent", "reference_image_strength"),
    "WanAnimate2Cache": ("device", "dtype"), "SAM3_VideoTrack": ("detection_threshold", "max_objects", "detect_interval"),
    "WanSCAILToVideo": ("width", "height", "length", "batch_size", "pose_strength", "pose_start", "pose_end", "video_frame_offset", "previous_frame_count", "replacement_mode"),
    "SCAIL2ColoredMask": ("object_indices", "sort_by", "replacement_mode"),
}
_LOADER_KEYS: dict[str, tuple[str, str]] = {
    "UNETLoader": ("unet_name", "unets"), "CLIPLoader": ("clip_name", "clips"), "VAELoader": ("vae_name", "vaes"),
    "LoraLoaderModelOnly": ("lora_name", "loras"), "CheckpointLoaderSimple": ("ckpt_name", "checkpoints"),
    "CLIPVisionLoader": ("clip_name", "clip_visions"), "ModelPatchLoader": ("name", "model_patches"), "AudioEncoderLoader": ("audio_encoder_name", "audio_encoders"),
}
_WEIGHT_TOKENS = ("qwen_image_layered_control", "qwen_image_layered_vae", "qwen_image_layered", "qwen_2.5_vl", "infinitetalk", "wav2vec2", "wan_animate_2", "scail_2_dpo", "scail_2", "sam3", "clip_vision_h", "umt5_xxl", "wan2_1_vae", "wan_2.1_vae", "lightx2v", "wan2_1-i2v")


def load_official_comfy_workflow(filename: str) -> dict[str, Any]:
    safe = Path(str(filename or "")).name
    safe = safe if safe.endswith(".json") else f"{safe}.json"
    for root in _candidate_config_roots():
        if (fp := root / "comfy_workflows" / safe).is_file():
            return json.loads(fp.read_text(encoding="utf-8"))
    raise FileNotFoundError(f"未找到官方 ComfyUI 工作流文件：config/comfy_workflows/{safe}")


def _widget_inputs(ctype: str, wv: Any) -> dict[str, Any]:
    return {k: copy.deepcopy(wv[i]) for i, k in enumerate(_WIDGET_SCHEMA.get(ctype) or ()) if k and i < len(wv) and wv[i] is not None} if isinstance(wv, list) else {}


def _prune_to_targets(prompt: dict[str, Any], target_ids: list[str]) -> dict[str, Any]:
    keep, stack = set(), [tid for tid in target_ids if tid in prompt]
    while stack:
        if (nid := stack.pop()) in keep or nid not in prompt:
            continue
        keep.add(nid)
        stack.extend(v[0] for v in (prompt[nid].get("inputs") or {}).values() if isinstance(v, list) and len(v) == 2 and isinstance(v[0], str))
    return {nid: copy.deepcopy(prompt[nid]) for nid in prompt if nid in keep}


def compile_ui_workflow_to_api(raw_graph: dict[str, Any], *, keep_output_ids: list[str] | None = None) -> dict[str, Any]:
    """Compile unmodified ComfyUI UI-graph (with V3 Subgraphs) into ComfyUI `/prompt` API JSON."""
    if "nodes" not in raw_graph:
        return copy.deepcopy(raw_graph)
    subgraphs = {str(sg["id"]): sg for sg in ((raw_graph.get("definitions") or {}).get("subgraphs") or []) if isinstance(sg, dict)}
    top_links = {int(lk[0]): (str(lk[1]), int(lk[2])) for lk in (raw_graph.get("links") or []) if isinstance(lk, list) and len(lk) >= 5}
    active_top = [n for n in (raw_graph.get("nodes") or []) if int(n.get("mode", 0)) not in (2, 4) and str(n.get("type", "")) not in _SKIP_TYPES]
    sg_out_map = {
        (str(n["id"]), int(lk.get("target_slot", 0))): [f"{n['id']}:{lk['origin_id']}", int(lk.get("origin_slot", 0))]
        for n in active_top if str(n.get("type", "")) in subgraphs
        for lk in (subgraphs[str(n["type"])].get("links") or []) if isinstance(lk, dict) and int(lk.get("target_id", 0)) == -20
    }
    _ref = lambda lid: (sg_out_map.get(r, [r[0], r[1]]) if (r := top_links.get(int(lid))) else None)
    prompt: dict[str, Any] = {}
    for n in active_top:
        nid, ctype = str(n["id"]), str(n.get("type", ""))
        if ctype not in subgraphs:
            ins = _widget_inputs(ctype, n.get("widgets_values"))
            for inp in n.get("inputs") or []:
                if inp.get("link") is not None and (res := _ref(inp["link"])):
                    ins[str(inp["name"])] = res
            prompt[nid] = {"class_type": ctype, "inputs": ins}
            continue
        sg, p_in_map = subgraphs[ctype], {str(i.get("name")): i for i in (n.get("inputs") or [])}
        p_widgets = n.get("widgets_values") if isinstance(n.get("widgets_values"), list) else []
        slot_vals, w_idx = {}, 0
        for s_idx, sg_in in enumerate(sg.get("inputs") or []):
            is_w, p_in = str(sg_in.get("type", "")) in _WIDGET_TYPES, p_in_map.get(str(sg_in.get("name")))
            if p_in and p_in.get("link") is not None and (res := _ref(p_in["link"])):
                slot_vals[s_idx] = res
            elif is_w and w_idx < len(p_widgets):
                slot_vals[s_idx] = copy.deepcopy(p_widgets[w_idx])
            w_idx += int(is_w)
        sg_links = {int(lk["id"]): lk for lk in (sg.get("links") or []) if isinstance(lk, dict)}
        for sn in sg.get("nodes") or []:
            st = str(sn.get("type", ""))
            if int(sn.get("mode", 0)) in (2, 4) or st in _SKIP_TYPES:
                continue
            ins = _widget_inputs(st, sn.get("widgets_values"))
            for inp in sn.get("inputs") or []:
                if inp.get("link") is not None and (lk := sg_links.get(int(inp["link"]))):
                    orig = int(lk.get("origin_id", 0))
                    val = slot_vals.get(int(lk.get("origin_slot", 0))) if orig == -10 else [f"{nid}:{orig}", int(lk.get("origin_slot", 0))]
                    if val is not None:
                        ins[str(inp["name"])] = copy.deepcopy(val)
            prompt[f"{nid}:{sn['id']}"] = {"class_type": st, "inputs": ins}
    targets = keep_output_ids or [k for k, v in prompt.items() if v["class_type"] in {"SaveImage", "SaveVideo"}]
    return _prune_to_targets(prompt, targets) if targets else prompt


def _match_weight(requested: str, available: list[str]) -> str | None:
    if requested in available:
        return requested
    req_low = requested.lower()
    return next((hit for tok in _WEIGHT_TOKENS if tok in req_low and (hit := next((a for a in available if tok in a.lower()), None))), None)


def _validate_nodes_and_weights(comfy: dict[str, Any], wf: dict[str, Any]) -> None:
    if not comfy.get("reachable"):
        raise RuntimeError(f"WAITING_ENGINE: 本地 ComfyUI ({comfy.get('url') or '127.0.0.1'}) 未就绪，无法执行工作流")
    if (missing_nodes := validate_workflow_against_object_info(comfy["url"], wf)):
        raise RuntimeError(f"WAITING_NODE: ComfyUI 缺少必需节点：{', '.join(missing_nodes)}")
    obj_info: dict[str, Any] = {}
    try:
        r = httpx.get(f"{str(comfy['url']).rstrip('/')}/object_info", timeout=4.0)
        obj_info = r.json() if r.status_code == 200 and isinstance(r.json(), dict) else {}
    except Exception:
        pass
    missing_weights: list[str] = []
    for node in wf.values():
        ct, ins = str(node.get("class_type", "")), node.get("inputs") or {}
        if ct not in _LOADER_KEYS or not isinstance(val := ins.get(_LOADER_KEYS[ct][0]), str) or not val:
            continue
        field, cat_key = _LOADER_KEYS[ct]
        avail = list(comfy.get(cat_key) or [])
        if not avail and ct in obj_info and isinstance(spec := ((obj_info.get(ct) or {}).get("input") or {}).get("required", {}).get(field), list) and spec:
            avail = [str(x) for x in (spec[0] if isinstance(spec[0], list) else (spec[1].get("options", []) if len(spec) > 1 and isinstance(spec[1], dict) else []))]
        if not avail and cat_key not in comfy:
            continue
        if (matched := _match_weight(val, avail)):
            ins[field] = matched
        else:
            missing_weights.append(f"{val} ({ct})")
    if missing_weights:
        raise RuntimeError(f"WAITING_MODEL: 本地 ComfyUI 缺少以下官方模型权重：{', '.join(missing_weights)}")


def upload_audio_to_comfyui(base_url: str, filename: str, raw_bytes: bytes) -> str:
    mime = mimetypes.guess_type(filename)[0] or "audio/wav"
    with httpx.Client(timeout=30.0) as client:
        r = client.post(f"{base_url.rstrip('/')}/upload/image", files={"image": (filename, raw_bytes, mime)}, data={"overwrite": "true"})
        r.raise_for_status()
        return str(r.json().get("name", filename))


def build_decompose_layers_workflow(image_name: str, params: dict[str, Any]) -> tuple[dict[str, Any], str]:
    use_ctrl = bool(params.get("use_control", False))
    wf_file = str(params.get("workflow_file") or ("image_qwen_image_layered_control.json" if use_ctrl else "image_qwen_image_layered.json"))
    wf = compile_ui_workflow_to_api(load_official_comfy_workflow(wf_file), keep_output_ids=["60"])
    layers, seed, prompt_txt, max_dim = max(2, min(8, int(params.get("layer_count", 4)))), int(params.get("seed", 42)), str(params.get("prompt") or "").strip(), int(params.get("max_dimension") or 640)
    for nid, node in wf.items():
        ct, ins = node["class_type"], node["inputs"]
        if ct == "LoadImage":
            ins["image"] = image_name
        elif ct == "ImageScaleToMaxDimension":
            ins["largest_size"] = max(256, min(2048, max_dim))
        elif ct == "EmptyQwenImageLayeredLatentImage":
            ins["layers"] = layers
        elif ct == "KSampler":
            ins["seed"] = seed
        elif ct == "PrimitiveStringMultiline":
            ins["value"] = prompt_txt
        elif ct == "CLIPTextEncode" and nid.endswith(":6") and isinstance(ins.get("text"), str):
            ins["text"] = prompt_txt
    return wf, f"qwen-image-layered:{Path(wf_file).stem}:layers={layers}"


def build_digital_human_workflow(portrait_name: str, audio_name: str, params: dict[str, Any]) -> tuple[dict[str, Any], str]:
    wf_file = str(params.get("workflow_file") or "video_wan2_1_infinitetalk.json")
    wf = compile_ui_workflow_to_api(load_official_comfy_workflow(wf_file), keep_output_ids=["162"])
    w, h = max(256, (int(params.get("width", 832)) // 16) * 16), max(256, (int(params.get("height", 480)) // 16) * 16)
    length, seed, a_scale = max(17, ((int(params.get("frames", 81)) - 1) // 4) * 4 + 1), int(params.get("seed", 42)), float(params.get("audio_scale", 1.0))
    prompt_txt = str(params.get("prompt") or "").strip() or "A single person speaking naturally to the camera with synchronized lip movement."
    for nid, node in wf.items():
        ct, ins = node["class_type"], node["inputs"]
        if ct == "LoadImage":
            ins["image"] = portrait_name
        elif ct == "LoadAudio" and nid == "24":
            ins["audio"] = audio_name
        elif ct == "PrimitiveInt" and nid in {"149", "150"}:
            ins["value"] = w if nid == "149" else h
        elif ct == "CreateVideo" and nid == "138":
            ins["audio"] = ["24", 0]
        elif ct == "WanInfiniteTalkToVideo":
            ins["mode"], ins["length"], ins["audio_scale"] = "single_speaker", length, a_scale
            for k in ("mode.audio_encoder_output_2", "mode.mask_1", "mode.mask_2"):
                ins.pop(k, None)
        elif ct == "RandomNoise":
            ins["noise_seed"] = seed
        elif ct == "CLIPTextEncode":
            ins["text"] = prompt_txt
    return _prune_to_targets(wf, ["162"]), f"wan2.1-infinitetalk:{Path(wf_file).stem}"


def build_element_swap_workflow(video_name: str, ref_image_name: str, params: dict[str, Any]) -> tuple[dict[str, Any], str]:
    use_scail = "scail" in str(params.get("backend") or params.get("workflow_file") or "").lower()
    wf_file = str(params.get("workflow_file") or ("video_wan21_scail2_character_replacement_int8.json" if use_scail else "video_wan_animate2_distilled.json"))
    wf = compile_ui_workflow_to_api(load_official_comfy_workflow(wf_file), keep_output_ids=["202" if use_scail else "246"])
    align = 32 if use_scail else 2
    w, h = max(256, (int(params.get("width", 512 if use_scail else 482)) // align) * align), max(256, (int(params.get("height", 896 if use_scail else 854)) // align) * align)
    length, seed = max(17, ((int(params.get("frames", 65 if use_scail else 81)) - 1) // 4) * 4 + 1), int(params.get("seed", 42))
    prompt_txt, pose_prompt = str(params.get("prompt") or "").strip(), str(params.get("pose_prompt") or "").strip()
    swap_label = "person" if str(params.get("swap_target") or "character") == "character" else str(params.get("swap_target") or "object")
    for nid, node in wf.items():
        ct, ins = node["class_type"], node["inputs"]
        if ct == "LoadVideo":
            ins["file"] = video_name
        elif ct == "LoadImage":
            ins["image"] = ref_image_name
        elif ct == "SamplerCustom":
            ins["noise_seed"] = seed
        elif ct in {"WanAnimate2ToVideo", "WanSCAILToVideo"} or (use_scail and ct == "ImageFromBatch" and nid.endswith(":177")):
            ins["length"] = length
        elif ct == "PrimitiveStringMultiline" and nid in {"605", "604"}:
            ins["value"] = prompt_txt if nid == "605" else pose_prompt
        elif ct == "ResizeImageMaskNode" and nid.endswith(":243"):
            ins["resize_type.width"], ins["resize_type.height"] = w, h
        elif use_scail and ct == "PrimitiveInt" and (nid.endswith(":178") or nid.endswith(":179")):
            ins["value"] = w if nid.endswith(":178") else h
        elif use_scail and ct == "CLIPTextEncode" and nid.endswith(":3"):
            ins["text"] = prompt_txt
        elif use_scail and ct == "CLIPTextEncode" and nid.endswith(":191"):
            ins["text"] = str(params.get("target_video_object") or swap_label)
        elif use_scail and ct == "CLIPTextEncode" and nid.endswith(":212"):
            ins["text"] = str(params.get("target_image_object") or swap_label)
    return wf, f"{'wan21-scail2' if use_scail else 'wan-animate2'}:{Path(wf_file).stem}"


def _patch_media_inputs(wf: dict[str, Any], *, image: str | None = None, audio: str | None = None, video: str | None = None) -> None:
    for nid, node in wf.items():
        ct, ins = node["class_type"], node["inputs"]
        if image is not None and ct == "LoadImage":
            ins["image"] = image
        elif audio is not None and ct == "LoadAudio" and nid == "24":
            ins["audio"] = audio
        elif video is not None and ct == "LoadVideo":
            ins["file"] = video


def execute_image_decompose_layers(comfy: dict[str, Any], input_files: list[Path], params: dict[str, Any], work_dir: Path, *, on_progress=None, cancel_event=None, on_preview_frame=None) -> tuple[list[dict[str, Any]], str]:
    if not (src := next((p for p in input_files if p.suffix.lower() in _IMG_EXTS and p.is_file()), None)):
        raise RuntimeError("图片拆图层 (Qwen-Image-Layered) 缺少源图片输入素材")
    wf, tag = build_decompose_layers_workflow(src.name, params)
    _validate_nodes_and_weights(comfy, wf)
    _patch_media_inputs(wf, image=upload_image_to_comfyui(comfy["url"], src.name, src.read_bytes()))
    return submit_and_wait_comfyui(comfy["url"], wf, on_progress=on_progress, cancel_event=cancel_event, on_preview_frame=on_preview_frame), tag


def execute_digital_human_talking_head(comfy: dict[str, Any], input_files: list[Path], params: dict[str, Any], work_dir: Path, *, on_progress=None, cancel_event=None, on_preview_frame=None) -> tuple[list[dict[str, Any]], str]:
    if params.get("portrait_voice_authorized") is not True:
        raise PermissionError("PORTRAIT_VOICE_CONSENT_REQUIRED: 数字人口播必须具备明确肖像与声音授权确认，已拒绝执行")
    portrait = next((p for p in input_files if p.suffix.lower() in _IMG_EXTS and p.is_file()), None)
    audio = next((p for p in input_files if p.suffix.lower() in _AUD_EXTS and p.is_file()), None)
    if not portrait or not audio:
        raise RuntimeError("数字人口播 (Wan2.1 InfiniteTalk) 必须同时提供肖像图片与驱动人声音频")
    wf, tag = build_digital_human_workflow(portrait.name, audio.name, params)
    _validate_nodes_and_weights(comfy, wf)
    _patch_media_inputs(wf, image=upload_image_to_comfyui(comfy["url"], portrait.name, portrait.read_bytes()), audio=upload_audio_to_comfyui(comfy["url"], audio.name, audio.read_bytes()))
    return submit_and_wait_comfyui(comfy["url"], wf, on_progress=on_progress, cancel_event=cancel_event, on_preview_frame=on_preview_frame), tag


def execute_element_swap_remake(comfy: dict[str, Any], input_files: list[Path], params: dict[str, Any], work_dir: Path, *, on_progress=None, cancel_event=None, on_preview_frame=None) -> tuple[list[dict[str, Any]], str]:
    if params.get("portrait_brand_authorized") is not True:
        raise PermissionError("PORTRAIT_BRAND_CONSENT_REQUIRED: 元素替换式复刻必须具备肖像与品牌素材授权确认，已拒绝执行")
    src_vid = next((p for p in input_files if p.suffix.lower() in _VID_EXTS and p.is_file()), None)
    ref_img = next((p for p in input_files if p.suffix.lower() in _IMG_EXTS and p.is_file()), None)
    if not src_vid or not ref_img:
        raise RuntimeError("元素替换复刻 (Wan Animate 2 / SCAIL-2) 必须同时提供参考源视频与替换角色/产品图片")
    wf, tag = build_element_swap_workflow(src_vid.name, ref_img.name, params)
    _validate_nodes_and_weights(comfy, wf)
    _patch_media_inputs(wf, video=upload_video_to_comfyui(comfy["url"], src_vid.name, src_vid.read_bytes()), image=upload_image_to_comfyui(comfy["url"], ref_img.name, ref_img.read_bytes()))
    return submit_and_wait_comfyui(comfy["url"], wf, on_progress=on_progress, cancel_event=cancel_event, on_preview_frame=on_preview_frame), tag
