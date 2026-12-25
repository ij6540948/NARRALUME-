"""Stage S2A verification: Hypit authority/materialize/CoW fork, reference-compare, X01-03, A18-07..09 & 审06."""
from __future__ import annotations

import asyncio
import hashlib
import json
import shutil
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from adapters import ai_client, orchestrator_bridge
from adapters.series_workflows import SeriesProductionWorkflow, deterministic_episode_workflow_id
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient
from narralume_controller import config, production, scheduling, series_activities, storage_gc, variants
from narralume_controller import db as dbm
from narralume_controller.models import AssetDependencyModel, AssetModel, Base, JobModel, QualificationModel, ReferenceModel, SeriesModel, ShotModel, TakeModel, WorkerModel
from narralume_controller.routers import core_v1, hypit_ops, series_ops, v3_cluster_cognition, v3_viral_factory, wave3_ops
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool
from temporalio import activity, workflow
from temporalio.testing import WorkflowEnvironment
from temporalio.worker import Worker


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)
    ai_client.clear_cooldown()
    scheduling._thermal_latched.clear()
    scheduling._watching.clear()

    async def _fake_launch(_db, _job, *_same):
        return None

    monkeypatch.setattr(production, "launch_job", _fake_launch)
    app = FastAPI()

    @app.middleware("http")
    async def _attach_test_worker(request: Request, call_next):
        if wid := request.headers.get("x-test-worker-id"):
            request.state.worker_id = wid
        return await call_next(request)

    for r in (core_v1.router, hypit_ops.router, series_ops.router, v3_cluster_cognition.router, v3_viral_factory.router, wave3_ops.router):
        app.include_router(r)
    app.dependency_overrides[dbm.get_db] = lambda: (yield from _session_gen(Session))
    yield TestClient(app), Session, tmp_path
    ai_client.clear_cooldown()
    scheduling._thermal_latched.clear()


def _session_gen(Session):
    with Session() as db:
        yield db


def _store_asset(db, project_id: str, data: bytes, name: str, mime: str = "video/mp4", source: dict[str, Any] | None = None) -> AssetModel:
    _, size, sha = storage_gc.configured_vault().store_bytes(data)
    a = AssetModel(project_id=project_id, sha256=sha, size=size, mime=mime, media_info={"bytes": size, "duration_s": 3.0}, source=source or {"origin": "test"}, immutable=True, original_name=name)
    db.add(a)
    db.flush()
    return a


def test_s2a_hypit_authority_materialize_cow_fork_and_series_subtask(ctx):
    client, Session, tmp_path = ctx
    svml_dir = tmp_path / "data" / "variants" / "plan-s2" / "v001"
    (svml_dir / ".hypit" / "runtimes" / "local" / "results" / "bld_001").mkdir(parents=True)
    svml_body = '<?svml using="@hypit/html-video@1" using="@hypit/caption-fine@1"?>\n<film id="v001"/>\n'
    (svml_dir / "v001.svml").write_text(svml_body, encoding="utf-8")
    (svml_dir / "v001.svrun").write_text('<svrun version="1"><author source="./v001.svml"/></svrun>\n', encoding="utf-8")

    with Session() as db:
        src = production.create_project(db, "爆款主变体", "测试", settings={"hypit": {"svml_folder": svml_dir.as_posix()}})
        sibling = production.create_project(db, "兄弟变体", "测试")
        shared_asset = _store_asset(db, src.id, b"SHARED-VIDEO-BYTES-0001", "shared_shot.mp4")
        unique_asset = _store_asset(db, src.id, b"UNIQUE-VIDEO-BYTES-0002", "unique_shot.mp4")
        film_asset = _store_asset(db, src.id, b"RENDERED-FILM-BYTES-0003", "final.mp4")
        src.settings = {**(src.settings or {}), "film": {"asset_id": film_asset.id, "sha256": film_asset.sha256}}
        j_shared = JobModel(project_id=src.id, kind="video.generate", idempotency_key="hypit-shared-1", params={"prompt": "开场镜头", "duration_s": 3.0}, outputs=[shared_asset.id], state="succeeded")
        j_unique = JobModel(project_id=src.id, kind="video.generate", idempotency_key="hypit-unique-2", params={"prompt": "反转镜头", "duration_s": 4.0}, outputs=[unique_asset.id], state="succeeded")
        db.add_all([j_shared, j_unique])
        db.flush()
        sib_shot = ShotModel(project_id=sibling.id, scene_id="s1", order_index=1, title="兄弟共用镜", ref_asset_ids=[shared_asset.id], preview_url=f"/api/v1/assets/{shared_asset.id}/content")
        locked_shot = ShotModel(project_id=src.id, scene_id="s0", order_index=1, title="锁定镜", prompt="不可改", locked=True, camera={"hypit_op_id": "op-locked"})
        db.add_all([sib_shot, locked_shot])
        db.flush()
        sib_take = TakeModel(shot_id=sib_shot.id, job_id=j_shared.id, output_asset_ids=[shared_asset.id])
        db.add(sib_take)
        db.flush()
        sib_shot.selected_take_id = sib_take.id
        db.commit()
        src_id, sib_id, shared_aid, locked_sid = src.id, sibling.id, shared_asset.id, locked_shot.id
        j_shared_id, j_unique_id = j_shared.id, j_unique.id

    manifest = {"format": "hypit.build-result@1", "id": "bld_001", "operations": [{"operation": "op-locked", "receipt": {"id": j_shared_id}}, {"operation": "op-1", "receipt": {"id": j_shared_id}}, {"operation": "op-2", "receipt": {"id": j_unique_id}}]}
    (svml_dir / ".hypit" / "runtimes" / "local" / "results" / "bld_001" / "result.json").write_text(json.dumps(manifest), encoding="utf-8")

    auth = client.get(f"/api/v1/projects/{src_id}/hypit-authority").json()
    assert auth["editing_authority"] == "hypit_program" and auth["authority"] == "hypit" and auth["is_hypit_native"] is True
    assert auth["has_native_effects"] is True and auth["has_native_motion"] is True and auth["has_native_captions"] is True and "v001.svml" in auth["svml_files"]

    mat = client.post(f"/api/v1/projects/{src_id}/hypit/materialize", json={"read_only": True}).json()
    assert mat["editing_authority"] == "hypit_program" and mat["materialized"] is True and mat["materialized_shots"] == 2
    assert "@hypit/html-video" in mat["preserved_native_effects"] and any(r["job_id"] == j_shared_id and r["shared"] is True for r in mat["receipt_links"])
    with Session() as db:
        assert db.get(ShotModel, locked_sid).prompt == "不可改" and db.get(ShotModel, locked_sid).locked is True

    fork = client.post(f"/api/v1/projects/{src_id}/hypit/fork-openreel", json={"title": "精剪版"}).json()
    derived_id = fork["derived_project_id"]
    assert fork["source_project_id"] == src_id and fork["editing_authority"] == "openreel_timeline" and fork["authority"] == "derived_openreel" and fork["copy_on_write"] is True
    assert "@hypit/html-video" in fork["preserved_rendered_effects"]
    cow_shared = next(c for c in fork["copied_assets"] if c["old_asset_id"] == shared_aid)
    assert cow_shared["new_asset_id"] != shared_aid and cow_shared["sha256"] == hashlib.sha256(b"SHARED-VIDEO-BYTES-0001").hexdigest()

    # P0-A & P0-B: derived OpenReel, regular non-Hypit OpenReel & native projects reject /hypit/materialize with 409 and distinguish authority aliases
    d_auth = client.get(f"/api/v1/projects/{derived_id}/hypit-authority").json()
    assert d_auth["editing_authority"] == "openreel_timeline" and d_auth["authority"] == "derived_openreel" and d_auth["is_derived"] is True
    r_mat_derived = client.post(f"/api/v1/projects/{derived_id}/hypit/materialize", json={"read_only": True})
    assert r_mat_derived.status_code == 409 and r_mat_derived.json()["detail"]["code"] == "not_hypit_authority"
    with Session() as db:
        assert db.get(production.ProjectModel, derived_id).timeline_data.get("read_only") is False
        reg_or = production.create_project(db, "普通OpenReel", "非派生")
        reg_or.timeline_data = {"editor": {"version": 1, "tracks": ["V1"]}}
        plain = production.create_project(db, "普通时间线", "非Hypit")
        db.commit()
        reg_or_id, plain_id = reg_or.id, plain.id
    reg_auth = client.get(f"/api/v1/projects/{reg_or_id}/hypit-authority").json()
    assert reg_auth["editing_authority"] == "openreel_timeline" and reg_auth["authority"] == "openreel" and reg_auth["is_derived"] is False
    assert client.get(f"/api/v1/projects/{reg_or_id}/hypit/svml").json()["authority"] == "openreel"
    assert client.post(f"/api/v1/projects/{reg_or_id}/hypit/materialize", json={"read_only": True}).status_code == 409
    assert client.post(f"/api/v1/projects/{plain_id}/hypit/materialize", json={"read_only": True}).status_code == 409
    with Session() as db:
        assert db.get(production.ProjectModel, reg_or_id).timeline_data == {"editor": {"version": 1, "tracks": ["V1"]}}

    # Replace media on derived shot and prove source SVML & sibling shared asset remain 100% untouched
    with Session() as db:
        replacement = _store_asset(db, derived_id, b"REPLACED-DERIVED-BYTES", "new.mp4")
        derived_shots = list(db.scalars(select(ShotModel).where(ShotModel.project_id == derived_id).order_by(ShotModel.order_index)))
        target_shot = next(s for s in derived_shots if cow_shared["new_asset_id"] in (s.ref_asset_ids or []))
        edge = db.scalar(select(AssetDependencyModel).where(AssetDependencyModel.upstream_asset_id == shared_aid, AssetDependencyModel.downstream_asset_id == cow_shared["new_asset_id"]))
        assert edge is not None and edge.relation == "hypit_cow_fork"
        db.commit()
        rep_id, d_shot_id = replacement.id, target_shot.id

    assert client.post(f"/api/v1/projects/{derived_id}/shots/{d_shot_id}/media", json={"asset_id": rep_id}).status_code == 200
    assert client.get(f"/api/v1/projects/{src_id}/hypit-authority").json()["editing_authority"] == "hypit_program"
    svml = client.get(f"/api/v1/projects/{src_id}/hypit/svml").json()
    assert svml["files"]["v001.svml"] == svml_body and any(f["name"] == "v001.svml" for f in svml["file_list"])
    with Session() as db:
        assert not (db.get(AssetModel, shared_aid).source or {}).get("stale")
        sib_s = db.scalar(select(ShotModel).where(ShotModel.project_id == sib_id))
        assert sib_s.ref_asset_ids == [shared_aid]
        # Verify series sub-task support in variants.launch()
        series = SeriesModel(title="多集Hypit测试")
        db.add(series)
        db.flush()
        ep = production.create_project(db, "第2集变体", "分集子任务")
        run = variants.launch(db, "plan-s2", ep, "v001", "prun-1", "http://127.0.0.1:8000", series_id=series.id, episode_number=2)
        assert ep.series_id == series.id and ep.episode_number == 2 and run.inputs["series_id"] == series.id and run.inputs["episode_number"] == 2
        assert ep.settings["hypit"]["editing_authority"] == "hypit_program"


def test_s2a_reference_compare_and_element_action_lock_and_revocation(ctx):
    client, Session, _ = ctx
    with Session() as db:
        proj = production.create_project(db, "原片对照测试", "测试")
        ref_a = _store_asset(db, proj.id, b"ORIG-REF-VIDEO", "orig.mp4")
        gen_a = _store_asset(db, proj.id, b"GEN-SHOT-VIDEO", "gen.mp4")
        ref = ReferenceModel(project_id=proj.id, source_asset_id=ref_a.id, permission="licensed", immutable_source_hash=ref_a.sha256, analysis_data={"title": "参考原片", "analysis": {"timebase": "ms", "shots": [{"shot_id": "s1", "start_tick": 0, "end_tick": 3500}]}})
        db.add(ref)
        db.flush()
        proj.settings = {**(proj.settings or {}), "reference_ids": [ref.id], "film": {"asset_id": gen_a.id}}
        shot = ShotModel(project_id=proj.id, scene_id="s1", order_index=1, title="镜1", preview_url=f"/api/v1/assets/{gen_a.id}/content")
        db.add(shot)
        db.commit()
        pid, rid, sid, ref_aid = proj.id, ref.id, shot.id, ref_a.id

    cmp1 = client.get(f"/api/v1/projects/{pid}/reference-compare").json()
    assert cmp1["can_display_original_pixels"] is True and cmp1["reference_asset_id"] == ref_aid and cmp1["reference_video_url"] == f"/api/v1/assets/{ref_aid}/content"
    assert cmp1["shots"][0]["reference_time_range"] == [0.0, 3.5] and cmp1["shots"][0]["element_action"] == "keep"

    assert client.patch(f"/api/v1/projects/{pid}/shots/{sid}/element-action", json={"action": "swap"}).json()["element_action"] == "swap"
    r_lock = client.patch(f"/api/v1/projects/{pid}/shots/{sid}/element-action", json={"action": "lock"}).json()
    assert r_lock["locked"] is True and r_lock["element_action"] == "lock"
    r_block = client.patch(f"/api/v1/projects/{pid}/shots/{sid}/element-action", json={"action": "keep"})
    assert r_block.status_code == 409 and r_block.json()["detail"]["code"] == "shot_locked"
    r_un = client.patch(f"/api/v1/projects/{pid}/shots/{sid}/element-action", json={"action": "keep", "force_unlock": True}).json()
    assert r_un["locked"] is False and r_un["element_action"] == "keep"

    assert client.post(f"/api/v3/references/{rid}/revoke", json={"scope": "stop_future_only", "reason": "权利人撤权"}).status_code == 200
    cmp2 = client.get(f"/api/v1/projects/{pid}/reference-compare").json()
    assert cmp2["can_display_original_pixels"] is False and cmp2["revoked"] is True and cmp2["reference_asset_id"] is None and cmp2["reference_video_url"] is None

    # P0-C: missing/purged source_asset_id hides pixels; revoking sibling reference on same asset hides pixels across projects
    with Session() as db:
        p_nomedia = production.create_project(db, "无原片参考", "测试")
        r_nomedia = ReferenceModel(project_id=p_nomedia.id, source_asset_id=None, permission="licensed", immutable_source_hash="0" * 64, analysis_data={"title": "已清理原片"})
        db.add(r_nomedia)
        db.flush()
        p_nomedia.settings = {**(p_nomedia.settings or {}), "reference_ids": [r_nomedia.id]}

        p_sib_a = production.create_project(db, "同源项目A", "测试")
        p_sib_b = production.create_project(db, "同源项目B", "测试")
        shared_ref_asset = _store_asset(db, p_sib_a.id, b"SHARED-REF-RAW-BYTES", "shared_ref.mp4")
        ref_a = ReferenceModel(project_id=p_sib_a.id, source_asset_id=shared_ref_asset.id, permission="licensed", immutable_source_hash=shared_ref_asset.sha256, analysis_data={"title": "参考A"})
        ref_b = ReferenceModel(project_id=p_sib_b.id, source_asset_id=shared_ref_asset.id, permission="revoked", immutable_source_hash=shared_ref_asset.sha256, analysis_data={"title": "参考B", "rights_record": {"permission": "revoked", "revoked": True, "rights_scope": []}})
        db.add_all([ref_a, ref_b])
        db.flush()
        p_sib_a.settings = {**(p_sib_a.settings or {}), "reference_ids": [ref_a.id]}
        db.commit()
        p_nomedia_id, p_sib_a_id = p_nomedia.id, p_sib_a.id

    cmp_nomedia = client.get(f"/api/v1/projects/{p_nomedia_id}/reference-compare").json()
    assert cmp_nomedia["can_display_original_pixels"] is False and cmp_nomedia["reference_video_url"] is None and cmp_nomedia["rights_notice"]
    cmp_sib = client.get(f"/api/v1/projects/{p_sib_a_id}/reference-compare").json()
    assert cmp_sib["can_display_original_pixels"] is False and cmp_sib["revoked"] is True and cmp_sib["reference_asset_id"] is None and cmp_sib["reference_video_url"] is None


def test_s2a_x01_03_deadline_scheduling_and_prefetch(ctx):
    client, Session, _ = ctx
    now = datetime.now(UTC)
    with Session() as db:
        proj_ok = production.create_project(db, "截止期调度", "测试")
        proj_cap = production.create_project(db, "超预算项目", "测试", settings={"budget_cap": {"max_cost": 1.0}})
        a_past = _store_asset(db, proj_ok.id, b"ASSET-PAST", "past.png", mime="image/png")
        a_soon = _store_asset(db, proj_ok.id, b"ASSET-SOON", "soon.png", mime="image/png")
        a_late = _store_asset(db, proj_ok.id, b"ASSET-LATE", "late.png", mime="image/png")
        a_other = _store_asset(db, proj_cap.id, b"ASSET-OTHER", "other.png", mime="image/png")
        w = WorkerModel(id="w-s2-vid", pool="video", gpu_uuid="gpu-s2-16g", gpu_name="Test Card 16GB", vram_bytes=16 << 30, health="online", last_seen=now, capability_manifest={"schema_version": "1.0.0"})
        db.add(w)
        for m in ("m-none", "m-soon", "m-past", "m-cap"):
            db.add(QualificationModel(device_uuid="gpu-s2-16g", pool="video", task_type="video.generate", model_lock=m, workflow_sha="default", evidence_hash="e" * 64, enabled=True, expiry=now + timedelta(days=1)))
        j_none = JobModel(project_id=proj_ok.id, kind="video.generate", model_ids=["m-none"], input_assets=[a_late.id], params={}, budget={}, state="queued", idempotency_key="dl-none", events=[])
        j_soon = JobModel(project_id=proj_ok.id, kind="video.generate", model_ids=["m-soon"], input_assets=[a_soon.id], params={}, budget={"deadline_at": (now + timedelta(hours=2)).isoformat()}, state="queued", idempotency_key="dl-soon", events=[])
        j_past = JobModel(project_id=proj_ok.id, kind="video.generate", model_ids=["m-past"], input_assets=[a_past.id], params={}, budget={"deadline_at": (now - timedelta(minutes=5)).isoformat()}, state="queued", idempotency_key="dl-past", events=[])
        j_cap = JobModel(project_id=proj_cap.id, kind="video.generate", model_ids=["m-cap"], input_assets=[a_other.id], params={}, budget={"deadline_at": (now - timedelta(minutes=30)).isoformat(), "estimated_cost": 5.0}, state="queued", idempotency_key="dl-cap", events=[])
        db.add_all([j_none, j_soon, j_past, j_cap])
        db.commit()
        assert scheduling.next_queue(db, w, 0, None) == scheduling.queue_of(j_past)
        pref = storage_gc.plan_input_prefetch(db, w, limit=2)
        assert pref["asset_ids"] == [a_past.id, a_soon.id] and pref["concurrency"] >= 1 and pref["max_mbps"] > 0
        j_past_id, a_past_id, a_soon_id, a_late_id, a_other_id = j_past.id, a_past.id, a_soon.id, a_late.id, a_other.id

    client.app.dependency_overrides[core_v1.paired_worker] = lambda: "w-s2-vid"
    hb = client.post("/api/v1/workers/w-s2-vid/heartbeat", json={"version": "1.4.0", "metrics": {"cpu": 10.0, "ram": 30.0}}).json()
    assert hb["prefetch_asset_ids"] == [a_past_id, a_soon_id]
    # P1-1: lease with cache_keys=[a_soon_id] plans the 3rd asset (a_late_id) and persists prefetch_allowlist so worker download returns 200 (not 403)
    lease = client.post("/api/v1/workers/w-s2-vid/lease", json={"job_id": j_past_id, "cache_keys": [a_soon_id]}).json()
    assert a_past_id not in lease["prefetch_asset_ids"] and a_soon_id not in lease["prefetch_asset_ids"] and a_late_id in lease["prefetch_asset_ids"]
    hdr = {"x-test-worker-id": "w-s2-vid"}
    assert client.get(f"/api/v1/assets/{a_late_id}/content", headers=hdr).status_code == 200
    assert client.get(f"/api/v1/assets/{a_other_id}/content", headers=hdr).status_code == 403


def test_s2a_a18_thermal_hysteresis_and_audit06_ai_readiness(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _ = ctx
    now = datetime.now(UTC)
    with Session() as db:
        proj = production.create_project(db, "温控与AI就绪", "测试")
        w = WorkerModel(id="w-therm", pool="video", gpu_uuid="gpu-therm", gpu_name="Test Thermal GPU", vram_bytes=16 << 30, health="online", last_seen=now, capability_manifest={"schema_version": "1.0.0"})
        db.add(w)
        db.add(QualificationModel(device_uuid="gpu-therm", pool="video", task_type="video.generate", model_lock="default", workflow_sha="default", evidence_hash="f" * 64, enabled=True, expiry=now + timedelta(days=1)))
        job = JobModel(project_id=proj.id, kind="video.generate", model_ids=["default"], params={}, budget={}, state="queued", idempotency_key="therm-1", events=[])
        db.add(job)
        db.commit()
        pid, jid = proj.id, job.id

    client.app.dependency_overrides[core_v1.paired_worker] = lambda: "w-therm"
    hb_hot = client.post("/api/v1/workers/w-therm/heartbeat", json={"version": "1.4.0", "metrics": {"heat": 85.0, "watts": 240.0, "cpu": 40.0, "ram": 55.0}}).json()
    assert hb_hot["throttle_reason"] and "85" in hb_hot["throttle_reason"]
    assert client.post("/api/v1/workers/w-therm/lease", json={"job_id": jid}).status_code == 409
    hb_mid = client.post("/api/v1/workers/w-therm/heartbeat", json={"version": "1.4.0", "metrics": {"heat": 78.0}}).json()
    assert hb_mid["throttle_reason"] and client.post("/api/v1/workers/w-therm/lease", json={"job_id": jid}).status_code == 409
    hb_cool = client.post("/api/v1/workers/w-therm/heartbeat", json={"version": "1.4.0", "metrics": {"heat": 73.0}}).json()
    assert hb_cool["throttle_reason"] is None and client.post("/api/v1/workers/w-therm/lease", json={"job_id": jid}).status_code == 200
    cl = next(x for x in client.get("/api/v1/cluster").json()["workers"] if x["id"] == "w-therm")
    assert cl["metrics"]["heat"] == 73.0

    # 审06: configured AI CLI + egress consent auto-proceeds without stalling in manual handoff; unconfigured enters handoff
    assert client.put(f"/api/v1/projects/{pid}/egress-consent", json={"allow_external": True, "mode": "text_and_keyframes", "approved_providers": ["claude"]}).status_code == 200
    monkeypatch.setattr(shutil, "which", lambda exe: f"/usr/bin/{exe}" if exe == "claude" else None)
    t_auto = client.post("/api/v3/cognition/tasks", json={"project_id": pid, "role": "director.plan"}).json()
    assert t_auto["route"] == "official_cli" and t_auto["state"] == "READY_FOR_CLI"
    r_auto = client.post(f"/api/v3/cognition/sessions/{pid}/route", json={"role": "director.plan"}).json()
    assert r_auto["route"] == "external_authorized_pool" and r_auto["provider_id"] == "claude"
    t_explicit = client.post("/api/v3/cognition/tasks", json={"project_id": pid, "role": "director.plan", "manual_handoff": True}).json()
    assert t_explicit["route"] == "manual_handoff" and t_explicit["state"] == "WAITING_MANUAL"

    monkeypatch.setattr(shutil, "which", lambda _exe: None)
    t_unconf = client.post("/api/v3/cognition/tasks", json={"project_id": pid, "role": "director.plan"}).json()
    assert t_unconf["route"] == "manual_handoff" and t_unconf["state"] == "WAITING_MANUAL"

    # P1-2: text_only project with attached input_asset_ids must NEVER bypass media egress via director_ready
    monkeypatch.setattr(shutil, "which", lambda exe: f"/usr/bin/{exe}" if exe == "claude" else None)
    with Session() as db:
        proj_to = production.create_project(db, "纯文本出境项目", "测试", settings={"egress_consent": {"allow_external": True, "mode": "text_only", "approved_providers": ["claude"], "approved_asset_ids": []}})
        db.commit()
        to_id = proj_to.id
        assert production.director_ready(proj_to, role="director.plan", asset_ids=["secret-vid-1"], strict_egress=True)["ready"] is False
    t_text_ok = client.post("/api/v3/cognition/tasks", json={"project_id": to_id, "role": "director.plan"}).json()
    assert t_text_ok["route"] == "official_cli" and t_text_ok["state"] == "READY_FOR_CLI"
    t_media_blk = client.post("/api/v3/cognition/tasks", json={"project_id": to_id, "role": "director.plan", "input_asset_ids": ["secret-vid-1"]}).json()
    assert t_media_blk["route"] == "manual_handoff" and t_media_blk["state"] == "WAITING_MANUAL" and "text_only" in t_media_blk["route_reason"]


@workflow.defn(name="NarralumeProduction", sandboxed=False)
class _QuickEpWorkflow:
    @workflow.run
    async def run(self, run_id: str, steps: list[dict[str, Any]]) -> str:
        return "SUCCEEDED"


def test_s2a_p0_d2_series_pilot_gate_persists_and_surfaces_takeover(ctx):
    client, Session, _ = ctx
    assert "update_series_waiting_state" in orchestrator_bridge.REQUIRED_SERIES_ACTIVITIES
    act_names = {getattr(getattr(fn, "__temporal_activity_definition", None), "name", None) for fn in series_activities.SERIES_ACTIVITIES}
    assert "update_series_waiting_state" in act_names

    with Session() as db:
        s = SeriesModel(title="试拍门控联调剧", story_bible={"production_run": {"workflow_id": "wf-pilot-1", "generation": 1, "state": "RUNNING"}})
        db.add(s)
        db.flush()
        ep1 = production.create_project(db, "第1集", "试拍", series_id=s.id, episode_number=1)
        ep2 = production.create_project(db, "第2集", "正片", series_id=s.id, episode_number=2)
        db.commit()
        sid, ep1_id, ep2_id = s.id, ep1.id, ep2.id

    async def _run() -> dict[str, Any]:
        @activity.defn(name="check_supply_readiness")
        async def _act_supply(_sid: str, _pol: dict[str, Any], active_n: int) -> dict[str, Any]:
            return {"ready": active_n < 1, "reason": None if active_n < 1 else "WAITING_CONCURRENCY_CAP"}

        @activity.defn(name="prepare_episode_run")
        async def _act_prep(_sid: str, pid: str, _pol: dict[str, Any], generation: int = 1) -> dict[str, Any]:
            num = 1 if pid == ep1_id else 2
            return {"skip": False, "already_completed": False, "episode_number": num, "run_id": f"r-{num}", "steps": [], "workflow_id": deterministic_episode_workflow_id(_sid, num, generation)}

        async with await WorkflowEnvironment.start_time_skipping() as env:
            async with Worker(
                env.client, task_queue="narralume-control",
                workflows=[SeriesProductionWorkflow, _QuickEpWorkflow],
                activities=[_act_supply, _act_prep, series_activities.update_series_waiting_state, series_activities.record_series_run_end],
                activity_executor=ThreadPoolExecutor(4),
            ):
                wf_id = f"series-pilot-{uuid.uuid4().hex[:8]}"
                handle = await env.client.start_workflow(
                    SeriesProductionWorkflow.run,
                    args=[{"series_id": sid, "batch_id": wf_id, "episode_project_ids": [ep1_id, ep2_id], "generation": 1, "policy": {"pilot_gate_after": 1, "backpressure_poll_seconds": 0.1}}],
                    id=wf_id, task_queue="narralume-control",
                )
                gate_snap: dict[str, Any] = {}
                for _ in range(60):
                    snap = client.get(f"/api/v1/series/{sid}/production-status").json()
                    if (snap.get("production_run") or {}).get("state") == "WAITING_GATE:pilot":
                        gate_snap = snap
                        break
                    await env.sleep(0.2)
                assert gate_snap, "production-status never surfaced WAITING_GATE:pilot"
                assert gate_snap["needs_human_takeover"] is True
                assert "WAITING_GATE:pilot" in gate_snap["waiting_reasons"]
                assert "WAITING_GATE:pilot" in gate_snap["takeover_reasons"]
                await handle.signal(SeriesProductionWorkflow.approve_gate, "pilot")
                return await asyncio.wait_for(handle.result(), timeout=30.0)

    summary = asyncio.run(_run())
    assert summary["state"] == "SUCCEEDED" and len(summary["completed_ids"]) == 2
    after = client.get(f"/api/v1/series/{sid}/production-status").json()
    assert after["production_run"]["state"] == "SUCCEEDED" and "WAITING_GATE:pilot" not in after["waiting_reasons"] and "WAITING_GATE:pilot" not in after["takeover_reasons"]
