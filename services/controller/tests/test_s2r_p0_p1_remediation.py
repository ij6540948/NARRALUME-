"""S2R Chief Supervisor P0-1..P0-6 + P1-1..P1-6 real integration verification suite (zero fake-pass stubs)."""
from __future__ import annotations

import asyncio
import hashlib
import json
import shutil
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from adapters import ai_client
from adapters.ai_director import Director
from adapters.production_workflows import JobWorkflow, ProductionWorkflow
from adapters.series_workflows import FlowBatchWorkflow, FlowScheduledRunWorkflow, SeriesProductionWorkflow, deterministic_episode_workflow_id
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from narralume_controller import config, production, quality, rights, series_activities, storage_gc, viral
from narralume_controller import db as dbm
from narralume_controller.helpers import load_config
from narralume_controller.models import (
    AssetDependencyModel,
    AssetModel,
    Base,
    CharacterBibleModel,
    FlowBatchModel,
    FlowScheduleModel,
    JobModel,
    ProjectModel,
    ProviderConnectionModel,
    ReferenceModel,
    SeriesModel,
    ShotModel,
    TakeModel,
    WorkflowRunModel,
)
from narralume_controller.routers import core_v1, desk, flows, publish, series_ops, sound, touchup, v3_cluster_cognition, v3_viral_factory
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from temporalio import activity, workflow
from temporalio.exceptions import ApplicationError
from temporalio.service import RPCError, RPCStatusCode
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker

REPO_ROOT = Path(__file__).resolve().parents[3]
BENCH_WAV = REPO_ROOT / "tests" / "fixtures" / "benchmark_pack" / "dialogue_48khz.wav"
_PILOT_STARTED: list[str] = []


@workflow.defn(name="NarralumeProduction", sandboxed=False)
class _PilotRecordingEpisodeWorkflow:
    @workflow.run
    async def run(self, run_id: str, steps: list[dict[str, Any]]) -> str:
        _PILOT_STARTED.append(workflow.info().workflow_id)
        await asyncio.sleep(2)
        return "SUCCEEDED"


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine(f"sqlite:///{(tmp_path / 's2r.sqlite3').as_posix()}", connect_args={"check_same_thread": False, "timeout": 30})
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)
    monkeypatch.setattr(production.orchestrator, "_client", None)
    ai_client.clear_cooldown()
    launched: list[str] = []

    async def _fake_launch(_db, job, *_same):
        launched.append(job.id)

    monkeypatch.setattr(production, "launch_job", _fake_launch)
    app = FastAPI()
    for r in (
        core_v1.router, desk.router, series_ops.router, flows.router,
        publish.router, touchup.router, sound.router,
        v3_viral_factory.router, v3_cluster_cognition.router,
    ):
        app.include_router(r)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    try:
        yield TestClient(app), Session, tmp_path, launched
    finally:
        ai_client.clear_cooldown()
        eng.dispose()


def _upload(
    client: TestClient,
    data: bytes,
    *,
    name: str = "clip.mp4",
    mime: str = "video/mp4",
    project_id: str | None = None,
    rights_basis: str | None = None,
    rights_scope: list[str] | None = None,
    expect_status: int = 200,
) -> Any:
    sha = hashlib.sha256(data).hexdigest()
    up = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(data), "media_type": mime, "filename": name}).json()
    assert client.put(f"/api/v1/assets/uploads/{up['upload_id']}/chunks/0", content=data, headers={"x-chunk-sha256": sha}).status_code == 200
    body: dict[str, Any] = {"sha256": sha, "project_id": project_id}
    if rights_basis is not None:
        body["rights_basis"] = rights_basis
    if rights_scope is not None:
        body["rights_scope"] = rights_scope
    res = client.post(f"/api/v1/assets/uploads/{up['upload_id']}/commit", json=body)
    assert res.status_code == expect_status, res.text
    return res.json()


def test_s2r_p0_1_locked_shot_get_takes_200_and_write_guards_409(ctx):
    client, Session, _tmp, _launched = ctx
    proj = client.post("/api/v1/projects", json={"title": "锁定可读测试", "prompt": "测试"}).json()
    pid = proj["id"]
    img = _upload(client, b"\x89PNG\r\n\x1a\nshot-media", name="m.png", mime="image/png", project_id=pid, rights_basis="owned")
    shot = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "镜1", "prompt": "海边"}}).json()["project"]["shots"][0]
    sid = shot["id"]
    assert client.post(f"/api/v1/projects/{pid}/shots/{sid}/media", json={"asset_id": img["id"]}).status_code == 200
    takes_before = client.get(f"/api/v1/projects/{pid}/shots/{sid}/takes").json()["items"]
    assert len(takes_before) == 1
    tid = takes_before[0]["id"]

    # Lock shot
    assert client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": sid, "locked": True}}).status_code == 200

    # P0-1: Read-only GET /takes MUST return 200 on locked shot
    r_get = client.get(f"/api/v1/projects/{pid}/shots/{sid}/takes")
    assert r_get.status_code == 200 and len(r_get.json()["items"]) == 1 and r_get.json()["items"][0]["id"] == tid

    # Write paths MUST remain 409 locked
    assert client.post(f"/api/v1/projects/{pid}/shots/{sid}/takes", json={"prompt": "重拍"}).status_code == 409
    assert client.post(f"/api/v1/projects/{pid}/shots/{sid}/media", json={"asset_id": img["id"]}).status_code == 409
    assert client.post(f"/api/v1/projects/{pid}/shots/{sid}/select", json={"take_id": tid}).status_code == 409
    assert client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": sid, "prompt": "改词"}}).status_code == 409
    assert client.post(f"/api/v1/projects/{pid}/commands", json={"command": "delete_shot", "payload": {"shot_id": sid}}).status_code == 409


def test_s2r_p0_2_real_series_child_workflow_id_unification_and_signaling(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _tmp, _launched = ctx
    with Session() as db:
        series = SeriesModel(title="统一ID剧集")
        db.add(series)
        db.flush()
        ep1 = production.create_project(db, "第1集", "剧情1", series_id=series.id, episode_number=1, settings={"confirm_storyboard_before_generate": True})
        db.add(ShotModel(project_id=ep1.id, scene_id="S1", order_index=1, title="镜1", prompt="开场"))
        db.commit()
        sid, ep1_id = series.id, ep1.id

    async def _run() -> tuple[dict[str, Any], str, str]:
        @activity.defn(name="check_supply_readiness")
        async def _act_supply(_sid: str, _pol: dict[str, Any], _active_n: int) -> dict[str, Any]:
            return {"ready": True, "reason": None}

        @activity.defn(name="next_ai_stage")
        async def _act_next_ai(_run_id: str, _step_id: str, _done: list[str]) -> str:
            return ""

        @activity.defn(name="prepare_step")
        async def _act_prep_step(_run_id: str, _step_id: str, _again: bool = False) -> list[dict[str, Any]]:
            return []

        @activity.defn(name="chief_check")
        async def _act_chief(_run_id: str, _step_id: str, _wrote: list[str]) -> list[str]:
            return []

        async with await WorkflowEnvironment.start_time_skipping() as env:
            monkeypatch.setattr(production.orchestrator, "_client", env.client)
            async with Worker(
                env.client,
                task_queue="narralume-control",
                workflows=[SeriesProductionWorkflow, ProductionWorkflow],
                activities=[
                    _act_supply,
                    series_activities.prepare_episode_run,
                    series_activities.record_series_run_end,
                    production.record_step,
                    _act_next_ai,
                    _act_prep_step,
                    _act_chief,
                ],
                activity_executor=ThreadPoolExecutor(4),
            ):
                wf_id = f"series-p02-{uuid.uuid4().hex[:8]}"
                handle = await env.client.start_workflow(
                    SeriesProductionWorkflow.run,
                    args=[{"series_id": sid, "batch_id": wf_id, "episode_project_ids": [ep1_id], "generation": 2, "policy": {"mode": "auto", "backpressure_poll_seconds": 0.1}}],
                    id=wf_id,
                    task_queue="narralume-control",
                )
                expected_child_id = deterministic_episode_workflow_id(sid, 1, 2)
                run_id = ""
                for _ in range(80):
                    with Session() as db:
                        run = db.scalar(select(WorkflowRunModel).where(WorkflowRunModel.project_id == ep1_id))
                        if run is not None and run.state == "WAITING_APPROVAL":
                            assert (run.orchestrator_meta or {}).get("workflow_id") == expected_child_id
                            assert production.run_workflow_id(run) == expected_child_id
                            assert run.id != expected_child_id
                            run_id = run.id
                            break
                    await env.sleep(0.1)
                assert run_id, "Real ProductionWorkflow child did not reach WAITING_APPROVAL"

                # Signal pause -> resume -> approve via real core_v1 handlers using production.run_workflow_id(run)
                with Session() as db:
                    paused = await core_v1.pause_run(run_id, core_v1.IdemOnlyReq(), db)
                    assert paused["state"] == "PAUSED"
                    resumed = await core_v1.resume_run(run_id, core_v1.RunResumeReq(), db)
                    assert resumed["state"] == "WAITING_APPROVAL"
                    await core_v1.approve_run(run_id, core_v1.RunApproveReq(step_id="references", decision="approve"), db)

                res = await asyncio.wait_for(handle.result(), timeout=30.0)
                return res, run_id, expected_child_id

    res, run_id, expected_child_id = asyncio.run(_run())
    assert res["state"] == "SUCCEEDED" and res["completed_ids"] == [ep1_id]
    with Session() as db:
        run = db.get(WorkflowRunModel, run_id)
        assert run is not None and run.state == "SUCCEEDED" and production.run_workflow_id(run) == expected_child_id


def test_s2r_p0_3_pilot_gate_caps_spawn_before_approval():
    async def _run() -> dict[str, Any]:
        _PILOT_STARTED.clear()

        @activity.defn(name="check_supply_readiness")
        async def _act_supply(_sid: str, pol: dict[str, Any], active_n: int) -> dict[str, Any]:
            cap = int(pol.get("max_active_episodes") or 5)
            return {"ready": active_n < cap, "reason": None if active_n < cap else "WAITING_CONCURRENCY_CAP"}

        @activity.defn(name="prepare_episode_run")
        async def _act_prep(sid: str, pid: str, _pol: dict[str, Any], generation: int = 1) -> dict[str, Any]:
            ep_num = int(pid.split("-")[-1])
            return {"skip": False, "already_completed": False, "episode_number": ep_num, "run_id": f"r-{ep_num}", "steps": [], "workflow_id": deterministic_episode_workflow_id(sid, ep_num, generation)}

        @activity.defn(name="record_series_run_end")
        async def _act_end(_sid: str, _summary: dict[str, Any]) -> dict[str, Any]:
            return {"recorded": True}

        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client,
                task_queue="narralume-control",
                workflows=[SeriesProductionWorkflow, _PilotRecordingEpisodeWorkflow],
                activities=[_act_supply, _act_prep, _act_end],
            ):
                eps = [f"ep-{i:04d}" for i in range(1, 6)]
                wf_id = f"series-pilot-{uuid.uuid4().hex[:8]}"
                handle = await env.client.start_workflow(
                    SeriesProductionWorkflow.run,
                    args=[{"series_id": "spilot", "batch_id": wf_id, "episode_project_ids": eps, "generation": 1, "policy": {"pilot_gate_after": 2, "max_active_episodes": 5, "backpressure_poll_seconds": 0.1}}],
                    id=wf_id,
                    task_queue="narralume-control",
                )
                hit_gate = False
                for _ in range(80):
                    st = await handle.query(SeriesProductionWorkflow.status)
                    if st.get("waiting_reason") == "WAITING_GATE:pilot":
                        hit_gate = True
                        break
                    await env.sleep(0.2)
                assert hit_gate, "Did not pause at pilot gate"
                # Strictly ONLY 2 children started before approval even though max_active_episodes=5
                assert len(_PILOT_STARTED) == 2
                assert _PILOT_STARTED == [deterministic_episode_workflow_id("spilot", 1, 1), deterministic_episode_workflow_id("spilot", 2, 1)]

                await handle.signal(SeriesProductionWorkflow.approve_gate, "pilot")
                res = await asyncio.wait_for(handle.result(), timeout=30.0)
                assert len(_PILOT_STARTED) == 5
                return res

    res = asyncio.run(_run())
    assert res["state"] == "SUCCEEDED" and len(res["completed_ids"]) == 5


def test_s2r_p0_4_and_p1_6_cross_episode_slot_cooldown_and_multimodal_fallback(ctx, monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    client, Session, _tmp, _launched = ctx
    d_cfg = load_config("director.json")
    cwd_ep1, cwd_ep2 = tmp_path / "ep1", tmp_path / "ep2"
    cwd_ep1.mkdir()
    cwd_ep2.mkdir()
    img = tmp_path / "frame.png"
    img.write_bytes(b"\x89PNG\r\n\x1a\nfakeimg")

    monkeypatch.setattr(shutil, "which", lambda exe: f"/usr/bin/{exe}")
    called_exes: list[str] = []

    def _fake_run(cmd, _cwd, _prompt, _timeout, _stop, _on_line):
        exe_name = Path(cmd[0]).name
        called_exes.append(exe_name)
        if exe_name == "claude":
            return 1, "HTTP 429 rate limit exceeded, retry-after: 120s"
        return 0, ""

    monkeypatch.setattr(ai_client, "_run", _fake_run)

    # 1. Ep 1 hits 429 with session_id=str(cwd_ep1) -> Ep 2 & supply readiness & cognition route immediately see slot cooldown
    with pytest.raises(ai_client.AIQuotaError):
        ai_client.ask(d_cfg["clients"]["claude"], 10.0, lambda *_: None, "hello", cwd_ep1, provider_id="claude", account_slot="default", session_id=str(cwd_ep1))

    cool_ep2 = ai_client.cooldown_for("claude", "default", str(cwd_ep2))
    assert cool_ep2 is not None and cool_ep2["provider_id"] == "claude"
    with Session() as db:
        series = SeriesModel(title="限流感知剧")
        db.add(series)
        db.flush()
        ep2 = production.create_project(db, "第2集", "测试", series_id=series.id, episode_number=2)
        db.add(ProviderConnectionModel(provider_id="claude", consent_scope=["director.plan"], state="ready", active=True))
        db.commit()
        readiness = series_activities.evaluate_supply_readiness(db, series.id, {"ai_provider": "claude", "ai_stickiness": "context_sticky"})
        assert readiness["ready"] is False and readiness["reason"] == "WAITING_AI_QUOTA"
        ep2_id = ep2.id
    r_sticky = client.post(f"/api/v3/cognition/sessions/{ep2_id}/route", json={"role": "director.plan", "stickiness": "context_sticky"}).json()
    assert r_sticky["waiting_state"] == "WAITING_AI_QUOTA" and r_sticky["auto_switch_paid"] is False

    # 2. P1-6: Director._ask() with role="" + pictures auto-falls back from claude (429) -> codex (skips gemini which lacks pictures!)
    ai_client.clear_cooldown()
    called_exes.clear()

    def _fake_run_with_reply(cmd, _cwd, _prompt, _timeout, _stop, on_line):
        exe_name = Path(cmd[0]).name
        called_exes.append(exe_name)
        if exe_name == "claude":
            return 1, "429 usage limit reached"
        if exe_name == "codex":
            on_line(json.dumps({"item": {"type": "agent_message", "text": "codex-saw-picture"}}) + "\n")
            return 0, ""
        return 0, ""

    monkeypatch.setattr(ai_client, "_run", _fake_run_with_reply)
    d = Director(d_cfg, tmp_path, tmp_path, tmp_path, lambda *_: None)
    ans = d._ask("分析这张关键帧", cwd_ep1, pictures=[img])
    assert ans == "codex-saw-picture"
    assert called_exes == ["claude", "codex"], f"Expected claude -> codex (skipping non-multimodal gemini), got {called_exes}"

    # 3. context_sticky role ("script") MUST raise AIQuotaError without silent downgrade to gemini/codex
    called_exes.clear()
    with pytest.raises(ai_client.AIQuotaError):
        d._ask("续写第2集剧本", cwd_ep2, role="script", session_id=str(cwd_ep2))
    assert called_exes == []

    ai_client.clear_cooldown()
    with pytest.raises(ai_client.AIQuotaError):
        d._ask("续写第2集剧本", cwd_ep2, role="script", session_id=str(cwd_ep2))
    assert called_exes == ["claude"]


def test_s2r_p0_5_real_flow_batch_child_execution_schedule_dispatch_and_strict_503(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _tmp, launched = ctx
    with Session() as db:
        proj = production.create_project(db, "批处理与排程实测", "测试")
        series = SeriesModel(title="定时串联剧")
        db.add(series)
        db.flush()
        ep1 = production.create_project(db, "定时第1集", "剧情", series_id=series.id, episode_number=1)
        batch = FlowBatchModel(
            project_id=proj.id,
            workflow_id="media-batch",
            max_concurrency=2,
            state="queued",
            items=[
                {"item_id": "item-ok", "index": 1, "payload": {"project_id": proj.id, "capability": "media.proxy", "params": {"mode": "ok"}}, "state": "queued", "attempts": 0, "error": None, "output": None},
                {"item_id": "item-fail", "index": 2, "payload": {"project_id": proj.id, "capability": "media.proxy", "params": {"mode": "fail"}}, "state": "queued", "attempts": 0, "error": None, "output": None},
            ],
        )
        sched_proj = FlowScheduleModel(id="sched-proj-real", project_id=proj.id, workflow_id="auto-produce", name="项目定时", cron="0 9 * * *", timezone="UTC", overlap_policy="skip", enabled=True, inputs={"mode": "auto"})
        sched_series = FlowScheduleModel(id="sched-series-real", project_id=ep1.id, workflow_id="series-produce", name="剧集定时", cron="0 10 * * *", timezone="UTC", overlap_policy="skip", enabled=True, inputs={"series_id": series.id})
        db.add_all([batch, sched_proj, sched_series])
        db.commit()
        pid, sid, bid = proj.id, series.id, batch.id

    # 1. Real FlowBatchWorkflow + real JobWorkflow child execution (item fails when child fails, succeeds only when child succeeds)
    async def _run_batch() -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
        dispatched_runs: list[str] = []
        dispatched_series: list[tuple[str, dict[str, Any]]] = []

        async def _rec_start_prod(run_id: str, steps: list[dict[str, Any]], workflow_id: str | None = None):
            dispatched_runs.append(workflow_id or run_id)

        async def _rec_start_series(wf_id: str, state: dict[str, Any]):
            dispatched_series.append((wf_id, state))

        monkeypatch.setattr(production.orchestrator, "start_production", _rec_start_prod)
        monkeypatch.setattr(production.orchestrator, "start_series_production", _rec_start_series)

        @activity.defn(name="execute_job")
        def _act_exec_job(job_id: str) -> dict[str, Any]:
            with Session() as db:
                j = db.get(JobModel, job_id)
                if (j.params or {}).get("mode") == "fail":
                    raise ApplicationError("simulated_worker_crash", non_retryable=True)
                j.state = "succeeded"
                db.commit()
                return {"job_id": job_id, "state": "succeeded"}

        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client,
                task_queue="narralume-control",
                workflows=[FlowBatchWorkflow, FlowScheduledRunWorkflow, JobWorkflow, ProductionWorkflow],
                activities=[
                    series_activities.prepare_flow_batch_item,
                    series_activities.finalize_flow_batch_item,
                    series_activities.execute_flow_schedule_tick,
                    production.find_place,
                    production.record_job_end,
                    _act_exec_job,
                ],
                activity_executor=ThreadPoolExecutor(4),
            ), Worker(
                env.client,
                task_queue="narralume-media.proxy-default",
                activities=[_act_exec_job],
                activity_executor=ThreadPoolExecutor(4),
            ):
                b_handle = await env.client.start_workflow(
                    FlowBatchWorkflow.run,
                    args=[bid, ["item-ok", "item-fail"], 2],
                    id=f"fb-{uuid.uuid4().hex[:8]}",
                    task_queue="narralume-control",
                )
                b_res = await asyncio.wait_for(b_handle.result(), timeout=30.0)

                s1_handle = await env.client.start_workflow(
                    FlowScheduledRunWorkflow.run,
                    args=["sched-proj-real"],
                    id=f"fs1-{uuid.uuid4().hex[:8]}",
                    task_queue="narralume-control",
                )
                s1_res = await asyncio.wait_for(s1_handle.result(), timeout=30.0)

                s2_handle = await env.client.start_workflow(
                    FlowScheduledRunWorkflow.run,
                    args=["sched-series-real"],
                    id=f"fs2-{uuid.uuid4().hex[:8]}",
                    task_queue="narralume-control",
                )
                s2_res = await asyncio.wait_for(s2_handle.result(), timeout=30.0)

        assert len(dispatched_runs) == 1 and dispatched_runs[0] == s1_res["launched_workflow_id"]
        assert len(dispatched_series) == 1 and dispatched_series[0][0] == s2_res["launched_workflow_id"]
        return b_res, s1_res, s2_res

    b_res, s1_res, s2_res = asyncio.run(_run_batch())
    assert b_res["succeeded"] == 1 and b_res["failed"] == 1
    with Session() as db:
        b_row = db.get(FlowBatchModel, bid)
        states = {it["item_id"]: it["state"] for it in b_row.items}
        assert states == {"item-ok": "succeeded", "item-fail": "failed"} and b_row.state == "partial"
        assert s1_res["triggered"] is True and s1_res["run_id"] and db.get(WorkflowRunModel, s1_res["run_id"]) is not None
        assert s2_res["triggered"] is True and s2_res["series_id"] == sid and s2_res["launched_workflow_id"].startswith(f"series-run-{sid}-g")
        assert db.get(FlowScheduleModel, "sched-proj-real").last_run_at is not None

    # 2. routers/flows.py MUST return 503 (never swallow) when Temporal is unavailable, and NEVER delete DB schedule on failure
    monkeypatch.setattr(production.orchestrator, "_client", None)
    assert client.post("/api/v1/flows/batches", json={"project_id": pid, "workflow_id": "wf", "items": [{"x": 1}]}).status_code == 503
    assert client.post("/api/v1/flows/schedules", json={"project_id": pid, "workflow_id": "wf", "cron": "0 9 * * *", "timezone": "UTC", "enabled": True}).status_code == 503
    assert client.delete("/api/v1/flows/schedules/sched-proj-real").status_code == 503
    with Session() as db:
        assert db.get(FlowScheduleModel, "sched-proj-real") is not None

    # Treating RPCError NOT_FOUND as already deleted succeeds and deletes DB row
    async def _del_not_found(_sid: str) -> bool:
        try:
            raise RPCError("not found", RPCStatusCode.NOT_FOUND, b"")
        except RPCError as exc:
            if exc.status == RPCStatusCode.NOT_FOUND:
                return False
            raise

    monkeypatch.setattr(production.orchestrator, "delete_schedule", _del_not_found)
    d_ok = client.delete("/api/v1/flows/schedules/sched-proj-real")
    assert d_ok.status_code == 200 and d_ok.json()["temporal_deleted"] is False
    with Session() as db:
        assert db.get(FlowScheduleModel, "sched-proj-real") is None


def test_s2r_p0_6_p1_2_p1_3_rights_closure_tiered_revocation_and_sandbox_purge(ctx):
    client, Session, _tmp, _launched = ctx
    tools = {it["id"]: it for g in load_config("touchup.json")["groups"] for it in g["items"]}
    for tid in ("new_camera", "reframe_follow", "swap_person_image", "talk", "speech", "upscale_video", "smooth", "restore", "steady", "tighten", "by_words", "highlights", "previz", "rework"):
        assert tools[tid].get("rights") is True and tools[tid].get("required_scopes"), f"{tid} must be rights-guarded"

    proj = client.post("/api/v1/projects", json={"title": "全链路权属闭环", "prompt": "测试"}).json()
    pid = proj["id"]
    shot = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "镜1", "prompt": "开场"}}).json()["project"]["shots"][0]
    sid = shot["id"]
    client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_script", "payload": {"sheets": {"主角": {"kind": "character", "prompt": "三视图", "asset_id": None}}}})

    # Strict permission whitelist & unverified_local anti-escalation (422)
    _upload(client, b"bad-perm", name="bad.mp4", project_id=pid, rights_basis="super_admin", expect_status=422)
    _upload(client, b"escalate", name="esc.mp4", project_id=pid, rights_basis="unverified_local", rights_scope=["commercial_publish"], expect_status=422)
    _upload(client, b"escalate2", name="esc2.mp4", project_id=pid, rights_scope=["pixel_reuse"], expect_status=422)

    owned_img = _upload(client, b"\x89PNG\r\n\x1a\nowned-img", name="owned.png", mime="image/png", project_id=pid, rights_basis="owned")
    owned_vid = _upload(client, b"owned-mp4-data", name="owned.mp4", mime="video/mp4", project_id=pid, rights_basis="owned")
    owned_aud = _upload(client, b"RIFF0000WAVEowned", name="owned.wav", mime="audio/wav", project_id=pid, rights_basis="owned")
    unv_img = _upload(client, b"\x89PNG\r\n\x1a\nunv-img", name="unv.png", mime="image/png", project_id=pid)
    unv_vid = _upload(client, b"unverified-mp4-data", name="unv.mp4", mime="video/mp4", project_id=pid)
    unv_aud = _upload(client, b"RIFF0000WAVEunv", name="unv.wav", mime="audio/wav", project_id=pid)

    # Touchup secondary with_id blocked (audio -> voice_clone, image -> pixel_reuse) + newly guarded tools blocked
    assert client.post("/api/v1/touchup", json={"id": "talk", "asset_ids": [owned_img["id"]], "with_id": unv_aud["id"]}).status_code == 403
    assert client.post("/api/v1/touchup", json={"id": "swap_person_image", "asset_ids": [owned_img["id"]], "with_id": unv_img["id"]}).status_code == 403
    assert client.post("/api/v1/touchup", json={"id": "new_camera", "asset_ids": [unv_vid["id"]]}).status_code == 403
    assert client.post("/api/v1/touchup", json={"id": "reframe_follow", "asset_ids": [unv_vid["id"]], "ratio": next(iter(load_config("platform.json")["aspects"]))}).status_code == 403
    assert client.post("/api/v1/touchup", json={"id": "upscale_video", "asset_ids": [unv_vid["id"]]}).status_code == 403
    assert client.post("/api/v1/touchup", json={"id": "rework", "asset_ids": [unv_aud["id"]], "text": "爵士风"}).status_code == 403

    # core_v1 own_media / own_sheet & sound /music block unverified_local (403) and allow owned
    assert client.post(f"/api/v1/projects/{pid}/shots/{sid}/media", json={"asset_id": unv_vid["id"]}).status_code == 403
    assert client.post(f"/api/v1/projects/{pid}/sheets/主角/media", json={"asset_id": unv_img["id"]}).status_code == 403
    assert client.post(f"/api/v1/projects/{pid}/sound/music", json={"asset_id": unv_aud["id"]}).status_code == 403
    assert client.post(f"/api/v1/projects/{pid}/shots/{sid}/media", json={"asset_id": owned_vid["id"]}).status_code == 200
    assert client.post(f"/api/v1/projects/{pid}/sheets/主角/media", json={"asset_id": owned_img["id"]}).status_code == 200
    with Session() as db:
        oa = db.get(AssetModel, owned_aud["id"])
        oa.media_info = {"duration_s": 5.0}
        db.commit()
    assert client.post(f"/api/v1/projects/{pid}/sound/music", json={"asset_id": owned_aud["id"]}).status_code == 200

    # assert_publish_allowed blocks unverified_local in timeline OR cover_id
    assert client.post("/api/v1/publish", json={"asset_id": owned_vid["id"], "project_id": pid, "cover_id": unv_img["id"], "posts": [{"account_id": "a1", "title": "t"}]}).status_code == 403
    with Session() as db:
        p_row = db.get(ProjectModel, pid)
        p_row.timeline_data = {"fps": {"num": 24, "den": 1}, "tracks": [{"id": "V1", "kind": "video", "clips": [{"id": "c1", "asset_id": unv_vid["id"]}]}]}
        db.commit()
    assert client.post("/api/v1/publish", json={"asset_id": owned_vid["id"], "project_id": pid, "posts": [{"account_id": "a1", "title": "t"}]}).status_code == 403

    # assert_reference_can_analyze enforces "analyze" in scopes EVEN when source_asset_id is present
    ref_no_ana = client.post("/api/v3/references", json={"permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"asset_id": owned_vid["id"], "title": "仅摘要"}}).json()["reference_id"]
    assert client.post(f"/api/v3/references/{ref_no_ana}/analyze", json={}).status_code == 403

    # P1-3: Strict separation of stop_future_only vs invalidate_derived
    with Session() as db:
        t_before = datetime.now(UTC) - timedelta(minutes=10)
        src_ref_asset = AssetModel(project_id=pid, sha256=hashlib.sha256(b"src-ref-p13").hexdigest(), size=11, mime="video/mp4", original_name="src_ref.mp4", created_at=t_before, source={"rights_record": {"permission": "licensed", "rights_scope": ["analyze", "play", "pixel_reuse", "commercial_publish"]}})
        derived_before = AssetModel(project_id=pid, sha256=hashlib.sha256(b"derived-before-p13").hexdigest(), size=18, mime="video/mp4", original_name="derived_before.mp4", created_at=t_before + timedelta(minutes=1), source={"rights_record": {"permission": "owned", "rights_scope": ["commercial_publish", "pixel_reuse"]}})
        abstract_orig = AssetModel(project_id=pid, sha256=hashlib.sha256(b"abstract-orig-p13").hexdigest(), size=17, mime="video/mp4", original_name="orig.mp4", created_at=t_before + timedelta(minutes=2), source={"rights_record": {"permission": "owned", "rights_scope": ["commercial_publish", "pixel_reuse"]}})
        db.add_all([src_ref_asset, derived_before, abstract_orig])
        db.flush()
        ref_rev = ReferenceModel(project_id=pid, source_asset_id=src_ref_asset.id, permission="licensed", immutable_source_hash=src_ref_asset.sha256, analysis_data={"rights_record": {"permission": "licensed", "rights_scope": ["analyze", "play", "pixel_reuse", "commercial_publish"], "revoked": False}})
        db.add(ref_rev)
        db.flush()
        db.add(AssetDependencyModel(project_id=pid, upstream_asset_id=src_ref_asset.id, downstream_asset_id=derived_before.id, relation="touchup"))
        db.commit()
        ref_rev_id, src_ref_id, derived_id, orig_id = ref_rev.id, src_ref_asset.id, derived_before.id, abstract_orig.id

    r_stop = client.post(f"/api/v3/references/{ref_rev_id}/revoke", json={"scope": "stop_future_only", "reason": "停止新增复用"})
    assert r_stop.status_code == 200 and r_stop.json()["invalidated_derived_asset_ids"] == []
    with Session() as db:
        # Pre-existing derived asset MUST still be publishable under stop_future_only
        rights.assert_publish_allowed(db, db.get(AssetModel, derived_id))
        # Source itself MUST be blocked from future reuse
        with pytest.raises(HTTPException) as src_exc:
            rights.assert_assets_allowed(db, [db.get(AssetModel, src_ref_id)], required_scopes=("pixel_reuse",))
        assert src_exc.value.status_code == 403

    r_inv = client.post(f"/api/v3/references/{ref_rev_id}/revoke", json={"scope": "invalidate_derived", "reason": "作废派生"})
    assert r_inv.status_code == 200 and derived_id in r_inv.json()["invalidated_derived_asset_ids"]
    with Session() as db:
        with pytest.raises(HTTPException) as der_exc:
            rights.assert_publish_allowed(db, db.get(AssetModel, derived_id))
        assert der_exc.value.status_code == 403
        # Independent abstract original work remains completely unaffected
        rights.assert_publish_allowed(db, db.get(AssetModel, orig_id))

    # P1-2: Real sandbox cleanup automatically runs on media.breakdown completion, deleting temp media/proxies while keeping abstract analysis
    vault = storage_gc.configured_vault()
    _, m_sz, m_sha = vault.store_bytes(b"temporary-sandbox-video-bytes")
    _, p_sz, p_sha = vault.store_bytes(b"temporary-sandbox-proxy-bytes")
    breakdown_doc = {
        "source": {"duration_s": 2.0, "fps": 24, "width": 320, "height": 180},
        "summary": {"verdict": "快节奏开场钩子"},
        "packaging": [],
        "shots": [{"id": "shot_001", "start_frame": 0, "end_frame": 48, "verdict": "近景推进开场", "base": {"confidence": 0.92, "decided_by": "scenedetect"}}],
    }
    _, b_sz, b_sha = vault.store_bytes(json.dumps(breakdown_doc, ensure_ascii=False).encode("utf-8"))
    _, md_sz, md_sha = vault.store_bytes("# 拉片摘要\n开场 2 秒强钩子".encode("utf-8"))
    _, tl_sz, tl_sha = vault.store_bytes("# Timeline\n```videomd-timeline\n#001 | 0.0-2.0s | close-up\n```\n".encode("utf-8"))
    with Session() as db:
        proxy_a = AssetModel(project_id=pid, sha256=p_sha, size=p_sz, mime="video/mp4", original_name="px.mp4")
        db.add(proxy_a)
        db.flush()
        temp_vid = AssetModel(project_id=pid, sha256=m_sha, size=m_sz, mime="video/mp4", proxy_ids=[proxy_a.id], original_name="temp_in.mp4")
        db.add(temp_vid)
        db.flush()
        ref_sb = ReferenceModel(
            project_id=pid, source_asset_id=temp_vid.id, permission="authorized_analysis_only",
            immutable_source_hash=m_sha,
            analysis_data={"title": "沙盒参考片", "rights_record": rights.build_rights_record(db, permission="authorized_analysis_only")},
        )
        db.add(ref_sb)
        db.flush()
        (vault.proxies_dir / f"{m_sha}_thumb.jpg").write_bytes(b"thumb")
        (vault.proxies_dir / f"ref_{ref_sb.id}").mkdir(parents=True, exist_ok=True)
        (vault.proxies_dir / f"ref_{ref_sb.id}" / "frame.jpg").write_bytes(b"frame")
        out_b = AssetModel(project_id=pid, sha256=b_sha, size=b_sz, mime="application/json", original_name="breakdown.json")
        out_md = AssetModel(project_id=pid, sha256=md_sha, size=md_sz, mime="text/markdown", original_name="VIDEO.md")
        out_tl = AssetModel(project_id=pid, sha256=tl_sha, size=tl_sz, mime="text/markdown", original_name="timeline.md")
        db.add_all([out_b, out_md, out_tl])
        db.flush()
        bd_job = viral.break_down(db, ref_sb)
        assert bd_job.params.get("analysis_sandbox_policy") == "purge_media_after_analysis_retain_abstract_only"
        bd_job.outputs = [out_b.id, out_md.id, out_tl.id]
        viral.on_job_done(db, bd_job)
        db.commit()

        ref_after = db.get(ReferenceModel, ref_sb.id)
        assert ref_after.source_asset_id is None
        assert ref_after.analysis_data.get("sandbox_purged_at") is not None
        assert ref_after.analysis_data.get("summary") == "快节奏开场钩子"
        assert "开场 2 秒强钩子" in (ref_after.video_md or "")
        assert not vault.object_path(m_sha).exists()
        assert not vault.object_path(p_sha).exists()
        assert not (vault.proxies_dir / f"{m_sha}_thumb.jpg").exists()
        assert not (vault.proxies_dir / f"ref_{ref_sb.id}").exists()


def test_s2r_p1_1_production_quality_record_runs_delivery_profile_and_real_ebur128(ctx):
    _client, Session, _tmp, _launched = ctx
    assert BENCH_WAV.is_file(), f"Missing benchmark audio: {BENCH_WAV}"
    vault = storage_gc.configured_vault()
    _, wav_sz, wav_sha = vault.store_bytes(BENCH_WAV.read_bytes())
    _, rep_sz, rep_sha = vault.store_bytes(b"")

    with Session() as db:
        proj = production.create_project(db, "生产响度质检", "测试", settings={"delivery_profile": "audio_only"})
        wav_asset = AssetModel(project_id=proj.id, sha256=wav_sha, size=wav_sz, mime="audio/wav", media_info={"duration_s": 3.0, "audio": {"sample_rate": 48000}}, original_name="dialogue_48khz.wav")
        rep_asset = AssetModel(project_id=proj.id, sha256=rep_sha, size=rep_sz, mime="text/plain", original_name="audio.txt")
        db.add_all([wav_asset, rep_asset])
        db.flush()
        proj.settings = {**(proj.settings or {}), "film": {"asset_id": wav_asset.id, "sha256": wav_sha, "delivery_profile": "audio_only"}}
        qc_job = quality._check_film(db, proj.id, wav_asset.id)
        assert qc_job.params.get("delivery_profile") == "audio_only"
        qc_job.outputs = [rep_asset.id]
        quality._record(db, qc_job)
        db.commit()

        proj_after = db.get(ProjectModel, proj.id)
        film = proj_after.settings["film"]
        assert film["delivery_profile"] == "audio_only"
        assert film["loudness"]["ok"] is True and film["loudness"]["tool"] == "ffmpeg_ebur128"
        assert -40.0 < film["loudness"]["integrated_lufs"] < 0.0
        assert any(c["id"] == "loudness_ebur128" for c in film["check"])
        deliv = quality.delivery(db, proj_after)
        assert deliv is not None and deliv["delivery_profile"] == "audio_only" and deliv["loudness"]["ok"] is True

        # Verify profile run_lips=False / run_asr=False suppresses lips/asr in quality._more()
        proj_sil = production.create_project(db, "无声视频交付", "测试", settings={"delivery_profile": "silent_video"})
        vid_a = AssetModel(project_id=proj_sil.id, sha256=hashlib.sha256(b"vid").hexdigest(), size=3, mime="video/mp4", media_info={"duration_s": 2.0, "audio": {"channels": 1}}, original_name="v.mp4")
        db.add(vid_a)
        db.flush()
        sh = ShotModel(project_id=proj_sil.id, scene_id="S1", order_index=1, title="镜1", prompt="无声", sound_cues=[{"who": "甲", "text": "台词"}])
        db.add(sh)
        db.flush()
        tk = TakeModel(shot_id=sh.id, job_id="j-sil", output_asset_ids=[vid_a.id], scores=[{"id": "black", "name": "黑屏", "ok": True}])
        db.add(tk)
        db.commit()
        orig_can_do = production.can_do
        production.can_do = lambda _db, _k: True  # type: ignore[assignment]
        try:
            more = quality._more(db, tk, sh)
        finally:
            production.can_do = orig_can_do  # type: ignore[assignment]
        assert quality.LIPS not in more and quality.SAID not in more


def test_s2r_p1_4_multi_series_chaining_reconcile_dirty_marking_and_honest_control_503(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, tmp_path, _launched = ctx
    with Session() as db:
        s1 = SeriesModel(title="第一部")
        s2 = SeriesModel(title="第二部")
        db.add_all([s1, s2])
        db.flush()
        ep1 = production.create_project(db, "第一部第1集", "剧情1", series_id=s1.id, episode_number=1)
        ep2 = production.create_project(db, "第二部第1集", "剧情2", series_id=s2.id, episode_number=1)
        sh_lock = ShotModel(project_id=ep1.id, scene_id="SC-01", order_index=1, title="锁定镜", prompt="不动", locked=True, status="generated")
        sh_open1 = ShotModel(project_id=ep1.id, scene_id="SC-01", order_index=2, title="可改镜A", prompt="A", locked=False, status="generated")
        sh_open2 = ShotModel(project_id=ep1.id, scene_id="SC-02", order_index=3, title="可改镜B", prompt="B", locked=False, status="generated")
        db.add_all([sh_lock, sh_open1, sh_open2])
        db.commit()
        production.director_dir(ep1)
        s1_id, s2_id, ep1_id, ep2_id = s1.id, s2.id, ep1.id, ep2.id
        lock_id, open1_id, open2_id = sh_lock.id, sh_open1.id, sh_open2.id

    # 1. queue_series_ids triggers next queued series after SUCCEEDED
    chained_launches: list[tuple[str, dict[str, Any]]] = []

    async def _rec_series(wf_id: str, state: dict[str, Any]):
        chained_launches.append((wf_id, state))

    monkeypatch.setattr(production.orchestrator, "start_series_production", _rec_series)

    async def _run_chain() -> dict[str, Any]:
        @activity.defn(name="check_supply_readiness")
        async def _act_supply(_sid: str, _pol: dict[str, Any], _active_n: int) -> dict[str, Any]:
            return {"ready": True, "reason": None}

        @activity.defn(name="prepare_episode_run")
        async def _act_prep(_sid: str, _pid: str, _pol: dict[str, Any], _gen: int = 1) -> dict[str, Any]:
            return {"skip": True, "already_completed": True, "episode_number": 1}

        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client,
                task_queue="narralume-control",
                workflows=[SeriesProductionWorkflow],
                activities=[_act_supply, _act_prep, series_activities.record_series_run_end, series_activities.trigger_next_queued_series],
                activity_executor=ThreadPoolExecutor(4),
            ):
                wf_id = f"series-chain-{uuid.uuid4().hex[:8]}"
                handle = await env.client.start_workflow(
                    SeriesProductionWorkflow.run,
                    args=[{"series_id": s1_id, "batch_id": wf_id, "episode_project_ids": [ep1_id], "generation": 1, "policy": {"mode": "auto"}, "queue_series_ids": [s2_id]}],
                    id=wf_id,
                    task_queue="narralume-control",
                )
                return await asyncio.wait_for(handle.result(), timeout=30.0)

    chain_res = asyncio.run(_run_chain())
    assert chain_res["state"] == "SUCCEEDED"
    assert chain_res["next_series"]["triggered"] is True and chain_res["next_series"]["next_series_id"] == s2_id
    assert len(chained_launches) == 1 and chained_launches[0][1]["series_id"] == s2_id and chained_launches[0][1]["episode_project_ids"] == [ep2_id]

    # 2. reconcile_change marks ONLY unlocked shots needs_reshoot & writes dirty_scenes.json while preserving locked shot
    t2_wait = client.post(f"/api/v1/series/{s1_id}/control", json={"action": "reconcile_change", "target_episode_numbers": [1]}).json()
    assert t2_wait["executed"] is False and t2_wait["locked_shot_ids"] == [lock_id]
    t2_go = client.post(f"/api/v1/series/{s1_id}/control", json={"action": "reconcile_change", "target_episode_numbers": [1], "confirm_token": "human-ok-1", "reason": "台词返工"}).json()
    assert t2_go["executed"] is True and set(t2_go["marked_shot_ids"]) == {open1_id, open2_id}
    with Session() as db:
        assert db.get(ShotModel, lock_id).status == "generated"
        assert db.get(ShotModel, open1_id).status == "needs_reshoot"
        assert db.get(ShotModel, open2_id).status == "needs_reshoot"
        ep1_row = db.get(ProjectModel, ep1_id)
        assert "reconcile_revision" in ep1_row.settings
        dirty_file = production.director_dir(ep1_row) / "dirty_scenes.json"
        assert dirty_file.is_file()
        dirty_doc = json.loads(dirty_file.read_text(encoding="utf-8"))
        assert set(dirty_doc["marked_shot_ids"]) == {open1_id, open2_id} and set(dirty_doc["dirty_scenes"]) == {"SC-01", "SC-02"}

    # 3. control_series returns 503 when Temporal is unavailable WITHOUT mutating DB run state
    r_prod = client.post(f"/api/v1/series/{s1_id}/produce", json={"episode_numbers": [1]})
    assert r_prod.status_code == 200
    monkeypatch.setattr(production.orchestrator, "_client", None)
    r_ctrl_down = client.post(f"/api/v1/series/{s1_id}/control", json={"action": "pause"})
    assert r_ctrl_down.status_code == 503
    with Session() as db:
        s1_after = db.get(SeriesModel, s1_id)
        assert s1_after.story_bible["production_run"]["state"] == "RUNNING"


def test_s2r_p1_5_bundle_export_and_desk_duplicate_keep_series_characters(ctx):
    client, Session, _tmp, _launched = ctx
    series = client.post("/api/v1/series", json={"title": "跨集角色打包剧"}).json()
    sid = series["id"]
    ep1 = client.post("/api/v1/projects", json={"title": "第1集", "series_id": sid, "episode_number": 1}).json()
    ep2 = client.post("/api/v1/projects", json={"title": "第2集", "series_id": sid, "episode_number": 2}).json()
    ep1_id, ep2_id = ep1["id"], ep2["id"]
    ref_img = _upload(client, b"\x89PNG\r\n\x1a\nlinzhou", name="linzhou.png", mime="image/png", project_id=ep1_id, rights_basis="owned")
    voice_a = _upload(client, b"RIFF0000WAVEvoice", name="linzhou.wav", mime="audio/wav", project_id=ep1_id, rights_basis="owned")

    with Session() as db:
        db.add(CharacterBibleModel(
            series_id=sid, project_id=ep1_id, name="林舟", role="lead",
            appearance="青衫长发", costume="深蓝长袍",
            voice_profile={"asset_id": voice_a["id"]}, ref_asset_ids=[ref_img["id"]], lora_lock_id="lora-linzhou-s2r",
        ))
        db.commit()

    # 1. Offline bundle export on Ep 2 MUST include inherited Ep 1 series character, LoRA & assets
    exp = client.post(f"/api/v1/projects/{ep2_id}/bundle")
    assert exp.status_code == 200, exp.text
    dl = client.get(exp.json()["download_url"])
    assert dl.status_code == 200
    import io

    with zipfile.ZipFile(io.BytesIO(dl.content), "r") as zf:
        proj_json = json.loads(zf.read("project.json").decode("utf-8"))
        chars = proj_json["characters"]
        assert len(chars) == 1 and chars[0]["name"] == "林舟" and chars[0]["lora_lock_id"] == "lora-linzhou-s2r"
        assert chars[0]["ref_asset_ids"] == [ref_img["id"]] and chars[0]["voice_profile"]["asset_id"] == voice_a["id"]
        bundled_ids = {a["id"] for a in proj_json["assets"]}
        assert {ref_img["id"], voice_a["id"]} <= bundled_ids

    # 2. Desk duplicate on Ep 2 MUST preserve inherited Ep 1 series character, LoRA, voice & ref assets
    dup = client.post(f"/api/v1/projects/{ep2_id}/duplicate")
    assert dup.status_code == 200, dup.text
    dup_id = dup.json()["id"]
    with Session() as db:
        dup_chars = list(db.scalars(select(CharacterBibleModel).where(CharacterBibleModel.project_id == dup_id)))
        assert len(dup_chars) == 1 and dup_chars[0].name == "林舟"
        assert dup_chars[0].lora_lock_id == "lora-linzhou-s2r"
        assert dup_chars[0].ref_asset_ids == [ref_img["id"]]
        assert (dup_chars[0].voice_profile or {}).get("asset_id") == voice_a["id"]
