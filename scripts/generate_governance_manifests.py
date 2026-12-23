#!/usr/bin/env python3
"""Generate Reproducible Governance, License, Model Manifest, Loader Compatibility & Custom-Node Audit Ledger
(A23-08, A24-11, A27-01, A27-03, A27-04, A27-06, A27-16, A30-07).
"""
from __future__ import annotations

import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]


def _sha256_file(p: Path) -> str | None:
    if not p.is_file():
        return None
    return hashlib.sha256(p.read_bytes()).hexdigest()


def main() -> None:
    web_pkg = json.loads((ROOT / "apps/web/package.json").read_text(encoding="utf-8"))
    lock_files = {
        "apps/web/package.json": _sha256_file(ROOT / "apps/web/package.json"),
        "services/controller/pyproject.toml": _sha256_file(ROOT / "services/controller/pyproject.toml"),
        "services/worker/pyproject.toml": _sha256_file(ROOT / "services/worker/pyproject.toml"),
        "scripts/setup_vendor_repos.ps1": _sha256_file(ROOT / "scripts/setup_vendor_repos.ps1"),
        "scripts/setup_vendor_repos.sh": _sha256_file(ROOT / "scripts/setup_vendor_repos.sh"),
    }
    quant_loader_matrix = [
        {"quant": "NVFP4", "extensions": [".safetensors"], "loaders": ["UNETLoader(weight_dtype=default)", "CheckpointLoaderSimple"], "gpu_requirement": "RTX 50xx Blackwell (SM_120)"},
        {"quant": "FP8", "extensions": [".safetensors"], "loaders": ["UNETLoader(weight_dtype=fp8_e4m3fn)", "CheckpointLoaderSimple"], "gpu_requirement": "RTX 40xx / 50xx 16GB+"},
        {"quant": "INT8 / INT4", "extensions": [".safetensors"], "loaders": ["UNETLoader(weight_dtype=default)", "WanGP int8"], "gpu_requirement": "16GB VRAM"},
        {"quant": "GGUF", "extensions": [".gguf"], "loaders": ["UnetLoaderGGUF", "CLIPLoaderGGUF"], "gpu_requirement": "8GB–16GB VRAM"},
        {"quant": "BF16 / FP16", "extensions": [".safetensors"], "loaders": ["UNETLoader(weight_dtype=default)", "VAELoader"], "gpu_requirement": "16GB+ VRAM or CPU offload"},
    ]
    custom_node_audit = {
        "policy": "offline_local_only_no_cloud_api_nodes",
        "forbidden_node_patterns": ["OpenAI*", "KlingAPI*", "RunwayAPI*", "PikaAPI*", "LumaAPI*"],
        "approved_local_node_families": [
            "ComfyUI Core 0.48 (FLUX, Qwen-Image-Edit, Wan 2.2, WanVace, WanCamera, WanMove, WanAnimate, MiniMax H3, LTXVSeparateAVLatent, ImagePadForOutpaint, ImageCompositeMasked)",
            "ComfyUI-KJNodes (PathchSageAttentionKJ)",
            "Native FrameInterpolate (RIFE v4.26)",
            "Native SeedVR2 / SAM3 (ready once local weights placed)",
        ],
    }
    manifest: dict[str, Any] = {
        "schema_version": "1.0.0",
        "product": "NARRALUME · 叙光",
        "version": "3.2.0",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "reproducible_source_digests": lock_files,
        "upstream_drift_trigger_digest": hashlib.sha256(json.dumps(lock_files, sort_keys=True).encode("utf-8")).hexdigest(),
        "frontend_dependencies": sorted(list((web_pkg.get("dependencies") or {}).keys())),
        "quant_loader_compatibility_matrix": quant_loader_matrix,
        "custom_node_isolation_audit": custom_node_audit,
        "offline_package_readiness": {
            "controller_spec": "packaging/narralume-controller.spec",
            "worker_spec": "packaging/narralume-worker.spec",
            "inno_installers": ["packaging/controller_installer.iss", "packaging/worker_installer.iss"],
            "airgapped_default": True,
        },
    }
    out = ROOT / "docs" / "GOVERNANCE_MANIFESTS.json"
    out.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"GOVERNANCE MANIFEST GENERATED: {out} (drift_digest={manifest['upstream_drift_trigger_digest'][:16]})")


if __name__ == "__main__":
    main()
