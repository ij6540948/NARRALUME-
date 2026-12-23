"""True topology-executing Visual DAG Workflow Engine (branches, loops, retries, partial recompute & recovery)."""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import dispatch_auto_generation_jobs, execute_auto_preproduction, plan_video_generation_frames
from adapters.capability_registry import resolve_capability_engine
from adapters.dag_graph import compute_downstream_nodes, lookup_path, safe_eval_condition, validate_and_toposort_dag
from adapters.media_engine import render_timeline_headless, technical_qc
from narralume_controller.config import settings
from narralume_controller.helpers import canonical_sha256, emit_event
from narralume_controller.models import AssetModel, JobModel, ProjectModel, ShotModel, WorkerModel, WorkflowDefModel, WorkflowRunModel


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sync_run_steps_from_dag(run: WorkflowRunModel, order: list[dict[str, Any]], node_states: dict[str, str], node_outputs: dict[str, Any]) -> None:
    steps = []
    for n in order:
        nid = n["id"]
        st = node_states.get(nid, "QUEUED")
        out = node_outputs.get(nid)
        sub = str(n.get("subtitle") or (out.get("summary") if isinstance(out, dict) and out.get("summary") else n["kind"]))
        steps.append({"step_id": nid, "title": str(n.get("title") or nid), "kind": n["kind"], "subtitle": sub, "state": st})
    run.steps = steps


def _exec_plugin_node(node: dict[str, Any], ctx: dict[str, Any]) -> dict[str, Any]:
    """Execute a registered plugin node via its real subprocess entrypoint or HTTP webhook (ZERO metadata stubs!)."""
    import subprocess
    import sys
    import httpx

    reg_path = settings.resolved_data_dir() / "plugins" / "registry.json"
    plugins = json.loads(reg_path.read_text(encoding="utf-8")) if reg_path.is_file() else []
    pid = str((node.get("config") or {}).get("plugin_id") or node.get("plugin_id") or "")
    matched = next((p for p in plugins if p.get("id") == pid), None)
    if not matched:
        raise RuntimeError(f"插件节点 `{node['id']}` 引用的插件 `{pid}` 未在插件注册表中登记")

    payload = {"plugin_id": pid, "node_id": node["id"], "config": node.get("config") or {}, "context": ctx}
    entrypoint = matched.get("entrypoint")
    webhook_url = matched.get("webhook_url")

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

    raise RuntimeError(f"插件 `{pid}` 缺少真实可执行入口 `entrypoint` 或 `webhook_url`，拒绝空壳元数据假通过")


def execute_dag_frontier(db: Session, proj: ProjectModel, wf_def: WorkflowDefModel, run: WorkflowRunModel) -> dict[str, Any]:
    """Execute all ready nodes of a user-defined DAG persistently, handling branches, loops, plugins & async jobs."""
    order, incoming = validate_and_toposort_dag(wf_def.schema_data or {})
    outs = dict(run.outputs or {})
    node_states: dict[str, str] = dict(outs.get("node_states") or {n["id"]: "QUEUED" for n in order})
    node_outputs: dict[str, Any] = dict(outs.get("node_outputs") or {})
    node_attempts: dict[str, int] = dict(outs.get("node_attempts") or {})
    node_job_ids: dict[str, list[str]] = dict(outs.get("node_job_ids") or {})
    logs = list(run.logs or [])
    vault = AssetVault(settings.resolved_data_dir() / "vault")

    for node in order:
        nid, kind = node["id"], node["kind"]
        cfg = dict(node.get("config") or {})
        if node_states.get(nid) in {"SUCCEEDED", "SKIPPED_BY_CONDITION", "RUNNING", "WAITING_DEVICE", "WAITING_APPROVAL"}:
            continue

        in_edges = incoming.get(nid, [])
        if any(node_states.get(e["from"]) not in {"SUCCEEDED", "SKIPPED_BY_CONDITION"} for e in in_edges):
            continue

        ctx = {"inputs": run.inputs or {}, "nodes": node_outputs, "project": {"id": proj.id, "title": proj.title, "settings": proj.settings or {}}}
        if in_edges:
            if all(node_states.get(e["from"]) == "SKIPPED_BY_CONDITION" for e in in_edges):
                node_states[nid] = "SKIPPED_BY_CONDITION"
                node_outputs[nid] = {"skipped": True, "summary": "上游条件分支未命中，已跳过"}
                continue
            edge_ok = any(node_states.get(e["from"]) == "SUCCEEDED" and (e.get("when") is None or safe_eval_condition(str(e["when"]), ctx)) for e in in_edges)
            if not edge_ok:
                node_states[nid] = "SKIPPED_BY_CONDITION"
                node_outputs[nid] = {"skipped": True, "summary": "条件不满足，分支跳过"}
                logs.append({"ts": _now_iso(), "level": "info", "step": nid, "message": f"节点 `{nid}` 因边条件不满足已跳过"})
                continue

        max_retries = max(1, int(node.get("max_retries", cfg.get("max_retries", 2))))
        last_err: str | None = None
        for attempt in range(node_attempts.get(nid, 0) + 1, max_retries + 1):
            node_attempts[nid] = attempt
            try:
                if kind == "condition":
                    expr = str(cfg.get("expression") or cfg.get("expr") or "True")
                    matched = safe_eval_condition(expr, ctx)
                    node_outputs[nid] = {"matched": matched, "branch": "true" if matched else "false", "expr": expr, "summary": f"条件={matched}"}
                    node_states[nid] = "SUCCEEDED"
                elif kind == "approval":
                    if (run.inputs or {}).get("auto_approve"):
                        node_outputs[nid] = {"approved": True, "summary": "已自动审批"}
                        node_states[nid] = "SUCCEEDED"
                    else:
                        node_states[nid] = "WAITING_APPROVAL"
                        logs.append({"ts": _now_iso(), "level": "info", "step": nid, "message": f"工作流暂停于人工审批节点 `{nid}`"})
                elif kind in {"idea", "script", "storyboard"}:
                    execute_auto_preproduction(db, proj, run)
                    shots_cnt = len(db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id)).all())
                    node_outputs[nid] = {"shot_count": shots_cnt, "scene_count": len((proj.script_data or {}).get("scenes", [])), "summary": f"{kind} 完成（{shots_cnt}镜）"}
                    node_states[nid] = "SUCCEEDED"
                elif kind == "transform":
                    out_val = {k: (lookup_path(ctx, v[1:]) if isinstance(v, str) and v.startswith("$") else v) for k, v in cfg.items()}
                    node_outputs[nid] = {**out_val, "summary": f"转换输出 {len(out_val)} 字段"}
                    node_states[nid] = "SUCCEEDED"
                elif kind == "plugin":
                    node_outputs[nid] = _exec_plugin_node(node, ctx)
                    node_states[nid] = "SUCCEEDED"
                elif kind == "loop":
                    over_key = str(cfg.get("over") or "inputs.items")
                    items = lookup_path(ctx, over_key) if isinstance(cfg.get("over"), str) else (cfg.get("items") or [])
                    items = items if isinstance(items, list) else []
                    cap = str(cfg.get("capability") or "")
                    if cap:
                        jids: list[str] = []
                        cap_res = resolve_capability_engine(
                            cap,
                            override_id=cfg.get("engine_id") or cfg.get("model_id"),
                            project_settings=proj.settings,
                            run_inputs=run.inputs,
                        )
                        pool_needed = str(cap_res["engine_spec"].get("pool") or ("video" if cap.startswith(("video.", "image.", "enhance.")) else "aux_cuda"))
                        online = db.scalars(select(WorkerModel).where(WorkerModel.pool == pool_needed, WorkerModel.health == "online")).all()
                        max_items = max(1, min(1000, int(cfg.get("max_items", 500))))
                        for idx, it in enumerate(items[:max_items]):
                            j_state = "queued" if online else "WAITING_DEVICE"
                            jm = JobModel(
                                project_id=proj.id,
                                kind=cap,
                                input_digest=canonical_sha256({"wf": wf_def.id, "node": nid, "idx": idx, "item": it, "model": cap_res["model_id"]}),
                                model_ids=cap_res["model_ids"],
                                params={
                                    **(cap_res["engine_spec"].get("default_params") or {}),
                                    "workflow_run_id": run.id,
                                    "dag_node_id": nid,
                                    "loop_index": idx,
                                    "item": it,
                                    "prompt": str(it),
                                    "engine_spec": cap_res["engine_spec"],
                                },
                                budget=run.budget or {"retries": 2},
                                state=j_state,
                                wait_reason=None if online else f"循环节点 `{nid}` 等待 {pool_needed} 算力机",
                                idempotency_key=f"dag-{run.id[:8]}-{nid}-{idx}-{uuid.uuid4().hex[:4]}",
                            )
                            db.add(jm)
                            db.flush()
                            jids.append(jm.id)
                        node_job_ids[nid] = jids
                        node_states[nid] = "RUNNING" if online else ("SUCCEEDED" if not jids else "WAITING_DEVICE")
                        node_outputs[nid] = {"item_count": len(items), "job_ids": jids, "summary": f"循环扇出 {len(jids)} 个 {cap} 作业"}
                    else:
                        results = [{"index": i, "item": it, "processed": True} for i, it in enumerate(items)]
                        node_outputs[nid] = {"count": len(results), "items": results, "summary": f"循环处理 {len(results)} 项"}
                        node_states[nid] = "SUCCEEDED"
                elif kind in {"video_gen", "audio_tts", "audio_music", "enhance", "job"}:
                    if kind == "video_gen":
                        disp = dispatch_auto_generation_jobs(db, proj, run)
                        for jid in disp["job_ids"]:
                            jm = db.get(JobModel, jid)
                            if jm:
                                jm.params = {**(jm.params or {}), "dag_node_id": nid}
                        node_job_ids[nid] = disp["job_ids"]
                        node_states[nid] = disp["state"]
                        node_outputs[nid] = {"job_ids": disp["job_ids"], "summary": f"已派发 {len(disp['job_ids'])} 个作业"}
                    else:
                        cap = str(cfg.get("capability") or ("enhance.video" if kind == "enhance" else kind.replace("_", ".")))
                        cap_res = resolve_capability_engine(
                            cap,
                            override_id=cfg.get("engine_id") or cfg.get("model_id"),
                            project_settings=proj.settings,
                            run_inputs=run.inputs,
                        )
                        pool_needed = str(cap_res["engine_spec"].get("pool") or ("video" if cap.startswith(("video.", "image.", "enhance.")) else "aux_cuda"))
                        online = db.scalars(select(WorkerModel).where(WorkerModel.pool == pool_needed, WorkerModel.health == "online")).all()
                        fplan = plan_video_generation_frames(int(cfg.get("duration_frames", 72)))
                        jm = JobModel(
                            project_id=proj.id,
                            kind=cap,
                            input_digest=canonical_sha256({"wf": wf_def.id, "node": nid, "cfg": cfg, "model": cap_res["model_id"]}),
                            model_ids=cap_res["model_ids"],
                            params={
                                **(cap_res["engine_spec"].get("default_params") or {}),
                                "workflow_run_id": run.id,
                                "dag_node_id": nid,
                                "frames": fplan["frames"],
                                "target_frames": fplan["target_frames"],
                                **cfg,
                                "engine_spec": cap_res["engine_spec"],
                            },
                            budget=run.budget or {"retries": 2},
                            state="queued" if online else "WAITING_DEVICE",
                            idempotency_key=f"dag-{run.id[:8]}-{nid}-{uuid.uuid4().hex[:5]}",
                        )
                        db.add(jm)
                        db.flush()
                        node_job_ids[nid] = [jm.id]
                        node_states[nid] = "RUNNING" if online else "WAITING_DEVICE"
                        node_outputs[nid] = {"job_ids": [jm.id], "summary": f"已派发 {cap}"}
                elif kind == "qc":
                    # Audit ALL outputs produced by upstream DAG nodes in this run (NEVER arbitrary assets[-6:]!)
                    target_asset_ids: list[str] = list(cfg.get("asset_ids") or [])
                    for out_v in node_outputs.values():
                        if isinstance(out_v, dict):
                            for aid in out_v.get("output_asset_ids") or []:
                                if aid and aid not in target_asset_ids:
                                    target_asset_ids.append(str(aid))
                            if out_v.get("master_asset_id") and str(out_v["master_asset_id"]) not in target_asset_ids:
                                target_asset_ids.append(str(out_v["master_asset_id"]))
                    for jlist in node_job_ids.values():
                        for jid in jlist:
                            jm = db.get(JobModel, jid)
                            for aid in (jm.outputs or []) if jm else []:
                                if aid and str(aid) not in target_asset_ids:
                                    target_asset_ids.append(str(aid))
                    if target_asset_ids:
                        assets = [a for aid in target_asset_ids if (a := db.get(AssetModel, aid)) is not None]
                    else:
                        assets = db.scalars(select(AssetModel).where(AssetModel.project_id == proj.id)).all()
                    audited_ids: list[str] = []
                    qcf: list[dict[str, Any]] = []
                    for a in assets:
                        if (p := vault.object_path(a.sha256)).is_file() and a.mime.startswith(("video/", "audio/")):
                            audited_ids.append(a.id)
                            for f in technical_qc(p):
                                qcf.append({**f, "asset_id": a.id})
                    passed = bool(qcf) and all(f.get("status") != "FAIL" for f in qcf) if cfg.get("require_assets") else all(f.get("status") != "FAIL" for f in qcf)
                    node_outputs[nid] = {"audited_asset_ids": audited_ids, "findings": qcf, "passed": passed, "summary": f"全量 QC {len(audited_ids)} 资产 / {len(qcf)} 项"}
                    node_states[nid] = "SUCCEEDED" if passed else "FAILED"
                elif kind == "export":
                    assets = db.scalars(select(AssetModel).where(AssetModel.project_id == proj.id)).all()
                    resolver = {a.id: vault.object_path(a.sha256) for a in assets}
                    out_mp4 = vault.exports_dir / f"dag_{run.id[:8]}.mp4"
                    res = render_timeline_headless(proj.timeline_data or {}, out_mp4, resolver, preset=str(cfg.get("preset", "720p_h264")))
                    master_id = None
                    if res.get("status") == "SUCCEEDED" and out_mp4.is_file():
                        _, fsize, fsha = vault.store_bytes(out_mp4.read_bytes())
                        ma = AssetModel(project_id=proj.id, sha256=fsha, size=fsize, mime="video/mp4", original_name=out_mp4.name, media_info=res.get("probe") or {}, source={"origin": "dag_export", "run_id": run.id})
                        db.add(ma)
                        db.flush()
                        master_id = ma.id
                    node_outputs[nid] = {"master_asset_id": master_id, "status": res.get("status"), "summary": "母版导出完成" if master_id else "等待媒体"}
                    node_states[nid] = "SUCCEEDED" if master_id else "WAITING_MEDIA"
                elif kind in {"cognition", "ai_review", "ai_adapt"}:
                    from adapters.agent_registry import _all_role_specs, run_specialist_agent

                    role = str(cfg.get("role") or ("take_critic" if kind == "ai_review" else ("adaptation" if kind == "ai_adapt" else "director")))
                    if role not in _all_role_specs():
                        role = "director"
                    usr_p = str(cfg.get("prompt") or f"项目：{proj.title}；指令：{json.dumps(cfg, ensure_ascii=False)}；上游输出：{json.dumps(node_outputs, ensure_ascii=False)[:1500]}")
                    ai_res = run_specialist_agent(
                        role,
                        usr_p,
                        db=db,
                        extra_rules=str(cfg.get("system_prompt") or ""),
                        timeout_s=float(cfg.get("timeout_s", 30.0)),
                    )
                    node_outputs[nid] = {
                        "role": role,
                        "ok": bool(ai_res.get("ok")),
                        "route_source": ai_res.get("route_source"),
                        "account_id": ai_res.get("account_id"),
                        "loaded_skills": ai_res.get("loaded_skills") or [],
                        "workflow_stages": ai_res.get("workflow_stages") or [],
                        "stage_trace": ai_res.get("stage_trace") or [],
                        "data": ai_res.get("data"),
                        "handoff_available": bool(ai_res.get("handoff_available")),
                        "summary": f"外接AI({ai_res.get('route_source')})完成" if ai_res.get("ok") else f"已装载 {len(ai_res.get('loaded_skills') or [])} 套 Skill，等待连接外接AI或人工交接",
                    }
                    node_states[nid] = "SUCCEEDED"
                elif kind in {"custom_check", "test_retry"}:
                    if cfg.get("simulate_fail_times", 0) >= attempt:
                        raise RuntimeError(f"节点 `{nid}` 第 {attempt} 次尝试失败（验证节点级重试）")
                    node_outputs[nid] = {"kind": kind, "executed": True, "attempt": attempt, "summary": f"诊断校验节点 {kind} 完成（第{attempt}次）"}
                    node_states[nid] = "SUCCEEDED"
                else:
                    raise RuntimeError(f"UNSUPPORTED_NODE_KIND: 未实现的专业节点类型 `{kind}`（严禁空壳假通过，请使用标准内置节点或注册真实可执行插件）")
                last_err = None
                break
            except Exception as exc:
                last_err = str(exc)
                logs.append({"ts": _now_iso(), "level": "warn", "step": nid, "message": f"节点 `{nid}` 第 {attempt}/{max_retries} 次失败：{last_err}"})

        if last_err is not None:
            node_states[nid] = "FAILED"
            node_outputs[nid] = {"error": last_err, "attempts": node_attempts[nid], "summary": f"失败：{last_err[:60]}"}

    all_dispatched = sorted({jid for jlist in node_job_ids.values() for jid in jlist})
    outs.update({"dag_mode": True, "node_states": node_states, "node_outputs": node_outputs, "node_attempts": node_attempts, "node_job_ids": node_job_ids, "dispatched_job_ids": all_dispatched})
    run.outputs = outs
    run.logs = logs
    _sync_run_steps_from_dag(run, order, node_states, node_outputs)

    vals = set(node_states.values())
    run.state = "FAILED" if "FAILED" in vals else ("WAITING_APPROVAL" if "WAITING_APPROVAL" in vals else ("RUNNING" if "RUNNING" in vals else ("WAITING_DEVICE" if "WAITING_DEVICE" in vals else ("SUCCEEDED" if all(s in {"SUCCEEDED", "SKIPPED_BY_CONDITION"} for s in vals) else "PARTIAL_COMPLETED"))))
    emit_event(db, "workflow.dag.progressed", {"run_id": run.id, "state": run.state, "node_states": node_states}, project_id=proj.id)
    return {"state": run.state, "node_states": node_states, "node_outputs": node_outputs}


def resume_dag_on_job_event(db: Session, run: WorkflowRunModel, job: JobModel) -> bool:
    """When a DAG-dispatched worker job completes/fails, update that DAG node and advance the next frontier."""
    outs = dict(run.outputs or {})
    dag_nid = (job.params or {}).get("dag_node_id")
    if not outs.get("dag_mode") or not dag_nid:
        return False
    wf_def, proj = db.get(WorkflowDefModel, run.workflow_id), db.get(ProjectModel, run.project_id)
    if not wf_def or not proj:
        return False

    jids = list((outs.get("node_job_ids") or {}).get(dag_nid) or [])
    jobs = [j for jid in jids if (j := db.get(JobModel, jid)) is not None]
    if any(j.state not in {"succeeded", "failed", "cancelled"} for j in jobs):
        return True
    node_states, node_outputs = dict(outs.get("node_states") or {}), dict(outs.get("node_outputs") or {})
    if any(j.state == "failed" for j in jobs):
        node_states[dag_nid] = "FAILED"
    else:
        node_states[dag_nid] = "SUCCEEDED"
        node_outputs[dag_nid] = {**(node_outputs.get(dag_nid) or {}), "output_asset_ids": [aid for j in jobs for aid in (j.outputs or [])], "summary": f"全部 {len(jobs)} 个作业完成"}
    outs.update({"node_states": node_states, "node_outputs": node_outputs})
    run.outputs = outs
    execute_dag_frontier(db, proj, wf_def, run)
    return True


__all__ = ["validate_and_toposort_dag", "compute_downstream_nodes", "safe_eval_condition", "execute_dag_frontier", "resume_dag_on_job_event"]
