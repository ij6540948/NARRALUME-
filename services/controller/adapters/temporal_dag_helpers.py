"""Thin helper adapter for conditional Temporal DAG frontier evaluation, viral_batch relay, DAG node plugins/enhance fan-out & safe SHA-256 vault migration."""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.dag_graph import safe_eval_condition, validate_and_toposort_dag
from narralume_controller.config import _norm_path_key, settings
from narralume_controller.db import SessionLocal
from narralume_controller.models import (
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    ProjectModel,
    ShotModel,
    TakeModel,
    WorkerModel,
    WorkflowDefModel,
    WorkflowRunModel,
)

_HEX_CHARS = frozenset("0123456789abcdef")
_DAG_LOCKS: dict[str, threading.Lock] = {}
_DAG_LOCKS_GUARD = threading.Lock()
_DAG_BAD_STATES = {"FAILED", "CANCELLED", "CANCELED", "SKIPPED"}
_DAG_RESOLVED_STATES = {"SUCCEEDED", "SKIPPED_BY_CONDITION"} | _DAG_BAD_STATES
_PROD_TERMINAL_STATES = {"SUCCEEDED", "FAILED", "PARTIAL_FAILED", "CANCELLED", "CANCELED", "DEGRADED_PREVIEW", "NEEDS_REVIEW", "WAITING_LOCALIZATION"}


def _dag_run_lock(run_id: str) -> threading.Lock:
    with _DAG_LOCKS_GUARD:
        if len(_DAG_LOCKS) > 512:
            for k in [k for k, lk in _DAG_LOCKS.items() if not lk.locked()][:256]:
                _DAG_LOCKS.pop(k, None)
        return _DAG_LOCKS.setdefault(run_id, threading.Lock())


def eval_when_expr(when: Any, ctx: dict[str, Any]) -> bool:
    """Evaluate a DAG edge `when` condition safely using `adapters.dag_graph.safe_eval_condition`."""
    if when is None:
        return True
    if isinstance(when, bool):
        return when
    expr = str(when).strip()
    if not expr:
        return True
    low = expr.lower()
    if low == "true":
        return True
    if low == "false":
        return False
    return safe_eval_condition(expr, ctx)


def _normalize_edges(raw_edges: list[Any]) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for e in raw_edges or []:
        if isinstance(e, dict) and e.get("from"):
            out.append({"from": str(e["from"]), "when": e.get("when")})
        elif e:
            out.append({"from": str(e), "when": None})
    return out


def dag_eval_frontier_sync(payload: dict[str, Any]) -> dict[str, Any]:
    """Evaluate Temporal DAG frontier with real edge `when` expressions & `SKIPPED_BY_CONDITION` propagation."""
    from adapters.dag_engine import _sync_run_steps_from_dag

    run_id, approved = str(payload["workflow_run_id"]), set(payload.get("approved_nodes") or [])
    with _dag_run_lock(run_id), SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        wf_def = db.get(WorkflowDefModel, run.workflow_id) if run else None
        proj = db.get(ProjectModel, run.project_id) if run else None
        if not run or not wf_def:
            return {"ready_node_ids": [], "terminal": True, "state": "FAILED"}
        order, deps = validate_and_toposort_dag(wf_def.schema_data or {})
        outs = dict(run.outputs or {})
        n_states = dict(outs.get("node_states") or {})
        n_outs = dict(outs.get("node_outputs") or {})
        n_jobs = dict(outs.get("node_job_ids") or {})
        sup = set(outs.get("superseded_job_ids") or [])
        for nid, jids in list(n_jobs.items()):
            if n_states.get(nid) not in {"RUNNING", "WAITING_DEVICE"}:
                continue
            active_j = [j for jid in jids if jid not in sup and (j := db.get(JobModel, jid)) is not None]
            if active_j and all(j.state in {"succeeded", "failed", "cancelled"} for j in active_j):
                n_states[nid] = "FAILED" if any(j.state == "failed" for j in active_j) else ("CANCELLED" if all(j.state == "cancelled" for j in active_j) else "SUCCEEDED")
                n_outs[nid] = {**(n_outs.get(nid) or {}), "output_asset_ids": [a for j in active_j for a in (j.outputs or [])]}
        for nid in approved:
            if n_states.get(nid) == "WAITING_APPROVAL":
                n_states[nid] = "SUCCEEDED"
        ctx = {"inputs": run.inputs or {}, "nodes": n_outs, "project": {"id": proj.id, "title": proj.title, "settings": proj.settings or {}} if proj else {}}
        ready: list[str] = []
        for n in order:
            nid = n["id"]
            if n_states.get(nid, "QUEUED") != "QUEUED":
                continue
            in_edges = _normalize_edges(deps.get(nid, []))
            if not in_edges:
                ready.append(nid)
                continue
            pred_states = [n_states.get(e["from"], "QUEUED") for e in in_edges]
            if not all(ps in _DAG_RESOLVED_STATES for ps in pred_states):
                continue
            if any(ps in _DAG_BAD_STATES for ps in pred_states):
                n_states[nid] = "SKIPPED"
                n_outs[nid] = {"skipped": True, "summary": "上游失败或已取消，节点跳过"}
            elif any(n_states.get(e["from"]) == "SUCCEEDED" and eval_when_expr(e.get("when"), ctx) for e in in_edges):
                ready.append(nid)
            else:
                n_states[nid] = "SKIPPED_BY_CONDITION"
                n_outs[nid] = {"skipped": True, "summary": "条件不满足，分支跳过"}
        terminal = (not ready) and all(n_states.get(n["id"], "QUEUED") in _DAG_RESOLVED_STATES for n in order)
        vals = set(n_states.values())
        final_state = (
            "FAILED" if "FAILED" in vals else
            "CANCELLED" if ("CANCELLED" in vals or "CANCELED" in vals) else
            "SUCCEEDED" if terminal else
            "WAITING_APPROVAL" if "WAITING_APPROVAL" in vals else
            "WAITING_MANUAL" if "WAITING_MANUAL" in vals else
            "WAITING_MEDIA" if "WAITING_MEDIA" in vals else
            "RUNNING"
        )
        outs.update({"node_states": n_states, "node_outputs": n_outs, "node_job_ids": n_jobs, "orchestrator": "temporal_native_dag"})
        run.outputs, run.state = outs, final_state
        _sync_run_steps_from_dag(run, order, n_states, n_outs)
        db.commit()
        return {"ready_node_ids": ready, "terminal": terminal, "state": final_state}


def dag_exec_node_sync(payload: dict[str, Any]) -> dict[str, Any]:
    from adapters.asset_vault import AssetVault
    from adapters.dag_engine import _run_node_action

    run_id, nid = str(payload["workflow_run_id"]), str(payload["node_id"])
    with _dag_run_lock(run_id), SessionLocal() as db:
        run = db.get(WorkflowRunModel, run_id)
        wf_def, proj = (db.get(WorkflowDefModel, run.workflow_id), db.get(ProjectModel, run.project_id)) if run else (None, None)
        if not run or not wf_def or not proj:
            raise RuntimeError(f"DAG run `{run_id}` missing")
        if not (node := next((n for n in ((wf_def.schema_data or {}).get("nodes") or []) if str(n.get("id")) == nid), None)):
            raise RuntimeError(f"DAG node `{nid}` missing")
        outs = dict(run.outputs or {})
        n_states, n_outs, n_jobs = dict(outs.get("node_states") or {}), dict(outs.get("node_outputs") or {}), dict(outs.get("node_job_ids") or {})
        ctx = {"inputs": run.inputs or {}, "nodes": n_outs, "project": {"id": proj.id, "title": proj.title, "settings": proj.settings or {}}}
        st, out = _run_node_action(db, proj, wf_def, run, AssetVault(settings.resolved_data_dir() / "vault"), node, ctx, n_outs, n_jobs, 1)
        n_states[nid], n_outs[nid] = st, out
        outs.update({"node_states": n_states, "node_outputs": n_outs, "node_job_ids": n_jobs})
        run.outputs = outs
        db.commit()
        return {"node_id": nid, "state": st, "output": out}


def viral_batch_dispatch_or_check_sync(payload: dict[str, Any]) -> dict[str, Any]:
    """Dispatch a queued `viral_batch` ProductionPlan or poll an existing ProductionRun until terminal."""
    from adapters.viral_factory_exec import dispatch_batch_factory_jobs

    target_id = str(payload.get("target_id") or "")
    prun_id = payload.get("production_run_id")
    plan_id = payload.get("plan_id")
    approval_id = str(payload.get("authorization_receipt") or "studio_queue_approved")
    with SessionLocal() as db:
        prun = db.get(ProductionRunModel, str(prun_id)) if prun_id else db.get(ProductionRunModel, target_id)
        if prun is None:
            plan = db.get(ProductionPlanModel, str(plan_id or target_id))
            if plan is None:
                return {"production_run_id": None, "state": "FAILED", "terminal": True, "error": f"viral_batch target `{target_id}` not found"}
            workers = db.scalars(select(WorkerModel).where(WorkerModel.pool == "video", WorkerModel.health == "online")).all()
            prun = ProductionRunModel(plan_id=plan.id, project_id=plan.project_id, state="RUNNING" if workers else "WAITING_DEVICE", job_ids=[])
            db.add(prun)
            db.flush()
            try:
                dispatch_batch_factory_jobs(db, plan, prun, approval_id)
            except ValueError as exc:
                prun.state = "FAILED"
                db.commit()
                return {"production_run_id": prun.id, "state": "FAILED", "terminal": True, "error": str(exc)[:240]}
            db.commit()
        jobs = [j for jid in (prun.job_ids or []) if (j := db.get(JobModel, jid)) is not None]
        if jobs and all(j.state in {"succeeded", "failed", "cancelled"} for j in jobs) and prun.state not in _PROD_TERMINAL_STATES:
            from adapters.run_progression import advance_runs_on_job_complete

            advance_runs_on_job_complete(db, jobs[-1])
            db.commit()
        st = str(prun.state or "RUNNING")
        return {"production_run_id": prun.id, "state": st, "terminal": st in _PROD_TERMINAL_STATES, "job_count": len(prun.job_ids or [])}


def exec_plugin_node(node: dict[str, Any], ctx: dict[str, Any]) -> dict[str, Any]:
    reg_path = settings.resolved_data_dir() / "plugins" / "registry.json"
    plugins = json.loads(reg_path.read_text(encoding="utf-8")) if reg_path.is_file() else []
    pid = str((node.get("config") or {}).get("plugin_id") or node.get("plugin_id") or "")
    matched = next((p for p in plugins if p.get("id") == pid), None)
    if not matched:
        raise RuntimeError(f"插件节点 `{node['id']}` 引用的插件 `{pid}` 未在插件注册表中登记")
    payload = {"plugin_id": pid, "node_id": node["id"], "config": node.get("config") or {}, "context": ctx}
    entrypoint, webhook_url = matched.get("entrypoint"), matched.get("webhook_url")
    if entrypoint:
        ep_path = Path(str(entrypoint))
        if not ep_path.is_absolute():
            ep_path = settings.resolved_data_dir() / "plugins" / ep_path
        if not ep_path.is_file():
            raise RuntimeError(f"插件 `{pid}` 声明的执行入口不存在：{ep_path}")
        cmd = [sys.executable, str(ep_path)] if ep_path.suffix.lower() == ".py" else [str(ep_path)]
        res = subprocess.run(cmd, input=json.dumps(payload, ensure_ascii=False), capture_output=True, text=True, timeout=60, check=False)
        if res.returncode != 0:
            raise RuntimeError(f"插件 `{pid}` 子进程执行失败 (exit={res.returncode}): {(res.stderr or res.stdout)[-300:]}")
        parsed = json.loads(res.stdout.strip()) if res.stdout.strip().startswith("{") else {"raw_output": res.stdout.strip()}
        return {"plugin_id": pid, "plugin_name": matched.get("name"), "version": matched.get("version"), "execution_mode": "subprocess", "result": parsed, "summary": f"插件 {matched.get('name')} 子进程执行完成"}
    if webhook_url:
        r = httpx.post(str(webhook_url), json=payload, timeout=30.0)
        r.raise_for_status()
        parsed = r.json() if "json" in (r.headers.get("content-type") or "") else {"raw_output": r.text[:500]}
        return {"plugin_id": pid, "plugin_name": matched.get("name"), "version": matched.get("version"), "execution_mode": "webhook", "result": parsed, "summary": f"插件 {matched.get('name')} Webhook 执行完成"}
    raise RuntimeError(f"插件 `{pid}` 缺少真实可执行入口 `entrypoint` 或 `webhook_url`")


def fanout_enhance_node_jobs(
    db: Session, proj: ProjectModel, wf_def: WorkflowDefModel, run: WorkflowRunModel,
    nid: str, cap: str, cfg: dict[str, Any], node_job_ids: dict[str, list[str]], up_assets: list[str],
    dispatch_fn: Any,
) -> tuple[str, dict[str, Any]]:
    """Fan-out `enhance` DAG node per shot with explicit `shot_id` (zero [:4] cap)."""
    targets: list[tuple[str | None, str]] = []
    seen_pairs: set[tuple[str | None, str]] = set()
    for jl in node_job_ids.values():
        for jid in jl:
            jm0 = db.get(JobModel, jid)
            if jm0 and jm0.kind in {"video.generate", "video.retake", "audio.lip", "enhance.video"} and jm0.outputs:
                sid = (jm0.params or {}).get("shot_id")
                pair = (str(sid) if sid else None, str(jm0.outputs[0]))
                if pair not in seen_pairs:
                    seen_pairs.add(pair)
                    targets.append(pair)
    if not targets:
        for sh in db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all():
            tk = db.get(TakeModel, sh.selected_take_id) if sh.selected_take_id else None
            aid = (tk.output_asset_ids or [None])[0] if tk else ((sh.ref_asset_ids or [None])[0])
            if aid:
                targets.append((sh.id, str(aid)))
    if not targets:
        targets = [(None, a) for a in up_assets]
    base_extra = {"mode": str(cfg.get("mode") or "upscale")}
    if not targets:
        jm, onl = dispatch_fn(db, proj, wf_def, run, nid, cap, cfg, extra_params=base_extra, input_assets=None)
        node_job_ids[nid] = [jm.id]
        return ("RUNNING" if onl else "WAITING_DEVICE"), {"job_ids": [jm.id], "input_assets": jm.input_assets, "summary": f"已派发 {cap}"}
    jids, any_onl = [], False
    for idx, (sid, aid) in enumerate(targets):
        extra = {**base_extra, **({"shot_id": sid} if sid else {})}
        jm, onl = dispatch_fn(db, proj, wf_def, run, nid, cap, cfg, extra_params=extra, idx=idx, input_assets=[aid])
        jids.append(jm.id)
        any_onl = any_onl or onl
    node_job_ids[nid] = jids
    return ("RUNNING" if any_onl else "WAITING_DEVICE"), {"job_ids": jids, "shot_count": len(jids), "summary": f"已按镜扇出 {len(jids)} 个 {cap} 作业"}


def _sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def migrate_local_vault_objects(local_vault_root: Path, target_vault_root: Path, *, prune_local: bool = False) -> dict[str, Any]:
    """Idempotently copy & SHA-256-verify all 64-hex objects from local vault into target vault (local kept intact unless `prune_local=True`)."""
    local_root, target_root = Path(local_vault_root), Path(target_vault_root)
    if _norm_path_key(local_root) == _norm_path_key(target_root):
        return {"copied": 0, "skipped": 0, "verified": 0, "pruned": 0, "errors": [], "same_root": True}
    src_objs, dst_objs = local_root / "objects", target_root / "objects"
    copied, skipped, pruned, errors = 0, 0, 0, []
    if not src_objs.is_dir():
        return {"copied": 0, "skipped": 0, "verified": 0, "pruned": 0, "errors": []}
    for src in sorted(src_objs.rglob("*")):
        name = src.name.strip().lower()
        if not src.is_file() or len(name) != 64 or any(ch not in _HEX_CHARS for ch in name):
            continue
        dst = dst_objs / name[:2] / name
        try:
            if dst.is_file() and _sha256_file(dst) == name:
                skipped += 1
                if prune_local:
                    src.unlink(missing_ok=True)
                    pruned += 1
                continue
            dst.parent.mkdir(parents=True, exist_ok=True)
            tmp = dst.parent / f".{name}.{os.getpid()}.{time.time_ns()}.mig.tmp"
            try:
                shutil.copyfile(src, tmp)
                got = _sha256_file(tmp)
                if got != name:
                    tmp.unlink(missing_ok=True)
                    errors.append({"sha256": name, "error": f"sha256_mismatch: got {got}"})
                    continue
                os.replace(tmp, dst)
            except Exception:
                tmp.unlink(missing_ok=True)
                raise
            if not dst.is_file() or _sha256_file(dst) != name:
                errors.append({"sha256": name, "error": "post_replace_verification_failed"})
                continue
            copied += 1
            if prune_local:
                src.unlink(missing_ok=True)
                pruned += 1
        except Exception as exc:
            errors.append({"sha256": name, "error": str(exc)})
    return {"copied": copied, "skipped": skipped, "verified": copied + skipped, "pruned": pruned, "errors": errors}
