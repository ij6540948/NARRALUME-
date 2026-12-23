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
    """Return user-editable commercial model catalog loaded from `config/commercial_model_catalog.json` (ZERO hardcoding)."""
    from adapters.studio_config import load_commercial_model_catalog

    return load_commercial_model_catalog()
