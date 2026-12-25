"""Hardware routing, compatibility matrix, model trust & custom-node lock adapter."""
from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from modelscan.modelscan import ModelScan
from modelscan.settings import DEFAULT_SETTINGS
from packaging.specifiers import InvalidSpecifier, SpecifierSet
from packaging.version import InvalidVersion, Version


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


def _read_config(name: str) -> dict[str, Any]:
    return json.loads((REPO_ROOT / "config" / name).read_text(encoding="utf-8"))


def load_device_pools() -> dict[str, Any]:
    return _read_config("device_pools.json")


def load_compatibility_matrix() -> dict[str, Any]:
    return _read_config("compatibility_matrix.json")


def load_model_manifest() -> dict[str, Any]:
    return _read_config("model_manifest.json")


def load_custom_nodes_lock() -> dict[str, Any]:
    return _read_config("custom_nodes_lock.json")


EXTRA_ROUTES = {k: v for k, v in load_device_pools()["extra_routes"].items() if isinstance(v, list)}
if _GUARD_MOD is not None:
    _GUARD_MOD.POLICY["concrete_task_routes"].update(EXTRA_ROUTES)
    for _pool in _GUARD_MOD.POLICY["device_pools"]:
        _pool["allow"] += [kind for kind, pools in EXTRA_ROUTES.items() if _pool["id"] in pools]


def load_route_policy() -> dict[str, Any]:
    policy = json.loads(_ROUTE_POLICY_PATH.read_text(encoding="utf-8"))
    policy["concrete_task_routes"].update(EXTRA_ROUTES)
    return policy


def load_model_matrix() -> list[dict[str, Any]]:
    if _MODEL_MATRIX_PATH.is_file():
        return json.loads(_MODEL_MATRIX_PATH.read_text(encoding="utf-8"))
    return []


def allowed_pools_for_task(task_kind: str) -> list[str]:
    return list(load_route_policy().get("concrete_task_routes", {}).get(task_kind, []))


def is_gpu_only_task(task_kind: str) -> bool:
    pools = allowed_pools_for_task(task_kind)
    return bool(pools) and pools == ["video"]


def is_maintenance(job: dict[str, Any], worker_id: str) -> bool:
    return job["kind"] in load_device_pools()["maintenance"] and job["params"].get("worker_id") == worker_id


def check_admission(
    job: dict[str, Any],
    worker: dict[str, Any],
    qualified: dict[str, set[tuple[str, str, str, str]]],
    active_leases: set[str],
    approval: dict[str, Any] | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    if _GUARD_MOD is None:
        raise RuntimeError("route_guard.py missing; refusing unguarded hardware admission")
    return _GUARD_MOD.admit(
        job=job,
        worker=worker,
        qualified=qualified,
        active_leases=active_leases,
        approval=approval,
        now=now or datetime.now(UTC),
    )


def _field(obj: Any, name: str, default: Any = None) -> Any:
    return obj.get(name, default) if isinstance(obj, dict) else getattr(obj, name, default)


def _version_matches(raw_ver: str | None, spec_str: str | None) -> tuple[bool, str]:
    if not spec_str:
        return True, ""
    if not raw_ver:
        return False, f"缺少版本号，不满足 {spec_str}"
    try:
        ver = Version(str(raw_ver).lstrip("vV"))
        spec = SpecifierSet(spec_str)
    except (InvalidVersion, InvalidSpecifier) as exc:
        return False, f"版本格式无法解析（{raw_ver} vs {spec_str}）：{exc}"
    return (True, "") if ver in spec else (False, f"版本 {raw_ver} 不在兼容区间 {spec_str}")


def check_compatibility(worker: Any, job: Any = None, matrix: dict[str, Any] | None = None) -> tuple[bool, str]:
    """Verify worker version, schema version, engine versions, VRAM & quant/arch matrix (A26-12)."""
    mat = matrix if matrix is not None else load_compatibility_matrix()
    ok, why = _version_matches(_field(worker, "version"), mat.get("worker_version_spec"))
    if not ok:
        return False, f"算力机{why}"
    manifest = _field(worker, "capability_manifest") or {}
    if manifest.get("schema_version"):
        ok, why = _version_matches(manifest.get("schema_version"), mat.get("schema_version_spec"))
        if not ok:
            return False, f"协议 schema {why}"
    eng_specs = mat.get("engine_version_specs") or {}
    for eng, eng_ver in (manifest.get("engine_versions") or {}).items():
        if eng in eng_specs:
            ok, why = _version_matches(eng_ver, eng_specs[eng])
            if not ok:
                return False, f"引擎 {eng} {why}"
    if job is None:
        return True, ""
    params = _field(job, "params") or {}
    kind = str(_field(job, "kind") or "")
    min_vram = (mat.get("min_vram_gb_by_capability") or {}).get(kind)
    vram_bytes = int(_field(worker, "vram_bytes") or 0)
    if min_vram and (vram_bytes > 0 or _field(worker, "pool") == "cpu") and vram_bytes < int(min_vram * (1024**3)):
        return False, f"任务 {kind} 需要至少 {min_vram}GB 显存，当前节点不足"
    quant = str(params.get("quant") or "").upper()
    if quant and quant in (mat.get("quant_arch_matrix") or {}):
        arch = (manifest.get("acceleration") or {}).get("arch") or _field(worker, "arch") or ""
        allowed_arches = mat["quant_arch_matrix"][quant]
        if arch not in allowed_arches:
            return False, f"量化格式 {quant} 需要架构 {allowed_arches}，当前节点架构为 {arch or 'unknown'}"
    return True, ""


def verify_model_trust(
    file_path: Path,
    expected_sha256: str | None,
    allowed_roots: list[Path],
    manifest: dict[str, Any] | None = None,
    *,
    strict: bool = False,
) -> dict[str, Any]:
    """Enforce symlink/root jail, SHA-256 integrity (strict blocks empty digest), remote-code ban & ModelScan (A26-14)."""
    man = manifest if manifest is not None else load_model_manifest()
    policy = man.get("trust_policy") or {}
    if not file_path.exists():
        raise ValueError(f"模型文件不存在：{file_path}")
    if policy.get("block_symlinks", True) and (file_path.is_symlink() or any(p.is_symlink() for p in file_path.parents)):
        raise ValueError(f"安全拦截：禁止加载符号链接模型路径 {file_path}")
    resolved = file_path.resolve()
    if not any(resolved.is_relative_to(r.resolve()) for r in allowed_roots):
        raise ValueError(f"安全拦截：模型路径越出白名单目录 {resolved}")
    cleaned_expected = (expected_sha256 or "").strip().lower()
    if strict and (len(cleaned_expected) != 64 or any(c not in "0123456789abcdef" for c in cleaned_expected)):
        raise ValueError(f"strict 模式禁止空或未钉死的 SHA-256 放行：{resolved.name}")
    with resolved.open("rb") as fh:
        actual_sha = hashlib.file_digest(fh, "sha256").hexdigest()
    if cleaned_expected and actual_sha != cleaned_expected:
        raise ValueError(f"模型校验值不匹配：期望 {cleaned_expected}，实际 {actual_sha}")
    entry = next((m for m in man.get("models", []) if m.get("filename") == resolved.name), None)
    if entry and entry.get("trust_remote_code") and not policy.get("allow_trust_remote_code", False):
        raise ValueError(f"安全拦截：禁止加载需要 trust_remote_code 的模型 {resolved.name}")
    ext = resolved.suffix.lower()
    allowed_exts = {e.lower() for e in policy.get("allowed_extensions", [".safetensors", ".gguf", ".onnx"])}
    if ext in allowed_exts:
        return {"ok": True, "sha256": actual_sha, "scanner": "format_allowlist", "issues": []}
    if entry is None:
        raise ValueError(f"安全拦截：未登记的非安全格式模型 {resolved.name} 禁止加载")
    scan_res = ModelScan(settings=DEFAULT_SETTINGS).scan(resolved)
    blocked = set(policy.get("block_severities", ["CRITICAL", "HIGH"]))
    issues = scan_res.get("issues") or []
    severe = [i for i in issues if str(i.get("severity", "")).upper() in blocked]
    if severe:
        raise ValueError(f"安全拦截：ModelScan 检出恶意/高危载荷（{len(severe)} 项）：{severe[0].get('description', '')}")
    return {"ok": True, "sha256": actual_sha, "scanner": "modelscan", "issues": issues}


def audit_custom_nodes(custom_nodes_dir: Path, lock_cfg: dict[str, Any] | None = None, *, quarantine: bool = True) -> dict[str, Any]:
    """Verify ComfyUI custom_nodes against locked whitelist & commit SHAs; quarantine violations (A27-03)."""
    cfg = lock_cfg if lock_cfg is not None else load_custom_nodes_lock()
    approved = cfg.get("nodes") or {}
    q_dir = custom_nodes_dir.parent / cfg.get("quarantine_dir_name", "custom_nodes_quarantine")
    passed, blocked = [], []
    if not custom_nodes_dir.is_dir():
        return {"ok": True, "approved": [], "blocked": [], "quarantine_dir": str(q_dir)}
    for child in sorted(custom_nodes_dir.iterdir()):
        if not child.is_dir() or child.name.startswith((".", "__")):
            continue
        spec = approved.get(child.name)
        reason = ""
        if not spec or not spec.get("enabled", True):
            reason = "未在白名单登记或已停用"
        elif cfg.get("enforce_commit_match", True) and spec.get("commit"):
            head = subprocess.run(["git", "-C", str(child), "rev-parse", "HEAD"], capture_output=True, text=True, check=False)
            actual = head.stdout.strip() if head.returncode == 0 else ""
            if actual != spec["commit"]:
                reason = f"提交号不匹配（锁定 {spec['commit'][:12]}，实际 {actual[:12] or 'missing'}）"
        if reason:
            dest = q_dir / child.name
            if quarantine:
                q_dir.mkdir(parents=True, exist_ok=True)
                if dest.exists():
                    shutil.rmtree(dest)
                shutil.move(str(child), str(dest))
            blocked.append({"name": child.name, "reason": reason, "quarantined": quarantine})
        else:
            passed.append({"name": child.name, "commit": spec.get("commit", "")})
    return {"ok": not blocked, "approved": passed, "blocked": blocked, "quarantine_dir": str(q_dir)}
