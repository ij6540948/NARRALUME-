"""Stage S3A non-stub closure suite: Modules 1-4 (series ref import, overseas localization & blind test, publish attribution & F09 feedback, golden recipe lifecycle, quarantine_days GC, SAM3 honest diagnostic, A25-05/07/12 & A20-13)."""
from __future__ import annotations

import hashlib
import json
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from adapters import media_engine, mlt_project
from adapters import quality as quality_adapter
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import config, diagnostics, production, storage_gc
from narralume_controller import db as dbm
from narralume_controller.helpers import emit_event, load_config
from narralume_controller.models import (
    AdaptationModel,
    AssetDependencyModel,
    AssetModel,
    Base,
    CharacterBibleModel,
    EventLogModel,
    IdempotencyModel,
    JobModel,
    ProductionPlanModel,
    ProductionRunModel,
    ProjectModel,
    PublishAccountModel,
    QualificationModel,
    RecipeModel,
    ReferenceModel,
    SeriesModel,
    ShotModel,
    TakeModel,
    WorkerModel,
    WorkflowRunModel,
)
from narralume_controller.routers import core_v1, ops, publish, s3_commercial, series_ops, studio_ext, v3_viral_factory
from narralume_controller.worker_auth import paired_worker
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

REPO_ROOT = Path(__file__).resolve().parents[3]


def _session_gen(Session):
    with Session() as db:
        yield db


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)

    async def _fake_launch(_db, _job, *_same):
        return None

    monkeypatch.setattr(production, "launch_job", _fake_launch)
    app = FastAPI()
    for r in (core_v1.router, ops.router, publish.router, series_ops.router, studio_ext.router, s3_commercial.router, v3_viral_factory.router):
        app.include_router(r)
    app.dependency_overrides[dbm.get_db] = lambda: (yield from _session_gen(Session))
    app.dependency_overrides[paired_worker] = lambda: "w-loc-test"
    yield TestClient(app), Session, tmp_path


def _store_asset(
    db,
    project_id: str,
    data: bytes,
    name: str,
    mime: str = "video/mp4",
    source: dict[str, Any] | None = None,
) -> AssetModel:
    _, size, sha = storage_gc.configured_vault().store_bytes(data)
    a = AssetModel(
        project_id=project_id,
        sha256=sha,
        size=size,
        mime=mime,
        media_info={"bytes": size, "duration_s": 3.0},
        source=source or {"origin": "test", "rights_record": {"permission": "owned", "rights_scope": ["analyze", "play", "remake", "voice_clone", "pixel_reuse", "commercial_publish"]}},
        immutable=True,
        original_name=name,
    )
    db.add(a)
    db.flush()
    return a


def test_module1_series_reference_import_rights_and_bible(ctx):
    client, Session, _ = ctx
    with Session() as db:
        series = SeriesModel(title="逆袭商战剧", genre="urban_drama", story_bible={"static_bible": {"glossary": {}}})
        db.add(series)
        db.flush()
        ep1 = production.create_project(db, "第1集", "开篇冲突", series_id=series.id, episode_number=1)
        db.add(CharacterBibleModel(series_id=series.id, name="林晚", role="protagonist", appearance="黑长直", costume="白色西装"))
        a1 = _store_asset(db, ep1.id, b"EP1-REF-VIDEO-BYTES-001", "ep1_ref.mp4")
        a2 = _store_asset(db, ep1.id, b"EP2-REF-VIDEO-BYTES-002", "ep2_ref.mp4")
        proof = _store_asset(db, ep1.id, b"LICENSE-CONTRACT-PDF", "license.pdf", mime="application/pdf")
        db.commit()
        sid, a1_id, a2_id, proof_id = series.id, a1.id, a2.id, proof.id

    # 1. Licensed multi-episode import defaults to full_deep and auto-creates missing ep 2 project
    r1 = client.post(
        "/api/v3/references/series-import",
        json={
            "series_id": sid,
            "permission": "licensed",
            "proof_asset_id": proof_id,
            "episodes": [
                {"episode_number": 1, "title": "首集反转参考", "asset_id": a1_id},
                {"episode_number": 2, "title": "二集打脸参考", "asset_id": a2_id},
            ],
        },
    )
    assert r1.status_code == 200, r1.text
    d1 = r1.json()
    assert d1["series_id"] == sid
    assert d1["analysis_depth"] == "full_deep"
    assert d1["imported_count"] == 2
    assert len(d1["references"]) == 2
    assert all(ref["can_analyze"] is True and ref["analysis_job_id"] for ref in d1["references"])
    assert d1["reference_bible"]["episode_count"] == 2
    assert d1["reference_bible"]["analysis_depth"] == "full_deep"
    assert any(c.get("name") == "林晚" for c in d1["reference_bible"]["characters"])

    with Session() as db:
        ep2_proj = db.scalar(select(ProjectModel).where(ProjectModel.series_id == sid, ProjectModel.episode_number == 2))
        assert ep2_proj is not None
        for item in d1["references"]:
            job = db.get(JobModel, item["analysis_job_id"])
            assert job is not None and job.kind == "media.breakdown"
            assert job.params["analysis_depth"] == "full_deep"

    # 2. Public abstract-only URL/text MUST NOT bypass rights or queue media download/breakdown
    r2 = client.post(
        "/api/v3/references/series-import",
        json={
            "series_id": sid,
            "permission": "public_reference_abstract_only",
            "auto_analyze": True,
            "episodes": [
                {"episode_number": 3, "title": "三集公开文案", "text": "三秒强钩子：当众撕毁婚约"},
                {"episode_number": 4, "title": "四集公开链接", "url": "https://example.com/public/ep4"},
            ],
        },
    )
    assert r2.status_code == 200, r2.text
    d2 = r2.json()
    assert d2["imported_count"] == 2
    assert d2["skipped_analysis_count"] == 2 and len(d2["skipped_analysis_reasons"]) == 2
    assert any(sr["reason"] == "text_only" for sr in d2["skipped_analysis_reasons"])
    assert any(sr["reason"] == "media_ingest_unauthorized" for sr in d2["skipped_analysis_reasons"])
    assert all(ref["can_analyze"] is False and ref["analysis_job_id"] is None for ref in d2["references"])

    # 3. Expired license MUST block auto analysis
    expired_iso = (datetime.now(UTC) - timedelta(days=2)).isoformat()
    r3 = client.post(
        "/api/v3/references/series-import",
        json={
            "series_id": sid,
            "permission": "licensed",
            "expires_at": expired_iso,
            "auto_analyze": True,
            "episodes": [{"episode_number": 5, "title": "过期授权参考", "asset_id": a1_id}],
        },
    )
    assert r3.status_code == 200, r3.text
    assert r3.json()["references"][0]["can_analyze"] is False
    assert r3.json()["references"][0]["analysis_job_id"] is None

    # 4. Enrich ep1 analysis_data and verify GET /api/v3/references/series/{series_id} bible merge
    ref1_id = d1["references"][0]["reference_id"]
    with Session() as db:
        ref1 = db.get(ReferenceModel, ref1_id)
        ref1.analysis_data = {
            **(ref1.analysis_data or {}),
            "summary": "冷暖对比强光，前3秒特写切入",
            "analysis": {"shots": [{"id": "s1", "duration": 2.1}, {"id": "s2", "duration": 1.8}]},
            "looks": {"s1": {"place": "顶楼董事会议室", "props": "收购协议文件夹", "people": "顾景深"}},
            "study": {"keep": [{"name": "3秒冲突开场", "how": "推镜头压迫"}], "beats": [{"t": 0, "beat": "亮牌"}]},
        }
        db.commit()

    g = client.get(f"/api/v3/references/series/{sid}")
    assert g.status_code == 200, g.text
    gd = g.json()
    assert gd["series_id"] == sid
    assert gd["analysis_depth"] == "full_deep"
    r1_item = next(x for x in gd["references"] if x["reference_id"] == ref1_id)
    assert r1_item["ready"] is True and r1_item["shot_count"] == 2 and r1_item["status"] == "done" and r1_item["can_analyze"] is True and r1_item["analysis_job_id"]
    r2_item = next(x for x in gd["references"] if x["episode_number"] == 2)
    assert r2_item["status"] == "analyzing" and r2_item["can_analyze"] is True and r2_item["analysis_job_id"]
    r4_item = next(x for x in gd["references"] if x["episode_number"] == 4)
    assert r4_item["status"] == "restricted" and r4_item["can_analyze"] is False and r4_item["analysis_job_id"] is None
    rb = gd["reference_bible"]
    assert rb["episode_count"] == 5
    assert any(c.get("name") == "顾景深" for c in rb["characters"])
    assert any(s.get("location") == "顶楼董事会议室" for s in rb["scenes"])
    assert any(p.get("item") == "收购协议文件夹" for p in rb["props"])
    assert any(st.get("trait") == "3秒冲突开场" for st in rb["style_benchmarks"])


def test_module2_localization_engines_glossary_and_blind_test_pair(ctx):
    client, Session, _ = ctx
    eng_res = client.get("/api/v1/localization/engines")
    assert eng_res.status_code == 200, eng_res.text
    cat = eng_res.json()
    dub_by_id = {e["id"]: e for e in cat["dub_engines"]}
    lip_by_id = {e["id"]: e for e in cat["lip_engines"]}
    assert "pyvideotrans" in dub_by_id and dub_by_id["pyvideotrans"]["default"] is True
    assert "videolingo" in dub_by_id and dub_by_id["videolingo"]["default"] is False
    assert "7c658ff8ba17" in dub_by_id["videolingo"]["locked_ref"]
    assert "musetalk" in lip_by_id and lip_by_id["musetalk"]["default"] is True
    assert "latentsync" in lip_by_id and lip_by_id["latentsync"]["default"] is False
    assert "a229c3948406" in lip_by_id["latentsync"]["locked_ref"]
    scenario_ids = {s["id"] for s in cat["scenarios"]}
    assert {"single_speaker", "multi_speaker", "emotional_drama", "fast_short_drama"}.issubset(scenario_ids)

    glossary = {"霸总": "CEO", "逆袭": "Comeback", "顾景深": "Gu Jingshen"}
    with Session() as db:
        series = SeriesModel(title="出海短剧", genre="short_drama", story_bible={"static_bible": {"glossary": glossary}})
        db.add(series)
        db.flush()
        ep1 = production.create_project(db, "第1集", "test", series_id=series.id, episode_number=1)
        ep2 = production.create_project(db, "第2集", "test", series_id=series.id, episode_number=2)
        ep3_empty = production.create_project(db, "第3集无成片", "test", series_id=series.id, episode_number=3)
        f1 = _store_asset(db, ep1.id, b"FILM-EP1-OWNED", "ep1.mp4")
        f2 = _store_asset(db, ep2.id, b"FILM-EP2-OWNED", "ep2.mp4")
        ep1.settings = {**(ep1.settings or {}), "film": {"asset_id": f1.id, "sha256": f1.sha256}}
        ep2.settings = {**(ep2.settings or {}), "film": {"asset_id": f2.id, "sha256": f2.sha256}}
        db.commit()
        sid, ep1_id, ep2_id, ep3_id, f1_id = series.id, ep1.id, ep2.id, ep3_empty.id, f1.id

    # Missing film asset only -> 422 missing_film_asset with skipped_episodes
    r_empty = client.post(f"/api/v1/series/{sid}/localize", json={"target_languages": ["en"], "episode_numbers": [3]})
    assert r_empty.status_code == 422
    assert r_empty.json()["detail"]["code"] == "missing_film_asset"
    assert r_empty.json()["detail"]["skipped_episodes"][0]["project_id"] == ep3_id

    # Default single-engine localization: queues ONLY asr.transcribe (never bare audio.lip!), skips ep3, injects touchup voice & glossary_json
    r_std = client.post(
        f"/api/v1/series/{sid}/localize",
        json={"target_languages": ["en", "ja"], "dub_engine": "pyvideotrans", "lip_engine": "musetalk", "use_series_glossary": True},
    )
    assert r_std.status_code == 200, r_std.text
    d_std = r_std.json()
    assert d_std["glossary_terms_injected"] == 3
    assert d_std["blind_test_pair"] is False
    assert d_std["lip_sync_pending_after_dub"] is True
    assert len(d_std["skipped_episodes"]) == 1 and d_std["skipped_episodes"][0]["episode_number"] == 3
    assert len(d_std["jobs"]) == 4  # 2 filmed eps * 2 langs * 1 dub job (audio.lip chains after dub succeeds)
    assert all(j["kind"] == "asr.transcribe" and j["blind_pair_id"] is None and j["blind_slot"] is None for j in d_std["jobs"])
    with Session() as db:
        j0 = db.get(JobModel, d_std["jobs"][0]["job_id"])
        assert j0.input_assets == [f1_id]
        assert j0.params["glossary"] == glossary
        assert json.loads(j0.params["glossary_json"]) == glossary
        assert j0.params["from"] == "zh-cn" and j0.params["to"] == "en" and j0.params["voice"] and j0.params["subtitles"] == "1"
        assert j0.params["follow_up_lip_engines"] == ["musetalk"]
        assert j0.params["dub_engine"] == "pyvideotrans"
        assert j0.params["series_id"] == sid

    # Multi-scenario blind-test A/B paired dispatch: paired dub jobs A/B with follow_up_lip_engines=[musetalk, latentsync]
    r_pair = client.post(
        f"/api/v1/series/{sid}/localize",
        json={
            "target_languages": ["es"],
            "episode_numbers": [1],
            "dub_engine": "pyvideotrans",
            "lip_engine": "musetalk",
            "blind_test_pair": True,
            "scenario_tag": "emotional_drama",
        },
    )
    assert r_pair.status_code == 200, r_pair.text
    d_pair = r_pair.json()
    assert d_pair["blind_test_pair"] is True and d_pair["lip_sync_pending_after_dub"] is True
    assert d_pair["scenario_tag"] == "emotional_drama"
    assert len(d_pair["jobs"]) == 2
    assert {j["engine"] for j in d_pair["jobs"]} == {"pyvideotrans", "videolingo"}
    assert [j["blind_slot"] for j in d_pair["jobs"]] == ["A", "B"]
    pair_ids = {j["blind_pair_id"] for j in d_pair["jobs"]}
    assert len(pair_ids) == 1 and next(iter(pair_ids)).startswith("loc-pair-")

    # Real worker_job_commit on completed dub job MUST auto-chain dual-input audio.lip jobs [source_video, dubbed_video]
    dub_job_id = d_pair["jobs"][0]["job_id"]
    with Session() as db:
        dub_job = db.get(JobModel, dub_job_id)
        dub_job.worker_id, dub_job.fence, dub_job.attempt_id, dub_job.state = "w-loc-test", 1, "att-dub-1", "running"
        dubbed_out = _store_asset(db, ep1_id, b"DUBBED-ES-OUTPUT-MP4", "ep1_es.mp4")
        db.commit()
        dubbed_out_id, dubbed_out_sha = dubbed_out.id, dubbed_out.sha256

    c_res = client.post(
        f"/api/v1/workers/w-loc-test/jobs/{dub_job_id}/commit",
        json={"attempt_id": "att-dub-1", "fence": 1, "output_asset_ids": [dubbed_out_id], "output_hashes": [dubbed_out_sha], "metrics": {}},
    )
    assert c_res.status_code == 200, c_res.text
    with Session() as db:
        lip_jobs = list(db.scalars(select(JobModel).where(JobModel.kind == "audio.lip", JobModel.project_id == ep1_id)))
        assert len(lip_jobs) == 2
        assert {lj.params["lip_engine"] for lj in lip_jobs} == {"musetalk", "latentsync"}
        for lj in lip_jobs:
            assert lj.input_assets == [f1_id, dubbed_out_id]
            assert lj.params["parent_dub_job_id"] == dub_job_id
            assert lj.params["blind_pair_id"] == next(iter(pair_ids))
        ev_chain = db.scalar(select(EventLogModel).where(EventLogModel.event_type == "series.localization.lip_chained"))
        assert ev_chain is not None and ev_chain.payload["dubbed_asset_id"] == dubbed_out_id
        # Cross-verify real worker tool_runner._choose & _command on exact DB params + asset counts (zero ToolError!)
        dub_params_list = [db.get(JobModel, j["job_id"]).params for j in d_pair["jobs"]]
        lip_params_list = [lj.params for lj in lip_jobs]

    worker_py = REPO_ROOT / "services" / "worker" / ".venv" / "Scripts" / "python.exe"
    verify_script = "\n".join([
        "import json, sys",
        "from pathlib import Path",
        "from adapters import tool_runner",
        "payload = json.loads(sys.stdin.read())",
        "cat = tool_runner.load(Path(payload['tools']))",
        "for p in payload['dub']:",
        "    t = tool_runner._choose(cat, 'asr.transcribe', {**p, 'input': True})",
        "    cmd = tool_runner._command(t, {**p, 'home': Path('/eng'), 'input': '/v.mp4', 'out': '/out'})",
        "    assert cmd",
        "for p in payload['lip']:",
        "    t = tool_runner._choose(cat, 'audio.lip', {**p, 'input': True})",
        "    vals = {**p, 'home': Path('/eng'), 'input': '/v.mp4', 'input2': '/dub.mp4', 'out': '/out'}",
        "    cmd = tool_runner._command(t, vals)",
        "    for k, v in t.get('writes', {}).items():",
        "        v.format_map(vals)",
        "    assert cmd",
        "print('OK')",
    ])
    w_proc = subprocess.run(
        [str(worker_py), "-c", verify_script],
        input=json.dumps({"tools": str(REPO_ROOT / "config" / "tools.json"), "dub": dub_params_list, "lip": lip_params_list}),
        cwd=str(REPO_ROOT / "services" / "worker"),
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    assert w_proc.returncode == 0 and "OK" in w_proc.stdout, f"{w_proc.stdout}\n{w_proc.stderr}"

    # lip_engine="none" sets lip_sync_pending_after_dub=False and omits follow_up_lip_engines
    r_nolip = client.post(
        f"/api/v1/series/{sid}/localize",
        json={"target_languages": ["fr"], "episode_numbers": [1], "lip_engine": "none", "blind_test_pair": True},
    )
    assert r_nolip.status_code == 200, r_nolip.text
    assert r_nolip.json()["lip_sync_pending_after_dub"] is False
    assert all(j["kind"] == "asr.transcribe" for j in r_nolip.json()["jobs"]) and len(r_nolip.json()["jobs"]) == 2

    # Asset with remake ONLY (lacking voice_clone) MUST be rejected with 403!
    with Session() as db:
        ep2 = db.get(ProjectModel, ep2_id)
        no_vc = _store_asset(
            db,
            ep2_id,
            b"NO-VOICE-CLONE-BYTES",
            "no_vc.mp4",
            source={"origin": "local_upload", "rights_record": {"permission": "licensed", "rights_scope": ["analyze", "play", "remake"]}},
        )
        ep2.settings = {**(ep2.settings or {}), "film": {"asset_id": no_vc.id, "sha256": no_vc.sha256}}
        db.commit()
    r_block = client.post(f"/api/v1/series/{sid}/localize", json={"target_languages": ["de"], "episode_numbers": [2]})
    assert r_block.status_code == 403


def test_module3_publish_attribution_f09_feedback_and_golden_recipes(ctx):
    client, Session, _ = ctx
    with Session() as db:
        proj = production.create_project(db, "归因测试短剧", "测试")
        film1 = _store_asset(db, proj.id, b"FINAL-RENDER-V1", "ep1_final.mp4")
        film2 = _store_asset(db, proj.id, b"FINAL-RENDER-V2", "ep1_v2.mp4")
        acc = PublishAccountModel(platform="douyin", name="测试官号", worker_id="local")
        db.add(acc)
        db.flush()
        login_job = JobModel(project_id="desk", kind="publish.video", idempotency_key="login-ok", params={"mode": "login", "account": acc.id, "platform": "douyin"}, state="succeeded")
        db.add(login_job)
        ref = ReferenceModel(project_id=proj.id, permission="owned", immutable_source_hash="h-ref-1", analysis_data={"title": "高反转出海原片"})
        db.add(ref)
        db.flush()
        rec_us = RecipeModel(
            project_id=proj.id,
            analysis_revision_ids=[ref.id],
            traits=[{"trait": "3秒亮身份强反转", "kind": "hook"}],
            provenance={"title": "高反转出海配方", "status": "draft", "market": "US", "score": 91.5, "notes": "强冲突", "tags": ["short_drama", "hook"]},
            revision=1,
        )
        rec_jp = RecipeModel(
            project_id=proj.id,
            traits=[{"trait": "温情慢热叙事", "kind": "pacing"}],
            provenance={"title": "温情日区配方", "status": "draft", "market": "JP", "score": 78.0},
            revision=1,
        )
        db.add_all([rec_us, rec_jp])
        db.flush()
        adapt = AdaptationModel(project_id=proj.id, recipe_id=rec_us.id, workflow_draft_id="wf-draft-s3a", brief={"target_market": "US"})
        plan = ProductionPlanModel(project_id=proj.id, workflow_draft_id="wf-draft-s3a")
        db.add_all([adapt, plan])
        db.flush()
        run = ProductionRunModel(project_id=proj.id, plan_id=plan.id, state="succeeded")
        db.add(run)
        db.commit()
        proj_id, f1_id, f2_id, acc_id, run_id, rec_us_id = proj.id, film1.id, film2.id, acc.id, run.id, rec_us.id

    # 1. Publish with top-level run_id / variant_id / idempotency_key
    pub_body = {
        "asset_id": f1_id,
        "project_id": proj_id,
        "seen": True,
        "run_id": run_id,
        "variant_id": "var-hook-a",
        "idempotency_key": "idem-pub-001",
        "posts": [{"account_id": acc_id, "title": "首集高能反转"}],
    }
    p1 = client.post("/api/v1/publish", json=pub_body)
    assert p1.status_code == 200, p1.text
    pd1 = p1.json()
    assert pd1["idempotent_replay"] is False and len(pd1["items"]) == 1
    pub_job_id = pd1["items"][0]["id"]

    with Session() as db:
        j = db.get(JobModel, pub_job_id)
        assert j.params["attribution"] == {"run_id": run_id, "variant_id": "var-hook-a", "client_idempotency_key": "idem-pub-001"}
        ev = db.scalar(select(EventLogModel).where(EventLogModel.event_type == "publish.attribution.recorded"))
        assert ev is not None and ev.payload["run_id"] == run_id and pub_job_id in ev.payload["job_ids"]

    # 2. Idempotent replay with identical payload succeeds; mutating title/account with same idempotency_key MUST return 409!
    p2 = client.post("/api/v1/publish", json=pub_body)
    assert p2.status_code == 200, p2.text
    assert p2.json()["idempotent_replay"] is True
    assert p2.json()["items"][0]["id"] == pub_job_id
    with Session() as db:
        post_jobs = list(db.scalars(select(JobModel).where(JobModel.kind == "publish.video", JobModel.params["mode"].as_string() == "post")))
        assert len(post_jobs) == 1
        acc2 = PublishAccountModel(platform="douyin", name="备用官号", worker_id="local")
        db.add(acc2)
        db.flush()
        db.add(JobModel(project_id="desk", kind="publish.video", idempotency_key="login-ok-2", params={"mode": "login", "account": acc2.id, "platform": "douyin"}, state="succeeded"))
        db.commit()
        acc2_id = acc2.id

    p_conflict_title = client.post("/api/v1/publish", json={**pub_body, "posts": [{"account_id": acc_id, "title": "篡改标题冲突"}]})
    assert p_conflict_title.status_code == 409
    p_conflict_acc = client.post("/api/v1/publish", json={**pub_body, "posts": [{"account_id": acc2_id, "title": "首集高能反转"}]})
    assert p_conflict_acc.status_code == 409
    # Even if IdempotencyModel row is cleared, persistent prior_posts check MUST still reject mutated params with 409
    with Session() as db:
        if (idem_row := db.get(IdempotencyModel, "publish:idem-pub-001")) is not None:
            db.delete(idem_row)
            db.commit()
    p_fb_conflict = client.post("/api/v1/publish", json={**pub_body, "posts": [{"account_id": acc_id, "title": "持久化兜底冲突"}]})
    assert p_fb_conflict.status_code == 409
    p_fb_replay = client.post("/api/v1/publish", json=pub_body)
    assert p_fb_replay.status_code == 200 and p_fb_replay.json()["idempotent_replay"] is True

    # Patch receipt with platform_post_id + create a second publish job matched by URL
    rc = client.patch(f"/api/v1/publish/posts/{pub_job_id}/receipt", json={"platform_post_id": "dy_post_998811"})
    assert rc.status_code == 200
    p3 = client.post(
        "/api/v1/publish",
        json={"asset_id": f2_id, "project_id": proj_id, "seen": True, "run_id": run_id, "variant_id": "var-hook-b", "posts": [{"account_id": acc_id, "title": "第二版测试"}]},
    )
    assert p3.status_code == 200
    pub_job2_id = p3.json()["items"][0]["id"]
    with Session() as db:
        j2 = db.get(JobModel, pub_job2_id)
        j2.params = {**(j2.params or {}), "post_url": "https://example.com/video/777"}
        db.commit()

    # 3. F09 Batch CSV feedback import (matched by post_id, matched by url, unmatched, negative metric error)
    csv_text = "\n".join([
        "platform,post_id,url,views,likes,comments,shares,completion_rate,watch_time_s,revenue",
        "douyin,dy_post_998811,,125000,8900,410,620,0.64,28.5,320.5",
        "douyin,,https://example.com/video/777,45000,2100,90,110,0.52,21.0,88.0",
        "tiktok,unknown_post_999,,1200,50,2,3,0.31,12.0,0",
        "douyin,dy_post_998811,,-5,10,0,0,0.1,5.0,0",
    ])
    fb_csv = client.post("/api/v3/production/feedback/import", json={"format": "csv", "content": csv_text, "default_platform": "douyin"})
    assert fb_csv.status_code == 200, fb_csv.text
    fd = fb_csv.json()
    assert fd["imported"] == 3 and fd["matched_receipts"] == 2 and fd["unmatched_rows"] == 1
    assert run_id in fd["run_ids"] and len(fd["errors"]) == 1

    # 4. F09 Batch JSON feedback import matched by (run_id, variant_id)
    json_rows = json.dumps([{"run_id": run_id, "variant_id": "var-hook-a", "views": 180000, "likes": 12400, "completion_rate": 0.68}])
    fb_json = client.post("/api/v3/production/feedback/import", json={"format": "json", "content": json_rows})
    assert fb_json.status_code == 200, fb_json.text
    assert fb_json.json()["imported"] == 1 and fb_json.json()["matched_receipts"] == 1
    with Session() as db:
        run_row = db.get(ProductionRunModel, run_id)
        assert len(run_row.feedback_records or []) == 3
        assert any(r["publish_job_id"] == pub_job_id and r["metrics"]["views"] == 180000 for r in run_row.feedback_records)

    # 5. Golden Recipe search & lifecycle (rollback w/o history -> 404, promote_golden, deprecate, rollback prev & explicit target_version)
    s_us = client.get("/api/v3/recipes", params={"q": "反转", "market": "US"})
    assert s_us.status_code == 200, s_us.text
    sd = s_us.json()
    assert sd["total"] == 1 and sd["items"][0]["recipe_id"] == rec_us_id
    assert sd["items"][0]["status"] == "draft" and sd["items"][0]["runs_count"] == 1 and sd["items"][0]["history_count"] == 0

    r_no_hist = client.post(f"/api/v3/recipes/{rec_us_id}/lifecycle", json={"action": "rollback"})
    assert r_no_hist.status_code == 404

    r_gold = client.post(f"/api/v3/recipes/{rec_us_id}/lifecycle", json={"action": "promote_golden", "reason": "完播率超60%"})
    assert r_gold.status_code == 200, r_gold.text
    gd = r_gold.json()
    assert gd["status"] == "golden" and gd["version"] == 2 and gd["history_count"] == 1 and gd["audit_event_id"]

    s_gold = client.get("/api/v3/recipes", params={"status": "golden"})
    assert s_gold.json()["total"] == 1 and s_gold.json()["items"][0]["recipe_id"] == rec_us_id

    r_dep = client.post(f"/api/v3/recipes/{rec_us_id}/lifecycle", json={"action": "deprecate", "reason": "模板老化"})
    assert r_dep.status_code == 200 and r_dep.json()["status"] == "deprecated" and r_dep.json()["version"] == 3

    r_rb_prev = client.post(f"/api/v3/recipes/{rec_us_id}/lifecycle", json={"action": "rollback", "reason": "恢复黄金版"})
    assert r_rb_prev.status_code == 200 and r_rb_prev.json()["status"] == "golden" and r_rb_prev.json()["version"] == 4

    r_rb_v1 = client.post(f"/api/v3/recipes/{rec_us_id}/lifecycle", json={"action": "rollback", "target_version": 1, "reason": "回退初版"})
    assert r_rb_v1.status_code == 200 and r_rb_v1.json()["status"] == "draft" and r_rb_v1.json()["version"] == 5 and r_rb_v1.json()["history_count"] == 4


def test_module4_quarantine_days_gc_and_sam3_honest_diagnostic(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, tmp_path = ctx
    now = datetime(2026, 12, 25, 12, 0, tzinfo=UTC)
    vault = storage_gc.configured_vault()

    with Session() as db:
        proj = production.create_project(db, "GC安全验证", "测试")
        s_unlock = ShotModel(project_id=proj.id, scene_id="s1", order_index=1, title="未锁镜", locked=False)
        s_lock = ShotModel(project_id=proj.id, scene_id="s1", order_index=2, title="锁定镜", locked=True)
        db.add_all([s_unlock, s_lock])
        db.flush()

        a_exp = _store_asset(db, proj.id, b"EXPIRED-UNSELECTED-TAKE", "exp.mp4", source={"origin": "unselected_take"})
        a_fresh = _store_asset(db, proj.id, b"FRESH-UNSELECTED-TAKE", "fresh.mp4", source={"origin": "unselected_take"})
        a_locked = _store_asset(db, proj.id, b"LOCKED-SHOT-TAKE", "locked.mp4", source={"origin": "unselected_take"})
        a_sel = _store_asset(db, proj.id, b"SELECTED-TAKE-VIDEO", "sel.mp4", source={"origin": "generate"})
        a_orig = _store_asset(db, proj.id, b"USER-ORIGINAL-UPLOAD", "orig.mp4", source={"origin": "local_upload"})

        t_exp = TakeModel(shot_id=s_unlock.id, job_id="job-gc-exp", output_asset_ids=[a_exp.id], approved=False)
        t_fresh = TakeModel(shot_id=s_unlock.id, job_id="job-gc-fresh", output_asset_ids=[a_fresh.id], approved=False)
        t_sel = TakeModel(shot_id=s_unlock.id, job_id="job-gc-sel", output_asset_ids=[a_sel.id], approved=True)
        t_locked = TakeModel(shot_id=s_lock.id, job_id="job-gc-locked", output_asset_ids=[a_locked.id], approved=False)
        db.add_all([t_exp, t_fresh, t_sel, t_locked])
        db.flush()
        s_unlock.selected_take_id = t_sel.id
        db.commit()

        shas = {"exp": a_exp.sha256, "fresh": a_fresh.sha256, "locked": a_locked.sha256, "sel": a_sel.sha256, "orig": a_orig.sha256}
        aids = {"exp": a_exp.id, "fresh": a_fresh.id, "locked": a_locked.id, "sel": a_sel.id, "orig": a_orig.id}

    # Build an expired quarantine batch (10 days old > 7 days) + a fresh batch (2 days old < 7 days)
    q_old = vault.quarantine_dir / "batch-expired-01"
    q_old.mkdir(parents=True, exist_ok=True)
    for k in ("exp", "locked", "sel", "orig"):
        (q_old / shas[k]).write_bytes(b"quarantined-copy-" + k.encode())
    (q_old / "manifest.json").write_text(
        json.dumps(
            {
                "batch_id": "batch-expired-01",
                "created_at": (now - timedelta(days=10)).isoformat(),
                "items": [
                    {"sha256": shas["exp"], "asset_id": aids["exp"]},
                    {"sha256": shas["locked"], "asset_id": aids["locked"]},
                    {"sha256": shas["sel"], "asset_id": aids["sel"]},
                    {"sha256": shas["orig"], "asset_id": aids["orig"], "is_original": True},
                ],
            }
        ),
        encoding="utf-8",
    )
    q_new = vault.quarantine_dir / "batch-fresh-02"
    q_new.mkdir(parents=True, exist_ok=True)
    (q_new / shas["fresh"]).write_bytes(b"fresh-quarantine-copy")
    (q_new / "manifest.json").write_text(
        json.dumps({"batch_id": "batch-fresh-02", "created_at": (now - timedelta(days=2)).isoformat(), "items": [{"sha256": shas["fresh"], "asset_id": aids["fresh"]}]}),
        encoding="utf-8",
    )

    with Session() as db:
        res = storage_gc.run_safe_gc(db, now=now)
        db.commit()
    qp = res["quarantine_purged"]
    assert qp["quarantine_days"] == int(load_config("storage.json")["gc"]["quarantine_days"])
    assert qp["purged_count"] == 1 and qp["purged_shas"] == [shas["exp"]]
    assert qp["skipped_protected"] == 3 and qp["kept_within_window"] == 1
    assert not (q_old / shas["exp"]).exists()
    assert (q_old / shas["locked"]).is_file() and (q_old / shas["sel"]).is_file() and (q_old / shas["orig"]).is_file()
    assert (q_new / shas["fresh"]).is_file()

    # Endpoint wiring check: POST /api/v1/platform/storage/gc/run honors quarantine_days override (P1-5)
    gc_api = client.post("/api/v1/platform/storage/gc/run", json={"quarantine_days": 1})
    assert gc_api.status_code == 200 and gc_api.json()["quarantine_purged"]["quarantine_days"] == 1
    assert shas["fresh"] in gc_api.json()["quarantine_purged"]["purged_shas"]
    assert not (q_new / shas["fresh"]).exists()

    # SAM3 honest missing-checkpoint diagnostic (A05-02/A07-03/A28-06)
    wf_cfg = load_config("generation_workflows.json")
    sam3_entry = next(e for e in wf_cfg["capabilities"]["video.segment"] if e["model"] == "sam3")
    assert sam3_entry["gated_checkpoints"][0]["hf_gated"] is True
    assert sam3_entry["gated_checkpoints"][0]["repo_id"] == "facebookresearch/sam3"
    models_root = tmp_path / "empty_models"
    monkeypatch.setenv("NARRALUME_MODELS_DIR", str(models_root))
    expected_ckpt = models_root / "checkpoints" / "sam3.1_multiplex_fp16.safetensors"

    diag_missing = diagnostics.run_diagnostics()
    sam3_miss = next((g for g in (diag_missing.get("gated_models") or []) if g.get("model") == "sam3"), None)
    assert sam3_miss is not None
    assert sam3_miss["code"] == "hf_gated_checkpoint_missing"
    assert sam3_miss["hf_gated"] is True and sam3_miss["silent_fallback"] is False
    assert sam3_miss["repo_id"] == "facebookresearch/sam3"
    assert Path(sam3_miss["target_path"]) == expected_ckpt

    expected_ckpt.parent.mkdir(parents=True, exist_ok=True)
    expected_ckpt.write_bytes(b"SAM3-WEIGHT-BYTES")
    diag_present = diagnostics.run_diagnostics()
    sam3_ready = next((g for g in (diag_present.get("gated_models") or []) if g.get("model") == "sam3"), None)
    assert sam3_ready is not None and sam3_ready["present"] is True and sam3_ready["code"] == "ok"


def test_module4_a25_pts_proxy_loudness_and_a20_model_auto_select(ctx):
    client, Session, tmp_path = ctx
    ffmpeg = media_engine.find_ffmpeg_binary("ffmpeg")
    assert ffmpeg, "Bundled Shotcut ffmpeg must be available for real A25-05/A25-12 verification"

    # A25-05: Real FFmpeg VFR + non-zero-PTS (MPEG-TS) -> CFR normalization + MLT source_pts mapping
    src_ts = tmp_path / "src_vfr_nonzero_pts.ts"
    dst_mp4 = tmp_path / "dst_cfr24.mp4"
    gen = subprocess.run(
        [
            ffmpeg, "-y", "-v", "error",
            "-f", "lavfi", "-i", "testsrc=duration=1.5:size=320x180:rate=30",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5:sample_rate=48000",
            "-output_ts_offset", "1.5",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
            "-c:a", "aac", "-ar", "48000", "-f", "mpegts", str(src_ts),
        ],
        capture_output=True,
        text=True,
        check=False,
        timeout=60,
    )
    assert gen.returncode == 0 and src_ts.is_file(), gen.stderr
    src_probe = media_engine.probe_media(src_ts)
    assert (src_probe.get("video") or {}).get("start_pts", 0) > 0
    norm = media_engine.normalize_vfr_to_cfr(src_ts, dst_mp4, target_fps=24)
    assert norm["ok"] is True and norm["source_start_pts"] > 0
    assert norm["output_fps"] == "24/1" and norm["output_start_pts"] == 0
    assert norm["within_one_frame"] is True and norm["av_drift_s"] <= (1.0 / 24.0) + 1e-4

    # P0-5: Real production API POST /api/v1/assets/{asset_id}/normalize produces Vault CFR asset + lineage
    with Session() as db:
        norm_proj = production.create_project(db, "PTS正规化接口验证", "测试")
        ts_asset = _store_asset(db, norm_proj.id, src_ts.read_bytes(), "broadcast_offset.ts", mime="video/mp2t")
        db.commit()
        ts_asset_id = ts_asset.id

    n_res = client.post(f"/api/v1/assets/{ts_asset_id}/normalize", json={"target_fps": 24})
    assert n_res.status_code == 200, n_res.text
    nd = n_res.json()
    assert nd["normalized"] is True and nd["already_cfr"] is False and nd["normalized_asset_id"] != ts_asset_id
    assert nd["report"]["output_fps"] == "24/1" and nd["report"]["within_one_frame"] is True
    norm_asset_id = nd["normalized_asset_id"]
    with Session() as db:
        src_row = db.get(AssetModel, ts_asset_id)
        norm_row = db.get(AssetModel, norm_asset_id)
        assert norm_row is not None and storage_gc.configured_vault().object_path(norm_row.sha256).is_file()
        assert src_row.media_info.get("normalized_asset_id") == norm_asset_id
        edge = db.scalar(select(AssetDependencyModel).where(AssetDependencyModel.upstream_asset_id == ts_asset_id, AssetDependencyModel.downstream_asset_id == norm_asset_id, AssetDependencyModel.relation == "media.normalize"))
        assert edge is not None
    # Calling normalize on an already-CFR zero-PTS asset without force returns already_cfr=True
    n_again = client.post(f"/api/v1/assets/{norm_asset_id}/normalize", json={})
    assert n_again.status_code == 200 and n_again.json()["already_cfr"] is True and n_again.json()["normalized"] is False

    render_cfg = load_config("render.json")
    preset_name = "h264_standard" if "h264_standard" in render_cfg["presets"] else next(iter(render_cfg["presets"]))
    platform_cfg = load_config("platform.json")
    default_aspect = platform_cfg["project_defaults"]["aspect"]
    w, h = platform_cfg["aspects"][default_aspect]
    render_cfg = {**render_cfg, "presets": {**render_cfg["presets"], preset_name: {"width": w, "height": h, **render_cfg["presets"][preset_name]}}}
    tl = {
        "fps": {"num": 24, "den": 1},
        "tracks": [
            {
                "id": "v1",
                "kind": "video",
                "clips": [
                    {
                        "id": "clip-1",
                        "asset_id": "a_master",
                        "source_pts": 48,
                        "source_time_base": {"num": 1, "den": 24},
                        "timeline_start_frame": 0,
                        "timeline_duration_frames": 24,
                    }
                ],
            }
        ],
    }
    built_mlt = mlt_project.MltProject(tl, render_cfg, preset_name, {"a_master": "video/mp4"}).build()
    assert 'in="48"' in built_mlt["mlt"] and "{{asset:a_master}}" in built_mlt["mlt"]

    # A25-07: Proxy creation, disk purge rebuild detection & master-only final render relink
    with Session() as db:
        proj = production.create_project(db, "代理重建验证", "测试")
        master = _store_asset(db, proj.id, dst_mp4.read_bytes(), "master.mp4")
        proxy = _store_asset(db, proj.id, b"PROXY-PREVIEW-BYTES", "master_proxy.mp4", source={"origin": "proxy"})
        master.proxy_ids = [proxy.id]
        prev_job = JobModel(project_id=proj.id, kind="media.proxy", idempotency_key=f"proxy:{master.id}", input_assets=[master.id], outputs=[proxy.id], state="succeeded")
        db.add(prev_job)
        db.commit()
        proj_id, master_id, master_sha, proxy_id, proxy_sha, prev_job_id = proj.id, master.id, master.sha256, proxy.id, proxy.sha256, prev_job.id

    p_live = client.post(f"/api/v1/assets/{master_id}/proxy", json={})
    assert p_live.status_code == 200 and p_live.json()["rebuilt"] is False and proxy_id in p_live.json()["proxy_ids"]

    # Purge proxy file on disk while master stays intact -> next call MUST detect & rebuild
    vault = storage_gc.configured_vault()
    vault.object_path(proxy_sha).unlink()
    assert vault.object_path(master_sha).is_file()
    p_rebuilt = client.post(f"/api/v1/assets/{master_id}/proxy", json={})
    assert p_rebuilt.status_code == 200
    assert p_rebuilt.json()["rebuilt"] is True and p_rebuilt.json()["proxy_ids"] == []
    assert p_rebuilt.json()["job"]["id"] != prev_job_id
    assert p_rebuilt.json()["job"]["state"] in {"queued", "WAITING_DEVICE"}
    assert hashlib.sha256(vault.object_path(master_sha).read_bytes()).hexdigest() == master_sha

    with Session() as db:
        proj = db.get(ProjectModel, proj_id)
        proj.timeline_data = {
            "fps": {"num": 24, "den": 1},
            "tracks": [{"id": "v1", "kind": "video", "clips": [{"asset_id": master_id, "timeline_start_frame": 0, "timeline_duration_frames": 24}]}],
        }
        rjob = production.add_render_job(db, proj_id, "h264_standard")
        assert master_id in rjob.input_assets and proxy_id not in rjob.input_assets

    # A25-12: Real FFmpeg loudnorm + ebur128 LUFS/true-peak verification & tools.json -tp wiring
    tools_cfg = load_config("tools.json")
    loud_entry = next(t for t in tools_cfg["capabilities"]["audio.mix"] if (t.get("when") or {}).get("mode") == "loudnorm")
    assert ["-tp", "{true_peak}"] in loud_entry["command"]
    assert "-t" in loud_entry["command"] and "{lufs}" in loud_entry["command"]

    raw_wav, norm_wav = tmp_path / "raw_440.wav", tmp_path / "norm_14.wav"
    assert subprocess.run([ffmpeg, "-y", "-v", "error", "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000", str(raw_wav)], check=False, timeout=30).returncode == 0
    assert subprocess.run([ffmpeg, "-y", "-v", "error", "-i", str(raw_wav), "-af", "loudnorm=I=-14:TP=-1.0:LRA=11", "-ar", "48000", str(norm_wav)], check=False, timeout=30).returncode == 0
    meas = quality_adapter.measure_loudness_ebur128(norm_wav, target_lufs=-14.0, tolerance_lu=1.0, max_true_peak_dbtp=-1.0)
    assert meas["ok"] is True and meas["lufs_ok"] is True and meas["peak_ok"] is True
    assert abs(meas["integrated_lufs"] - (-14.0)) <= 1.0 and meas["true_peak_dbtp"] <= -1.0

    # A20-13: POST /api/v1/models/auto-select chooses compatible human-benchmarked model & refuses impossible VRAM
    with Session() as db:
        w_gpu = WorkerModel(
            id="w-gpu-s3a",
            pool="video",
            gpu_uuid="gpu-uuid-s3a",
            gpu_name="dev-16g-card",
            vram_bytes=16 * 1024**3,
            health="online",
            last_seen=datetime.now(UTC),
            capability_manifest={"acceleration": {"arch": "sm_89"}},
        )
        db.add(w_gpu)
        db.add(
            QualificationModel(
                device_uuid="gpu-uuid-s3a",
                pool="video",
                task_type="video.generate",
                model_lock="default",
                evidence_hash="bench-ev-s3a",
                enabled=True,
                expiry=datetime.now(UTC) + timedelta(days=30),
            )
        )
        first_vid_model = load_config("generation_workflows.json")["capabilities"]["video.generate"][0]["model"]
        emit_event(db, "benchmark.recorded", {"capability": "video.generate", "model": first_vid_model, "quant_format": "fp8_scaled", "quality_score": 0.92, "latency_s": 18.0, "human_reviewed": True})
        db.commit()

    sel_ok = client.post("/api/v1/models/auto-select", json={"capability": "video.generate", "max_vram_gb": 16.0})
    assert sel_ok.status_code == 200, sel_ok.text
    sd = sel_ok.json()
    assert sd["selected"] is not None and sd["selected"]["model"] and sd["selected"]["quant_format"]

    sel_fail = client.post("/api/v1/models/auto-select", json={"capability": "video.generate", "max_vram_gb": 1.0})
    assert sel_fail.status_code == 422
    assert sel_fail.json()["detail"]["silent_downgrade"] is False


def test_p0_2_p0_3_matrix_persistence_and_series_replace_delete(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _ = ctx
    captured_states: list[dict[str, Any]] = []

    async def _fake_start_series(_batch_id: str, state: dict[str, Any]):
        captured_states.append(state)

    async def _fake_launch_run(_db, _run):
        return None

    monkeypatch.setattr(production.orchestrator, "start_series_production", _fake_start_series)
    monkeypatch.setattr(production, "launch_run", _fake_launch_run)

    with Session() as db:
        series = SeriesModel(
            title="矩阵与替换测试剧",
            genre="short_drama",
            story_bible={
                "static_bible": {
                    "glossary": {"旧词条": "OldTerm", "保留词": "KeepTerm"},
                    "style_lock": {"palette": "noir", "lens": "35mm", "reference_ids": ["ref-sys-keep"]},
                }
            },
        )
        db.add(series)
        db.flush()
        production.create_project(db, "第1集", "test", series_id=series.id, episode_number=1)
        db.commit()
        sid = series.id

    # P0-3: replace_glossary=True deletes removed terms; replace_style_lock=True replaces editable keys while keeping reference_ids
    upd = client.patch(
        f"/api/v1/series/{sid}",
        json={
            "glossary": {"保留词": "KeepTerm"},
            "replace_glossary": True,
            "style_lock": {"palette": "warm_gold"},
            "replace_style_lock": True,
        },
    )
    assert upd.status_code == 200, upd.text
    st = upd.json()["static_bible"]
    assert st["glossary"] == {"保留词": "KeepTerm"} and "旧词条" not in st["glossary"]
    assert st["style_lock"] == {"palette": "warm_gold", "reference_ids": ["ref-sys-keep"]} and "lens" not in st["style_lock"]

    # P0-2: SeriesProduceReq persists scope/source/strategy/recipe_id/reference_ids/policy & reads back via production-status
    prod = client.post(
        f"/api/v1/series/{sid}/produce",
        json={
            "scope": "full_series",
            "source": "viral_reference",
            "strategy": "ab_matrix",
            "recipe_id": "rec-golden-01",
            "reference_ids": ["ref-a", "ref-b"],
            "policy": {"hook_budget_ratio": 0.3},
        },
    )
    assert prod.status_code == 200, prod.text
    pd = prod.json()
    assert pd["production_policy"]["scope"] == "full_series"
    assert pd["production_policy"]["source"] == "viral_reference"
    assert pd["production_policy"]["strategy"] == "ab_matrix"
    assert pd["production_policy"]["recipe_id"] == "rec-golden-01"
    assert pd["production_policy"]["reference_ids"] == ["ref-a", "ref-b"]
    assert pd["production_policy"]["hook_budget_ratio"] == 0.3
    assert captured_states and captured_states[-1]["policy"]["recipe_id"] == "rec-golden-01"

    status_res = client.get(f"/api/v1/series/{sid}/production-status")
    assert status_res.status_code == 200
    assert status_res.json()["production_policy"]["strategy"] == "ab_matrix"
    assert status_res.json()["production_policy"]["recipe_id"] == "rec-golden-01"

    # P0-2: OneClickReq persists scope/source/strategy/recipe_id/reference_ids in project.settings & run.inputs
    oc = client.post(
        "/api/v1/projects/one-click",
        json={
            "idea": "豪门女配逆袭商战，开场3秒亮出股权收购书",
            "scope": "single_episode",
            "source": "golden_recipe",
            "strategy": "pilot_first",
            "recipe_id": "rec-golden-01",
            "reference_ids": ["ref-a"],
        },
    )
    assert oc.status_code == 200, oc.text
    od = oc.json()
    assert od["setup"]["scope"] == "single_episode" and od["setup"]["recipe_id"] == "rec-golden-01"
    with Session() as db:
        p_row = db.get(ProjectModel, od["project"]["id"])
        r_row = db.get(WorkflowRunModel, od["run"]["id"])
        assert p_row.settings["production_setup"]["strategy"] == "pilot_first"
        assert p_row.settings["production_setup"]["recipe_id"] == "rec-golden-01"
        assert p_row.settings["reference_ids"] == ["ref-a"]
        assert r_row.inputs["setup"]["source"] == "golden_recipe"
        assert r_row.inputs["setup"]["reference_ids"] == ["ref-a"]
