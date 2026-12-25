"""几台电脑怎么分活：每种活、每个模型一条 Temporal 队，这里只告诉闲下来的电脑该守哪条。

一条队里急的先做、几部片子轮流，是 Temporal 自带的优先级和公平轮流；领活、重试、断电续跑也全在它那边。
守着同一条队就一直用同一个模型，不用来回装；守的队空了，或者别的队等太久、有急活，才换。
"""
from __future__ import annotations

import time
from collections import defaultdict
from datetime import UTC, datetime, timedelta
from typing import Any

from adapters.route_admission import allowed_pools_for_task, check_compatibility, load_device_pools
from fastapi import HTTPException
from sqlalchemy import desc, func, select
from sqlalchemy.orm import Session

from . import production, quant_policy, storage_gc, toolbox
from .helpers import load_config
from .models import ClusterPolicyModel, JobModel, ProjectModel, QualificationModel, SeriesModel, WorkerModel

WAITING = ("queued", "WAITING_DEVICE", "retry_wait")
FRESH = 6.0  # 闲着的电脑每两秒来问一次，超过这么久没来的就是正在干活
_watching: dict[tuple[str, int], tuple[str | None, float]] = {}
_thermal_latched: set[str] = set()


def own_queue(worker_id: str) -> str:
    return f"narralume-{worker_id}"


def queue_of(job: JobModel) -> str:
    """指明了哪台电脑做的，走那台自己的队。"""
    only = (job.params or {}).get("worker_id")
    return own_queue(only) if only else f"narralume-{job.kind}-{(job.model_ids or ['default'])[0]}"


def _parse_deadline(raw: Any) -> datetime | None:
    if not raw or not str(raw).strip():
        return None
    try:
        dt = datetime.fromisoformat(str(raw).strip().replace("Z", "+00:00"))
        return dt if dt.tzinfo else dt.replace(tzinfo=UTC)
    except ValueError:
        return None


def job_deadline(project: ProjectModel | None, job: JobModel) -> datetime | None:
    """Resolve optional ISO-8601 UTC deadline from job.budget['deadline_at'] or project.settings['deadline_at'] (X01-03)."""
    return _parse_deadline((job.budget or {}).get("deadline_at")) or _parse_deadline(((project.settings if project else None) or {}).get("deadline_at"))


def deadline_urgency_boost(deadline: datetime | None, *, now: datetime | None = None) -> int:
    """Deterministic priority elevation as a job approaches or passes its deadline (X01-03)."""
    if deadline is None:
        return 0
    remaining_s = (deadline - (now or datetime.now(UTC))).total_seconds()
    if remaining_s <= 1800:
        return 2
    if remaining_s <= 14400:
        return 1
    return 0


def urgency(project: ProjectModel | None, job: JobModel, *, now: datetime | None = None) -> int:
    """Temporal 的先后：1 最急，5 最不急；临近或逾期 deadline 自动确定性提权。"""
    base = 3 - (job.priority or 0) - int(((project.settings if project else None) or {}).get("urgency", 0))
    return max(1, min(5, base - deadline_urgency_boost(job_deadline(project, job), now=now)))


def sort_jobs_by_priority(db: Session, jobs: list[JobModel], *, now: datetime | None = None) -> list[JobModel]:
    """Deterministically order jobs by effective urgency, earliest deadline, then FIFO creation time (X01-03)."""
    ref_now = now or datetime.now(UTC)
    projects: dict[str, ProjectModel | None] = {}

    def _proj(pid: str) -> ProjectModel | None:
        if pid not in projects:
            projects[pid] = db.get(ProjectModel, pid)
        return projects[pid]

    def _key(job: JobModel) -> tuple[Any, ...]:
        proj = _proj(job.project_id)
        dl = job_deadline(proj, job)
        created = job.created_at.replace(tzinfo=UTC) if job.created_at and job.created_at.tzinfo is None else (job.created_at or ref_now)
        return (urgency(proj, job, now=ref_now), dl is None, dl.timestamp() if dl is not None else float("inf"), created.timestamp(), job.id)

    return sorted(jobs, key=_key)


def _abilities(db: Session) -> dict[str, set[tuple[str, str]]]:
    now = datetime.now(UTC)
    out: dict[str, set[tuple[str, str]]] = defaultdict(set)
    for device, kind, model in db.execute(
        select(QualificationModel.device_uuid, QualificationModel.task_type, QualificationModel.model_lock).where(
            QualificationModel.enabled.is_(True),
            QualificationModel.expiry.is_(None) | (QualificationModel.expiry > now),
        )
    ):
        out[device].add((kind, model))
    return out


def _megapixels(params: dict[str, Any]) -> float:
    if params.get("megapixels"):
        return float(params["megapixels"])
    if params.get("width") and params.get("height"):
        return (float(params["width"]) * float(params["height"])) / 1_000_000.0
    return 0.0


def validate_resolution_for_hardware(capability: str, params: dict[str, Any], model_ids: list[str] | None = None) -> None:
    """Reject resolutions exceeding configured hardware/model hard caps without silently downgrading (A06-15)."""
    kind_family = "video" if capability.startswith("video.") else "image" if capability.startswith("image.") else ""
    if not kind_family:
        return
    platform = load_config("platform.json")
    limits = (platform.get("max_resolution") or {}).get(kind_family) or {}
    width, height, mp = int(params.get("width") or 0), int(params.get("height") or 0), _megapixels(params)
    max_w, max_h, max_mp = int(limits.get("max_width") or 0), int(limits.get("max_height") or 0), float(limits.get("max_megapixels") or 0.0)
    if (max_w and width > max_w) or (max_h and height > max_h) or (max_mp and mp > max_mp * 1.02):
        raise HTTPException(
            status_code=422,
            detail={
                "code": "resolution_exceeds_limit",
                "message": f"请求分辨率（{width}×{height}，{mp:.2f} MP）超过平台硬件安全上限（最高 {max_w}×{max_h} / {max_mp} MP），系统不会偷偷降画质，请调小清晰度档位",
                "max_resolution": limits,
            },
        )
    model_name = (model_ids or ["default"])[0].partition("@")[0]
    entries = [e for e in load_config("generation_workflows.json")["capabilities"].get(capability, []) if model_name in {"default", e["model"]}]
    model_caps = [float(e["max_megapixels"]) for e in entries if e.get("max_megapixels")]
    if model_caps and mp > max(model_caps) * 1.02:
        raise HTTPException(
            status_code=422,
            detail={
                "code": "resolution_exceeds_limit",
                "message": f"模型 {model_name} 最高仅支持 {max(model_caps):.2f} MP（当前 {mp:.2f} MP），请调小清晰度或换模型，系统不会偷偷降画质",
                "max_megapixels": max(model_caps),
            },
        )


def required_vram_gb(job: JobModel) -> float:
    """Compute required GPU VRAM (GB) from task kind, shot_sizes, and model entry config."""
    params = job.params or {}
    reqs: list[float] = []
    if params.get("min_vram_gb"):
        reqs.append(float(params["min_vram_gb"]))
    if job.kind == "lora.train":
        reqs.append(float(load_config("lora_training.json")["engine"]["min_vram_gb"]))
    mp = _megapixels(params)
    if job.kind.startswith("video.") and mp > 0:
        sizes = sorted(load_config("platform.json").get("shot_sizes") or [], key=lambda s: float(s["megapixels"]))
        matched = next((s for s in sizes if mp <= float(s["megapixels"]) * 1.05), sizes[-1] if sizes else None)
        if matched and matched.get("min_vram_gb"):
            reqs.append(float(matched["min_vram_gb"]))
    model_name = (job.model_ids or ["default"])[0].partition("@")[0]
    entries = [e for e in load_config("generation_workflows.json")["capabilities"].get(job.kind, []) if model_name == e["model"]]
    if entries:
        vrams = [float(e["min_vram_gb"]) for e in entries if e.get("min_vram_gb")]
        if vrams:
            reqs.append(min(vrams))
    return max(reqs, default=0.0)


def _field(obj: Any, name: str, default: Any = None) -> Any:
    return obj.get(name, default) if isinstance(obj, dict) else getattr(obj, name, default)


def applied_cluster_policy(db: Session) -> dict[str, Any]:
    """Read the latest applied ClusterPolicyModel policy_data from the database."""
    rec = db.scalar(
        select(ClusterPolicyModel)
        .where(ClusterPolicyModel.applied.is_(True))
        .order_by(desc(ClusterPolicyModel.revision), desc(ClusterPolicyModel.created_at))
        .limit(1)
    )
    return dict(rec.policy_data or {}) if rec is not None else {}


def max_parallel_per_gpu(db: Session, pool: str | None = None) -> int:
    """Resolve effective max_parallel_per_gpu for a pool from the latest applied ClusterPolicyModel."""
    data = applied_cluster_policy(db)
    raw = None
    if pool:
        pool_block = data.get(pool) if isinstance(data.get(pool), dict) else (data.get("pools") or {}).get(pool) if isinstance(data.get("pools"), dict) else None
        if isinstance(pool_block, dict) and pool_block.get("max_parallel_per_gpu") is not None:
            raw = pool_block["max_parallel_per_gpu"]
    if raw is None:
        raw = data.get("max_parallel_per_gpu")
    try:
        return max(1, int(raw)) if raw is not None else 1
    except (TypeError, ValueError):
        return 1


def validate_quant_loader_for_dispatch(capability: str, params: dict[str, Any], model_ids: list[str] | None = None) -> None:
    """Enforce quant_policy.validate_quant_loader before dispatching quant/loader-annotated generation jobs."""
    quant = str(params.get("quant_format") or params.get("quant") or "").strip()
    loader = str(params.get("loader") or params.get("quant_loader") or "").strip()
    if not quant or not loader:
        return
    backend = str(params.get("backend") or (model_ids[0].partition("@")[2] if model_ids else "") or "comfyui").strip()
    gpu_arch = params.get("gpu_arch")
    vram_gb = params.get("vram_gb")
    res = quant_policy.validate_quant_loader(
        quant,
        backend,
        loader,
        gpu_arch=str(gpu_arch) if gpu_arch is not None else None,
        vram_gb=float(vram_gb) if vram_gb is not None else None,
    )
    if not res["valid"]:
        raise HTTPException(status_code=422, detail=res)


def throttle_reason(worker: Any, *, pool_cfg: dict[str, Any] | None = None) -> str | None:
    """Check GPU thermal hysteresis, power, RAM, and disk thresholds from device_pools.json (A22-14)."""
    budget = (pool_cfg if pool_cfg is not None else load_device_pools()).get("thermal_and_budget") or {}
    wid = str(_field(worker, "id", "") or "worker")
    vitals = _field(worker, "metrics") or {}
    temp = vitals.get("heat") if vitals.get("heat") is not None else vitals.get("gpu_temp_c")
    max_temp, resume_temp = budget.get("max_gpu_temp_c"), budget.get("resume_gpu_temp_c")
    if temp is not None and max_temp is not None:
        tval = float(temp)
        if tval >= float(max_temp):
            _thermal_latched.add(wid)
        elif resume_temp is not None and tval <= float(resume_temp) or resume_temp is None:
            _thermal_latched.discard(wid)
        if wid in _thermal_latched:
            return f"显卡温度 {tval:.0f}°C 触发温控限流，等待降温至 {resume_temp or max_temp}°C"
    watts, max_watts = vitals.get("watts"), budget.get("max_gpu_watts")
    if watts is not None and max_watts is not None and float(watts) > float(max_watts):
        return f"显卡功耗 {float(watts):.0f}W 超过预算上限 {max_watts}W"
    ram_pct, max_ram = vitals.get("ram_percent", vitals.get("ram")), budget.get("max_ram_percent")
    if ram_pct is not None and max_ram is not None and float(ram_pct) >= float(max_ram):
        return f"内存占用 {float(ram_pct):.0f}% 达到限流阈值 {max_ram}%"
    disk_free = vitals.get("engines_disk_free", vitals.get("disk_free"))
    if disk_free is None:
        disk_free = _field(worker, "disk_free_bytes")
    min_disk = budget.get("min_disk_free_gb")
    if disk_free is not None and min_disk is not None and float(disk_free) > 0:
        free_gb = float(disk_free) / (1024**3) if float(disk_free) > 10_000 else float(disk_free)
        if free_gb < float(min_disk):
            return f"节点可用磁盘空间仅剩 {free_gb:.1f} GB（低于阈值 {min_disk} GB）"
    return None


def _io_backpressure_penalty(worker: Any, *, storage_cfg: dict[str, Any] | None = None) -> int:
    """Deprioritize file-server worker when network or disk I/O is saturated (提17)."""
    try:
        cfg = ((storage_cfg if storage_cfg is not None else load_config("storage.json")) or {}).get("storage_host_backpressure") or {}
    except FileNotFoundError:
        return 0
    wid = str(_field(worker, "id", "") or "")
    if wid not in (cfg.get("worker_ids") or []):
        return 0
    vitals = _field(worker, "metrics") or {}
    net_busy = float(vitals.get("net_mbps") or 0) >= float(cfg.get("net_mbps_threshold") or float("inf"))
    disk_busy = float(vitals.get("disk_io_mbps") or 0) >= float(cfg.get("disk_busy_mbps_threshold") or float("inf"))
    return int(cfg.get("penalty_weight", 5)) if (net_busy or disk_busy) else 0


def _vram_ok(worker: WorkerModel, req_gb: float) -> bool:
    if req_gb <= 0:
        return True
    if worker.vram_bytes and worker.vram_bytes > 0:
        return worker.vram_bytes >= int(req_gb * (1024**3) * 0.95)
    return worker.pool != "cpu"


def amd_admission_status(db: Session, worker: WorkerModel) -> dict[str, Any]:
    """Enforce default-off opt-in & backend probe gate for optional AMD nodes (A22-19 RX6700 / A22-20 RX6600)."""
    if worker.pool != "aux_amd":
        return {"admitted": True, "status": "not_applicable", "reason": "", "amd_tier": None, "opt_in_enabled": True, "probe_passed": True, "light_tasks_only": False}
    manifest = worker.capability_manifest or {}
    gpu_low = str(worker.gpu_name or "").lower()
    tier = str(manifest.get("amd_tier") or ("rx6700_10gb" if "67" in gpu_low else "rx6600_8gb" if "66" in gpu_low else "amd_generic"))
    light_only = bool(manifest.get("light_tasks_only", tier == "rx6600_8gb"))
    probe = manifest.get("amd_probe") if isinstance(manifest.get("amd_probe"), dict) else {}
    probe_passed = bool(probe.get("backend_verified", False))
    policy = applied_cluster_policy(db)
    amd_pol = policy.get("aux_amd_opt_in") if isinstance(policy.get("aux_amd_opt_in"), dict) else {}
    enabled_ids = set(amd_pol.get("enabled_worker_ids") or [])
    policy_opt_in = (
        worker.id in enabled_ids
        or bool(amd_pol.get("enable_all"))
        or (tier == "rx6700_10gb" and bool(amd_pol.get("enable_rx6700")))
        or (tier == "rx6600_8gb" and bool(amd_pol.get("enable_rx6600")))
    )
    opt_in = bool(manifest.get("amd_opt_in_enabled", False)) or policy_opt_in
    if not opt_in:
        return {"admitted": False, "status": "disabled_by_default", "reason": f"可选 AMD 节点（{tier}）默认关闭，需通过后端探针并在集群策略中显式启用", "amd_tier": tier, "opt_in_enabled": False, "probe_passed": probe_passed, "light_tasks_only": light_only}
    if not probe_passed:
        return {"admitted": False, "status": "awaiting_probe", "reason": f"可选 AMD 节点（{tier}）尚未通过 Windows 后端探针测试，拒绝派活", "amd_tier": tier, "opt_in_enabled": True, "probe_passed": False, "light_tasks_only": light_only}
    return {"admitted": True, "status": "enabled", "reason": "", "amd_tier": tier, "opt_in_enabled": True, "probe_passed": True, "light_tasks_only": light_only}


def _normalize_budget_cap(raw: Any) -> dict[str, float | int]:
    if raw is None or isinstance(raw, bool):
        return {}
    if isinstance(raw, (int, float)):
        return {"max_cost": float(raw)}
    if not isinstance(raw, dict):
        return {}
    out: dict[str, float | int] = {}
    for k in ("max_cost", "budget_cap", "max_total_gpu_seconds", "max_gpu_seconds"):
        if raw.get(k) is not None:
            key = "max_cost" if k in {"max_cost", "budget_cap"} else "max_total_gpu_seconds"
            out[key] = float(raw[k])
    if raw.get("max_jobs") is not None:
        out["max_jobs"] = int(raw["max_jobs"])
    return out


def check_budget_cap(
    db: Session,
    project_id: str,
    job_budget: dict[str, Any] | None = None,
    params: dict[str, Any] | None = None,
    *,
    exclude_job_id: str | None = None,
) -> tuple[bool, dict[str, Any]]:
    """Enforce project / series / job budget_cap before dispatch (Stage S1 Module 3)."""
    if project_id in {"system", "library", "desk"}:
        return True, {"enforced": False}
    proj = db.get(ProjectModel, project_id)
    proj_cap = _normalize_budget_cap((proj.settings or {}).get("budget_cap") if proj else None)
    series_cap: dict[str, float | int] = {}
    series_project_ids: list[str] = [project_id]
    if proj is not None and proj.series_id:
        series = db.get(SeriesModel, proj.series_id)
        pol = ((series.story_bible or {}).get("production_policy") or {}) if series else {}
        series_cap = _normalize_budget_cap(pol.get("budget_cap"))
        if series_cap:
            series_project_ids = list(db.scalars(select(ProjectModel.id).where(ProjectModel.series_id == proj.series_id)))
    jb_cap = _normalize_budget_cap((job_budget or {}).get("budget_cap") if isinstance(job_budget, dict) and "budget_cap" in job_budget else {k: v for k, v in (job_budget or {}).items() if k in {"max_cost", "max_total_gpu_seconds", "max_jobs"}})
    if not (proj_cap or series_cap or jb_cap):
        return True, {"enforced": False}

    incoming_gpu = float((job_budget or {}).get("gpu_seconds") or (params or {}).get("estimated_gpu_seconds") or (params or {}).get("duration_s") or 10.0)
    incoming_cost = float((job_budget or {}).get("estimated_cost") or (job_budget or {}).get("cost") or 1.0)
    ignored = ("cancelled", "failed", "WAITING_BUDGET_CAP")

    def _eval(scope: str, pids: list[str], cap: dict[str, float | int]) -> tuple[bool, dict[str, Any]]:
        rows = [j for j in db.scalars(select(JobModel).where(JobModel.project_id.in_(pids), JobModel.state.not_in(ignored))) if j.id != exclude_job_id]
        used_jobs = len(rows)
        used_gpu = sum(float((j.budget or {}).get("gpu_seconds") or (j.params or {}).get("estimated_gpu_seconds") or (j.params or {}).get("duration_s") or 10.0) for j in rows)
        used_cost = sum(float((j.budget or {}).get("estimated_cost") or (j.budget or {}).get("cost") or 1.0) for j in rows)
        info: dict[str, Any] = {
            "enforced": True, "scope": scope, "used_jobs": used_jobs, "used_gpu_seconds": round(used_gpu, 2),
            "used_cost": round(used_cost, 2), "incoming_gpu_seconds": round(incoming_gpu, 2), "incoming_cost": round(incoming_cost, 2), **cap,
        }
        if "max_jobs" in cap and used_jobs + 1 > int(cap["max_jobs"]):
            return False, {**info, "message": f"已达{scope}任务数量预算上限（已用 {used_jobs}/{int(cap['max_jobs'])}），已拦截派发"}
        if "max_total_gpu_seconds" in cap and used_gpu + incoming_gpu > float(cap["max_total_gpu_seconds"]):
            return False, {**info, "message": f"已达{scope}算力时长预算上限（已用 {used_gpu:.1f}s + 本次 {incoming_gpu:.1f}s > {float(cap['max_total_gpu_seconds']):.1f}s），已拦截派发"}
        if "max_cost" in cap and used_cost + incoming_cost > float(cap["max_cost"]):
            return False, {**info, "message": f"已达{scope}预算上限（已用 {used_cost:.2f} + 本次 {incoming_cost:.2f} > {float(cap['max_cost']):.2f}），已拦截派发"}
        return True, info

    for scope, pids, cap in (("剧集", series_project_ids, series_cap), ("项目", [project_id], proj_cap), ("任务", [project_id], jb_cap)):
        if cap:
            ok, detail = _eval(scope, pids, cap)
            if not ok:
                return False, detail
    return True, {"enforced": True}


def able(worker: WorkerModel, job: JobModel, abilities: dict[str, set[tuple[str, str]]], *, db: Session | None = None) -> bool:
    if db is not None:
        budget_ok, _ = check_budget_cap(db, job.project_id, job.budget, job.params, exclude_job_id=job.id)
        if not budget_ok:
            return False
    if worker.pool not in allowed_pools_for_task(job.kind):
        return False
    if worker.pool == "aux_amd" and db is not None:
        amd = amd_admission_status(db, worker)
        if not amd["admitted"]:
            return False
        if amd["light_tasks_only"] and job.kind in {"image.generate", "image.keyframe"}:
            return False
    model_key = (job.model_ids or ["default"])[0]
    if model_key.startswith("workflow:"):
        model_key = "default"
    if (job.kind, model_key) not in abilities[worker.gpu_uuid]:
        return False
    compat_ok, _why = check_compatibility(worker, job)
    if not compat_ok:
        return False
    params = job.params or {}
    quant = str(params.get("quant_format") or params.get("quant") or "").strip()
    loader = str(params.get("loader") or params.get("quant_loader") or "").strip()
    if quant and loader:
        backend = str(params.get("backend") or model_key.partition("@")[2] or "comfyui")
        arch = ((worker.capability_manifest or {}).get("acceleration") or {}).get("arch")
        vram_gb = (worker.vram_bytes / (1024**3)) if worker.vram_bytes else None
        if not quant_policy.validate_quant_loader(quant, backend, loader, gpu_arch=arch, vram_gb=vram_gb)["valid"]:
            return False
    if not _vram_ok(worker, required_vram_gb(job)):
        return False
    return throttle_reason(worker) is None


def nobody(db: Session, job: JobModel) -> str | None:
    """这会儿没有在线的电脑做得了，就说清楚差什么（不兼容、显存不足、温控限流、AMD未启用、或缺少引擎）。"""
    abilities, only = _abilities(db), (job.params or {}).get("worker_id")
    online = [w for w in db.scalars(select(WorkerModel)) if production.is_online(w) and only in {None, w.id}]
    if any(able(w, job, abilities, db=db) for w in online):
        return None
    pools = allowed_pools_for_task(job.kind)
    model_key = (job.model_ids or ["default"])[0]
    check_key = "default" if model_key.startswith("workflow:") else model_key
    qualified_online = [w for w in online if w.pool in pools and (job.kind, check_key) in abilities[w.gpu_uuid]]
    if amd_blocked := next((amd["reason"] for w in qualified_online if w.pool == "aux_amd" for amd in [amd_admission_status(db, w)] if not amd["admitted"]), None):
        return amd_blocked
    req_gb = required_vram_gb(job)
    if qualified_online and req_gb > 0 and all(not _vram_ok(w, req_gb) for w in qualified_online):
        max_gb = max((w.vram_bytes or 0) for w in qualified_online) / (1024**3)
        return f"当前清晰度需要 >= {req_gb:.0f} GB 显存，在线显卡最高 {max_gb:.1f} GB（请换小一档清晰度或接入更高显存显卡，系统不会私自降画质）"
    if incompat := next((why for w in qualified_online for ok, why in [check_compatibility(w, job)] if not ok), None):
        return incompat
    if throttled := next((reason for w in qualified_online if (reason := throttle_reason(w))), None):
        return throttled
    engine = production.load_config("generation_workflows.json")["engines"].get(model_key.partition("@")[2])
    return f"要用{engine['name']}做，还没有在线的电脑装好它。到设置的“模型”里点一下就能装" if engine else "还没有能做这项任务的电脑在线，上线后自动开始"


def lines(db: Session) -> dict[str, list[JobModel]]:
    """每条队上还没人做的活，先来的在前。"""
    out: dict[str, list[JobModel]] = defaultdict(list)
    for job in db.scalars(select(JobModel).where(JobModel.state.in_(WAITING)).order_by(JobModel.created_at)):
        if not (job.params or {}).get("worker_id"):
            out[queue_of(job)].append(job)
    return out


def next_queue(db: Session, worker: WorkerModel, slot: int, now: str | None) -> str | None:
    """闲下来的电脑来问该守哪条队；按已应用的 ClusterPolicyModel 限制单卡并发上限，并巡检释放已恢复磁盘配额的任务。"""
    if db.scalar(select(JobModel.id).where(JobModel.state == "WAITING_DISK_QUOTA").limit(1)) is not None:
        rel = storage_gc.release_waiting_disk_quota_jobs(db)
        if rel["released_job_ids"]:
            db.commit()
    parallel_limit = max_parallel_per_gpu(db, worker.pool)
    active_on_worker = int(
        db.scalar(
            select(func.count())
            .select_from(JobModel)
            .where(JobModel.worker_id == worker.id, JobModel.state.in_(("leased", "running")))
        )
        or 0
    )
    if active_on_worker >= parallel_limit or slot >= parallel_limit:
        return None
    rules, asked = load_device_pools()["scheduling"], time.monotonic()
    me, abilities = (worker.id, slot), _abilities(db)
    workers = {w.id: w for w in db.scalars(select(WorkerModel)) if production.is_online(w)}
    others = [(queue, asked - at < FRESH) for (wid, n), (queue, at) in _watching.items() if (wid, n) != me and wid in workers and queue]
    best: tuple[Any, ...] | None = None
    ref_now = datetime.now(UTC)
    proj_cache: dict[str, ProjectModel | None] = {}

    def _get_proj(pid: str) -> ProjectModel | None:
        if pid not in proj_cache:
            proj_cache[pid] = db.get(ProjectModel, pid)
        return proj_cache[pid]

    for queue, jobs in lines(db).items():
        compat_jobs = sort_jobs_by_priority(db, [j for j in jobs if able(worker, j, abilities, db=db)], now=ref_now)
        if not compat_jobs or len(compat_jobs) <= sum(1 for q, idle in others if q == queue and idle and q != now):
            continue
        job = compat_jobs[0]
        pools = allowed_pools_for_task(job.kind)
        # 出片显卡留着出片：别的组有在线的电脑能做，就不去抢
        if worker.pool in rules["last_resort"] and any(pools.index(w.pool) < pools.index(worker.pool) for w in workers.values() if able(w, job, abilities, db=db)):
            continue
        guards = sum(1 for q, _ in others if q == queue)
        created = job.created_at.replace(tzinfo=UTC) if job.created_at and job.created_at.tzinfo is None else (job.created_at or ref_now)
        waited = max(0.0, (ref_now - created).total_seconds())
        first = min(urgency(_get_proj(j.project_id), j, now=ref_now) for j in compat_jobs)
        deadlines = [dl for j in compat_jobs if (dl := job_deadline(_get_proj(j.project_id), j)) is not None]
        earliest_dl_ts = min(dl.timestamp() for dl in deadlines) if deadlines else float("inf")
        starving = waited > rules["patience_minutes"] * 60 and not guards
        io_penalty = _io_backpressure_penalty(worker)
        rank = (io_penalty, first, not starving, not bool(deadlines), earliest_dl_ts, queue != now, guards / len(compat_jobs), -waited)
        if best is None or rank < best[0]:
            best = (rank, queue)
    chosen = best[1] if best else None
    _watching[me] = (chosen or now, asked)
    return chosen


def floor(db: Session) -> dict[str, Any]:
    """制作现场：每部片子做到哪、在等什么；每台电脑在做什么、忙不忙得过来。"""
    abilities, now = _abilities(db), datetime.now(UTC)
    workers = list(db.scalars(select(WorkerModel).order_by(WorkerModel.id)))
    online = [w for w in workers if production.is_online(w)]
    films: dict[str, dict[str, Any]] = {}

    def film(project_id: str) -> dict[str, Any]:
        project = db.get(ProjectModel, project_id)
        return films.setdefault(project_id, {"id": project_id if project else None, "title": project.title if project else "工作台", "urgency": ((project.settings if project else None) or {}).get("urgency", 0), "doing": [], "waiting": []})

    def started(job: JobModel) -> datetime | None:
        return next((datetime.fromisoformat(e["ts"]) for e in reversed(job.events or []) if e["state"] == "running" and "开始执行" in e.get("log_delta", "")), None)

    doing: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for job in db.scalars(select(JobModel).where(JobModel.state.in_(("leased", "running"))).order_by(JobModel.created_at)):
        at = started(job)
        line = {"job_id": job.id, "kind": job.kind, "progress": job.progress, "seconds": round((now - at).total_seconds()) if at else None, "detail": next((e["log_delta"] for e in reversed(job.events or []) if e.get("log_delta")), "")}
        film(job.project_id)["doing"].append({**line, "worker_id": job.worker_id})
        doing[job.worker_id or ""].append({**line, "film": film(job.project_id)["title"]})
    for jobs in lines(db).values():
        can = [w.id for w in online if any(able(w, j, abilities, db=db) for j in jobs)]
        for project_id in dict.fromkeys(j.project_id for j in jobs):
            film(project_id)["waiting"].append({"kind": jobs[0].kind, "model": toolbox.made_with(jobs[0].model_ids[0]), "count": sum(j.project_id == project_id for j in jobs), "able": len(can)})
    today: dict[str, list[float]] = defaultdict(list)
    for job in db.scalars(select(JobModel).where(JobModel.state == "succeeded", JobModel.created_at > (now - timedelta(days=2)).replace(tzinfo=None))):
        begin, end = started(job), datetime.fromisoformat(job.events[-1]["ts"]) if job.events else None
        if job.worker_id and begin and end and now - end < timedelta(days=1):
            today[job.worker_id].append((end - begin).total_seconds())
    return {
        "films": sorted(films.values(), key=lambda f: (-f["urgency"], f["title"])),
        "machines": [
            {
                "id": w.id, "name": w.gpu_name, "pool": w.pool, "role": (w.capability_manifest or {}).get("role", ""), "online": production.is_online(w), "vitals": w.metrics or {},
                "throttle_reason": throttle_reason(w),
                "doing": doing[w.id], "guarding": sorted({q.removeprefix("narralume-") for (wid, _), (q, _) in _watching.items() if wid == w.id and q}),
                "done": len(today[w.id]), "busy": round(sum(today[w.id]) / 86400, 3),
            }
            for w in workers
        ],
    }
