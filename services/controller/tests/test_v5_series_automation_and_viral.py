"""V5 Series Continuous Automation, SQLite CAS Continuity, Native Temporal 50-Ep Mechanism, Scoped AI Pool & Viral L1-L3 Tests."""
from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def v5_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NARRALUME_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("NARRALUME_OFFLINE_MODE", "true")
    monkeypatch.setenv("NARRALUME_TEST_MODE", "1")
    from narralume_controller.config import settings
    from narralume_controller.db import Base, engine
    from narralume_controller.main import app

    settings.data_dir = str(tmp_path / "data")
    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    with TestClient(app) as client:
        yield client


def test_v5_continuity_intra_episode_and_optimistic_cas_conflict(v5_client: TestClient):
    ser = v5_client.post("/api/v1/series", json={"title": "长剧连续性测试", "logline": "双线悬疑", "genre": "short_drama"}).json()
    sid = ser["id"]
    # Create episode-level costume & intra-episode injury (effective from Ep 2, order_index >= 3)
    c1 = v5_client.post(
        f"/api/v1/series/{sid}/continuity",
        json={"entity_type": "costume", "entity_id": "林川", "state_kind": "outfit", "effective_from_ep": 1, "effective_to_ep": 5, "payload": {"note": "黑色长风衣"}},
    )
    assert c1.status_code == 200, c1.text
    e1 = c1.json()
    assert e1["version"] == 1

    c2 = v5_client.post(
        f"/api/v1/series/{sid}/continuity",
        json={"entity_type": "character_state", "entity_id": "林川", "state_kind": "injury", "effective_from_ep": 2, "effective_from_scene_id": "scene-02", "effective_order_index": 3, "payload": {"note": "右臂缠绷带"}},
    )
    assert c2.status_code == 200, c2.text

    # Query Ep 2 shot order_index=1 -> only costume active; order_index=4 -> both costume & injury active!
    from adapters.series_continuity import query_effective_continuity_entries
    from narralume_controller.db import SessionLocal

    with SessionLocal() as db:
        early = query_effective_continuity_entries(db, sid, 2, scene_id="scene-01", order_index=1)
        late = query_effective_continuity_entries(db, sid, 2, scene_id="scene-02", order_index=4)
        assert [x.state_kind for x in early] == ["outfit"]
        assert set(x.state_kind for x in late) == {"outfit", "injury"}

    # Optimistic CAS: update v1 -> v2 succeeds; stale v1 write MUST fail with HTTP 409 (zero silent overwrite!)
    ok_u = v5_client.post(
        f"/api/v1/series/{sid}/continuity",
        json={"entry_id": e1["id"], "expected_version": 1, "entity_type": "costume", "entity_id": "林川", "effective_from_ep": 1, "payload": {"note": "深灰风衣"}, "locked": True},
    )
    assert ok_u.status_code == 200 and ok_u.json()["version"] == 2

    stale_u = v5_client.post(
        f"/api/v1/series/{sid}/continuity",
        json={"entry_id": e1["id"], "expected_version": 1, "entity_type": "costume", "entity_id": "林川", "effective_from_ep": 1, "payload": {"note": "旧覆盖"}, "force_unlock": True},
    )
    assert stale_u.status_code == 409

    # Locked entry rejects non-force update with HTTP 423
    locked_u = v5_client.post(
        f"/api/v1/series/{sid}/continuity",
        json={"entry_id": e1["id"], "expected_version": 2, "entity_type": "costume", "entity_id": "林川", "effective_from_ep": 1, "payload": {"note": "未解锁写入"}},
    )
    assert locked_u.status_code == 423


def test_v5_strategies_catalog_and_three_gpu_scheduling_modes(v5_client: TestClient):
    cat = v5_client.get("/api/v1/automation/strategies")
    assert cat.status_code == 200
    data = cat.json()
    assert len(data["commercial_recipes"]) >= 5
    assert len(data["scheduling_strategies"]) >= 3
    assert "quality_tiers" in data and "delivery_modes" in data

    # Register 6 simulated 16GB video GPUs & compare 3 scheduling admission strategies
    for i in range(6):
        v5_client.post("/api/v1/workers/register", json={"worker_id": f"gpu50-{i+1}", "hardware": {"pool": "video", "gpu_uuid": f"GPU-50-{i+1}", "gpu_name": "RTX 5070 Ti 16GB", "vram_bytes": 16 * 1024**3}})

    from adapters.temporal_activities import admit_series_wave_sync

    pending = [f"ep-{i:02d}" for i in range(1, 51)]
    r1 = admit_series_wave_sync({"series_id": "s1", "pending_project_ids": pending, "inflight_project_ids": [], "strategy": {"scheduling_strategy": "current_ep_model_affinity"}})
    r2 = admit_series_wave_sync({"series_id": "s1", "pending_project_ids": pending, "inflight_project_ids": [], "strategy": {"scheduling_strategy": "cross_ep_model_affinity"}})
    r3 = admit_series_wave_sync({"series_id": "s1", "pending_project_ids": pending, "inflight_project_ids": [], "strategy": {"scheduling_strategy": "dynamic_multi_series"}})
    assert len(r1["admitted_project_ids"]) == 2
    assert len(r2["admitted_project_ids"]) >= 3
    assert len(r3["admitted_project_ids"]) == 6


def test_v5_real_temporal_50_episode_series_and_pilot_gate_signal():
    """Mechanism test (NOT a claim of 50 real GPU MP4s): proves NarralumeSeriesWorkflow orchestrates all 50 eps cleanly via real Temporal SDK."""
    from temporalio import activity
    from temporalio.testing import WorkflowEnvironment
    from temporalio.worker import Worker
    from adapters.temporal_workflows import NarralumeEpisodeWorkflow, NarralumeSeriesWorkflow, SeriesWorkflowInput

    dispatched_eps: list[str] = []

    @activity.defn(name="narralume_episode_prepare_dispatch")
    async def _act_prep(inp: Any) -> dict[str, Any]:
        pid = inp["project_id"] if isinstance(inp, dict) else inp.project_id
        dispatched_eps.append(pid)
        return {"project_id": pid, "run_id": f"run-{pid}", "state": "SUCCEEDED"}

    @activity.defn(name="narralume_episode_check_status")
    async def _act_chk(ref: str) -> dict[str, Any]:
        return {"terminal": True, "state": "SUCCEEDED", "run_id": ref}

    @activity.defn(name="narralume_episode_cancel_run")
    async def _act_cancel(run_id: str) -> dict[str, Any]:
        return {"cancelled": True}

    @activity.defn(name="narralume_episode_finalize")
    async def _act_fin(payload: dict[str, Any]) -> dict[str, Any]:
        return {"project_id": payload["project_id"], "state": "SUCCEEDED"}

    @activity.defn(name="narralume_series_admit_wave")
    async def _act_admit(payload: dict[str, Any]) -> dict[str, Any]:
        pend = list(payload.get("pending_project_ids") or [])
        infl = list(payload.get("inflight_project_ids") or [])
        plim = int(payload.get("pilot_limit") or 0)
        done_c = int(payload.get("completed_count") or 0)
        cap = max(0, plim - done_c - len(infl)) if plim > 0 else max(0, 10 - len(infl))
        return {"admitted_project_ids": pend[:cap]}

    @activity.defn(name="narralume_queue_project_status")
    async def _act_proj(payload: dict[str, Any]) -> dict[str, Any]:
        return {"updated": True}

    async def _run_50_eps() -> dict[str, Any]:
        from adapters.orchestrator_bridge import _find_bundled_temporal_cli

        async with await WorkflowEnvironment.start_local(dev_server_existing_path=_find_bundled_temporal_cli(), dev_server_log_level="error") as env:
            async with Worker(
                env.client,
                task_queue="test-50ep-q",
                workflows=[NarralumeSeriesWorkflow, NarralumeEpisodeWorkflow],
                activities=[_act_prep, _act_chk, _act_cancel, _act_fin, _act_admit, _act_proj],
            ):
                ep_ids = [f"ep-{i:02d}" for i in range(1, 51)]
                handle = await env.client.start_workflow(
                    NarralumeSeriesWorkflow.run,
                    SeriesWorkflowInput(series_id="ser-50", project_ids=ep_ids, strategy={"verification_gate": "first_episode_pilot"}),
                    id="test-series-50-ep",
                    task_queue="test-50ep-q",
                )
                # Wait until pilot Ep 1 finishes & workflow pauses at WAITING_GATE
                for _ in range(80):
                    prog = await handle.query("progress")
                    if prog.get("phase") == "WAITING_GATE":
                        break
                    await asyncio.sleep(0.1)
                prog_gate = await handle.query("progress")
                assert prog_gate["phase"] == "WAITING_GATE" and len(prog_gate["completed"]) == 1
                # Approve pilot via native Temporal Signal -> scales automatically through remaining 49 episodes!
                await handle.signal("approve_pilot")
                return await handle.result()

    res = asyncio.run(_run_50_eps())
    assert res["state"] == "SUCCEEDED"
    assert len(res["completed"]) == 50
    assert len(dispatched_eps) == 50


def test_v5_production_temporal_ops_and_sqlite_hot_backup(v5_client: TestClient, tmp_path: Path):
    # Ensure a real business DB file exists under data_dir so hot backup test verifies SQLite .backup()
    from narralume_controller.config import settings
    import sqlite3

    db_file = settings.resolved_data_dir() / "narralume.db"
    db_file.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(str(db_file)) as conn:
        conn.execute("CREATE TABLE IF NOT EXISTS probe (id INTEGER PRIMARY KEY)")
        conn.execute("INSERT INTO probe VALUES (1)")
        conn.commit()

    ops = v5_client.get("/api/v1/system/temporal-ops")
    assert ops.status_code == 200
    body = ops.json()
    assert "health" in body and "consistency_audit" in body and "config" in body

    bak = v5_client.post("/api/v1/system/temporal-ops/action", json={"action": "backup_business_sqlite"})
    assert bak.status_code == 200, bak.text
    assert Path(bak.json()["backup_path"]).is_file()


def test_v5_docx_multi_episode_script_ingest_and_no_fake_draft_gate(v5_client: TestClient, tmp_path: Path):
    import docx

    ser = v5_client.post("/api/v1/series", json={"title": "十五集长剧导入", "logline": "测试原文保留", "genre": "short_drama"}).json()
    sid = ser["id"]
    doc = docx.Document()
    for i in range(1, 16):
        doc.add_heading(f"第{i}集：雨夜追踪{i}", level=1)
        doc.add_paragraph(f"场次 1-1 内景 码头 夜")
        doc.add_paragraph(f"林川：第{i}集核心台词绝不能被截断或改写。")
    fp = tmp_path / "fifteen_eps.docx"
    doc.save(str(fp))

    with fp.open("rb") as f:
        resp = v5_client.post(
            f"/api/v1/series/{sid}/ingest-script",
            data={"create_episode_projects": "true", "preserve_original_verbatim": "true"},
            files={"file": ("fifteen_eps.docx", f, "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
        )
    assert resp.status_code == 200, resp.text
    rj = resp.json()
    assert rj["episode_count"] == 15
    assert len(rj["episodes_created_or_updated"]) == 15
    # Verify progressive planner NEVER fabricates fake script when offline!
    prog = v5_client.post(f"/api/v1/series/{sid}/progressive-plan", json={"stage": "series_bible", "target_episodes": 15})
    assert prog.status_code == 200, prog.text
    assert prog.json().get("handoff_required") is True or prog.json().get("status") == "WAITING_AI_BRAIN"


def test_v5_studio_production_queue_crud_and_projection(v5_client: TestClient):
    ser = v5_client.post("/api/v1/series", json={"title": "排产队列测试剧", "logline": "队列", "genre": "short_drama"}).json()
    enq = v5_client.post("/api/v1/studio/production-queue", json={"target_type": "series", "target_id": ser["id"], "title": ser["title"], "priority": 10, "authorization_receipt": "owner-ok-01", "strategy": {"recipe_id": "existing_script_direct"}})
    assert enq.status_code == 200, enq.text
    qid = enq.json()["id"]
    lst = v5_client.get("/api/v1/studio/production-queue").json()
    assert any(x["id"] == qid and x["authorization_receipt"] == "owner-ok-01" for x in lst["items"])
    canc = v5_client.delete(f"/api/v1/studio/production-queue/{qid}")
    assert canc.status_code == 200 and canc.json()["state"] == "CANCELLED"


def test_v5_viral_l1_l2_l3_coverage_foreshadow_backfill_and_auth_revocation(v5_client: TestClient, tmp_path: Path):
    proj = v5_client.post("/api/v1/projects", json={"title": "爆款三级授权测试", "prompt": "悬疑反转短剧"}).json()
    pid = proj["id"]

    # 1. Unlicensed public_reference MUST be rejected for full remake/download while allowed for metadata research
    from adapters.viral_series_breakdown import validate_reference_permission

    with pytest.raises(PermissionError):
        validate_reference_permission("public_reference", "download_media")
    with pytest.raises(PermissionError):
        validate_reference_permission("public_reference_abstract_only", "full_remake")
    assert validate_reference_permission("public_reference", "metadata_research")["allowed"] is True
    assert validate_reference_permission("licensed", "full_remake")["allowed"] is True

    # 2. Owned reference: analyze with authorized_full_remake + backfill-foreshadow + deepen without rerunning L1
    ref = v5_client.post("/api/v3/references", json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": {"title": "第1集原片"}}).json()
    rid = ref["reference_id"]
    anl = v5_client.post(f"/api/v3/references/{rid}/analyze", json={"requested_tracks": ["shots", "audio"], "goal_profile": "authorized_full_remake", "force_full_shot": True})
    assert anl.status_code == 200, anl.text
    anl_get = v5_client.get(f"/api/v3/references/{rid}/analysis")
    assert anl_get.status_code == 200
    assert "analysis_coverage" in anl_get.json()

    # Inject a visual clue into shot 1 and verify cross-episode backfill-foreshadow locates it
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ReferenceModel

    with SessionLocal() as db:
        rm = db.get(ReferenceModel, rid)
        ad = dict(rm.analysis_data or {})
        shots = list(ad.get("shots") or [{"shot_id": "s1", "index": 1, "duration_s": 3.0}])
        shots[0]["ocr_lines"] = ["红色U盘"]
        ad["shots"] = shots
        ad["visual_clue_index"] = {"props": [{"name": "红色U盘", "shots": [1]}], "characters": [], "scenes": [], "face_shots": [1], "shot_clues": {"1": ["红色U盘"]}}
        rm.analysis_data = ad
        db.commit()

    bf = v5_client.post("/api/v3/references/backfill-foreshadow", json={"reference_ids": [rid], "clue_keywords": ["红色U盘"], "deepen_now": False})
    assert bf.status_code == 200, bf.text
    assert bf.json().get("targets") and bf.json().get("matched_count", 0) >= 1

    # 3. Revoke authorization -> preserves existing historical analysis read while blocking future remake/deepen (HTTP 403)
    rev = v5_client.post(f"/api/v3/references/{rid}/revoke-authorization", json={"reason": "版权到期撤回"})
    assert rev.status_code == 200, rev.text
    hist_read = v5_client.get(f"/api/v3/references/{rid}/analysis")
    assert hist_read.status_code == 200 and hist_read.json().get("authorization_revoked") is True
    blocked_deepen = v5_client.post(f"/api/v3/references/{rid}/deepen", json={"shot_ids": ["s1"]})
    assert blocked_deepen.status_code == 403


def test_v5_fault_injection_missing_artifact_and_orphaned_lease_audit(v5_client: TestClient):
    """Ch. 3 fault-injection consistency check: detects missing disk artifacts & orphaned leased jobs on dead workers."""
    proj = v5_client.post("/api/v1/projects", json={"title": "故障注入一致性", "prompt": "断电恢复"}).json()
    pid = proj["id"]
    from adapters.temporal_facade import audit_startup_production_consistency
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import AssetModel, JobModel, WorkerModel

    with SessionLocal() as db:
        ghost_asset = AssetModel(project_id=pid, sha256="f" * 64, size=1234, mime="video/mp4", original_name="ghost.mp4")
        dead_w = WorkerModel(id="w-dead-5080", pool="video", gpu_uuid="GPU-DEAD", gpu_name="RTX 5080", health="offline")
        db.add_all([ghost_asset, dead_w])
        db.flush()
        j_ghost = JobModel(project_id=pid, kind="video.generate", input_digest="g1", state="succeeded", outputs=[ghost_asset.id], idempotency_key="fault-ghost-1")
        j_orphan = JobModel(project_id=pid, kind="video.generate", input_digest="o1", state="leased", worker_id="w-dead-5080", idempotency_key="fault-orphan-1")
        db.add_all([j_ghost, j_orphan])
        db.commit()

        rep = audit_startup_production_consistency(db)
        assert any(m["job_id"] == j_ghost.id for m in rep["missing_artifact_records"])
        assert j_orphan.id in rep["orphaned_leased_jobs"]


def test_v5_production_temporal_refuses_silent_dev_fallback(monkeypatch: pytest.MonkeyPatch):
    """Ch. 2 production rule: when allow_embedded_dev_fallback=False and not in test/dev mode, unreachable Temporal fails loud."""
    from adapters import orchestrator_bridge as ob

    mgr = ob._TemporalRuntimeManager()
    monkeypatch.delenv("PYTEST_CURRENT_TEST", raising=False)
    monkeypatch.delenv("NARRALUME_TEST_MODE", raising=False)
    monkeypatch.delenv("NARRALUME_ALLOW_TEMPORAL_DEV", raising=False)
    monkeypatch.setenv("TEMPORAL_ADDRESS", "127.0.0.1:59999")
    with pytest.raises(RuntimeError, match="禁止静默降级"):
        asyncio.run(mgr._serve_forever())


def test_v5_tiered_gpu_amd_3050_affinity_and_external_file_server_vault(v5_client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Verify 5080/5070Ti/5060Ti/3050/AMD RX 6700·6600 priority routing & independent file-server vault_dir vs local DB."""
    from adapters.asset_vault import AssetVault
    from adapters.cluster_ops import rank_candidates_for_worker
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, WorkerModel

    proj = v5_client.post("/api/v1/projects", json={"title": "多卡分层与独立文件库测试", "prompt": "测试"}).json()
    pid = proj["id"]

    with SessionLocal() as db:
        w5080 = WorkerModel(id="w-5080", pool="video", gpu_uuid="G-5080", gpu_name="NVIDIA GeForce RTX 5080 16GB", health="online")
        w5070 = WorkerModel(id="w-5070", pool="video", gpu_uuid="G-5070", gpu_name="NVIDIA GeForce RTX 5070 Ti 16GB", health="online", metrics={"last_model_id": "minimax-h3"})
        w5060 = WorkerModel(id="w-5060", pool="video", gpu_uuid="G-5060", gpu_name="NVIDIA GeForce RTX 5060 Ti 16GB", health="online")
        w3050 = WorkerModel(id="w-3050", pool="aux_cuda", gpu_uuid="G-3050", gpu_name="NVIDIA GeForce RTX 3050 8GB", health="online")
        wamd = WorkerModel(id="w-6700", pool="aux_amd", gpu_uuid="G-6700", gpu_name="AMD Radeon RX 6700", health="online")
        db.add_all([w5080, w5070, w5060, w3050, wamd])
        db.flush()

        j_hero = JobModel(project_id=pid, kind="video.generate", input_digest="a1", model_ids=["wan-2.2"], params={"frames": 81, "width": 1280, "height": 720}, idempotency_key="tier-hero")
        j_short = JobModel(project_id=pid, kind="video.generate", input_digest="a2", model_ids=["minimax-h3"], params={"frames": 33, "width": 832, "height": 480}, idempotency_key="tier-short")
        j_kf = JobModel(project_id=pid, kind="image.keyframe", input_digest="a3", model_ids=["flux"], params={"width": 1024, "height": 1024}, idempotency_key="tier-kf")
        j_tts = JobModel(project_id=pid, kind="audio.tts", input_digest="a4", idempotency_key="tier-tts")
        j_render = JobModel(project_id=pid, kind="render.final", input_digest="a5", idempotency_key="tier-render")
        db.add_all([j_hero, j_short, j_kf, j_tts, j_render])
        db.commit()

        # 5080 grabs heaviest hero video first; 5060 Ti grabs keyframe first; 5070 Ti prefers warm minimax-h3 model!
        assert rank_candidates_for_worker(db, w5080, [j_kf, j_short, j_hero])[0].id == j_hero.id
        assert rank_candidates_for_worker(db, w5060, [j_hero, j_short, j_kf])[0].id == j_kf.id
        assert rank_candidates_for_worker(db, w5070, [j_hero, j_short])[0].id == j_short.id
        # When AMD RX 6700 is online: 3050 prioritizes CUDA TTS & yields render.final; AMD grabs render.final first!
        assert rank_candidates_for_worker(db, w3050, [j_render, j_tts])[0].id == j_tts.id
        assert rank_candidates_for_worker(db, wamd, [j_tts, j_render])[0].id == j_render.id

    # Verify independent file-server vault_dir keeps DB & local thumbs on Master SSD while objects land on file server
    ext_vault = tmp_path / "lan_file_server_vault"
    monkeypatch.setenv("NARRALUME_VAULT_DIR", str(ext_vault))
    v = AssetVault()
    assert v.root.resolve() == ext_vault.resolve()
    assert v.thumbs_dir.resolve() != (ext_vault / "thumbs").resolve()

    sr_get = v5_client.get("/api/v1/system/storage-routing")
    assert sr_get.status_code == 200
    body = sr_get.json()
    assert body["storage"]["db_locked_local"] is True
    assert body["storage"]["is_external_vault"] is True
    assert len(body["hardware_affinity"]["profiles"]) >= 6
    assert any(m["profile_id"] == "amd_rx_vulkan_amf" for m in body["matched_workers"])

    sr_patch = v5_client.patch("/api/v1/system/storage-routing", json={"vault_dir": str(ext_vault), "keep_thumbs_local": True, "peer_yield_enabled": True})
    assert sr_patch.status_code == 200, sr_patch.text


