"""Stage S1 L1 real mechanism & component verification across Modules 1-6."""
from __future__ import annotations

import asyncio
import hashlib
import json
import shutil
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from adapters import ai_client
from adapters import quality as quality_adapter
from adapters.production_workflows import ProductionWorkflow
from adapters.series_workflows import SeriesProductionWorkflow, deterministic_episode_workflow_id
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from narralume_controller import casting, config, loras, one_scene, production, quality, scheduling, series_ledger, sound, studio_ops
from narralume_controller import db as dbm
from narralume_controller.helpers import load_config
from narralume_controller.models import (
    AssetDependencyModel,
    AssetModel,
    Base,
    CastModel,
    CharacterBibleModel,
    EventLogModel,
    JobModel,
    ProjectModel,
    ProviderConnectionModel,
    QualificationModel,
    ReferenceModel,
    ShotModel,
    TakeModel,
    WorkerModel,
)
from narralume_controller.routers import core_v1, flows, publish, series_ops, touchup, v3_cluster_cognition, v3_viral_factory
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from temporalio import activity, workflow
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker

REPO_ROOT = Path(__file__).resolve().parents[3]
BENCH_WAV = REPO_ROOT / "tests" / "fixtures" / "benchmark_pack" / "dialogue_48khz.wav"
_STARTED_CHILDREN: list[str] = []


@workflow.defn(name="NarralumeProduction", sandboxed=False)
class _FastEpisodeWorkflow:
    @workflow.run
    async def run(self, run_id: str, steps: list[dict[str, Any]]) -> str:
        _STARTED_CHILDREN.append(workflow.info().workflow_id)
        if run_id == "slow-ep":
            await asyncio.sleep(30)
        return "SUCCEEDED"


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)
    ai_client.clear_cooldown()
    launched: list[str] = []

    async def _fake_launch(_db, job, *_same):
        launched.append(job.id)

    monkeypatch.setattr(production, "launch_job", _fake_launch)
    app = FastAPI()
    for r in (core_v1.router, series_ops.router, flows.router, publish.router, touchup.router, v3_viral_factory.router, v3_cluster_cognition.router):
        app.include_router(r)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    yield TestClient(app), Session, tmp_path, launched
    ai_client.clear_cooldown()


def _upload(client: TestClient, data: bytes, *, name: str = "clip.mp4", mime: str = "video/mp4", project_id: str | None = None, rights_basis: str | None = None, rights_scope: list[str] | None = None) -> dict[str, Any]:
    sha = hashlib.sha256(data).hexdigest()
    up = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(data), "media_type": mime, "filename": name}).json()
    assert client.put(f"/api/v1/assets/uploads/{up['upload_id']}/chunks/0", content=data, headers={"x-chunk-sha256": sha}).status_code == 200
    body: dict[str, Any] = {"sha256": sha, "project_id": project_id}
    if rights_basis is not None:
        body["rights_basis"] = rights_basis
    if rights_scope is not None:
        body["rights_scope"] = rights_scope
    res = client.post(f"/api/v1/assets/uploads/{up['upload_id']}/commit", json=body)
    assert res.status_code == 200, res.text
    return res.json()


def test_s1_module1_rights_scope_touchup_analyze_revoke_and_publish(ctx):
    client, Session, _tmp, _launched = ctx
    tools = {it["id"]: it for g in load_config("touchup.json")["groups"] for it in g["items"]}
    for tid in ("follow", "split", "subject", "depth", "skeleton", "dub", "redo_part", "continue", "reframe", "clean_text", "erase_video"):
        assert tools[tid].get("rights") is True and tools[tid].get("required_scopes"), f"{tid} missing rights gate"

    proj = client.post("/api/v1/projects", json={"title": "权属测试片", "prompt": "测试"}).json()
    raw_asset = _upload(client, b"fake-mp4-bytes-unverified", name="ref.mp4", project_id=proj["id"])
    assert raw_asset["source"]["rights_record"]["rights_scope"] == ["analyze", "play"]

    assert client.post("/api/v1/touchup", json={"project_id": proj["id"], "id": "follow", "asset_ids": [raw_asset["id"]], "text": "test"}).status_code == 403
    assert client.post("/api/v1/touchup", json={"project_id": proj["id"], "id": "dub", "asset_ids": [raw_asset["id"]], "text": "你好"}).status_code == 403
    assert client.post("/api/v1/publish", json={"asset_id": raw_asset["id"], "posts": [{"account_id": "a1", "title": "t"}]}).status_code == 403

    unverified_img = _upload(client, b"\x89PNG\r\n\x1a\nimg", name="face.png", mime="image/png", project_id=proj["id"])
    with Session() as db:
        cast_item = CastModel(kind="scene", name="客栈", request={"look": "realistic-photo", "photo_ids": [unverified_img["id"]], "description": "老客栈"}, design={"summary": "老客栈", "dynasty": "民国", "anchors": [], "lighting": [{"state": "日景", "prompt": "日景"}], "image": {"prompt": "老客栈", "negativePrompt": "", "sheet": "设定图"}})
        db.add(cast_item)
        db.commit()
        with pytest.raises(HTTPException) as cast_exc:
            casting.draw(db, cast_item, "main")
        assert cast_exc.value.status_code == 403

    ref = client.post("/api/v3/references", json={"permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"url": "https://example.com/v1", "title": "公开参考"}}).json()
    assert client.post(f"/api/v3/references/{ref['reference_id']}/analyze", json={}).status_code == 403
    r_rights = client.post(f"/api/v3/references/{ref['reference_id']}/rights", json={"permission": "authorized_analysis_only", "rights_scope": ["analyze", "play"], "proof_hash": "sha256:proof01"})
    assert r_rights.status_code == 200 and r_rights.json()["rights_scope"] == ["analyze", "play"]
    r_ana = client.post(f"/api/v3/references/{ref['reference_id']}/analyze", json={})
    assert r_ana.status_code == 200 and r_ana.json()["analysis_sandbox_policy"] == "purge_media_after_analysis_retain_abstract_only"

    # Link a pixel-derived asset and test tiered revocation preserving abstract originals
    with Session() as db:
        ref_row = db.get(ReferenceModel, ref["reference_id"])
        ref_row.source_asset_id = raw_asset["id"]
        derived = AssetModel(project_id=proj["id"], sha256=hashlib.sha256(b"derived").hexdigest(), size=7, mime="video/mp4", original_name="derived.mp4", source={"rights_record": {"rights_basis": "owned", "rights_scope": ["commercial_publish"]}})
        abstract_orig = AssetModel(project_id=proj["id"], sha256=hashlib.sha256(b"orig").hexdigest(), size=4, mime="video/mp4", original_name="orig.mp4", source={"rights_record": {"rights_basis": "owned", "rights_scope": ["commercial_publish"]}})
        db.add_all([derived, abstract_orig])
        db.flush()
        db.add(AssetDependencyModel(project_id=proj["id"], upstream_asset_id=raw_asset["id"], downstream_asset_id=derived.id, relation="touchup"))
        db.commit()
        derived_id, orig_id = derived.id, abstract_orig.id

    rev1 = client.post(f"/api/v3/references/{ref['reference_id']}/revoke", json={"scope": "stop_future_only", "reason": "授权到期"}).json()
    assert rev1["preserved_original_policy"] == "original_abstract_creations_preserved" and rev1["invalidated_derived_asset_ids"] == []
    rev2 = client.post(f"/api/v3/references/{ref['reference_id']}/revoke", json={"scope": "invalidate_derived", "reason": "权利人撤权"}).json()
    assert derived_id in rev2["invalidated_derived_asset_ids"] and orig_id not in rev2["invalidated_derived_asset_ids"]
    assert client.post("/api/v1/publish", json={"asset_id": derived_id, "posts": [{"account_id": "a1", "title": "t"}]}).status_code == 403
    assert client.post(f"/api/v3/references/{ref['reference_id']}/analyze", json={}).status_code == 403


def test_s1_module2_series_ledger_inheritance_novel_split_locks_and_partial_edit(ctx):
    client, Session, tmp_path, _launched = ctx
    series = client.post("/api/v1/series", json={"title": "夜雨归舟", "logline": "悬疑短剧"}).json()
    sid = series["id"]
    upd = client.patch(f"/api/v1/series/{sid}", json={"world_rules": "1930年代江南水镇", "glossary": {"青瓷盏": "关键证物"}, "style_lock": {"look": "noir"}})
    assert upd.status_code == 200 and upd.json()["static_bible"]["glossary"]["青瓷盏"] == "关键证物"

    novel = "第一章 码头来客\n夜雨倾盆，林舟踏上青石码头，怀里揣着半块青瓷盏。\n\n第二章 密室失物\n次日清晨，账房发现银箱空空如也，唯留一封无字信。\n\n第三章 真相浮现\n林舟在阁楼暗格找到另一半青瓷盏，揭开旧案。\n"
    sp = client.post(f"/api/v1/series/{sid}/split-novel", json={"novel_text": novel, "create_projects": True})
    assert sp.status_code == 200, sp.text
    sp_data = sp.json()
    assert sp_data["engine"] == "drama-skills/novel_index.py" and sp_data["chapter_count"] == 3 and len(sp_data["projects"]) == 3
    eps = client.get(f"/api/v1/projects?series_id={sid}").json()["items"]
    assert [e["episode_number"] for e in eps] == [1, 2, 3]
    ep1_id, ep2_id = eps[0]["id"], eps[1]["id"]

    # Optimistic-lock three-tier ledger commit + 409 conflict & re-read recovery
    c1 = client.post(f"/api/v1/series/{sid}/ledger/commit", json={"expected_ledger_revision": 0, "episode_number": 1, "foreshadowing": [{"id": "F01", "item": "青瓷盏缺口", "status": "planted"}], "character_states": {"林舟": {"injury": "左臂擦伤"}}, "prop_ownership": {"青瓷盏": {"owner": "林舟"}}, "truth_vs_reader": [{"id": "T01", "truth": "账房监守自盗", "reader_knows": False}], "episode_ending": "林舟在雨中发现血迹"})
    assert c1.status_code == 200 and c1.json()["ledger_revision"] == 1
    stale = client.post(f"/api/v1/series/{sid}/ledger/commit", json={"expected_ledger_revision": 0, "episode_number": 2, "character_states": {"林舟": {"injury": "愈合"}}})
    assert stale.status_code == 409 and stale.json()["detail"]["code"] == "ledger_revision_conflict"
    latest_rev = stale.json()["detail"]["current_ledger_revision"]
    assert latest_rev == 1 and "character_states" in stale.json()["detail"]["conflict_fields"]
    c2 = client.post(f"/api/v1/series/{sid}/ledger/commit", json={"expected_ledger_revision": latest_rev, "episode_number": 2, "character_states": {"林舟": {"injury": "包扎完毕"}}})
    assert c2.status_code == 200 and c2.json()["ledger_revision"] == 2

    # 6-place CharacterBibleModel cross-episode inheritance + director_dir snapshot injection
    voice_asset = _upload(client, b"RIFF0000WAVE", name="v.wav", mime="audio/wav", project_id=ep1_id, rights_basis="owned")
    ref_img = _upload(client, b"\x89PNG\r\n\x1a\nchar", name="lz.png", mime="image/png", project_id=ep1_id, rights_basis="owned")
    with Session() as db:
        db.add(CharacterBibleModel(series_id=sid, project_id=ep1_id, name="林舟", role="lead", appearance="黑长衫瘦削青年", voice_profile={"asset_id": voice_asset["id"]}, ref_asset_ids=[ref_img["id"]], lora_lock_id="lora-linzhou-v1"))
        ep2 = db.get(ProjectModel, ep2_id)
        shot2 = ShotModel(project_id=ep2_id, scene_id="S1", order_index=1, title="镜头1", prompt="林舟推开木门", camera={"references": ["林舟"], "people": ["林舟"]}, sound_cues=[{"who": "林舟", "text": "谁在里面"}], locked=True)
        shot_a = ShotModel(project_id=ep2_id, scene_id="S2", order_index=2, title="镜头2", prompt="林舟走进茶馆", camera={"references": ["林舟"]}, locked=False)
        shot_b = ShotModel(project_id=ep2_id, scene_id="S2", order_index=3, title="镜头3", prompt="林舟落座", camera={"references": ["林舟"]}, locked=False)
        db.add_all([shot2, shot_a, shot_b])
        db.commit()
        shot2_id = shot2.id
        inherited = series_ledger.series_characters(db, ep2)
        assert len(inherited) == 1 and inherited[0].lora_lock_id == "lora-linzhou-v1" and inherited[0].ref_asset_ids == [ref_img["id"]]
        assert loras.character_lora_ids(db, ep2, shot2) == ["lora-linzhou-v1"]
        v_ids, _note = sound.voices_for(db, ep2, shot2, 2)
        assert voice_asset["id"] in v_ids
        assert any(c["name"] == "林舟" and c["inherited"] for c in production.director_context(db, ep2)["characters"])
        assert any(b["character"] == "林舟" for b in studio_ops.run_multi_char_check(db, ep2)["body_checks"])
        os_job = one_scene.start(db, ep2, [shot_a, shot_b])
        assert "黑长衫瘦削青年" in os_job.params["prompt"]
        cwd2 = production.director_dir(ep2)
        snap = json.loads((cwd2 / "series_bible.json").read_text(encoding="utf-8"))
        assert snap["ledger_revision"] == 2 and snap["previous_episode_ending"] == "林舟在雨中发现血迹"
    assert any(c["name"] == "林舟" and c["inherited"] is True for c in client.get(f"/api/v1/characters?project_id={ep2_id}").json()["items"])

    # shot.locked hard guard (409 shot_locked across project commands, takes, media)
    r_upd = client.post(f"/api/v1/projects/{ep2_id}/commands", json={"command": "update_shot", "payload": {"shot_id": shot2_id, "prompt": "篡改"}})
    assert r_upd.status_code == 409 and r_upd.json()["detail"]["code"] == "shot_locked"
    r_del = client.post(f"/api/v1/projects/{ep2_id}/commands", json={"command": "delete_shot", "payload": {"shot_id": shot2_id}})
    assert r_del.status_code == 409 and r_del.json()["detail"]["code"] == "shot_locked"
    r_tk = client.post(f"/api/v1/projects/{ep2_id}/shots/{shot2_id}/takes", json={"prompt": "重拍"})
    assert r_tk.status_code == 409 and r_tk.json()["detail"]["code"] == "shot_locked"
    r_med = client.post(f"/api/v1/projects/{ep2_id}/shots/{shot2_id}/media", json={"asset_id": ref_img["id"]})
    assert r_med.status_code == 409 and r_med.json()["detail"]["code"] == "shot_locked"

    # DirectorOutput.edit_script marks ONLY affected scene dirty and preserves storyboard.json
    d_cwd = tmp_path / "dir_partial"
    d_cwd.mkdir()
    (d_cwd / "production.json").write_text(json.dumps({"id": "drama"}), encoding="utf-8")
    (d_cwd / "outline.json").write_text(json.dumps({"characters": [{"id": "C1", "name": "林舟"}, {"id": "C2", "name": "管家"}]}, ensure_ascii=False), encoding="utf-8")
    (d_cwd / "art.json").write_text(json.dumps({"scenes": [{"id": "S1", "name": "码头"}, {"id": "S2", "name": "茶馆"}], "props": []}, ensure_ascii=False), encoding="utf-8")
    (d_cwd / "script.json").write_text(json.dumps({"episodes": [{"ep": 1, "scenes": [{"sceneId": "S1", "lighting": "夜雨", "flow": [{"speaker": "C1", "line": "下雨了。"}]}, {"sceneId": "S2", "lighting": "晨光", "flow": [{"speaker": "C2", "line": "老爷回来了。"}]}]}]}, ensure_ascii=False), encoding="utf-8")
    sb_doc = {"episodes": [{"ep": 1, "segments": [{"id": "SEG1", "sceneIndex": 1, "cuts": []}, {"id": "SEG2", "sceneIndex": 2, "cuts": []}]}]}
    (d_cwd / "storyboard.json").write_text(json.dumps(sb_doc, ensure_ascii=False), encoding="utf-8")
    out = production.director("s1-partial-edit")
    out.problems = lambda *_a, **_kw: ""  # type: ignore[method-assign]
    out.edit_script(d_cwd, {"episodes/0/scenes/0/flow/0/line": "雨停了。"})
    assert (d_cwd / "storyboard.json").is_file()
    updated_sb = json.loads((d_cwd / "storyboard.json").read_text(encoding="utf-8"))
    segs = updated_sb["episodes"][0]["segments"]
    assert segs[0].get("dirty") is True and not segs[1].get("dirty")
    assert "E01-S01" in updated_sb.get("dirty_scenes", [])


def test_s1_module3_temporal_series_workflow_50_episodes_cancel_and_api(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _tmp, _launched = ctx
    series = client.post("/api/v1/series", json={"title": "五十集长剧"}).json()
    sid = series["id"]
    with Session() as db:
        ep_ids = [production.create_project(db, f"第{i}集", f"剧情{i}", series_id=sid, episode_number=i).id for i in range(1, 51)]
        shot_locked = ShotModel(project_id=ep_ids[0], scene_id="S1", order_index=1, title="锁定镜", prompt="锁", locked=True)
        db.add(shot_locked)
        db.commit()

    # 1. Real Temporal 50-episode SeriesProductionWorkflow with Continue-As-New drain, backpressure, pilot gate & dedup
    async def _run_temporal_50() -> tuple[dict[str, Any], dict[str, Any]]:
        _STARTED_CHILDREN.clear()
        supply_calls = {"n": 0}
        recorded: dict[str, Any] = {}

        @activity.defn(name="check_supply_readiness")
        async def _act_supply(_sid: str, pol: dict[str, Any], active_n: int) -> dict[str, Any]:
            supply_calls["n"] += 1
            if supply_calls["n"] == 1:
                return {"ready": False, "reason": "WAITING_SUPPLY_VIDEO_QUEUE"}
            cap = int(pol.get("max_active_episodes") or 5)
            return {"ready": active_n < cap, "reason": None if active_n < cap else "WAITING_CONCURRENCY_CAP"}

        @activity.defn(name="prepare_episode_run")
        async def _act_prep(_sid: str, pid: str, pol: dict[str, Any], generation: int = 1) -> dict[str, Any]:
            ep_num = int(pid.split("-")[-1])
            if ep_num == 1 and pol.get("skip_ep1"):
                return {"skip": True, "already_completed": True, "episode_number": ep_num}
            return {
                "skip": False, "already_completed": False, "episode_number": ep_num,
                "run_id": "slow-ep" if (pol.get("slow_ep") == ep_num) else f"run-{ep_num}",
                "steps": [], "workflow_id": deterministic_episode_workflow_id(_sid, ep_num, generation),
            }

        @activity.defn(name="record_series_run_end")
        async def _act_end(_sid: str, summary: dict[str, Any]) -> dict[str, Any]:
            recorded["last"] = summary
            return {"recorded": True}

        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(env.client, task_queue="narralume-control", workflows=[SeriesProductionWorkflow, _FastEpisodeWorkflow], activities=[_act_supply, _act_prep, _act_end]):
                eps50 = [f"proj-{i:04d}" for i in range(1, 51)]
                wf_id = f"series-50-{uuid.uuid4().hex[:8]}"
                handle = await env.client.start_workflow(
                    SeriesProductionWorkflow.run,
                    args=[{"series_id": "s50", "batch_id": wf_id, "episode_project_ids": eps50, "generation": 1, "policy": {"pilot_gate_after": 2, "max_history_events": 140, "backpressure_poll_seconds": 0.1, "skip_ep1": True}}],
                    id=wf_id, task_queue="narralume-control",
                )
                # Approve pilot gate once workflow pauses at gate (advance virtual time in time-skipping env)
                approved = False
                for _ in range(60):
                    st = await handle.query(SeriesProductionWorkflow.status)
                    if st.get("waiting_reason") == "WAITING_GATE:pilot":
                        await handle.signal(SeriesProductionWorkflow.approve_gate, "pilot")
                        approved = True
                        break
                    await env.sleep(0.2)
                assert approved, "SeriesProductionWorkflow did not reach pilot gate"
                res50 = await asyncio.wait_for(handle.result(), timeout=30.0)
                assert len(res50["completed_ids"]) == 50 and res50["continue_as_new_count"] >= 1
                assert deterministic_episode_workflow_id("s50", 2, 1) in _STARTED_CHILDREN
                assert deterministic_episode_workflow_id("s50", 1, 1) not in _STARTED_CHILDREN  # skipped via DB pre-check

                # Graceful REQUEST_CANCEL preserves already completed episodes
                wf_cancel = f"series-cancel-{uuid.uuid4().hex[:8]}"
                h_can = await env.client.start_workflow(
                    SeriesProductionWorkflow.run,
                    args=[{"series_id": "scan", "batch_id": wf_cancel, "episode_project_ids": [f"proj-{i:04d}" for i in range(1, 7)], "generation": 1, "policy": {"slow_ep": 3, "max_active_episodes": 1, "backpressure_poll_seconds": 0.1}}],
                    id=wf_cancel, task_queue="narralume-control",
                )
                cancelled_sent = False
                for _ in range(60):
                    st = await h_can.query(SeriesProductionWorkflow.status)
                    if len(st["completed_ids"]) >= 2 and "proj-0003" in st["active_episode_ids"]:
                        await h_can.signal(SeriesProductionWorkflow.cancel_series)
                        cancelled_sent = True
                        break
                    await env.sleep(0.2)
                assert cancelled_sent, "SeriesProductionWorkflow cancel test did not reach active ep 3"
                res_can = await asyncio.wait_for(h_can.result(), timeout=30.0)
                return res50, res_can

    res50, res_can = asyncio.run(_run_temporal_50())
    assert res50["state"] == "SUCCEEDED" and res_can["state"] == "CANCELED"
    assert "proj-0001" in res_can["completed_ids"] and "proj-0002" in res_can["completed_ids"] and len(res_can["skipped_ids"]) >= 4

    # 2. REST API produce / production-status / control (T1 vs T2 confirm) + FlowBatch/FlowSchedule Temporal wiring
    calls: dict[str, list[Any]] = {"series": [], "batch": [], "sched_up": [], "sched_del": [], "signal": []}

    async def _m_series(wf_id: str, state: dict[str, Any]):
        calls["series"].append((wf_id, len(state["episode_project_ids"])))

    async def _m_batch(bid: str, iids: list[str], conc: int):
        calls["batch"].append((bid, len(iids), conc))

    async def _m_sup(sid_: str, cron: str, tz: str, ov: str):
        calls["sched_up"].append((sid_, cron, tz, ov))
        return {"schedule_id": sid_}

    async def _m_sdel(sid_: str):
        calls["sched_del"].append(sid_)
        return True

    async def _m_sig(wf_id: str, name: str, *args: Any):
        calls["signal"].append((wf_id, name, args))

    monkeypatch.setattr(production.orchestrator, "start_series_production", _m_series)
    monkeypatch.setattr(production.orchestrator, "start_flow_batch", _m_batch)
    monkeypatch.setattr(production.orchestrator, "upsert_cron_schedule", _m_sup)
    monkeypatch.setattr(production.orchestrator, "delete_schedule", _m_sdel)
    monkeypatch.setattr(production.orchestrator, "signal", _m_sig)

    r_prod = client.post(f"/api/v1/series/{sid}/produce", json={"episode_numbers": [1, 2, 3], "pilot_gate_after": 1, "budget_cap": {"max_cost": 50.0}})
    assert r_prod.status_code == 200 and len(calls["series"]) == 1 and calls["series"][0][1] == 3
    st_res = client.get(f"/api/v1/series/{sid}/production-status").json()
    assert len(st_res["episodes"]) == 50 and st_res["episodes"][0]["shots_locked"] == 1
    # Reconcile on ep 1 (has locked shot) requires human confirm; ep 2 (unlocked) auto-executes T1
    t2 = client.post(f"/api/v1/series/{sid}/control", json={"action": "reconcile_change", "target_episode_numbers": [1]}).json()
    assert t2["tier"] == "T2_HUMAN_CONFIRM_REQUIRED" and t2["executed"] is False and len(t2["locked_shot_ids"]) == 1
    t1 = client.post(f"/api/v1/series/{sid}/control", json={"action": "reconcile_change", "target_episode_numbers": [2]}).json()
    assert t1["tier"] == "T1_AUTO_EXECUTED" and t1["executed"] is True
    assert client.post(f"/api/v1/series/{sid}/control", json={"action": "pause"}).json()["signaled"] is True

    fb = client.post("/api/v1/flows/batches", json={"project_id": ep_ids[0], "workflow_id": "wf-s1", "items": [{"x": 1}, {"x": 2}], "max_concurrency": 2}).json()
    assert fb["temporal_dispatched"] is True and len(calls["batch"]) == 1
    fs = client.post("/api/v1/flows/schedules", json={"project_id": ep_ids[0], "workflow_id": "wf-s1", "cron": "0 9 * * *", "timezone": "Asia/Shanghai", "overlap_policy": "skip"}).json()
    assert fs["temporal_registered"] is True and len(calls["sched_up"]) == 1
    assert client.delete(f"/api/v1/flows/schedules/{fs['id']}").json()["temporal_deleted"] is True and len(calls["sched_del"]) == 1


def test_s1_module3_scheduling_hol_blocking_and_budget_cap(ctx):
    _client, Session, _tmp, _launched = ctx
    with Session() as db:
        proj = production.create_project(db, "调度测试", "测试")
        worker = WorkerModel(id="w-16g", version="1.4.0", pool="video", gpu_uuid="dev-16g-card", gpu_name="Test Video Card 16GB", vram_bytes=16 * 1024**3, health="online", last_seen=datetime.now(UTC))
        db.add(worker)
        db.add(QualificationModel(device_uuid="dev-16g-card", pool="video", task_type="video.generate", model_lock="default", workflow_sha="default", evidence_hash="ok", enabled=True, expiry=datetime.now(UTC) + timedelta(days=30)))
        # HoL test: jobs[0] needs 24GB (incompatible with 16GB), jobs[1] needs 12GB (compatible) on SAME queue
        j_big = JobModel(project_id=proj.id, kind="video.generate", input_digest="d1", model_ids=["default"], params={"min_vram_gb": 24}, budget={}, state="queued", idempotency_key="hol-1", events=[])
        j_fit = JobModel(project_id=proj.id, kind="video.generate", input_digest="d2", model_ids=["default"], params={"min_vram_gb": 12}, budget={}, state="queued", idempotency_key="hol-2", events=[])
        db.add_all([j_big, j_fit])
        db.commit()
        chosen = scheduling.next_queue(db, worker, 0, None)
        assert chosen == scheduling.queue_of(j_fit), "HoL blocking must not starve compatible job behind incompatible head"

        # budget_cap real dispatch blocking
        proj_b = production.create_project(db, "预算测试", "测试", settings={"budget_cap": {"max_jobs": 1, "max_cost": 5.0}})
        db.commit()
        j1 = production.add_job(db, proj_b.id, "video.generate", {"prompt": "shot 1"}, model_ids=["default"], budget={"estimated_cost": 4.0}, as_is=True)
        j2 = production.add_job(db, proj_b.id, "video.generate", {"prompt": "shot 2"}, model_ids=["default"], budget={"estimated_cost": 4.0}, as_is=True)
        db.commit()
        assert j1.state in {"queued", "WAITING_DEVICE"}
        assert j2.state == "WAITING_BUDGET_CAP" and not scheduling.able(worker, j2, scheduling._abilities(db), db=db)
        assert db.scalar(select(EventLogModel).where(EventLogModel.event_type == "job.budget_blocked", EventLogModel.project_id == proj_b.id)) is not None


def test_s1_module4_multi_ai_pool_semaphore_localized_quota_and_retry(ctx, monkeypatch: pytest.MonkeyPatch, tmp_path: Path):
    client, Session, _tmp, _launched = ctx
    d_cfg = load_config("director.json")
    assert d_cfg["active"] == "claude" and d_cfg["allow_paid_api_fallback"] is False
    assert d_cfg["max_concurrency_per_provider"] >= 1 and "role_bindings" in d_cfg and "quota_error_patterns" in d_cfg

    # 1. Per-(provider, slot) semaphore caps concurrency at 2 even with 6 threads
    in_flight = {"cur": 0, "peak": 0}
    lock = threading.Lock()

    def _fake_run(_cmd, _cwd, _prompt, _timeout, _stop, _on_line):
        with lock:
            in_flight["cur"] += 1
            in_flight["peak"] = max(in_flight["peak"], in_flight["cur"])
        time.sleep(0.06)
        with lock:
            in_flight["cur"] -= 1
        return 0, ""

    monkeypatch.setattr(ai_client, "_run", _fake_run)
    monkeypatch.setattr(shutil, "which", lambda _x: "/usr/bin/fake-cli")
    with ThreadPoolExecutor(max_workers=6) as pool:
        futs = [pool.submit(ai_client.ask, d_cfg["clients"]["claude"], 10.0, lambda *_: None, "hi", tmp_path, provider_id="claude", account_slot="slot-a", max_concurrency=2) for _ in range(6)]
        for f in futs:
            f.result()
    assert in_flight["peak"] == 2

    # 2. Localized 429 cooldown: independent routes to healthy authorized CLI; context_sticky refuses silent downgrade
    ai_client.record_quota_cooldown("claude", "default", retry_after_s=120.0, reason="429 rate limit exceeded")
    alt_pid, _slot, _st, _cli = ai_client.resolve_provider_slot(d_cfg, "style", stickiness="independent", installed_check=lambda _c: True)
    assert alt_pid != "claude" and alt_pid in d_cfg["clients"]
    with pytest.raises(ai_client.AIQuotaError) as sticky_exc:
        ai_client.resolve_provider_slot(d_cfg, "script", stickiness="context_sticky", installed_check=lambda _c: True)
    assert sticky_exc.value.state == "WAITING_AI_QUOTA"

    # 3. Providers & Cognition route expose quota_pool_status + zero paid switch + sticky protection
    with Session() as db:
        proj = production.create_project(db, "认知测试", "测试")
        db.add(ProviderConnectionModel(provider_id="claude", consent_scope=["director.plan", "script.adapt"], state="ready", active=True))
        db.commit()
        pid = proj.id
    prov = client.get("/api/v3/providers").json()
    assert prov["allow_paid_api_fallback"] is False and len(prov["quota_pool_status"]) >= 1
    r_sticky = client.post(f"/api/v3/cognition/sessions/{pid}/route", json={"role": "director.plan", "stickiness": "context_sticky"}).json()
    assert r_sticky["waiting_state"] == "WAITING_AI_QUOTA" and r_sticky["auto_switch_paid"] is False
    r_indep = client.post(f"/api/v3/cognition/sessions/{pid}/route", json={"role": "director.plan", "stickiness": "independent"}).json()
    assert r_indep["route"] == "external_authorized_pool" and r_indep["provider_id"] != "claude" and r_indep["auto_switch_paid"] is False

    # 4. ProductionWorkflow._ask_ai uses controlled retry policy (not maximum_attempts=1)
    import inspect

    src = inspect.getsource(ProductionWorkflow._ask_ai)
    assert "maximum_attempts=5" in src and "DirectorNonRetryableError" in src


def test_s1_module5_delivery_profiles_real_ebur128_vmaf_boundary_and_external_review(ctx, tmp_path: Path):
    _client, Session, _tmp, _launched = ctx
    profiles = load_config("quality_policy.json")["delivery_profiles"]
    assert {"image", "audio_only", "silent_video", "dialogue_video", "commercial_master"} <= set(profiles)

    # 1. Real Shotcut FFmpeg ebur128 loudness on C3 benchmark dialogue_48khz.wav
    assert BENCH_WAV.is_file(), f"Missing fixture: {BENCH_WAV}"
    ebu = quality_adapter.measure_loudness_ebur128(BENCH_WAV, target_lufs=-20.0, tolerance_lu=2.0, max_true_peak_dbtp=-1.0)
    assert ebu["ok"] is True and ebu["tool"] == "ffmpeg_ebur128"
    assert -40.0 < ebu["integrated_lufs"] < 0.0 and -30.0 < ebu["true_peak_dbtp"] < 0.0 and ebu["within_target"] is True
    qc_audio = quality.check_film(BENCH_WAV, delivery_profile="audio_only")
    assert qc_audio["delivery_profile"] == "audio_only" and qc_audio["loudness"]["ok"] is True
    assert not any(c["id"] in {"black", "still", "freeze"} for c in qc_audio["checks"])

    # 2. Image & silent_video profiles run only matching checks + libvmaf reference boundary
    ffmpeg = quality_adapter.locate_ffmpeg_with_vmaf()
    assert ffmpeg
    img_p, sil_mp4, sil_copy = tmp_path / "frame.png", tmp_path / "silent.mp4", tmp_path / "silent_copy.mp4"
    assert subprocess.run([ffmpeg, "-y", "-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=160x90:d=0.1", "-frames:v", "1", str(img_p)], check=False, timeout=30).returncode == 0
    assert subprocess.run([ffmpeg, "-y", "-v", "error", "-f", "lavfi", "-i", "testsrc2=size=160x90:rate=24:duration=1", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(sil_mp4)], check=False, timeout=60).returncode == 0
    shutil.copy2(sil_mp4, sil_copy)

    qc_img = quality.check_film(img_p, delivery_profile="image")
    assert qc_img["delivery_profile"] == "image" and qc_img["decode_ok"] is True and "loudness" not in qc_img
    qc_sil = quality.check_film(sil_mp4, delivery_profile="silent_video")
    assert qc_sil["delivery_profile"] == "silent_video" and qc_sil["ok"] is True and "loudness" not in qc_sil
    assert not any(c["id"] == "silence" for c in qc_sil["checks"])

    v_no_ref = quality_adapter.compute_vmaf(sil_mp4, None)
    assert v_no_ref["ok"] is False and v_no_ref["code"] == "reference_required" and v_no_ref["reference_required"] is True
    v_same = quality_adapter.compute_vmaf(sil_mp4, sil_mp4)
    assert v_same["ok"] is False and v_same["code"] == "same_source_rejected"
    v_dup = quality_adapter.compute_vmaf(sil_mp4, sil_copy)
    assert v_dup["ok"] is False and v_dup["code"] == "same_source_rejected"

    # 3. delivery() marks needs_external_review (NOT deadlocked unchecked) when local quality.match is uninstalled
    with Session() as db:
        proj = production.create_project(db, "质检外审测试", "测试")
        sheet_a = AssetModel(project_id=proj.id, sha256=hashlib.sha256(b"sheet").hexdigest(), size=5, mime="image/png", original_name="s.png")
        film_a = AssetModel(project_id=proj.id, sha256=hashlib.sha256(b"film").hexdigest(), size=4, mime="video/mp4", original_name="f.mp4", media_info={"duration_s": 2.0})
        db.add_all([sheet_a, film_a])
        db.flush()
        production.vault().object_path(film_a.sha256).parent.mkdir(parents=True, exist_ok=True)
        production.vault().object_path(film_a.sha256).write_bytes(b"film")
        proj.script_data = {"sheets": {"主角": {"kind": "character", "prompt": "p", "asset_id": sheet_a.id}}}
        proj.settings = {**(proj.settings or {}), "film": {"asset_id": film_a.id, "check": [{"id": "black", "name": "画面黑掉", "ok": True, "detail": ""}]}}
        shot = ShotModel(project_id=proj.id, scene_id="S1", order_index=1, title="镜1", prompt="主角", camera={"references": ["主角"]})
        job = JobModel(project_id=proj.id, kind="video.generate", input_digest="d", idempotency_key=uuid.uuid4().hex, params={}, input_assets=[], outputs=[film_a.id], state="succeeded")
        db.add_all([shot, job])
        db.flush()
        take = TakeModel(shot_id=shot.id, job_id=job.id, output_asset_ids=[film_a.id], scores=[{"id": "black", "name": "画面黑掉", "ok": True, "detail": ""}], params={"made_from": {"references": {"主角": sheet_a.id}}})
        db.add(take)
        db.flush()
        shot.selected_take_id = take.id
        db.commit()
        deliv = quality.delivery(db, proj)
        assert deliv is not None and deliv["state"] == "needs_external_review" and deliv["needs_external_review"] is True
