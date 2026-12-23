"""Dynamic Zero-Hardcoding Capability-Engine Registry & Composable Studio Pipeline Presets.

Replaces ALL hardcoded model/engine strings across Controller dispatchers with a persistent,
user-editable, freely add/switch/delete registry covering all 13 studio capability slots
plus unlimited user-defined slots and composable multi-slot production presets.

Supports 4 universal zero-code execution protocols for Worker execution:
  - `builtin_runner`    : Built-in engine adapter (ComfyUI, WanGP, MuseTalk, Qwen3-TTS, MOSS-TTS, ACE-Step, MMAudio...)
  - `cli_template`      : ANY local CLI / Python repo / binary using `{video}`, `{audio}`, `{image}`, `{text}`, `{prompt}`, `{out}`, `{work_dir}` placeholders
  - `http_api`          : ANY local or remote HTTP API / WebUI service returning binary / base64 / URL
  - `comfyui_workflow`  : ANY user-uploaded ComfyUI API workflow JSON with `__PROMPT__` / `__IMAGE__` / `__VIDEO__` / `__AUDIO__` / `__SEED__` tokens
"""
from __future__ import annotations

import copy
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from narralume_controller import config as ctrl_config

CAPABILITY_SLOT_META: dict[str, dict[str, Any]] = {
    "video.generate": {"label": "视频生成", "pool": "video", "default_mime": "video/mp4"},
    "video.retake": {"label": "视频局部重绘 / 编辑", "pool": "video", "default_mime": "video/mp4"},
    "image.generate": {"label": "图像 / 关键帧生成", "pool": "video", "default_mime": "image/png"},
    "image.edit": {"label": "图像局部编辑 / 重绘", "pool": "video", "default_mime": "image/png"},
    "enhance.video": {"label": "视频超分 / AI 补帧", "pool": "video", "default_mime": "video/mp4"},
    "audio.lip": {"label": "人物口型同步", "pool": "aux_cuda", "default_mime": "video/mp4"},
    "audio.tts": {"label": "多角色配音 (TTS)", "pool": "aux_cuda", "default_mime": "audio/wav"},
    "audio.music": {"label": "背景音乐生成", "pool": "aux_cuda", "default_mime": "audio/wav"},
    "audio.sfx": {"label": "画面同步音效 (Foley)", "pool": "aux_cuda", "default_mime": "audio/wav"},
    "audio.mix": {"label": "人声分离 / 降噪 / 混音", "pool": "aux_cuda", "default_mime": "audio/wav"},
    "asr.transcribe": {"label": "语音识别与字幕对齐 (ASR)", "pool": "aux_cuda", "default_mime": "application/json"},
    "ocr.extract": {"label": "画面文字提取 (OCR)", "pool": "aux_cuda", "default_mime": "application/json"},
    "lora.train": {"label": "角色专属 LoRA 训练", "pool": "video", "default_mime": "application/json"},
}


def _factory_engines() -> dict[str, list[dict[str, Any]]]:
    """Editable factory presets (NEVER locked in — user can switch, edit, add unlimited custom tools, or delete any preset)."""
    return {
        "video.generate": [
            {
                "id": "wan-2.2-14b-nvfp4-lightx2v",
                "name": "Wan 2.2 14B LightX2V (ComfyUI)",
                "capability": "video.generate",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "comfyui_wan22",
                "output_mime": "video/mp4",
                "default_params": {"engine": "comfyui"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "minimax-h3-nvfp4",
                "name": "MiniMax H3 音画同步 [美/欧/英/韩商用受限对照] (ComfyUI)",
                "capability": "video.generate",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "comfyui_minimax_h3",
                "output_mime": "video/mp4",
                "default_params": {"engine": "minimax_h3"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "ltx-2.3-nvfp4",
                "name": "LTX-2.3 / 2.5 极速商用许可视频引擎 (ComfyUI / WanGP)",
                "capability": "video.generate",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "wangp",
                "output_mime": "video/mp4",
                "default_params": {"engine": "wangp", "wangp_model": "ltx2.3"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "hunyuanvideo-1.5",
                "name": "HunyuanVideo 1.5 商用许可视频引擎 (WanGP / ComfyUI)",
                "capability": "video.generate",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "wangp",
                "output_mime": "video/mp4",
                "default_params": {"engine": "wangp", "wangp_model": "hunyuan1.5"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "wangp-wan2.2-i2v",
                "name": "WanGP 独立推理引擎 (Wan 2.2 / LTX / Hunyuan)",
                "capability": "video.generate",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "wangp",
                "output_mime": "video/mp4",
                "default_params": {"engine": "wangp", "wangp_model": "wan2.2_i2v"},
                "enabled": True,
                "builtin": True,
            },
        ],
        "video.retake": [
            {
                "id": "wan-2.2-fl2v-retake",
                "name": "Wan 2.2 FL2V / VACE 区间局部重绘",
                "capability": "video.retake",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "comfyui_video_retake",
                "output_mime": "video/mp4",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
        ],
        "image.generate": [
            {
                "id": "flux-qwen-image-nvfp4",
                "name": "FLUX.1 / Qwen-Image 主图引擎 (ComfyUI)",
                "capability": "image.generate",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "comfyui_flux",
                "output_mime": "image/png",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
        ],
        "image.edit": [
            {
                "id": "qwen-image-edit-2511",
                "name": "Qwen-Image-Edit 2511 多参考/遮罩改图",
                "capability": "image.edit",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "comfyui_qwen_edit",
                "output_mime": "image/png",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
        ],
        "enhance.video": [
            {
                "id": "seedvr2-3b-int8",
                "name": "SeedVR2 3B 时序一致视频超分增强 (ComfyUI, Apache-2.0)",
                "capability": "enhance.video",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "seedvr2",
                "output_mime": "video/mp4",
                "default_params": {"mode": "upscale", "engine": "seedvr2", "scale_factor": 2.0},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "comfyui-upscale-loader",
                "name": "ComfyUI 原生超分模型加载器（自由指定已装权重）",
                "capability": "enhance.video",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "comfyui_upscale_loader",
                "output_mime": "video/mp4",
                "default_params": {"mode": "upscale", "scale_factor": 2.0},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "rife-v4.26",
                "name": "RIFE v4.26 AI 智能补帧 (ComfyUI-Frame-Interpolation)",
                "capability": "enhance.video",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "rife",
                "output_mime": "video/mp4",
                "default_params": {"mode": "interpolate", "multiplier": 2},
                "enabled": True,
                "builtin": True,
            },
        ],
        "audio.lip": [
            {
                "id": "musetalk-v1.5",
                "name": "MuseTalk v1.5 (内置辅助节点适配)",
                "capability": "audio.lip",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "musetalk",
                "output_mime": "video/mp4",
                "default_params": {"engine": "musetalk"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "latentsync-1.6",
                "name": "LatentSync 1.6 (可自由修改 CLI 命令模板)",
                "capability": "audio.lip",
                "pool": "aux_cuda",
                "runner_kind": "cli_template",
                "command_template": ["{python}", "-m", "scripts.inference", "--video_path", "{video}", "--audio_path", "{audio}", "--video_out_path", "{out}"],
                "working_dir": "",
                "output_mime": "video/mp4",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "liveportrait-lip",
                "name": "LivePortrait / Sonic 口型驱动 (可自由修改 CLI 模板)",
                "capability": "audio.lip",
                "pool": "aux_cuda",
                "runner_kind": "cli_template",
                "command_template": ["{python}", "inference.py", "--source", "{video}", "--driving_audio", "{audio}", "--output", "{out}"],
                "working_dir": "",
                "output_mime": "video/mp4",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "comfyui-lipsync-workflow",
                "name": "ComfyUI 自定义口型工作流 (LatentSync / Sonic / Hallo 节点)",
                "capability": "audio.lip",
                "pool": "video",
                "runner_kind": "comfyui_workflow",
                "workflow_json": {},
                "output_mime": "video/mp4",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
        ],
        "audio.tts": [
            {
                "id": "qwen3-tts-0.6b",
                "name": "Qwen3-TTS 0.6B 多语种配音",
                "capability": "audio.tts",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "qwen3_tts",
                "output_mime": "audio/wav",
                "default_params": {"engine": "qwen3-tts"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "moss-tts",
                "name": "OpenMOSS MOSS-TTS 情感配音",
                "capability": "audio.tts",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "moss_tts",
                "output_mime": "audio/wav",
                "default_params": {"engine": "moss-tts"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "fish-speech-http",
                "name": "Fish-Speech / CosyVoice / IndexTTS 本地 HTTP API",
                "capability": "audio.tts",
                "pool": "aux_cuda",
                "runner_kind": "http_api",
                "endpoint_url": "http://127.0.0.1:8080/v1/tts",
                "http_method": "POST",
                "payload_template": {"text": "{text}", "speaker": "{speaker}", "language": "{language}", "format": "wav"},
                "response_mode": "binary",
                "output_mime": "audio/wav",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
        ],
        "audio.music": [
            {
                "id": "ace-step-1.5",
                "name": "ACE-Step 1.5 本地配乐 (<4GB VRAM)",
                "capability": "audio.music",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "acestep",
                "output_mime": "audio/wav",
                "default_params": {"engine": "ace-step"},
                "enabled": True,
                "builtin": True,
            },
        ],
        "audio.sfx": [
            {
                "id": "mmaudio",
                "name": "MMAudio 视频画面同步音效 (Foley)",
                "capability": "audio.sfx",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "mmaudio",
                "output_mime": "audio/wav",
                "default_params": {"engine": "mmaudio"},
                "enabled": True,
                "builtin": True,
            },
        ],
        "audio.mix": [
            {
                "id": "demucs-roformer-deepfilter",
                "name": "Demucs / BS-RoFormer / DeepFilterNet",
                "capability": "audio.mix",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "audio_mix",
                "output_mime": "audio/wav",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
        ],
        "asr.transcribe": [
            {
                "id": "faster-whisper-base",
                "name": "faster-whisper / WhisperX 语音转字幕（可配置模型档位）",
                "capability": "asr.transcribe",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "faster_whisper",
                "output_mime": "application/json",
                "default_params": {"whisper_model": "base", "compute_type": "int8"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "faster-whisper-large-v3",
                "name": "faster-whisper large-v3 高精度多语种 ASR",
                "capability": "asr.transcribe",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "faster_whisper",
                "output_mime": "application/json",
                "default_params": {"whisper_model": "large-v3", "compute_type": "float16"},
                "enabled": True,
                "builtin": True,
            },
        ],
        "ocr.extract": [
            {
                "id": "paddleocr-ch",
                "name": "PaddleOCR 画面字幕/文字提取（可切换语言）",
                "capability": "ocr.extract",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "paddleocr",
                "output_mime": "application/json",
                "default_params": {"ocr_lang": "ch"},
                "enabled": True,
                "builtin": True,
            },
            {
                "id": "paddleocr-en",
                "name": "PaddleOCR 英文/海外市场画面文字提取",
                "capability": "ocr.extract",
                "pool": "aux_cuda",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "paddleocr",
                "output_mime": "application/json",
                "default_params": {"ocr_lang": "en"},
                "enabled": True,
                "builtin": True,
            },
        ],
        "lora.train": [
            {
                "id": "ostris-ai-toolkit",
                "name": "ostris/ai-toolkit 角色 LoRA 训练",
                "capability": "lora.train",
                "pool": "video",
                "runner_kind": "builtin_runner",
                "builtin_adapter": "ostris_ai_toolkit",
                "output_mime": "application/json",
                "default_params": {},
                "enabled": True,
                "builtin": True,
            },
        ],
    }


def _factory_pipeline_presets() -> list[dict[str, Any]]:
    """Composable multi-slot production recipes — switch entire video+audio+lipsync+upscale stacks in one click!"""
    return [
        {
            "id": "studio_fast_draft_upscale",
            "name": "工作室默认：快速草稿出片 + SeedVR2 后期时序超分",
            "description": "Wan 2.2 (Apache-2.0) 低清草稿极速出片 → 多角色 Qwen3-TTS → MuseTalk 口型 → SeedVR2 3B 后期高清增强",
            "slots": {
                "video.generate": "wan-2.2-14b-nvfp4-lightx2v",
                "image.generate": "flux-qwen-image-nvfp4",
                "enhance.video": "seedvr2-3b-int8",
                "audio.tts": "qwen3-tts-0.6b",
                "audio.lip": "musetalk-v1.5",
                "audio.music": "ace-step-1.5",
                "audio.sfx": "mmaudio",
            },
            "builtin": True,
        },
        {
            "id": "sync_av_cinema",
            "name": "原生音画同步电影流 (MiniMax H3 + SeedVR2)",
            "description": "MiniMax H3 原生音画同出 [非受限区/对照] → MOSS-TTS 精修旁白 → LatentSync 口型 → SeedVR2 专业画质增强",
            "slots": {
                "video.generate": "minimax-h3-nvfp4",
                "image.generate": "flux-qwen-image-nvfp4",
                "enhance.video": "seedvr2-3b-int8",
                "audio.tts": "moss-tts",
                "audio.lip": "latentsync-1.6",
                "audio.music": "ace-step-1.5",
                "audio.sfx": "mmaudio",
            },
            "builtin": True,
        },
        {
            "id": "anime_stylized_drama",
            "name": "二次元 / 漫剧批量组合 (WanGP + Fish-Speech + LivePortrait)",
            "description": "适合风格化漫剧：WanGP 灵活切模 → Fish-Speech HTTP 配音 → LivePortrait 口型 → ComfyUI 原生超分",
            "slots": {
                "video.generate": "wangp-wan2.2-i2v",
                "image.generate": "flux-qwen-image-nvfp4",
                "enhance.video": "comfyui-upscale-loader",
                "audio.tts": "fish-speech-http",
                "audio.lip": "liveportrait-lip",
                "audio.music": "ace-step-1.5",
                "audio.sfx": "mmaudio",
            },
            "builtin": True,
        },
    ]


def _registry_path() -> Path:
    p = ctrl_config.settings.resolved_data_dir() / "models" / "capability_engines.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _default_state() -> dict[str, Any]:
    engines = _factory_engines()
    return {
        "schema_version": "narralume-capability-registry/v1",
        "active_defaults": {cap: rows[0]["id"] for cap, rows in engines.items() if rows},
        "active_pipeline_preset": "studio_fast_draft_upscale",
        "engines_by_capability": engines,
        "pipeline_presets": _factory_pipeline_presets(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }


def load_capability_registry() -> dict[str, Any]:
    """Load persisted dynamic capability-engine registry (merging any newly added factory slots without overwriting user edits/deletions)."""
    fp = _registry_path()
    base = _default_state()
    if not fp.is_file():
        return base
    try:
        saved = json.loads(fp.read_text(encoding="utf-8"))
    except Exception:
        return base
    if not isinstance(saved, dict):
        return base
    engines = dict(saved.get("engines_by_capability") or {})
    defaults = dict(saved.get("active_defaults") or {})
    for cap, rows in base["engines_by_capability"].items():
        if cap not in engines:
            engines[cap] = rows
            defaults.setdefault(cap, rows[0]["id"])
    presets = list(saved.get("pipeline_presets") or base["pipeline_presets"])
    return {
        "schema_version": "narralume-capability-registry/v1",
        "active_defaults": defaults,
        "active_pipeline_preset": saved.get("active_pipeline_preset"),
        "engines_by_capability": engines,
        "pipeline_presets": presets,
        "updated_at": saved.get("updated_at"),
    }


def save_capability_registry(state: dict[str, Any]) -> dict[str, Any]:
    state["updated_at"] = datetime.now(timezone.utc).isoformat()
    _registry_path().write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    return state


def upsert_capability_engine(entry: dict[str, Any], *, set_as_default: bool = True) -> dict[str, Any]:
    """Add or update ANY engine/model on ANY existing or custom capability slot."""
    cap = str(entry.get("capability") or "").strip()
    eid = str(entry.get("id") or "").strip()
    if not cap or not eid:
        raise ValueError("capability 和 id 不能为空")
    state = load_capability_registry()
    rows = list(state["engines_by_capability"].get(cap) or [])
    clean = {
        "id": eid,
        "name": str(entry.get("name") or eid),
        "capability": cap,
        "pool": str(entry.get("pool") or (CAPABILITY_SLOT_META.get(cap) or {}).get("pool") or "aux_cuda"),
        "runner_kind": str(entry.get("runner_kind") or "cli_template"),
        "builtin_adapter": entry.get("builtin_adapter"),
        "command_template": entry.get("command_template") or [],
        "working_dir": str(entry.get("working_dir") or ""),
        "endpoint_url": str(entry.get("endpoint_url") or ""),
        "http_method": str(entry.get("http_method") or "POST").upper(),
        "headers_template": dict(entry.get("headers_template") or {}),
        "payload_template": dict(entry.get("payload_template") or {}),
        "response_mode": str(entry.get("response_mode") or "binary"),
        "workflow_json": dict(entry.get("workflow_json") or {}),
        "output_mime": str(entry.get("output_mime") or (CAPABILITY_SLOT_META.get(cap) or {}).get("default_mime") or "application/octet-stream"),
        "default_params": dict(entry.get("default_params") or {}),
        "enabled": bool(entry.get("enabled", True)),
        "builtin": bool(entry.get("builtin", False)),
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    rows = [r for r in rows if r.get("id") != eid]
    rows.insert(0, clean)
    state["engines_by_capability"][cap] = rows
    if set_as_default or not state["active_defaults"].get(cap):
        state["active_defaults"][cap] = eid
    save_capability_registry(state)
    return {"engine": clean, "active_default": state["active_defaults"].get(cap), "capability": cap}


def set_capability_default(capability: str, engine_id: str) -> dict[str, Any]:
    state = load_capability_registry()
    rows = state["engines_by_capability"].get(capability) or []
    matched = next((r for r in rows if r.get("id") == engine_id), None)
    if not matched:
        raise KeyError(f"能力槽位 `{capability}` 中未找到引擎 `{engine_id}`")
    state["active_defaults"][capability] = engine_id
    save_capability_registry(state)
    return {"capability": capability, "active_default": engine_id, "engine": matched}


def delete_capability_engine(capability: str, engine_id: str) -> dict[str, Any]:
    state = load_capability_registry()
    rows = list(state["engines_by_capability"].get(capability) or [])
    nxt = [r for r in rows if r.get("id") != engine_id]
    deleted = len(nxt) != len(rows)
    state["engines_by_capability"][capability] = nxt
    if state["active_defaults"].get(capability) == engine_id:
        state["active_defaults"][capability] = nxt[0]["id"] if nxt else None
    save_capability_registry(state)
    return {"deleted": deleted, "capability": capability, "engine_id": engine_id, "new_default": state["active_defaults"].get(capability)}


def apply_pipeline_preset(preset_id: str) -> dict[str, Any]:
    """One-click compose: switch active defaults across ALL capability slots defined by a pipeline preset."""
    state = load_capability_registry()
    preset = next((p for p in state["pipeline_presets"] if p.get("id") == preset_id), None)
    if not preset:
        raise KeyError(f"未找到组合方案 `{preset_id}`")
    applied: dict[str, str] = {}
    for cap, eid in (preset.get("slots") or {}).items():
        rows = state["engines_by_capability"].get(cap) or []
        if any(r.get("id") == eid for r in rows):
            state["active_defaults"][cap] = eid
            applied[cap] = eid
    state["active_pipeline_preset"] = preset_id
    save_capability_registry(state)
    return {"preset_id": preset_id, "applied_slots": applied, "active_defaults": state["active_defaults"]}


def save_pipeline_preset(preset: dict[str, Any], *, activate_now: bool = True) -> dict[str, Any]:
    pid = str(preset.get("id") or "").strip()
    if not pid:
        raise ValueError("组合方案 id 不能为空")
    state = load_capability_registry()
    clean = {
        "id": pid,
        "name": str(preset.get("name") or pid),
        "description": str(preset.get("description") or ""),
        "slots": dict(preset.get("slots") or {}),
        "builtin": False,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    presets = [p for p in state["pipeline_presets"] if p.get("id") != pid]
    presets.insert(0, clean)
    state["pipeline_presets"] = presets
    save_capability_registry(state)
    if activate_now:
        apply_pipeline_preset(pid)
    return clean


def reset_capability_registry(capability: str | None = None) -> dict[str, Any]:
    fresh = _default_state()
    if not capability:
        return save_capability_registry(fresh)
    state = load_capability_registry()
    if capability in fresh["engines_by_capability"]:
        state["engines_by_capability"][capability] = fresh["engines_by_capability"][capability]
        state["active_defaults"][capability] = fresh["active_defaults"][capability]
    return save_capability_registry(state)


def resolve_capability_engine(
    capability: str,
    *,
    override_id: str | None = None,
    project_settings: dict[str, Any] | None = None,
    run_inputs: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """Dynamically resolve the active model_id + full engine_spec for ANY capability slot (ZERO hardcoding!).

    Priority order:
      1. Explicit `override_id` argument
      2. `run_inputs["capability_overrides"][capability]`
      3. `project_settings["capability_overrides"][capability]` (or project `pipeline_preset`)
      4. Persisted global active default in `capability_engines.json`
      5. First enabled entry in that slot (or fallback custom ID if user passed a custom unregistered model_id)
    """
    state = load_capability_registry()
    rows = list(state["engines_by_capability"].get(capability) or [])
    by_id = {str(r["id"]): r for r in rows if r.get("id")}

    chosen_id: str | None = None
    source = "global_active_registry"

    if override_id and str(override_id).strip():
        chosen_id = str(override_id).strip()
        source = "explicit_override"
    elif isinstance((run_inputs or {}).get("capability_overrides"), dict) and run_inputs["capability_overrides"].get(capability):
        chosen_id = str(run_inputs["capability_overrides"][capability]).strip()
        source = "run_inputs"
    elif isinstance((project_settings or {}).get("capability_overrides"), dict) and project_settings["capability_overrides"].get(capability):
        chosen_id = str(project_settings["capability_overrides"][capability]).strip()
        source = "project_settings"
    elif (project_settings or {}).get("pipeline_preset"):
        pr = next((p for p in state["pipeline_presets"] if p.get("id") == project_settings["pipeline_preset"]), None)
        if pr and (pr.get("slots") or {}).get(capability):
            chosen_id = str(pr["slots"][capability])
            source = f"project_preset:{pr['id']}"

    if not chosen_id:
        active_id = state["active_defaults"].get(capability)
        if active_id and active_id in by_id and by_id[active_id].get("enabled", True):
            chosen_id = active_id
            source = "global_active_registry"
        else:
            first_enabled = next((r for r in rows if r.get("enabled", True)), None)
            if first_enabled:
                chosen_id = str(first_enabled["id"])
                source = "slot_first_enabled"

    if chosen_id and chosen_id in by_id:
        spec = copy.deepcopy(by_id[chosen_id])
    elif chosen_id:
        spec = {
            "id": chosen_id,
            "name": chosen_id,
            "capability": capability,
            "pool": (CAPABILITY_SLOT_META.get(capability) or {}).get("pool") or "video",
            "runner_kind": "builtin_runner",
            "output_mime": (CAPABILITY_SLOT_META.get(capability) or {}).get("default_mime") or "application/octet-stream",
            "default_params": {},
            "enabled": True,
        }
    else:
        chosen_id = "default"
        spec = {
            "id": "default",
            "name": "default",
            "capability": capability,
            "pool": (CAPABILITY_SLOT_META.get(capability) or {}).get("pool") or "aux_cuda",
            "runner_kind": "builtin_runner",
            "output_mime": (CAPABILITY_SLOT_META.get(capability) or {}).get("default_mime") or "application/octet-stream",
            "default_params": {},
            "enabled": True,
        }
        source = "unconfigured_default"

    return {
        "capability": capability,
        "model_id": chosen_id,
        "model_ids": [chosen_id],
        "engine_spec": spec,
        "resolution_source": source,
    }
