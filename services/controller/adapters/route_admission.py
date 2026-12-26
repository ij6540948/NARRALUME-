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


_SAFE_AMD_AUX_TASKS: frozenset[str] = frozenset(
    {
        "render.final",
        "media.proxy",
        "color.grade",
        "enhance.video",
        "media.ingest",
        "quality.technical",
        "ocr.extract",
        "llm.light",
        "embedding.light",
    }
)


def allowed_amd_aux_tasks() -> set[str]:
    """Read `aux_amd` task allowlist from `config/studio_settings.json`, strictly intersected with safe non-video aux tasks."""
    try:
        from adapters.studio_config import load_studio_settings

        profiles = (load_studio_settings().get("hardware_affinity") or {}).get("profiles") or []
    except Exception:
        profiles = []
    configured: set[str] = set()
    for prof in profiles:
        if isinstance(prof, dict) and str(prof.get("pool") or "") == "aux_amd":
            configured.update(str(t) for t in (prof.get("preferred_tasks") or []) if t)
            configured.update(str(t) for t in (prof.get("secondary_tasks") or []) if t)
    return configured & _SAFE_AMD_AUX_TASKS


def allowed_pools_for_task(task_kind: str) -> list[str]:
    if task_kind == "lora.train":
        return ["video"]
    policy = load_route_policy()
    pools = list(policy.get("concrete_task_routes", {}).get(task_kind, []))
    amd_tasks = allowed_amd_aux_tasks()
    if task_kind in amd_tasks:
        if "aux_amd" not in pools:
            pools.append("aux_amd")
    else:
        pools = [p for p in pools if p != "aux_amd"]
    return pools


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
    ts = now or datetime.now(timezone.utc)
    if str(job.get("kind") or "") == "lora.train":
        if worker.get("pool") != "video":
            raise ValueError("lora.train must use main video pool")
        mapped_job = {**job, "kind": "image.generate"}
        mapped_qualified: dict[str, set[tuple[str, str, str, str]]] = {
            gpu_uuid: {
                (cap_pool, "image.generate" if cap_kind == "lora.train" else cap_kind, wf_sha, m_sha)
                for cap_pool, cap_kind, wf_sha, m_sha in caps
            }
            for gpu_uuid, caps in qualified.items()
        }
        res = _GUARD_MOD.admit(
            job=mapped_job,
            worker=worker,
            qualified=mapped_qualified,
            active_leases=active_leases,
            approval=approval,
            now=ts,
        )
        return {**res, "kind": "lora.train"}
    if worker.get("pool") == "aux_amd":
        kind = str(job.get("kind") or "")
        if kind not in allowed_amd_aux_tasks():
            raise ValueError("unsupported_capability")
        model_sha = str(job.get("model_sha") or "").lower()
        if kind == "enhance.video" and ("seedvr2" in model_sha or "comfy" in model_sha):
            raise ValueError("unsupported_capability: seedvr2 video upscaler forbidden on aux_amd")
        base_pools = list(load_route_policy().get("concrete_task_routes", {}).get(kind, []))
        mapped_pool = "aux_cuda" if "aux_cuda" in base_pools else "cpu"
        mapped_worker = {**worker, "pool": mapped_pool}
        mapped_qualified: dict[str, set[tuple[str, str, str, str]]] = {
            gpu_uuid: {
                (mapped_pool, cap_kind, wf_sha, m_sha)
                for cap_pool, cap_kind, wf_sha, m_sha in caps
                if cap_pool == "aux_amd"
            }
            for gpu_uuid, caps in qualified.items()
        }
        res = _GUARD_MOD.admit(
            job=job,
            worker=mapped_worker,
            qualified=mapped_qualified,
            active_leases=active_leases,
            approval=approval,
            now=ts,
        )
        return {**res, "pool": "aux_amd"}
    return _GUARD_MOD.admit(
        job=job,
        worker=worker,
        qualified=qualified,
        active_leases=active_leases,
        approval=approval,
        now=ts,
    )


def default_commercial_models() -> list[dict[str, Any]]:
    """Return user-editable commercial model catalog loaded from `config/commercial_model_catalog.json` (ZERO hardcoding)."""
    from adapters.studio_config import load_commercial_model_catalog

    return load_commercial_model_catalog()
