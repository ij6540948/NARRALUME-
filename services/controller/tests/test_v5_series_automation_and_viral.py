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

    bf = v5_client.post("/api/v3/references/backfill-foreshadow", json={"reference_ids": [rid], "clue_keywords": ["红色U盘"], "auto_deepen": False})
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
    assert sr_patch.json()["storage"]["env_override"] is True
    assert "local_existing_objects_count" in sr_patch.json()["storage"]


def test_v5_audit_remediation_prologue_continuity_gc_locked_finalize_duration_and_429(v5_client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Verify Builder 2 audit fixes: prologue dedup, include_drafts/scene filter, Thumbs.db GC, locked finalize, real duration_s, HTTP 429 & DAG cascade."""
    import os
    from adapters.asset_vault import AssetVault
    from adapters.cognition_router import ScopedAccountRateLimitedError
    from adapters.script_ingest_planner import extract_document_text, parse_multi_episode_document
    from adapters.series_continuity import append_episode_continuity_ledger, query_effective_continuity_entries
    from adapters.temporal_activities import admit_series_wave_sync, dag_eval_frontier_sync, query_studio_queue_next_sync
    from adapters.viral_series_breakdown import build_analysis_coverage, extract_visual_clue_index, validate_reference_permission
    from narralume_controller.config import settings
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ProjectModel, ReferenceModel, SeriesModel, StudioProductionQueueModel, WorkflowDefModel, WorkflowRunModel

    # 1. Prologue before 第1集 -> stored as preamble, produces ONLY 1 Episode 1 (NOT duplicate Ep 1!)
    script_with_prologue = "剧名：暗夜密码\n编剧：测试员\n人物表：林川、苏晴\n\n第1集：开场雨夜\n场次 1-1 内景 码头\n林川：一切从今夜开始。\n\n第2集：幕后黑手\n场次 2-1 外景 桥下\n苏晴：名单在他手里。\n"
    parsed = parse_multi_episode_document(script_with_prologue, default_title="暗夜密码")
    assert parsed["episode_count"] == 2
    assert [e["episode_number"] for e in parsed["episodes"]] == [1, 2]
    assert "暗夜密码" in parsed["preamble"] and "人物表" in parsed["preamble"]

    # Also verify .docx interleaved paragraph + table preserves exact document order
    import docx

    d_ord = docx.Document()
    d_ord.add_paragraph("第1集：表格顺序验证")
    tbl = d_ord.add_table(rows=1, cols=2)
    tbl.cell(0, 0).text, tbl.cell(0, 1).text = "场次1-1", "表格中间台词"
    d_ord.add_paragraph("尾部段落")
    docx_fp = tmp_path / "order.docx"
    d_ord.save(str(docx_fp))
    extracted_ord = extract_document_text("order.docx", docx_fp.read_bytes())
    assert extracted_ord.index("第1集：表格顺序验证") < extracted_ord.index("表格中间台词") < extracted_ord.index("尾部段落")

    # 2. Continuity: include_drafts=false without episode_number + intra-episode scene-01 no leak + partial lock preserves draft_state/source_origin
    ser_j = v5_client.post("/api/v1/series", json={"title": "审计连续性剧", "logline": "测试", "genre": "short_drama"}).json()
    sid = ser_j["id"]
    v5_client.post(f"/api/v1/series/{sid}/continuity", json={"entity_type": "costume", "entity_id": "林川", "state_kind": "outfit", "effective_from_ep": 1, "draft_state": "approved", "source_origin": "script_ingest", "payload": {"note": "黑风衣"}}).raise_for_status()
    dr = v5_client.post(f"/api/v1/series/{sid}/continuity", json={"entity_type": "prop_state", "entity_id": "U盘", "state_kind": "draft_prop", "effective_from_ep": 1, "draft_state": "draft", "source_origin": "ai_draft", "payload": {"note": "草稿线索"}}).json()
    v5_client.post(f"/api/v1/series/{sid}/continuity", json={"entity_type": "character_state", "entity_id": "林川", "state_kind": "injury", "effective_from_ep": 2, "effective_from_scene_id": "scene-02", "effective_order_index": 3, "payload": {"note": "左肩受伤"}}).raise_for_status()
    v5_client.post(f"/api/v1/series/{sid}/continuity", json={"entity_type": "costume", "entity_id": "归档旧项", "state_kind": "archived_item", "effective_from_ep": 1, "status": "archived", "payload": {"note": "已废弃"}}).raise_for_status()

    no_drafts = v5_client.get(f"/api/v1/series/{sid}/continuity?include_drafts=false").json()["items"]
    assert all(it["draft_state"] == "approved" and it["status"] == "active" for it in no_drafts)
    assert all(it["state_kind"] not in {"draft_prop", "archived_item"} for it in no_drafts)

    # Partial lock toggle MUST NOT overwrite draft_state="draft" or source_origin="ai_draft"
    v5_client.post(f"/api/v1/series/{sid}/continuity", json={"entry_id": dr["id"], "expected_version": 1, "entity_type": "prop_state", "entity_id": "U盘", "effective_from_ep": 1, "locked": True}).raise_for_status()
    all_items = v5_client.get(f"/api/v1/series/{sid}/continuity?include_drafts=true").json()["items"]
    dr_after = next(it for it in all_items if it["id"] == dr["id"])
    assert dr_after["locked"] is True and dr_after["draft_state"] == "draft" and dr_after["source_origin"] == "ai_draft"

    # Intra-episode scene-01 query with order_index=None MUST NOT leak scene-02 injury
    with SessionLocal() as db:
        sc1 = query_effective_continuity_entries(db, sid, 2, scene_id="scene-01", order_index=None)
        assert all(x.state_kind != "injury" for x in sc1)
        sc2 = query_effective_continuity_entries(db, sid, 2, scene_id="scene-02", order_index=None)
        assert any(x.state_kind == "injury" for x in sc2)

    # 3. Thumbs.db / desktop.ini / .DS_Store ignored by run_safe_gc (NEVER raises ValueError)
    vault = AssetVault(tmp_path / "gc_vault")
    _, _, orphan_sha = vault.store_bytes(b"orphan-blob-content")
    _, _, kept_sha = vault.store_bytes(b"kept-blob-content")
    (vault.objects_dir / "Thumbs.db").write_bytes(b"win-thumbs")
    (vault.objects_dir / orphan_sha[:2] / "desktop.ini").write_text("[.ShellClassInfo]", encoding="utf-8")
    gc_res = vault.run_safe_gc({kept_sha}, dry_run=False)
    assert gc_res["reclaimed_blobs_count"] == 1
    assert (vault.objects_dir / "Thumbs.db").is_file()
    assert vault.object_path(kept_sha).is_file()
    assert not vault.object_path(orphan_sha).is_file()

    # Unreachable explicit vault_dir raises RuntimeError VAULT_UNAVAILABLE (zero silent local fallback!)
    bad_vault = tmp_path / "blocker_file"
    bad_vault.write_text("not-a-dir", encoding="utf-8")
    monkeypatch.setenv("NARRALUME_VAULT_DIR", str(bad_vault / "sub"))
    with pytest.raises(RuntimeError, match="VAULT_UNAVAILABLE"):
        settings.resolved_vault_dir()
    monkeypatch.delenv("NARRALUME_VAULT_DIR", raising=False)

    # 4. Locked episode_summary does NOT crash append_episode_continuity_ledger (episode finalize)
    ep_proj = v5_client.post("/api/v1/projects", json={"title": "锁定总结单集", "prompt": "第1集剧情", "series_id": sid, "episode_number": 1}).json()
    with SessionLocal() as db:
        ser_m = db.get(SeriesModel, sid)
        ep_m = db.get(ProjectModel, ep_proj["id"])
        assert ser_m is not None and ep_m is not None
        first_ledger = append_episode_continuity_ledger(db, ser_m, ep_m, summary="初版总结")
        db.commit()
    v5_client.post(f"/api/v1/series/{sid}/continuity", json={"entry_id": first_ledger["entry_id"], "expected_version": 1, "entity_type": "episode_summary", "entity_id": ep_proj["id"], "effective_from_ep": 1, "locked": True}).raise_for_status()
    with SessionLocal() as db:
        ser_m = db.get(SeriesModel, sid)
        ep_m = db.get(ProjectModel, ep_proj["id"])
        assert ser_m is not None and ep_m is not None
        locked_res = append_episode_continuity_ledger(db, ser_m, ep_m, summary="尝试覆盖已锁定总结")
        assert locked_res["entry_id"] == first_ledger["entry_id"] and locked_res.get("locked_skipped") is True

    # 5. series-aggregate returns real non-zero duration_s (both via probe AND via tick/timebase fallback) + coverage L0 + 0-based shot index + public allowlist
    with SessionLocal() as db:
        r_probe = ReferenceModel(project_id=ep_proj["id"], permission="owned", immutable_source_hash="a" * 64, analysis_data={"media_observed": True, "timebase": "24/1", "probe": {"duration_s": 12.5}, "shots": [{"shot_id": "shot_001", "start_tick": 0, "end_tick": 300}], "track_status": {"shots": "COMPLETE"}})
        r_ticks = ReferenceModel(project_id=ep_proj["id"], permission="owned", immutable_source_hash="b" * 64, analysis_data={"media_observed": True, "timebase": "24/1", "origin_tick": 0, "end_tick": 144, "shots": [{"shot_id": "shot_001", "start_tick": 0, "end_tick": 144}], "track_status": {"shots": "COMPLETE"}})
        db.add_all([r_probe, r_ticks])
        db.commit()
        r_probe_id, r_ticks_id = r_probe.id, r_ticks.id

    agg = v5_client.post("/api/v3/references/series-aggregate", json={"project_id": ep_proj["id"], "reference_ids": [r_probe_id, r_ticks_id]}).json()
    assert agg["episodes"][0]["duration_s"] == 12.5
    assert agg["episodes"][1]["duration_s"] == 6.0
    assert agg["total_duration_s"] == 18.5
    assert build_analysis_coverage({"media_observed": False, "shots": []})["coverage_level"] == "L0_metadata_only"
    vci0 = extract_visual_clue_index({"shots": [{"index": 0, "start": 0.0, "end": 1.0}, {"index": 1, "start": 1.0, "end": 2.0}]})
    assert [c["shot_id"] for c in vci0["shot_clues"]] == ["shot_000", "shot_001"]
    with pytest.raises(PermissionError):
        validate_reference_permission("public_reference", "unknown_clone_action")

    # 6. ScopedAccountRateLimitedError -> HTTP 429 with retry_after_seconds
    import adapters.script_ingest_planner as sip

    def _boom_rl(*_a, **_kw):
        raise ScopedAccountRateLimitedError("rate limited", scope_key="anthropic_claude:acc1:default", vendor="anthropic_claude", account_id="acc1", retry_after_seconds=42)

    monkeypatch.setattr(sip, "invoke_cognition_json", _boom_rl)
    rl_resp = v5_client.post(f"/api/v1/series/{sid}/progressive-plan", json={"stage": "concepts", "target_episodes": 5})
    assert rl_resp.status_code == 429, rl_resp.text
    assert rl_resp.json()["detail"]["retry_after_seconds"] == 42

    # 7. DAG frontier cascades failed predecessor's downstream QUEUED nodes to SKIPPED & terminal=True + budget_cap + queue dedup
    with SessionLocal() as db:
        wfd = WorkflowDefModel(digest="d" * 64, schema_data={"nodes": [{"id": "n1", "kind": "noop"}, {"id": "n2", "kind": "noop"}], "edges": [{"from": "n1", "to": "n2"}]})
        db.add(wfd)
        db.flush()
        wfr = WorkflowRunModel(workflow_id=wfd.id, project_id=ep_proj["id"], state="RUNNING", outputs={"node_states": {"n1": "FAILED", "n2": "QUEUED"}})
        q_running = StudioProductionQueueModel(target_type="series", target_id=sid, title="已有运行", state="RUNNING", temporal_workflow_id="wf-already")
        db.add_all([wfr, q_running])
        db.commit()
        wfr_id = wfr.id
    ev = dag_eval_frontier_sync({"workflow_run_id": wfr_id})
    assert ev["terminal"] is True and ev["state"] == "FAILED"
    assert query_studio_queue_next_sync([])["item"] is None
    b_admit = admit_series_wave_sync({"series_id": sid, "pending_project_ids": ["p1", "p2", "p3"], "inflight_project_ids": [], "completed_count": 2, "budget_cap": {"max_episodes": 2}})
    assert b_admit["admitted_project_ids"] == [] and b_admit.get("budget_cap_reached") is True

    # 8. Windows gemini CLI uses stdin (never argv newline truncation)
    if os.name == "nt":
        import adapters.cognition_router as cr

        captured = {}

        def _fake_run(cmd, **kw):
            captured["cmd"] = cmd
            captured["input"] = kw.get("input")

            class _R:
                returncode, stdout, stderr = 0, '{"ok": true}', ""

            return _R()

        monkeypatch.setattr(cr.subprocess, "run", _fake_run)
        cr._run_official_cli("C:\\npm\\gemini.cmd", ["-p"], "SYS", "LINE1\nLINE2", 10.0)
        assert captured["input"] and "LINE1\nLINE2" in captured["input"]
        assert all("\n" not in str(a) for a in captured["cmd"])


def _upload_test_asset(client: TestClient, project_id: str, data: bytes, media_type: str, filename: str) -> dict[str, Any]:
    import hashlib

    sha = hashlib.sha256(data).hexdigest()
    up = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(data), "media_type": media_type, "filename": filename})
    assert up.status_code == 200, up.text
    uid = up.json()["upload_id"]
    chk = client.put(f"/api/v1/assets/uploads/{uid}/chunks/0", content=data, headers={"x-chunk-sha256": sha})
    assert chk.status_code == 200, chk.text
    com = client.post(f"/api/v1/assets/uploads/{uid}/commit", json={"sha256": sha, "project_id": project_id})
    assert com.status_code == 200, com.text
    return com.json()


def test_v5_supervisor_1_full_amd_api_register_qualify_job_lease_loop(v5_client: TestClient):
    """Supervisor Re-Audit #2 (Test 1): Full AMD RX 6700 API loop (register -> qualifications -> jobs -> lease)."""
    proj = v5_client.post("/api/v1/projects", json={"title": "AMD API 闭环验证", "prompt": "测试"}).json()
    pid = proj["id"]

    reg = v5_client.post(
        "/api/v1/workers/register",
        json={
            "worker_id": "w-amd-rx6700-e2e",
            "hardware": {
                "pool": "aux_amd",
                "gpu_uuid": "GPU-AMD-6700-E2E",
                "gpu_name": "AMD Radeon RX 6700 10GB",
                "vram_bytes": 10 * 1024**3,
            },
        },
    )
    assert reg.status_code == 200 and reg.json()["pool"] == "aux_amd"

    # Allowed AMD qualifications MUST return 200
    for task_type, model_lock in (
        ("render.final", "default"),
        ("media.proxy", "default"),
        ("enhance.video", "rife-ncnn-vulkan"),
    ):
        qr = v5_client.post(
            "/api/v3/cluster/qualifications",
            json={
                "device_uuid": "GPU-AMD-6700-E2E",
                "pool": "aux_amd",
                "task_type": task_type,
                "model_lock": model_lock,
                "evidence_hash": f"ev-{task_type}-{model_lock}",
            },
        )
        assert qr.status_code == 200, f"{task_type}/{model_lock} failed: {qr.text}"
        assert qr.json()["enabled"] is True

    # Forbidden AMD qualifications (video.generate & seedvr2) MUST be rejected with HTTP 422
    for bad_task, bad_model in (("video.generate", "wan-2.2-14b-nvfp4-lightx2v"), ("enhance.video", "seedvr2-3b-int8")):
        bad_qr = v5_client.post(
            "/api/v3/cluster/qualifications",
            json={
                "device_uuid": "GPU-AMD-6700-E2E",
                "pool": "aux_amd",
                "task_type": bad_task,
                "model_lock": bad_model,
                "evidence_hash": f"ev-bad-{bad_task}",
            },
        )
        assert bad_qr.status_code == 422, f"Expected 422 for {bad_task}/{bad_model}, got {bad_qr.status_code}: {bad_qr.text}"

    # Create a real render.final job via API and lease it on AMD RX 6700
    j_resp = v5_client.post(
        "/api/v1/jobs",
        json={"project_id": pid, "capability": "render.final", "model_selection": ["default"], "params": {"preset": "1080p_h264"}},
    )
    assert j_resp.status_code == 200, j_resp.text
    render_job = j_resp.json()
    assert render_job["state"] == "queued"

    lease_resp = v5_client.post("/api/v1/workers/w-amd-rx6700-e2e/lease", json={"free_resources": {"vram_gb": 10}})
    assert lease_resp.status_code == 200, lease_resp.text
    leased = lease_resp.json()
    assert leased is not None
    assert leased["job_id"] == render_job["id"]
    assert leased["worker_id"] == "w-amd-rx6700-e2e"


def test_v5_supervisor_2_full_warm_model_commit_heartbeat_lease_loop(v5_client: TestClient):
    """Supervisor Re-Audit #2 (Test 2): commit(job A) -> heartbeat(live telemetry) -> lease([job B other, job C same]) wins warm model."""
    proj = v5_client.post("/api/v1/projects", json={"title": "热模型亲和闭环测试", "prompt": "测试"}).json()
    pid = proj["id"]

    reg = v5_client.post(
        "/api/v1/workers/register",
        json={
            "worker_id": "w-warm-5070ti",
            "hardware": {
                "pool": "video",
                "gpu_uuid": "GPU-WARM-5070TI",
                "gpu_name": "NVIDIA GeForce RTX 5070 Ti 16GB",
                "vram_bytes": 16 * 1024**3,
            },
        },
    )
    assert reg.status_code == 200
    for model_id in ("minimax-h3-nvfp4", "wan-2.2-14b-nvfp4-lightx2v"):
        qr = v5_client.post(
            "/api/v3/cluster/qualifications",
            json={
                "device_uuid": "GPU-WARM-5070TI",
                "pool": "video",
                "task_type": "video.generate",
                "model_lock": model_id,
                "evidence_hash": f"ev-{model_id}",
            },
        )
        assert qr.status_code == 200, qr.text

    # Job A (minimax-h3-nvfp4): create -> lease -> upload real artifact -> commit
    job_a = v5_client.post(
        "/api/v1/jobs",
        json={"project_id": pid, "capability": "video.generate", "model_selection": ["minimax-h3-nvfp4"], "params": {"frames": 33, "width": 640, "height": 384}},
    ).json()
    lease_a = v5_client.post("/api/v1/workers/w-warm-5070ti/lease", json={}).json()
    assert lease_a and lease_a["job_id"] == job_a["id"]

    asset_a = _upload_test_asset(v5_client, pid, b"real-output-payload-job-a", "application/octet-stream", "job_a.bin")
    com_a = v5_client.post(
        f"/api/v1/workers/w-warm-5070ti/jobs/{job_a['id']}/commit",
        json={
            "attempt_id": lease_a["attempt_id"],
            "fence": lease_a["fence"],
            "output_asset_ids": [asset_a["id"]],
            "output_hashes": [asset_a["sha256"]],
            "metrics": {"model_used": "minimax-h3-nvfp4"},
        },
    )
    assert com_a.status_code == 200, com_a.text

    # Heartbeat with live telemetry (omitting last_model_id) MUST preserve controller-owned last_model_id!
    hb = v5_client.post(
        "/api/v1/workers/w-warm-5070ti/heartbeat",
        json={"metrics": {"gpu_temp_c": 56.0, "vram_used_mb": 8192, "gpu_util_pct": 12.0}},
    )
    assert hb.status_code == 200, hb.text
    sr = v5_client.get("/api/v1/system/storage-routing").json()
    w_info = next(w for w in sr["matched_workers"] if w["id"] == "w-warm-5070ti")
    assert w_info["last_model_id"] == "minimax-h3-nvfp4"

    # Enqueue Job B (other model, earlier) then Job C (same warm model, later) -> lease MUST pick Job C!
    job_b = v5_client.post(
        "/api/v1/jobs",
        json={"project_id": pid, "capability": "video.generate", "model_selection": ["wan-2.2-14b-nvfp4-lightx2v"], "params": {"frames": 33, "width": 640, "height": 384}},
    ).json()
    job_c = v5_client.post(
        "/api/v1/jobs",
        json={"project_id": pid, "capability": "video.generate", "model_selection": ["minimax-h3-nvfp4"], "params": {"frames": 33, "width": 640, "height": 384}},
    ).json()
    lease_next = v5_client.post("/api/v1/workers/w-warm-5070ti/lease", json={}).json()
    assert lease_next is not None
    assert lease_next["job_id"] == job_c["id"], f"Expected warm-model job_c ({job_c['id']}), got {lease_next['job_id']} (job_b={job_b['id']})"


def test_v5_supervisor_3_storage_routing_fallback_and_sha256_migration(v5_client: TestClient, tmp_path: Path):
    """Supervisor Re-Audit #2 (Test 3): PATCH storage-routing -> read legacy local asset via fallback -> POST migrate-local-vault -> verify SHA-256."""
    import hashlib
    from adapters.asset_vault import AssetVault
    from narralume_controller.config import settings

    proj = v5_client.post("/api/v1/projects", json={"title": "资产库迁移闭环", "prompt": "测试"}).json()
    pid = proj["id"]

    # 1. Upload pre-existing asset to local vault BEFORE switching vault_dir
    legacy_bytes = b"legacy-local-asset-content-for-migration-verification"
    legacy_asset = _upload_test_asset(v5_client, pid, legacy_bytes, "application/octet-stream", "legacy.bin")
    legacy_sha = legacy_asset["sha256"]
    local_obj = settings.resolved_data_dir() / "vault" / "objects" / legacy_sha[:2] / legacy_sha
    assert local_obj.is_file()

    # 2. Switch vault_dir to external file-server path via PATCH /api/v1/system/storage-routing
    ext_vault = tmp_path / "external_nas_vault"
    patch_r = v5_client.patch("/api/v1/system/storage-routing", json={"vault_dir": str(ext_vault), "keep_thumbs_local": True})
    assert patch_r.status_code == 200, patch_r.text
    assert patch_r.json()["storage"]["is_external_vault"] is True
    assert patch_r.json()["storage"]["local_existing_objects_count"] >= 1
    ext_obj = ext_vault / "objects" / legacy_sha[:2] / legacy_sha
    assert not ext_obj.exists()

    # 3. Pre-existing local asset MUST still be readable via read-only legacy local fallback!
    read_r = v5_client.get(f"/api/v1/assets/{legacy_asset['id']}/content")
    assert read_r.status_code == 200
    assert read_r.content == legacy_bytes

    # New writes MUST land on external vault (never local!)
    new_bytes = b"brand-new-external-vault-object"
    new_asset = _upload_test_asset(v5_client, pid, new_bytes, "application/octet-stream", "new_ext.bin")
    new_sha = new_asset["sha256"]
    assert (ext_vault / "objects" / new_sha[:2] / new_sha).is_file()
    assert not (settings.resolved_data_dir() / "vault" / "objects" / new_sha[:2] / new_sha).exists()

    # 4. Run safe SHA-256 migration API -> verifies migrated object on external vault while preserving local backup
    mig1 = v5_client.post("/api/v1/system/storage-routing/migrate-local-vault", json={"prune_local": False})
    assert mig1.status_code == 200, mig1.text
    m1 = mig1.json()
    assert m1["ok"] is True and m1["copied"] >= 1 and m1["verified"] >= 1 and m1["errors"] == []
    assert ext_obj.is_file() and hashlib.sha256(ext_obj.read_bytes()).hexdigest() == legacy_sha
    assert local_obj.is_file(), "Local backup MUST stay intact by default!"
    assert AssetVault().object_path(legacy_sha).resolve() == ext_obj.resolve()

    # 5. Re-running migration is 100% idempotent (skips already-verified target)
    mig2 = v5_client.post("/api/v1/system/storage-routing/migrate-local-vault")
    assert mig2.status_code == 200 and mig2.json()["copied"] == 0 and mig2.json()["skipped"] >= 1


def test_v5_supervisor_4_real_conditional_narralume_dag_workflow(v5_client: TestClient):
    """Supervisor Re-Audit #2 (Test 4): Real NarralumeDagWorkflow A -> B(when=True)/C(when=False) -> D via Temporal SDK."""
    from temporalio.testing import WorkflowEnvironment
    from temporalio.worker import Worker
    from adapters.orchestrator_bridge import _find_bundled_temporal_cli
    from adapters.temporal_activities import dag_eval_frontier_act, dag_exec_node_act
    from adapters.temporal_workflows import DagWorkflowInput, NarralumeDagWorkflow
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import WorkflowDefModel, WorkflowRunModel

    proj = v5_client.post("/api/v1/projects", json={"title": "条件DAG工作流测试", "prompt": "测试"}).json()
    pid = proj["id"]
    schema = {
        "nodes": [
            {"id": "A", "kind": "condition", "config": {"expression": "inputs.flag == True"}},
            {"id": "B", "kind": "transform", "config": {"chosen": "branch_B"}},
            {"id": "C", "kind": "transform", "config": {"chosen": "branch_C"}},
            {"id": "D", "kind": "transform", "config": {"merged": "final_D"}},
        ],
        "edges": [
            {"from": "A", "to": "B", "when": "nodes.A.matched == True"},
            {"from": "A", "to": "C", "when": "nodes.A.matched == False"},
            {"from": "B", "to": "D"},
            {"from": "C", "to": "D"},
        ],
    }
    with SessionLocal() as db:
        wfd = WorkflowDefModel(digest="cond-dag-" + "1" * 55, schema_data=schema)
        db.add(wfd)
        db.flush()
        wfr = WorkflowRunModel(workflow_id=wfd.id, project_id=pid, state="RUNNING", inputs={"flag": True}, outputs={})
        db.add(wfr)
        db.commit()
        wfd_id, wfr_id = wfd.id, wfr.id

    async def _run_dag() -> dict[str, Any]:
        async with await WorkflowEnvironment.start_local(dev_server_existing_path=_find_bundled_temporal_cli(), dev_server_log_level="error") as env:
            async with Worker(
                env.client,
                task_queue="test-cond-dag-q",
                workflows=[NarralumeDagWorkflow],
                activities=[dag_eval_frontier_act, dag_exec_node_act],
            ):
                return await env.client.execute_workflow(
                    NarralumeDagWorkflow.run,
                    DagWorkflowInput(workflow_run_id=wfr_id, workflow_id=wfd_id, project_id=pid),
                    id=f"test-cond-dag-{wfr_id[:8]}",
                    task_queue="test-cond-dag-q",
                )

    res = asyncio.run(_run_dag())
    assert res["state"] == "SUCCEEDED"
    with SessionLocal() as db:
        run_after = db.get(WorkflowRunModel, wfr_id)
        assert run_after is not None
        nst = (run_after.outputs or {}).get("node_states") or {}
        assert nst["A"] == "SUCCEEDED"
        assert nst["B"] == "SUCCEEDED"
        assert nst["C"] == "SKIPPED_BY_CONDITION"
        assert nst["D"] == "SUCCEEDED"


def test_v5_supervisor_5_pre_export_openreel_brandkit_rife_and_prun_rework(v5_client: TestClient, tmp_path: Path):
    """Supervisor Re-Audit #2 (Test 5): Real OpenReel remove_gaps + BrandKit V2 overlay + RIFE interpolate + ProductionRun slot rework."""
    import io
    from PIL import Image
    from adapters.asset_vault import AssetVault
    from adapters.auto_quality_post import maybe_dispatch_rife_interpolate, prepare_master_timeline_before_export
    from adapters.run_progression import advance_runs_on_job_complete
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import BrandKitModel, JobModel, ProductionPlanModel, ProductionRunModel, ProjectModel, WorkflowRunModel

    proj = v5_client.post("/api/v1/projects", json={"title": "预导出OpenReel与品牌叠加测试", "prompt": "测试"}).json()
    pid = proj["id"]

    # Create a real PNG BrandKit logo asset
    buf = io.BytesIO()
    Image.new("RGBA", (64, 64), (20, 180, 220, 255)).save(buf, format="PNG")
    logo_asset = _upload_test_asset(v5_client, pid, buf.getvalue(), "image/png", "brand_logo.png")
    clip_asset = _upload_test_asset(v5_client, pid, b"clip-placeholder-bytes", "video/mp4", "clip.mp4")

    with SessionLocal() as db:
        p_row = db.get(ProjectModel, pid)
        assert p_row is not None
        # Timeline with an explicit 48-frame gap between clip-1 (0..48) and clip-2 (96..144)
        p_row.timeline_data = {
            "id": f"tl-{pid[:8]}",
            "fps": {"num": 24, "den": 1},
            "tracks": [
                {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": []},
                {
                    "id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False,
                    "clips": [
                        {"id": "c1", "asset_id": clip_asset["id"], "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0},
                        {"id": "c2", "asset_id": clip_asset["id"], "timeline_start_frame": 96, "timeline_duration_frames": 48, "source_pts": 0},
                    ],
                },
            ],
        }
        kit = BrandKitModel(project_id=pid, name="NarralumeBrandV2", logo_asset_id=logo_asset["id"])
        run = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", state="RUNNING", inputs={"use_openreel_auto_edit": True, "auto_interpolate_rife": True, "target_fps": 60}, outputs={})
        db.add_all([kit, run])
        db.flush()
        vjob = JobModel(project_id=pid, kind="video.generate", input_digest="pre-exp-v1", state="succeeded", outputs=[clip_asset["id"]], params={"shot_id": "sh-1", "workflow_run_id": run.id}, idempotency_key="pre-exp-v1")
        db.add(vjob)
        db.flush()
        run.outputs = {"dispatched_job_ids": [vjob.id]}
        db.flush()

        # 1. Run prepare_master_timeline_before_export -> real @openreel/core remove_gaps + BrandKit V2 overlay + RIFE interpolate!
        prep = prepare_master_timeline_before_export(db, p_row, run, vault=AssetVault())
        assert prep["openreel"]["applied"] is True, f"Expected real OpenReel remove_gaps to apply, got {prep['openreel']}"
        assert prep["brand_overlay_applied"] is True
        v1 = next(t for t in p_row.timeline_data["tracks"] if t["id"] == "V1")
        v2 = next(t for t in p_row.timeline_data["tracks"] if t["id"] == "V2")
        assert [c["timeline_start_frame"] for c in v1["clips"]] == [0, 48], f"Gap not removed by OpenReel: {v1['clips']}"
        assert any(c.get("asset_id") == logo_asset["id"] for c in v2["clips"]), "BrandKit V2 logo missing from V2 before render!"
        assert len(prep["rife_job_ids"]) == 1
        rife_j = db.get(JobModel, prep["rife_job_ids"][0])
        assert rife_j is not None and rife_j.kind == "enhance.video" and rife_j.params.get("mode") == "interpolate" and rife_j.params.get("rife_interpolated") is True

        # Direct maybe_dispatch_rife_interpolate skips already-interpolated job cleanly
        assert maybe_dispatch_rife_interpolate(db, run, rife_j, clip_asset["id"]) is None

        # 2. Failed ProductionRunModel slot triggers maybe_rework_production_slot via advance_runs_on_job_complete!
        plan = ProductionPlanModel(project_id=pid, workflow_draft_id="wfd-rework", variants=[{"variant_id": "v1"}], cost_estimate={"variant_manifest": [{"variant_id": "v1", "slots": [{"scene_id": "sc1", "slot_key": "k1", "video_job_id": "placeholder"}]}]}, budget={"retries": 2})
        db.add(plan)
        db.flush()
        prun = ProductionRunModel(project_id=pid, plan_id=plan.id, state="RUNNING", job_ids=[])
        db.add(prun)
        db.flush()
        failed_slot_job = JobModel(project_id=pid, kind="video.generate", input_digest="fail-slot-1", state="failed", wait_reason="CUDA OOM", seed=42, budget={"retries": 2}, params={"production_run_id": prun.id, "slot_key": "k1", "scene_id": "sc1"}, idempotency_key="fail-slot-1")
        db.add(failed_slot_job)
        db.flush()
        prun.job_ids = [failed_slot_job.id]
        plan.cost_estimate = {"variant_manifest": [{"variant_id": "v1", "slots": [{"scene_id": "sc1", "slot_key": "k1", "video_job_id": failed_slot_job.id}]}]}
        db.flush()

        advance_runs_on_job_complete(db, failed_slot_job)
        db.commit()
        assert len(prun.job_ids) == 1 and prun.job_ids[0] != failed_slot_job.id
        rework_job = db.get(JobModel, prun.job_ids[0])
        assert rework_job is not None and rework_job.params.get("qc_retry_attempt") == 1 and rework_job.seed != 42
        assert prun.state in {"RUNNING", "WAITING_DEVICE"}
        assert plan.cost_estimate["variant_manifest"][0]["slots"][0]["video_job_id"] == rework_job.id


def test_v5_wave2c_gates_budget_audio_only_candidates_dag_and_configs(v5_client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Verify Wave2-C fixes: named FFmpeg filters, role affinity, verification gates, GPU-s budget cap, viral_batch queue, audio_lipsync_only, candidates_per_shot, DAG flags & agent task_role."""
    import subprocess
    from datetime import datetime, timedelta, timezone
    from sqlalchemy import select
    from adapters.agent_runner import run_specialist_agent
    from adapters.auto_pipeline import dispatch_auto_generation_jobs
    from adapters.dag_engine import _run_node_action
    from adapters.media_engine import find_ffmpeg_binary
    from adapters.studio_config import load_studio_settings
    from adapters.temporal_activities import admit_series_wave_sync, episode_prepare_and_dispatch_sync, load_automation_strategies, query_studio_queue_next_sync
    from adapters.asset_vault import AssetVault
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, ProductionPlanModel, ProjectModel, SeriesModel, ShotModel, StudioProductionQueueModel, WorkflowDefModel, WorkflowRunModel

    # 1. Config checks (named FFmpeg filters, tts_allowed_speakers, genre_skill_map, role_vendor_affinity)
    st = load_studio_settings()
    efm = st["nle_presets"]["effect_filter_map"]
    assert "rr=.393" in efm["sepia"] and "lx=5" in efm["sharpen"] and "angle=PI/4" in efm["vignette"] and "luma_spatial=4" in efm["denoise"]
    assert "Vivian" in st["tts_allowed_speakers"] and "sw-sitcom-comedy" in st["genre_skill_map"]["comedy"]
    assert "sw-truby-anatomy" in st["genre_skill_map"]["short_drama"] and "succession-series-writing" in st["genre_skill_map"]["prestige"]
    strat = load_automation_strategies()
    rva = strat["ai_pool_routing"]["role_vendor_affinity"]
    assert all(k in rva for k in ("storyboard", "viral_breakdown", "adaptation", "qc_inspector"))

    # 2. Temporal ops restore_backup rejects path traversal with 400
    bad_restore = v5_client.post("/api/v1/system/temporal-ops/action", json={"action": "restore_backup", "backup_file": "..\\..\\secret.tar.gz"})
    assert bad_restore.status_code == 400

    # 3. Verification gate outline_and_cast pauses at WAITING_APPROVAL (NOT hardcoded auto_approve=True!)
    ser = v5_client.post("/api/v1/series", json={"title": "卡点与预算剧", "logline": "测试", "genre": "short_drama"}).json()
    ep = v5_client.post("/api/v1/projects", json={"title": "第1集", "prompt": "测试剧情", "series_id": ser["id"], "episode_number": 1}).json()
    disp_gate = episode_prepare_and_dispatch_sync(ser["id"], ep["id"], 1, {"verification_gate": "outline_and_cast"})
    assert disp_gate["state"] == "WAITING_APPROVAL"

    # 4. Real GPU-seconds budget_cap & viral_batch queue discovery
    with SessionLocal() as db:
        t0 = datetime.now(timezone.utc) - timedelta(seconds=180)
        gj = JobModel(project_id=ep["id"], kind="video.generate", input_digest="gpu-s-1", state="succeeded", created_at=t0, updated_at=t0 + timedelta(seconds=150), idempotency_key="gpu-s-1")
        plan = ProductionPlanModel(project_id=ep["id"], workflow_draft_id="wfd-q-vb", variants=[{"variant_id": "v1"}], budget={})
        db.add_all([gj, plan])
        db.flush()
        q_vb = StudioProductionQueueModel(target_type="viral_batch", target_id=plan.id, title="爆款批量接力", priority=1, state="QUEUED")
        db.add(q_vb)
        db.commit()
        plan_id = plan.id
    admit_b = admit_series_wave_sync({"series_id": ser["id"], "pending_project_ids": [ep["id"]], "inflight_project_ids": [], "budget_cap": {"max_gpu_seconds": 120}})
    assert admit_b["budget_cap_reached"] is True and admit_b["wait_state"] == "WAITING_BUDGET_APPROVAL" and admit_b["spent_gpu_seconds"] >= 150.0
    nxt = query_studio_queue_next_sync([])["item"]
    assert nxt is not None and nxt["target_type"] == "viral_batch" and nxt["plan_id"] == plan_id

    # 5. audio_lipsync_only skips video.generate; candidates_per_shot=2 dispatches 2 takes/shot; DAG optional_flag & enhance fan-out
    real_clip_p = tmp_path / "noexp_real.mp4"
    subprocess.run([find_ffmpeg_binary("ffmpeg") or "ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc2=size=640x384:rate=24:duration=2", "-c:v", "libx264", "-pix_fmt", "yuv420p", str(real_clip_p)], check=True, capture_output=True)
    real_clip_asset = _upload_test_asset(v5_client, ep["id"], real_clip_p.read_bytes(), "video/mp4", "noexp_real.mp4")
    with SessionLocal() as db:
        p = db.get(ProjectModel, ep["id"])
        assert p is not None
        run_aud = WorkflowRunModel(project_id=p.id, workflow_id="auto-film-v1", state="RUNNING", inputs={"generation_mode": "audio_lipsync_only"}, outputs={})
        run_c2 = WorkflowRunModel(project_id=p.id, workflow_id="auto-film-v1", state="RUNNING", inputs={"candidates_per_shot": 2, "include_audio": False}, outputs={})
        db.add_all([run_aud, run_c2])
        db.flush()
        d_aud = dispatch_auto_generation_jobs(db, p, run_aud)
        assert all(db.get(JobModel, jid).kind != "video.generate" for jid in d_aud["job_ids"])
        shots_cnt = len(db.scalars(select(ShotModel).where(ShotModel.project_id == p.id)).all())
        d_c2 = dispatch_auto_generation_jobs(db, p, run_c2)
        assert len(d_c2["job_ids"]) == shots_cnt * 2

        p.settings = {**(p.settings or {}), "confirm_storyboard_before_generate": False}
        wfd = WorkflowDefModel(
            digest="opt-flag-dag-" + "2" * 51,
            schema_data={
                "nodes": [
                    {"id": "app", "kind": "approval", "optional_flag": "confirm_before"},
                    {"id": "vg", "kind": "video_gen"},
                    {"id": "tts", "kind": "audio_tts"},
                    {"id": "enh", "kind": "enhance"},
                ],
                "edges": [{"from": "app", "to": "vg"}, {"from": "vg", "to": "tts"}, {"from": "vg", "to": "enh"}],
            },
        )
        db.add(wfd)
        db.flush()
        st_app, out_app = _run_node_action(db, p, wfd, run_c2, AssetVault(), {"id": "app", "kind": "approval", "optional_flag": "confirm_before"}, {}, {}, {}, 1)
        assert st_app == "SUCCEEDED" and out_app.get("skipped_optional") is True
        # video_gen skips auto-audio when DAG has audio_tts node
        run_vg = WorkflowRunModel(project_id=p.id, workflow_id=wfd.id, state="RUNNING", inputs={}, outputs={})
        db.add(run_vg)
        db.flush()
        _, out_vg = _run_node_action(db, p, wfd, run_vg, AssetVault(), {"id": "vg", "kind": "video_gen"}, {}, {}, {}, 1)
        assert out_vg.get("skip_auto_audio") is True
        assert (run_vg.outputs or {}).get("audio_pipeline_status") == "DEFERRED_TO_DAG_AUDIO_NODES"
        # enhance fans out per shot (>4 shots, no [:4] cap) with explicit shot_id
        six_vjobs = []
        for idx in range(6):
            vj = JobModel(project_id=p.id, kind="video.generate", input_digest=f"enh-src-{idx}", state="succeeded", outputs=[f"asset-{idx}"], params={"shot_id": f"shot-enh-{idx}"}, idempotency_key=f"enh-src-{idx}")
            db.add(vj)
            db.flush()
            six_vjobs.append(vj.id)
        n_jobs_enh: dict[str, list[str]] = {"vg": six_vjobs}
        _, out_enh = _run_node_action(db, p, wfd, run_vg, AssetVault(), {"id": "enh", "kind": "enhance"}, {}, {}, n_jobs_enh, 1)
        assert len(out_enh["job_ids"]) == 6
        assert sorted(db.get(JobModel, jid).params.get("shot_id") for jid in out_enh["job_ids"]) == [f"shot-enh-{i}" for i in range(6)]
        # run_progression respects auto_export_master=False & persists run_auto_consistency_audit into run.outputs["qc_findings"]
        import adapters.run_progression as rp

        first_shot = db.scalars(select(ShotModel).where(ShotModel.project_id == p.id).order_by(ShotModel.order_index)).first()
        assert first_shot is not None
        monkeypatch.setattr(rp, "run_auto_consistency_audit", lambda _db, _p: [{"job_id": None, "shot_id": first_shot.id, "check": "character.consistency", "status": "WARN", "detail": "drift"}])
        run_noexp = WorkflowRunModel(project_id=p.id, workflow_id="auto-film-v1", state="RUNNING", inputs={"auto_export_master": False}, outputs={})
        db.add(run_noexp)
        db.flush()
        j_ne = JobModel(project_id=p.id, kind="video.generate", input_digest="ne-1", state="succeeded", outputs=[real_clip_asset["id"]], params={"workflow_run_id": run_noexp.id, "shot_id": first_shot.id}, idempotency_key="ne-1")
        db.add(j_ne)
        db.flush()
        run_noexp.outputs = {"dispatched_job_ids": [j_ne.id]}
        rp.advance_runs_on_job_complete(db, j_ne)
        assert run_noexp.outputs.get("auto_export_master") is False and run_noexp.outputs.get("master_asset_id") is None
        assert any(f.get("check") == "character.consistency" for f in (run_noexp.outputs.get("qc_findings") or []))
        assert run_noexp.state == "NEEDS_REVIEW"
        db.commit()

    # 6. agent_runner passes task_role=state["role"] to invoke_cognition_json
    import adapters.agent_registry as ar

    seen_role: dict[str, Any] = {}

    def _cap_role(sys_p, usr_p, **kw):
        seen_role["task_role"] = kw.get("task_role")
        return {"ok": True, "route_source": "test_role_cap", "data": {"verdict": "PASS", "score": 0.95}}

    monkeypatch.setattr(ar, "invoke_cognition_json", _cap_role)
    run_specialist_agent("qc_inspector", "检查镜头")
    assert seen_role["task_role"] == "qc_inspector"

    # 7. Real Temporal NarralumeEpisodeWorkflow: WAITING_APPROVAL -> approve_pilot Signal + max_quota_wait_cycles cap
    from temporalio import activity as t_act
    from temporalio.testing import WorkflowEnvironment
    from temporalio.worker import Worker
    from adapters.orchestrator_bridge import _find_bundled_temporal_cli
    from adapters.temporal_workflows import EpisodeWorkflowInput, NarralumeEpisodeWorkflow

    gate_calls = {"n": 0}

    @t_act.defn(name="narralume_episode_prepare_dispatch")
    async def _prep_gate(inp: Any) -> dict[str, Any]:
        gate_calls["n"] += 1
        pid_v = inp["project_id"] if isinstance(inp, dict) else inp.project_id
        if pid_v == "quota-cap-ep":
            return {"project_id": pid_v, "run_id": "r-q", "state": "WAITING_AI_QUOTA", "retry_after_seconds": 5, "max_quota_wait_cycles": 2}
        approved_v = inp.get("gate_approved", False) if isinstance(inp, dict) else getattr(inp, "gate_approved", False)
        return {"project_id": pid_v, "run_id": "r-gate", "state": "SUCCEEDED" if approved_v else "WAITING_APPROVAL"}

    @t_act.defn(name="narralume_episode_finalize")
    async def _fin_gate(payload: dict[str, Any]) -> dict[str, Any]:
        return {"project_id": payload["project_id"], "state": payload["state"]}

    async def _run_ep_checks() -> tuple[dict[str, Any], dict[str, Any]]:
        async with await WorkflowEnvironment.start_local(dev_server_existing_path=_find_bundled_temporal_cli(), dev_server_log_level="error") as env:
            async with Worker(env.client, task_queue="test-ep-gate-q", workflows=[NarralumeEpisodeWorkflow], activities=[_prep_gate, _fin_gate]):
                h = await env.client.start_workflow(
                    NarralumeEpisodeWorkflow.run,
                    EpisodeWorkflowInput(series_id="s-g", project_id="p-gate", strategy={"verification_gate": "outline_and_cast"}),
                    id="test-ep-approval-gate",
                    task_queue="test-ep-gate-q",
                )
                for _ in range(50):
                    if (await h.query("status")).get("phase") == "WAITING_APPROVAL":
                        break
                    await asyncio.sleep(0.05)
                assert (await h.query("status"))["phase"] == "WAITING_APPROVAL"
                await h.signal("approve_pilot")
                res_gate = await h.result()

                res_quota = await env.client.execute_workflow(
                    NarralumeEpisodeWorkflow.run,
                    EpisodeWorkflowInput(series_id="s-q", project_id="quota-cap-ep", strategy={"max_quota_wait_cycles": 1}),
                    id="test-ep-quota-cap",
                    task_queue="test-ep-gate-q",
                )
                return res_gate, res_quota

    r_gate, r_quota = asyncio.run(_run_ep_checks())
    assert r_gate["state"] == "SUCCEEDED" and gate_calls["n"] >= 2
    assert r_quota["state"] == "FAILED" and r_quota.get("reason") == "max_quota_wait_cycles_exceeded"


def test_v5_reaudit2_vault_503_budget_minutes_amd_rife_and_approve_signal(v5_client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Verify Supervisor Re-Audit #2 fixes:
    - R2-BLOCK-2: Offline vault_dir keeps GET /api/v1/health at HTTP 200 (vault_available=False) and maps POST /api/v1/assets/uploads to HTTP 503 VAULT_UNAVAILABLE.
    - R2-BLOCK-3: Frontend `budget_cap={"max_gpu_minutes": 2}` triggers WAITING_BUDGET_APPROVAL against 150s GPU job.
    - R2-BLOCK-4: Auto-dispatched RIFE uses rife-ncnn-vulkan/rife-v4.26 (NEVER seedvr2), leases cleanly on AMD RX 6700, while seedvr2 video upscale is strictly blocked on AMD, plus UX capability-map AMD readiness & approve_gate Signal.
    """
    from datetime import datetime, timedelta, timezone
    from adapters.auto_quality_post import maybe_dispatch_rife_interpolate
    from adapters.temporal_activities import admit_series_wave_sync
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, QualificationModel, WorkerModel, WorkflowRunModel

    proj = v5_client.post("/api/v1/projects", json={"title": "复审2阻塞闭环测试", "prompt": "测试"}).json()
    pid = proj["id"]
    clip_asset = _upload_test_asset(v5_client, pid, b"dummy-mp4-video-content", "video/mp4", "src_clip.mp4")

    # 1. R2-BLOCK-2: Unreachable external file server vault_dir -> /health 200 degraded + /assets/uploads 503 VAULT_UNAVAILABLE
    blocker_file = tmp_path / "offline_vault_blocker_file"
    blocker_file.write_text("file-blocking-mkdir", encoding="utf-8")
    monkeypatch.setenv("NARRALUME_VAULT_DIR", str(blocker_file / "vault"))
    h_off = v5_client.get("/api/v1/health")
    assert h_off.status_code == 200, f"Offline vault MUST NOT crash /health with 500: {h_off.status_code} {h_off.text}"
    h_json = h_off.json()
    assert h_json["storage"]["vault_available"] is False and "VAULT_UNAVAILABLE" in h_json["storage"]["vault_error"]
    up_off = v5_client.post(
        "/api/v1/assets/uploads",
        json={"project_id": pid, "filename": "x.mp4", "media_type": "video/mp4", "size": 12, "sha256": "a" * 64},
    )
    assert up_off.status_code == 503, f"Expected HTTP 503 VAULT_UNAVAILABLE, got {up_off.status_code} {up_off.text}"
    assert up_off.json()["detail"]["code"] == "VAULT_UNAVAILABLE"
    monkeypatch.delenv("NARRALUME_VAULT_DIR", raising=False)

    # 2. R2-BLOCK-3: Frontend payload `{"max_gpu_minutes": 2}` stops 150s GPU usage cleanly
    ser = v5_client.post("/api/v1/series", json={"title": "预算分钟换算测试剧", "logline": "测试", "genre": "short_drama"}).json()
    ep = v5_client.post("/api/v1/projects", json={"title": "第1集", "prompt": "测试", "series_id": ser["id"], "episode_number": 1}).json()
    with SessionLocal() as db:
        t0 = datetime.now(timezone.utc) - timedelta(seconds=180)
        db.add(JobModel(project_id=ep["id"], kind="video.generate", input_digest="gpu-min-1", state="succeeded", created_at=t0, updated_at=t0 + timedelta(seconds=150), idempotency_key="gpu-min-1"))
        db.commit()
    admit_min = admit_series_wave_sync({"series_id": ser["id"], "pending_project_ids": [ep["id"]], "inflight_project_ids": [], "budget_cap": {"max_gpu_minutes": 2}})
    assert admit_min["budget_cap_reached"] is True
    assert admit_min["wait_state"] == "WAITING_BUDGET_APPROVAL"
    assert admit_min["spent_gpu_seconds"] >= 150.0

    # 3. R2-BLOCK-4: AMD RX 6700 qualified for rife-ncnn-vulkan leases auto-dispatched RIFE, blocks SeedVR2 video upscale
    with SessionLocal() as db:
        # Mark any existing queued jobs done so AMD lease only sees our test jobs
        for old_j in db.query(JobModel).filter(JobModel.state.in_(["queued", "WAITING_DEVICE"])).all():
            old_j.state = "succeeded"
        amd_w = WorkerModel(
            id="worker-aux-amd-rx6700",
            gpu_uuid="AMD-RX6700-10GB-TEST",
            gpu_name="AMD Radeon RX 6700",
            vram_bytes=10 * 1024**3,
            ram_bytes=32 * 1024**3,
            pool="aux_amd",
            health="online",
            metrics={"gpu_vendor": "amd", "has_amf": True, "has_rife_vulkan": True},
        )
        db.add(amd_w)
        db.add(
            QualificationModel(
                device_uuid=amd_w.gpu_uuid,
                pool="aux_amd",
                task_type="enhance.video",
                workflow_sha="default",
                model_lock="rife-ncnn-vulkan",
                evidence_hash="e" * 64,
                expiry=datetime.now(timezone.utc) + timedelta(days=30),
                enabled=True,
            )
        )
        run_rife = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", state="RUNNING", inputs={"auto_interpolate_rife": True, "target_fps": 60}, outputs={})
        db.add(run_rife)
        db.flush()
        src_vjob = JobModel(project_id=pid, kind="video.generate", input_digest="rife-src-v1", state="succeeded", outputs=[clip_asset["id"]], params={"workflow_run_id": run_rife.id}, idempotency_key="rife-src-v1")
        db.add(src_vjob)
        db.flush()
        rife_j = maybe_dispatch_rife_interpolate(db, run_rife, src_vjob, clip_asset["id"])
        assert rife_j is not None
        assert rife_j.model_ids == ["rife-ncnn-vulkan"], f"Expected rife-ncnn-vulkan (never seedvr2!), got {rife_j.model_ids}"
        assert "seedvr2" not in str(rife_j.model_ids).lower()
        rife_job_id = rife_j.id
        db.commit()

    # UX capability-map honestly reflects AMD enhance readiness
    ux_cap = v5_client.get("/api/v1/ux/capability-map").json()["live_availability"]["video_enhance"]
    assert ux_cap["ready"] is True and "AMD" in ux_cap["label"]

    # AMD worker leases the auto-dispatched RIFE job cleanly
    lease_rife = v5_client.post("/api/v1/workers/worker-aux-amd-rx6700/lease", json={})
    assert lease_rife.status_code == 200, lease_rife.text
    leased_data = lease_rife.json()
    assert leased_data is not None and leased_data["job_id"] == rife_job_id

    # Release lease & enqueue a SeedVR2 video upscale job -> AMD worker MUST refuse it (returns None)!
    with SessionLocal() as db:
        w_row = db.get(WorkerModel, "worker-aux-amd-rx6700")
        assert w_row is not None
        w_row.active_attempt = None
        db.add(
            JobModel(
                project_id=pid,
                kind="enhance.video",
                input_digest="seedvr2-blocked-amd",
                input_assets=[clip_asset["id"]],
                model_ids=["seedvr2-3b-int8"],
                params={"mode": "upscale", "engine": "seedvr2", "engine_spec": {"id": "seedvr2-3b-int8", "pool": "video"}},
                state="queued",
                idempotency_key="seedvr2-blocked-amd",
            )
        )
        db.commit()
    lease_seedvr2 = v5_client.post("/api/v1/workers/worker-aux-amd-rx6700/lease", json={})
    assert lease_seedvr2.status_code == 200
    assert lease_seedvr2.json() is None, f"SeedVR2 video upscale MUST NEVER lease onto AMD worker! Got {lease_seedvr2.json()}"

    # Also verify a queued rife-v4.26 interpolate job dynamically maps to rife-ncnn-vulkan on qualified AMD worker
    with SessionLocal() as db:
        rife_v426 = JobModel(
            project_id=pid,
            kind="enhance.video",
            input_digest="rife-v426-amd-map",
            input_assets=[clip_asset["id"]],
            model_ids=["rife-v4.26"],
            params={"mode": "interpolate", "engine_spec": {"id": "rife-v4.26", "pool": "video"}},
            state="queued",
            idempotency_key="rife-v426-amd-map",
        )
        db.add(rife_v426)
        db.commit()
        rife_v426_id = rife_v426.id
    lease_rife2 = v5_client.post("/api/v1/workers/worker-aux-amd-rx6700/lease", json={})
    assert lease_rife2.status_code == 200 and lease_rife2.json() is not None and lease_rife2.json()["job_id"] == rife_v426_id

    # 4. Bonus P1 + R3-BLOCK-1: POST /api/v1/runs/{run_id}/approve handles authentic bool return from signal_temporal_workflow (True & False)
    import adapters.temporal_facade as tf

    sent_signals: list[tuple[str, str]] = []

    def _mock_sig_true(wf_id: str, sig: str, *a: Any) -> bool:
        sent_signals.append((wf_id, sig))
        return True

    monkeypatch.setattr(tf, "signal_temporal_workflow", _mock_sig_true)
    with SessionLocal() as db:
        ep_run = WorkflowRunModel(
            project_id=pid,
            workflow_id="auto-film-v1",
            state="WAITING_APPROVAL",
            inputs={},
            outputs={},
            orchestrator_meta={"episode_temporal_workflow_id": "narralume-ep-test-gate-sig"},
        )
        db.add(ep_run)
        db.commit()
        ep_run_id = ep_run.id
    ap_resp = v5_client.post(f"/api/v1/runs/{ep_run_id}/approve", json={"step_id": "storyboard", "decision": "approve"})
    assert ap_resp.status_code == 200, ap_resp.text
    assert ("narralume-ep-test-gate-sig", "approve_gate") in sent_signals
    with SessionLocal() as db:
        r_after = db.get(WorkflowRunModel, ep_run_id)
        assert r_after is not None and (r_after.orchestrator_meta or {}).get("gate_approved_signal_sent") is True

    # Also verify False bool return path (e.g., Temporal signal delivery returned False) falls back cleanly without AttributeError
    import adapters.orchestrator_bridge as ob

    fallback_called: list[str] = []
    monkeypatch.setattr(tf, "signal_temporal_workflow", lambda wf_id, sig, *a: (sent_signals.append((wf_id, f"{sig}:false")) or False))
    monkeypatch.setattr(ob, "execute_step_via_temporal", lambda rid, sid, kind, payload, act: (fallback_called.append(rid) or ({"ok": True}, {"trace": "fallback"})))
    with SessionLocal() as db:
        ep_run2 = WorkflowRunModel(
            project_id=pid,
            workflow_id="auto-film-v1",
            state="WAITING_APPROVAL",
            inputs={},
            outputs={},
            orchestrator_meta={"episode_temporal_workflow_id": "narralume-ep-test-gate-false"},
        )
        db.add(ep_run2)
        db.commit()
        ep_run2_id = ep_run2.id
    ap_resp2 = v5_client.post(f"/api/v1/runs/{ep_run2_id}/approve", json={"step_id": "storyboard", "decision": "approve"})
    assert ap_resp2.status_code == 200, ap_resp2.text
    assert ("narralume-ep-test-gate-false", "approve_gate:false") in sent_signals
    assert ep_run2_id in fallback_called





