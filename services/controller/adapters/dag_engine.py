"""Thin DAG node-dispatch bridge delegating EVERY node execution & retry strictly to Temporal (`orchestrator_bridge`).

ZERO self-written durable execution/retry engine: all step executions and retries run natively
through Temporal `@workflow.defn` + `RetryPolicy` (`execute_step_via_temporal`), while keeping
Controller SQLite `WorkflowRunModel` synchronized for UI & API queries.
"""
from __future__ import annotations

import json
import os
import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from adapters.asset_vault import AssetVault
from adapters.auto_pipeline import _project_characters, _project_fps, dispatch_auto_generation_jobs, execute_auto_preproduction, plan_video_generation_frames
from adapters.capability_registry import resolve_capability_engine
from adapters.dag_graph import compute_downstream_nodes, lookup_path, safe_eval_condition, validate_and_toposort_dag
from adapters.media_engine import render_timeline_headless, technical_qc
from adapters.orchestrator_bridge import execute_step_via_temporal
from adapters.route_admission import allowed_pools_for_task
from adapters.series_continuity import authorized_asset_ids_for_project
from adapters.temporal_dag_helpers import exec_plugin_node, fanout_enhance_node_jobs
from narralume_controller.config import settings
from narralume_controller.helpers import canonical_sha256, emit_event
from narralume_controller.models import AssetModel, JobModel, ProjectModel, ShotModel, WorkerModel, WorkflowDefModel, WorkflowRunModel


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _sync_run_steps_from_dag(run: WorkflowRunModel, order: list[dict[str, Any]], node_states: dict[str, str], node_outputs: dict[str, Any]) -> None:
    run.steps = [{"step_id": n["id"], "title": str(n.get("title") or n["id"]), "kind": n["kind"], "subtitle": str(n.get("subtitle") or (node_outputs[n["id"]].get("summary") if isinstance(node_outputs.get(n["id"]), dict) and node_outputs[n["id"]].get("summary") else n["kind"])), "state": node_states.get(n["id"], "QUEUED")} for n in order]


def _dispatch_capability_job(db: Session, proj: ProjectModel, wf_def: WorkflowDefModel, run: WorkflowRunModel, nid: str, cap: str, cfg: dict[str, Any], extra_params: dict[str, Any] | None = None, idx: int = 0, input_assets: list[str] | None = None) -> tuple[JobModel, bool]:
    cap_res = resolve_capability_engine(cap, override_id=cfg.get("engine_id") or cfg.get("model_id"), project_settings=proj.settings, run_inputs=run.inputs)
    pools = allowed_pools_for_task(cap) or [str(cap_res["engine_spec"].get("pool") or ("video" if cap.startswith(("video.", "image.", "enhance.")) else "aux_cuda"))]
    online = bool(db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(pools), WorkerModel.health == "online")).all())
    fplan = plan_video_generation_frames(int(cfg.get("duration_frames", 72)))
    assets = list(dict.fromkeys(str(a) for a in (input_assets or cfg.get("input_assets") or []) if a))
    jm = JobModel(project_id=proj.id, kind=cap, input_digest=canonical_sha256({"wf": wf_def.id, "node": nid, "idx": idx, "cfg": cfg, "extra": extra_params or {}, "assets": assets, "model": cap_res["model_id"]}), input_assets=assets, model_ids=cap_res["model_ids"], params={**(cap_res["engine_spec"].get("default_params") or {}), "workflow_run_id": run.id, "dag_node_id": nid, "frames": fplan["frames"], "target_frames": fplan["target_frames"], **cfg, **(extra_params or {}), "engine_spec": cap_res["engine_spec"]}, budget=run.budget or {"retries": 2}, state="queued" if online else "WAITING_DEVICE", wait_reason=None if online else f"节点 `{nid}` 等待 {pools} 算力机", idempotency_key=f"dag-{run.id[:8]}-{nid}-{idx}-{uuid.uuid4().hex[:5]}")
    db.add(jm)
    db.flush()
    return jm, online


def _run_node_action(db: Session, proj: ProjectModel, wf_def: WorkflowDefModel, run: WorkflowRunModel, vault: AssetVault, node: dict[str, Any], ctx: dict[str, Any], node_outputs: dict[str, Any], node_job_ids: dict[str, list[str]], attempt: int) -> tuple[str, dict[str, Any]]:
    nid, kind, cfg = node["id"], node["kind"], dict(node.get("config") or {})
    if kind == "condition":
        expr = str(cfg.get("expression") or cfg.get("expr") or "True")
        matched = safe_eval_condition(expr, ctx)
        return "SUCCEEDED", {"matched": matched, "branch": "true" if matched else "false", "expr": expr, "summary": f"条件={matched}"}
    if kind == "approval":
        opt_flag = str(node.get("optional_flag") or cfg.get("optional_flag") or "")
        confirm_needed = bool((proj.settings or {}).get("confirm_storyboard_before_generate", True)) if opt_flag == "confirm_before" else True
        if (run.inputs or {}).get("auto_approve") or not confirm_needed:
            return "SUCCEEDED", {"approved": True, "skipped_optional": not confirm_needed, "summary": "已自动审批"}
        return "WAITING_APPROVAL", {"approved": False, "summary": "等待人工审批"}
    if str(node.get("optional_flag") or cfg.get("optional_flag") or "") == "confirm_before" and not bool((proj.settings or {}).get("confirm_storyboard_before_generate", True)):
        return "SUCCEEDED", {"skipped_optional": True, "summary": "按项目设置跳过前置确认节点"}
    if kind in {"idea", "script", "storyboard"}:
        if (run.outputs or {}).get("_preprod_rev") != proj.current_revision or not (proj.script_data or {}).get("scenes"):
            execute_auto_preproduction(db, proj, run)
            if run.state == "WAITING_AI_HANDOFF":
                return "WAITING_MANUAL", {"waiting_ai_handoff": True, "summary": "等待外接 AI 授权或人工交接"}
            run.outputs = {**(run.outputs or {}), "_preprod_rev": proj.current_revision}
        shots_cnt = len(db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id)).all())
        return "SUCCEEDED", {"shot_count": shots_cnt, "scene_count": len((proj.script_data or {}).get("scenes", [])), "summary": f"{kind} 完成（{shots_cnt}镜）"}
    if kind == "transform":
        out_val = {k: (lookup_path(ctx, v[1:]) if isinstance(v, str) and v.startswith("$") else v) for k, v in cfg.items()}
        return "SUCCEEDED", {**out_val, "summary": f"转换输出 {len(out_val)} 字段"}
    if kind == "plugin":
        return "SUCCEEDED", exec_plugin_node(node, ctx)
    if kind == "loop":
        over_key = str(cfg.get("over") or "inputs.items")
        items = lookup_path(ctx, over_key) if isinstance(cfg.get("over"), str) else (cfg.get("items") or [])
        items = items if isinstance(items, list) else []
        cap = str(cfg.get("capability") or "")
        if not cap:
            results = [{"index": i, "item": it, "processed": True} for i, it in enumerate(items)]
            return "SUCCEEDED", {"count": len(results), "items": results, "summary": f"循环处理 {len(results)} 项"}
        jids, any_online = [], False
        for idx, it in enumerate(items[: max(1, min(1000, int(cfg.get("max_items", 500))))]):
            jm, onl = _dispatch_capability_job(db, proj, wf_def, run, nid, cap, cfg, {"loop_index": idx, "item": it, "prompt": str(it)}, idx=idx)
            jids.append(jm.id)
            any_online = any_online or onl
        node_job_ids[nid] = jids
        return ("RUNNING" if any_online else ("SUCCEEDED" if not jids else "WAITING_DEVICE")), {"item_count": len(items), "job_ids": jids, "summary": f"循环扇出 {len(jids)} 个 {cap} 作业"}
    if kind == "video_gen":
        has_dag_audio = any(isinstance(n, dict) and str(n.get("kind") or "") in {"audio_tts", "audio_music"} for n in ((wf_def.schema_data or {}).get("nodes") or []))
        disp = dispatch_auto_generation_jobs(db, proj, run, skip_auto_audio=has_dag_audio)
        for jid in disp["job_ids"]:
            if (jm := db.get(JobModel, jid)) is not None:
                jm.params = {**(jm.params or {}), "dag_node_id": nid}
        node_job_ids[nid] = disp["job_ids"]
        return disp["state"], {"job_ids": disp["job_ids"], "skip_auto_audio": has_dag_audio, "summary": f"已派发 {len(disp['job_ids'])} 个作业"}
    if kind in {"audio_tts", "audio_music", "enhance", "job"}:
        cap = str(cfg.get("capability") or ("" if kind == "job" else ("enhance.video" if kind == "enhance" else kind.replace("_", ".")))).strip()
        if kind == "job" and (not cap or not allowed_pools_for_task(cap)):
            raise ValueError(f"DAG job 节点 `{nid}` 缺少有效的 capability 配置: {cap!r}")
        up_assets = list(dict.fromkeys([str(a) for a in (cfg.get("input_assets") or []) if a] + [str(a) for ov in node_outputs.values() if isinstance(ov, dict) for a in (ov.get("output_asset_ids") or []) if a] + [str(a) for jl in node_job_ids.values() for jid in jl if (jm0 := db.get(JobModel, jid)) for a in (jm0.outputs or []) if a]))
        if kind == "enhance":
            return fanout_enhance_node_jobs(db, proj, wf_def, run, nid, cap, cfg, node_job_ids, up_assets, _dispatch_capability_job)
        if kind == "audio_tts" and not cfg.get("text"):
            from adapters import auto_audio_dispatch as _aad
            shs, pos, cur_f = db.scalars(select(ShotModel).where(ShotModel.project_id == proj.id).order_by(ShotModel.order_index)).all(), {}, 0
            for sh in shs:
                df = max(24, int(sh.duration_frames or 144)); pos[sh.id], cur_f = (cur_f, df), cur_f + df
            aworkers = db.scalars(select(WorkerModel).where(WorkerModel.pool.in_(allowed_pools_for_task("audio.tts") or ["aux_cuda"]), WorkerModel.health == "online")).all()
            has_bgm, orig_in = any(isinstance(n, dict) and str(n.get("kind") or "") == "audio_music" for n in ((wf_def.schema_data or {}).get("nodes") or [])), dict(run.inputs or {})
            if has_bgm:
                run.inputs = {**orig_in, "include_bgm": False}
            try:
                fn = getattr(_aad, "dispatch_auto_audio_for_project", None)
                aud = fn(db, proj, run) if callable(fn) else _aad.dispatch_auto_audio_jobs(db, proj, run, shs, _project_characters(db, proj), pos, aworkers, proj_fps=_project_fps(proj), cursor_frame=cur_f, lang=str(cfg.get("language") or (proj.settings or {}).get("locale") or "zh-CN"), mood=str((proj.settings or {}).get("style_mood") or "电影质感"))
            finally:
                if has_bgm:
                    run.inputs = orig_in
            for jid in aud.get("job_ids") or []:
                if (jm := db.get(JobModel, jid)) is not None:
                    jm.params = {**(jm.params or {}), "dag_node_id": nid}
            run.outputs = {**(run.outputs or {}), "audio_jobs": aud.get("audio_jobs", 0), "audio_pipeline_status": aud.get("audio_status"), "speaker_voice_assignments": aud.get("speaker_voice_assignments") or [], "lipsync_shot_ids": aud.get("lipsync_shot_ids") or [], "pending_sfx_cues": aud.get("pending_sfx_cues") or []}
            node_job_ids[nid] = list(aud.get("job_ids") or [])
            return (("RUNNING" if aworkers else "WAITING_DEVICE") if node_job_ids[nid] else ("WAITING_DEVICE" if aud.get("audio_status") == "WAITING_AUX_WORKER" else "SUCCEEDED")), {"job_ids": node_job_ids[nid], "audio_status": aud.get("audio_status"), "summary": f"多角色配音派发 {len(node_job_ids[nid])} 项"}
        extra: dict[str, Any] = {}
        if kind == "audio_music" and not cfg.get("prompt"):
            extra.update({"prompt": f"{(proj.settings or {}).get('style_mood', '电影质感')} cinematic underscore for {proj.title}", "duration_seconds": float(cfg.get("duration_seconds") or min(60.0, float((proj.settings or {}).get("duration_seconds") or 30)))})
        elif kind != "audio_tts" and not cfg.get("prompt"):
            extra["prompt"] = proj.prompt or proj.title
        jm, onl = _dispatch_capability_job(db, proj, wf_def, run, nid, cap, cfg, extra_params=extra, input_assets=up_assets if kind == "job" else None)
        node_job_ids[nid] = [jm.id]
        return ("RUNNING" if onl else "WAITING_DEVICE"), {"job_ids": [jm.id], "input_assets": jm.input_assets, "summary": f"已派发 {cap}"}
    if kind == "qc":
        target_ids: list[str] = list(cfg.get("asset_ids") or [])
        for out_v in node_outputs.values():
            if isinstance(out_v, dict):
                target_ids.extend(str(a) for a in (out_v.get("output_asset_ids") or []) if a)
                if out_v.get("master_asset_id"):
                    target_ids.append(str(out_v["master_asset_id"]))
        for jlist in node_job_ids.values():
            for jid in jlist:
                if (jm := db.get(JobModel, jid)) is not None:
                    target_ids.extend(str(a) for a in (jm.outputs or []) if a)
        uniq_ids = list(dict.fromkeys(target_ids))
        auth_ids = authorized_asset_ids_for_project(db, proj)
        assets = [a for aid in uniq_ids if (a := db.get(AssetModel, aid)) is not None] if uniq_ids else (db.scalars(select(AssetModel).where(AssetModel.id.in_(list(auth_ids)))).all() if auth_ids else [])
        audited_ids, qcf = [], []
        for a in assets:
            if (p := vault.object_path(a.sha256)).is_file() and a.mime.startswith(("video/", "audio/")):
                audited_ids.append(a.id)
                qcf.extend({**f, "asset_id": a.id} for f in technical_qc(p))
        if not audited_ids and not cfg.get("allow_empty_qc"):
            return "WAITING_MEDIA", {"audited_asset_ids": [], "findings": [], "passed": False, "summary": "尚无可质检的音视频资产，等待真实媒体产出"}
        passed = bool(qcf) and all(f.get("status") != "FAIL" for f in qcf) if not cfg.get("allow_empty_qc") else all(f.get("status") != "FAIL" for f in qcf)
        return ("SUCCEEDED" if passed else "FAILED"), {"audited_asset_ids": audited_ids, "findings": qcf, "passed": passed, "summary": f"全量 QC {len(audited_ids)} 资产 / {len(qcf)} 项"}
    if kind == "export":
        auth_ids = authorized_asset_ids_for_project(db, proj)
        assets = db.scalars(select(AssetModel).where(AssetModel.id.in_(list(auth_ids)))).all() if auth_ids else []
        resolver = {a.id: vault.object_path(a.sha256) for a in assets}
        out_mp4 = vault.exports_dir / f"dag_{run.id[:8]}.mp4"
        res = render_timeline_headless(proj.timeline_data or {}, out_mp4, resolver, preset=str(cfg.get("preset", "720p_h264")))
        master_id, preview_id, is_deg = None, None, (res.get("status") == "DEGRADED_PREVIEW" or bool(res.get("degraded")))
        if res.get("status") in {"SUCCEEDED", "DEGRADED_PREVIEW"} and out_mp4.is_file():
            _, fsize, fsha = vault.store_bytes(out_mp4.read_bytes())
            ma = AssetModel(project_id=proj.id, sha256=fsha, size=fsize, mime="video/mp4", original_name=out_mp4.name, media_info=res.get("probe") or {}, source={"origin": "dag_degraded_preview" if is_deg else "dag_export", "run_id": run.id, "degraded": is_deg, "degraded_reason": res.get("degraded_reason")})
            db.add(ma); db.flush()
            preview_id, master_id = (ma.id, None) if is_deg else (None, ma.id)
        if is_deg:
            return "DEGRADED_PREVIEW", {"master_asset_id": None, "preview_asset_id": preview_id, "degraded": True, "degraded_reason": res.get("degraded_reason"), "status": "DEGRADED_PREVIEW", "summary": "降级预览（不可作正式母版）"}
        return ("SUCCEEDED" if master_id else "WAITING_MEDIA"), {"master_asset_id": master_id, "status": res.get("status"), "summary": "母版导出完成" if master_id else "等待媒体"}
    if kind in {"cognition", "ai_review", "ai_adapt"}:
        from adapters.agent_registry import _all_role_specs, run_specialist_agent

        role = str(cfg.get("role") or ("take_critic" if kind == "ai_review" else ("adaptation" if kind == "ai_adapt" else "director")))
        role = role if role in _all_role_specs() else "director"
        usr_p = str(cfg.get("prompt") or f"项目：{proj.title}；指令：{json.dumps(cfg, ensure_ascii=False)}；上游输出：{json.dumps(node_outputs, ensure_ascii=False)[:1500]}")
        ai_res = run_specialist_agent(role, usr_p, db=db, extra_rules=str(cfg.get("system_prompt") or ""), timeout_s=float(cfg.get("timeout_s", 30.0)))
        if ai_res.get("route_source") == "agent_disabled":
            return "FAILED", {"role": role, "ok": False, "route_source": "agent_disabled", "errors": ai_res.get("errors") or ["agent disabled"], "summary": f"岗位 {role} 已停用"}
        node_state = "SUCCEEDED" if ai_res.get("ok") else ("DRAFT_READY" if cfg.get("allow_draft_passthrough") else ("WAITING_MANUAL" if ai_res.get("handoff_available") else "FAILED"))
        return node_state, {
            "role": role, "ok": bool(ai_res.get("ok")), "route_source": ai_res.get("route_source"), "account_id": ai_res.get("account_id"),
            "loaded_skills": ai_res.get("loaded_skills") or [], "workflow_stages": ai_res.get("workflow_stages") or [],
            "stage_trace": ai_res.get("stage_trace") or [], "data": ai_res.get("data"), "handoff_available": bool(ai_res.get("handoff_available")),
            "summary": f"外接AI({ai_res.get('route_source')})完成" if ai_res.get("ok") else f"已装载 {len(ai_res.get('loaded_skills') or [])} 套 Skill，等待连接外接AI或人工交接",
        }
    if kind in {"custom_check", "test_retry"} and (os.getenv("NARRALUME_TEST_MODE") == "1" or "PYTEST_CURRENT_TEST" in os.environ):
        if cfg.get("simulate_fail_times", 0) >= attempt:
            raise RuntimeError(f"节点 `{nid}` 第 {attempt} 次尝试失败（验证节点级重试）")
        return "SUCCEEDED", {"kind": kind, "executed": True, "attempt": attempt, "summary": f"诊断校验节点 {kind} 完成（第{attempt}次）"}
    raise RuntimeError(f"UNSUPPORTED_NODE_KIND: 未实现的专业节点类型 `{kind}`")


def execute_dag_frontier(db: Session, proj: ProjectModel, wf_def: WorkflowDefModel, run: WorkflowRunModel) -> dict[str, Any]:
    """Advance ready DAG nodes strictly through Temporal `@workflow.defn` + native `RetryPolicy` (`orchestrator_bridge`)."""
    order, incoming = validate_and_toposort_dag(wf_def.schema_data or {})
    outs = dict(run.outputs or {})
    node_states: dict[str, str] = dict(outs.get("node_states") or {n["id"]: "QUEUED" for n in order})
    node_outputs: dict[str, Any] = dict(outs.get("node_outputs") or {})
    node_attempts: dict[str, int] = dict(outs.get("node_attempts") or {})
    node_job_ids: dict[str, list[str]] = dict(outs.get("node_job_ids") or {})
    logs = list(run.logs or [])
    vault = AssetVault(settings.resolved_data_dir() / "vault")

    for node in order:
        nid, kind, cfg = node["id"], node["kind"], dict(node.get("config") or {})
        if node_states.get(nid) in {"SUCCEEDED", "SKIPPED_BY_CONDITION", "RUNNING", "WAITING_DEVICE", "WAITING_APPROVAL"}:
            continue
        in_edges = incoming.get(nid, [])
        if any(node_states.get(e["from"]) not in {"SUCCEEDED", "SKIPPED_BY_CONDITION"} for e in in_edges):
            continue

        ctx = {"inputs": run.inputs or {}, "nodes": node_outputs, "project": {"id": proj.id, "title": proj.title, "settings": proj.settings or {}}}
        if in_edges:
            if all(node_states.get(e["from"]) == "SKIPPED_BY_CONDITION" for e in in_edges) or not any(
                node_states.get(e["from"]) == "SUCCEEDED" and (e.get("when") is None or safe_eval_condition(str(e["when"]), ctx)) for e in in_edges
            ):
                node_states[nid] = "SKIPPED_BY_CONDITION"
                node_outputs[nid] = {"skipped": True, "summary": "条件不满足，分支跳过"}
                continue

        max_retries = max(1, int(node.get("max_retries", cfg.get("max_retries", 2))))
        cap_tag = str(cfg.get("capability") or f"dag.{kind}")
        prior_attempts = int(node_attempts.get(nid, 0))
        # Commit current run snapshot so Temporal's stateless crash-recoverable Activity reads fresh DB state!
        outs.update({"dag_mode": True, "orchestrator": "temporal_unified", "node_states": node_states, "node_outputs": node_outputs, "node_attempts": node_attempts, "node_job_ids": node_job_ids})
        run.outputs = dict(outs)
        db.commit()
        try:
            act_out, orch_meta = execute_step_via_temporal(workflow_id=run.id, step_name=nid, capability=cap_tag, payload={"workflow_run_id": run.id, "project_id": proj.id, "node_id": nid, "kind": kind, "prior_attempts": prior_attempts}, handler_name="dag.run_node", max_retries=max_retries)
            db.expire_all()
            run, proj = (db.get(WorkflowRunModel, run.id) or run), (db.get(ProjectModel, proj.id) or proj)
            n_state, n_out = str(act_out["node_state"]), dict(act_out["node_output"] or {})
            if act_out.get("node_job_ids"):
                node_job_ids[nid] = list(act_out["node_job_ids"])
            node_attempts[nid] = prior_attempts + int(orch_meta.get("attempts") or 1)
            n_out["orchestrator"] = {"engine": orch_meta.get("orchestrator_mode") or "temporal_native", "temporal_workflow_id": orch_meta.get("temporal_workflow_id"), "temporal_run_id": orch_meta.get("temporal_run_id"), "task_queue": orch_meta.get("task_queue"), "crash_recoverable_stateless": True, "attempts": node_attempts[nid]}
            node_states[nid], node_outputs[nid] = n_state, n_out
        except Exception as exc:
            err_msg = str(getattr(exc, "cause", None) or exc)
            node_attempts[nid] = prior_attempts + max_retries
            logs.append({"ts": _now_iso(), "level": "warn", "step": nid, "message": f"Temporal 节点 `{nid}` 在 {max_retries} 次原生重试后失败：{err_msg}"})
            node_states[nid], node_outputs[nid] = "FAILED", {"error": err_msg, "attempts": node_attempts[nid], "summary": f"失败：{err_msg[:60]}"}

    all_dispatched = sorted({jid for jlist in node_job_ids.values() for jid in jlist})
    outs.update({"dag_mode": True, "orchestrator": "temporal_unified", "node_states": node_states, "node_outputs": node_outputs, "node_attempts": node_attempts, "node_job_ids": node_job_ids, "dispatched_job_ids": all_dispatched})
    run.outputs, run.logs = dict(outs), list(logs)
    _sync_run_steps_from_dag(run, order, node_states, node_outputs)
    vals = set(node_states.values())
    run.state = "FAILED" if "FAILED" in vals else ("WAITING_APPROVAL" if "WAITING_APPROVAL" in vals else ("WAITING_MANUAL" if "WAITING_MANUAL" in vals else ("WAITING_MEDIA" if "WAITING_MEDIA" in vals else ("RUNNING" if "RUNNING" in vals else ("WAITING_DEVICE" if "WAITING_DEVICE" in vals else ("DEGRADED_PREVIEW" if "DEGRADED_PREVIEW" in vals else ("DRAFT_READY" if "DRAFT_READY" in vals else ("SUCCEEDED" if all(s in {"SUCCEEDED", "SKIPPED_BY_CONDITION"} for s in vals) else "PARTIAL_COMPLETED"))))))))
    emit_event(db, "workflow.dag.progressed", {"run_id": run.id, "state": run.state, "node_states": node_states}, project_id=proj.id)
    return {"state": run.state, "node_states": node_states, "node_outputs": node_outputs}


def resume_dag_on_job_event(db: Session, run: WorkflowRunModel, job: JobModel) -> bool:
    outs = dict(run.outputs or {})
    dag_nid = (job.params or {}).get("dag_node_id")
    if not outs.get("dag_mode") or not dag_nid:
        return False
    wf_def, proj = db.get(WorkflowDefModel, run.workflow_id), db.get(ProjectModel, run.project_id)
    if not wf_def or not proj:
        return False
    superseded = set(outs.get("superseded_job_ids") or [])
    raw_jids = list((outs.get("node_job_ids") or {}).get(dag_nid) or [])
    if job.id not in raw_jids:
        raw_jids.append(job.id)
        outs["node_job_ids"] = {**(outs.get("node_job_ids") or {}), dag_nid: raw_jids}
    jobs = [j for jid in raw_jids if jid not in superseded and (j := db.get(JobModel, jid)) is not None]
    if not jobs or any(j.state not in {"succeeded", "failed", "cancelled"} for j in jobs):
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
