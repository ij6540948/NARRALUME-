"""Hardware routing & admission adapter wrapping spec/验收基线/review/route_guard.py."""
from __future__ import annotations

import importlib.util
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


def _find_repo_root() -> Path:
    candidates: list[Path] = []
    env_root = os.getenv("NARRALUME_APP_ROOT")
    if env_root:
        candidates.append(Path(env_root))
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.extend([Path(meipass), Path(meipass).parent])
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidates.extend([exe_dir, exe_dir / "_internal"])
    here = Path(__file__).resolve()
    candidates.extend([here, *here.parents, Path.cwd()])
    for p in candidates:
        if (p / "spec" / "验收基线" / "review" / "route_guard.py").is_file():
            return p
    return candidates[0] if candidates else Path.cwd()


REPO_ROOT = _find_repo_root()
_ROUTE_GUARD_PATH = REPO_ROOT / "spec" / "验收基线" / "review" / "route_guard.py"
_ROUTE_POLICY_PATH = REPO_ROOT / "spec" / "验收基线" / "spec" / "route_policy.json"
_MODEL_MATRIX_PATH = REPO_ROOT / "spec" / "验收基线" / "baseline_snapshot" / "model_matrix.json"


def bundled_spec_status() -> dict[str, Any]:
    return {
        "repo_root": str(REPO_ROOT),
        "route_guard_ok": _ROUTE_GUARD_PATH.is_file() and _GUARD_MOD is not None,
        "route_policy_ok": _ROUTE_POLICY_PATH.is_file(),
        "model_matrix_ok": _MODEL_MATRIX_PATH.is_file(),
    }


def _load_route_guard():
    if not _ROUTE_GUARD_PATH.is_file():
        return None
    spec = importlib.util.spec_from_file_location("narralume_route_guard", str(_ROUTE_GUARD_PATH))
    if not spec or not spec.loader:
        return None
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_GUARD_MOD = _load_route_guard()


def load_route_policy() -> dict[str, Any]:
    if _ROUTE_POLICY_PATH.is_file():
        return json.loads(_ROUTE_POLICY_PATH.read_text(encoding="utf-8"))
    return {
        "version": "3.3-locked-6x50xx-aux3050",
        "device_pools": [],
        "concrete_task_routes": {},
    }


def load_model_matrix() -> list[dict[str, Any]]:
    if _MODEL_MATRIX_PATH.is_file():
        return json.loads(_MODEL_MATRIX_PATH.read_text(encoding="utf-8"))
    return []


def allowed_pools_for_task(task_kind: str) -> list[str]:
    policy = load_route_policy()
    return list(policy.get("concrete_task_routes", {}).get(task_kind, []))


def is_gpu_only_task(task_kind: str) -> bool:
    pools = allowed_pools_for_task(task_kind)
    return bool(pools) and pools == ["video"]


def check_admission(
    job: dict[str, Any],
    worker: dict[str, Any],
    qualified: dict[str, set[tuple[str, str, str, str]]],
    active_leases: set[str],
    approval: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Enforce physical GPU isolation via spec/验收基线/review/route_guard.admit."""
    if _GUARD_MOD is None:
        raise RuntimeError("route_guard.py missing; refusing unguarded hardware admission")
    return _GUARD_MOD.admit(
        job=job,
        worker=worker,
        qualified=qualified,
        active_leases=active_leases,
        approval=approval,
        now=now or datetime.now(timezone.utc),
    )


def default_commercial_models() -> list[dict[str, Any]]:
    """Return locked commercial-safe model catalog with explicit regional license boundaries."""
    return [
        {
            "id": "wan-2.2-14b-nvfp4-lightx2v",
            "family": "Wan 2.2",
            "provider": "Wan-Video (Apache-2.0)",
            "revision": "wan2.2-14b-moe-nvfp4-v1",
            "quantization": "NVFP4 + LightX2V 4-step + KJNodes SageAttention",
            "compatible_engines": ["comfyui", "wangp"],
            "device_pool": "video",
            "commercial_regions": ["US", "EU", "UK", "KR", "GLOBAL"],
            "restricted_regions": [],
            "default_commercial": True,
            "offline_ready": False,
            "files": [],
            "encoders_vaes_loras": ["umt5-xxl-fp8", "wan-2.1-vae"],
            "tested_configs": [],
        },
        {
            "id": "ltx-2.3-nvfp4",
            "family": "LTX-2.3/2.5",
            "provider": "Lightricks",
            "revision": "ltx-2.3-19b-nvfp4-v1",
            "quantization": "NVFP4 / FP8 + SageAttention (12-14GB VRAM)",
            "compatible_engines": ["comfyui", "wangp"],
            "device_pool": "video",
            "commercial_regions": ["US", "EU", "UK", "KR", "GLOBAL"],
            "restricted_regions": [],
            "default_commercial": True,
            "offline_ready": False,
            "files": [],
            "encoders_vaes_loras": ["gemma-text-encoder"],
            "tested_configs": [],
        },
        {
            "id": "hunyuanvideo-1.5-fp8",
            "family": "HunyuanVideo 1.5",
            "provider": "Tencent Hunyuan",
            "revision": "hunyuanvideo-1.5-fp8-tiling",
            "quantization": "FP8 + Tiling (~8GB VRAM)",
            "compatible_engines": ["comfyui"],
            "device_pool": "video",
            "commercial_regions": ["US", "EU", "UK", "KR", "GLOBAL"],
            "restricted_regions": [],
            "default_commercial": True,
            "offline_ready": False,
            "files": [],
            "encoders_vaes_loras": [],
            "tested_configs": [],
        },
        {
            "id": "minimax-h3-w6a8-optional",
            "family": "MiniMax H3",
            "provider": "MiniMax (Regional Restricted)",
            "revision": "minimax-h3-w6a8-fasth3",
            "quantization": "W6A8 (~14.9GB) + FastH3 8-step",
            "compatible_engines": ["comfyui", "wangp"],
            "device_pool": "video",
            "commercial_regions": ["CN_RESEARCH_ONLY"],
            "restricted_regions": ["US", "EU", "UK", "KR"],
            "license_warning": "社区协议明文排除美/欧/英/韩商用，仅作非受限区或研究对照",
            "default_commercial": False,
            "offline_ready": False,
            "files": [],
            "encoders_vaes_loras": [],
            "tested_configs": [],
        },
        {
            "id": "flux-qwen-image-nvfp4",
            "family": "FLUX / Qwen-Image",
            "provider": "QwenLM / BFL",
            "revision": "qwen-image-nvfp4-v1",
            "quantization": "Blackwell NVFP4 (5060 Ti 16GB ~8s)",
            "compatible_engines": ["comfyui"],
            "device_pool": "video",
            "commercial_regions": ["US", "EU", "UK", "KR", "GLOBAL"],
            "restricted_regions": [],
            "default_commercial": True,
            "offline_ready": False,
            "files": [],
            "encoders_vaes_loras": [],
            "tested_configs": [],
        },
        {
            "id": "seedvr2-3b-int8-upscaler",
            "family": "SeedVR2 3B",
            "provider": "IceClear / ComfyUI-SeedVR2 (Apache-2.0)",
            "revision": "seedvr2-3b-int8-v1",
            "quantization": "INT8 / FP8 (8-14GB VRAM)",
            "compatible_engines": ["comfyui"],
            "device_pool": "video",
            "commercial_regions": ["US", "EU", "UK", "KR", "GLOBAL"],
            "restricted_regions": [],
            "default_commercial": True,
            "offline_ready": False,
            "files": [],
            "encoders_vaes_loras": [],
            "tested_configs": [],
        },
        {
            "id": "qwen3-tts-0.6b",
            "family": "Qwen3-TTS + MOSS-TTS",
            "provider": "QwenLM / OpenMOSS (Apache-2.0)",
            "revision": "qwen3-tts-0.6b-v1",
            "quantization": "FP16 (RTX 3050 8GB)",
            "compatible_engines": ["aux_audio"],
            "device_pool": "aux_cuda",
            "commercial_regions": ["US", "EU", "UK", "KR", "GLOBAL"],
            "restricted_regions": [],
            "default_commercial": True,
            "offline_ready": False,
            "files": [],
            "encoders_vaes_loras": [],
            "tested_configs": [],
        },
        {
            "id": "ace-step-1.5",
            "family": "ACE-Step 1.5",
            "provider": "ACE-Music (Apache-2.0)",
            "revision": "ace-step-1.5-v1",
            "quantization": "FP16 (<4GB VRAM, RTX 3050 8GB)",
            "compatible_engines": ["aux_audio"],
            "device_pool": "aux_cuda",
            "commercial_regions": ["US", "EU", "UK", "KR", "GLOBAL"],
            "restricted_regions": [],
            "default_commercial": True,
            "offline_ready": False,
            "files": [],
            "encoders_vaes_loras": [],
            "tested_configs": [],
        },
    ]
