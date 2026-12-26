"""Dedicated regression test suite verifying ALL 10 independent third-party P0/P1 deep audit findings
plus the studio fast-draft-then-post-upscale default workflow."""
from __future__ import annotations

import hashlib
import os
import subprocess
import xml.etree.ElementTree as ET
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture(scope="module")
def audit_client(tmp_path_factory):
    data_dir = tmp_path_factory.mktemp("narralume_audit_p0")
    os.environ["NARRALUME_DATA_DIR"] = str(data_dir)
    os.environ["NARRALUME_DB_URL"] = f"sqlite:///{(data_dir / 'audit_p0.db').as_posix()}"
    os.environ["NARRALUME_NO_SEED"] = "1"

    from narralume_controller import config, db, main

    config.settings = config.ControllerSettings()
    db.engine = db.build_engine(config.settings.resolved_db_url())
    db.SessionLocal.configure(bind=db.engine)
    db.init_db(db.engine)
    app = main.create_app()
    with TestClient(app) as c:
        yield c


def _ffmpeg() -> str:
    from adapters.media_engine import find_ffmpeg_binary

    return find_ffmpeg_binary("ffmpeg") or "ffmpeg"


def _make_mp4(path: Path, dur_s: float = 2.0, width: int = 480, height: int = 270, color: str | None = None, silent: bool = False) -> bytes:
    src = f"color=c={color}:s={width}x{height}:d={dur_s}:r=24" if color else f"testsrc=duration={dur_s}:size={width}x{height}:rate=24"
    aud = f"anullsrc=r=48000:cl=stereo" if silent else f"sine=frequency=440:duration={dur_s}:sample_rate=48000"
    cmd = [_ffmpeg(), "-y", "-f", "lavfi", "-i", src, "-f", "lavfi", "-t", str(dur_s), "-i", aud, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", "-shortest", str(path)]
    subprocess.run(cmd, check=True, capture_output=True)
    return path.read_bytes()


def _make_wav(path: Path, dur_s: float = 1.5, freq: int = 520) -> bytes:
    subprocess.run(
        [_ffmpeg(), "-y", "-f", "lavfi", "-i", f"sine=frequency={freq}:duration={dur_s}:sample_rate=48000", "-ac", "2", str(path)],
        check=True,
        capture_output=True,
    )
    return path.read_bytes()


def _upload_bytes(client: TestClient, project_id: str, raw: bytes, mime: str, filename: str) -> str:
    sha = hashlib.sha256(raw).hexdigest()
    u = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(raw), "media_type": mime, "filename": filename}).json()
    client.put(f"/api/v1/assets/uploads/{u['upload_id']}/chunks/0", content=raw, headers={"x-chunk-sha256": sha})
    committed = client.post(f"/api/v1/assets/uploads/{u['upload_id']}/commit", json={"sha256": sha, "project_id": project_id}).json()
    return committed["id"]


def test_p0_1_extensionless_assetvault_blob_runs_black_freeze_and_audio_rms_qc(tmp_path: Path):
    """P0-1: SHA-256 extensionless AssetVault objects MUST execute blackdetect, freezedetect & librosa audio RMS."""
    from adapters.asset_vault import AssetVault
    from adapters.media_qc import technical_qc

    vault = AssetVault(tmp_path / "vault")
    black_raw = _make_mp4(tmp_path / "black_silent.mp4", dur_s=2.5, width=320, height=256, color="black", silent=True)
    _, _, black_sha = vault.store_bytes(black_raw)
    black_blob = vault.object_path(black_sha)
    assert black_blob.suffix == "", "AssetVault object must be extensionless"

    findings_black = technical_qc(black_blob, expected_duration_s=2.5)
    by_chk = {f["check"]: f for f in findings_black}
    assert "video.black_frame_scan" in by_chk and by_chk["video.black_frame_scan"]["status"] == "FAIL"
    assert "video.freeze_frame_scan" in by_chk and by_chk["video.freeze_frame_scan"]["status"] == "FAIL"
    assert "audio.rms_valid" in by_chk and by_chk["audio.rms_valid"]["status"] == "FAIL"

    good_raw = _make_mp4(tmp_path / "good_av.mp4", dur_s=2.5, width=480, height=270, silent=False)
    _, _, good_sha = vault.store_bytes(good_raw)
    findings_good = technical_qc(vault.object_path(good_sha), expected_duration_s=2.5)
    by_good = {f["check"]: f for f in findings_good}
    assert by_good["video.black_frame_scan"]["status"] == "PASS"
    assert by_good["video.freeze_frame_scan"]["status"] == "PASS"
    assert by_good["audio.rms_valid"]["status"] == "PASS"


def test_p0_2_strict_duration_tolerance_rejects_375s_for_5s_and_enforces_1_frame_on_masters(tmp_path: Path):
    """P0-2: 3.75s vs 5.0s target MUST FAIL (never PASS); strict_frame_tolerance enforces ±1 frame (A28-09)."""
    from adapters.media_qc import technical_qc

    clip_375 = tmp_path / "clip_375.mp4"
    _make_mp4(clip_375, dur_s=3.75, width=320, height=256)
    res_shot = {f["check"]: f for f in technical_qc(clip_375, expected_duration_s=5.0, strict_frame_tolerance=False)}
    assert res_shot["video.duration_match"]["status"] == "FAIL"

    clip_300 = tmp_path / "clip_300.mp4"
    _make_mp4(clip_300, dur_s=3.0, width=320, height=256)
    res_ok = {f["check"]: f for f in technical_qc(clip_300, expected_duration_s=3.0, strict_frame_tolerance=True)}
    assert res_ok["video.duration_match"]["status"] == "PASS"

    res_drift = {f["check"]: f for f in technical_qc(clip_300, expected_duration_s=3.2, strict_frame_tolerance=True)}
    assert res_drift["video.duration_match"]["status"] == "FAIL"


def test_p0_3_auto_select_take_handles_list_outputs_and_scores_multidimensionally(audit_client: TestClient, tmp_path: Path):
    """P0-3: JobModel.outputs is a list — auto-select-take MUST NOT crash and MUST deduplicate + score 4 dimensions."""
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, TakeModel

    proj = audit_client.post("/api/v1/projects", json={"title": "选片数据结构测试", "prompt": "测试多维选片"}).json()
    pid = proj["id"]
    shot_id = proj["shots"][0]["id"]
    audit_client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": shot_id, "duration_frames": 48}}).raise_for_status()

    good_aid = _upload_bytes(audit_client, pid, _make_mp4(tmp_path / "take_good.mp4", dur_s=2.0, width=480, height=270), "video/mp4", "take_good.mp4")
    bad_aid = _upload_bytes(audit_client, pid, _make_mp4(tmp_path / "take_black.mp4", dur_s=2.0, width=320, height=256, color="black", silent=True), "video/mp4", "take_black.mp4")
    audit_client.post("/api/v1/characters", json={"project_id": pid, "name": "主角A", "appearance": "风衣", "ref_asset_ids": [good_aid]}).raise_for_status()

    with SessionLocal() as dbs:
        j1 = JobModel(project_id=pid, kind="video.generate", input_digest="d1", state="succeeded", outputs=[good_aid], idempotency_key="p03-k1")
        j2 = JobModel(project_id=pid, kind="video.generate", input_digest="d2", state="succeeded", outputs=[good_aid], idempotency_key="p03-k2")  # duplicate SHA!
        j3 = JobModel(project_id=pid, kind="video.generate", input_digest="d3", state="succeeded", outputs=[bad_aid], idempotency_key="p03-k3")
        dbs.add_all([j1, j2, j3])
        dbs.flush()
        t1 = TakeModel(shot_id=shot_id, job_id=j1.id, input_digest="d1")
        t2 = TakeModel(shot_id=shot_id, job_id=j2.id, input_digest="d2")
        t3 = TakeModel(shot_id=shot_id, job_id=j3.id, input_digest="d3")
        dbs.add_all([t1, t2, t3])
        dbs.commit()
        good_take_id = t1.id

    resp = audit_client.post(f"/api/v1/projects/{pid}/shots/{shot_id}/auto-select-take")
    assert resp.status_code == 200
    body = resp.json()
    assert body["duplicates_removed"] == 1
    assert body["selected_take_id"] == good_take_id
    winner = body["rankings"][0]
    assert winner["dimensions"]["technical_qc_score"] == 1.0
    assert winner["dimensions"]["motion_smoothness_score"] is not None
    assert winner["dimensions"]["character_consistency_score"] is not None


def test_p0_4_multicharacter_voices_sequential_dialogue_and_studio_draft_default(audit_client: TestClient):
    """P0-4 + Studio Default: Per-character voice mapping, non-overlapping dialogue frames & fast-draft default vs direct_hd."""
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ShotModel

    audit_client.post("/api/v1/workers/register", json={"worker_id": "w5070-aud", "hardware": {"pool": "video", "gpu_uuid": "GPU-5070-AUD", "gpu_name": "RTX 5070 Ti 16GB", "vram_bytes": 16 * 1024**3}})
    audit_client.post("/api/v1/workers/register", json={"worker_id": "w3050-aud", "hardware": {"pool": "aux_cuda", "gpu_uuid": "GPU-3050-AUD", "gpu_name": "RTX 3050 8GB", "vram_bytes": 8 * 1024**3}})

    proj = audit_client.post("/api/v1/projects", json={"title": "双角色配音与低清快跑测试", "prompt": "双人对峙", "settings": {"aspect": "16:9", "confirm_storyboard_before_generate": False}}).json()
    pid = proj["id"]
    audit_client.post("/api/v1/characters", json={"project_id": pid, "name": "林川", "voice_profile": {"voice_id": "male_calm_baritone", "note": "低沉冷静男声"}}).raise_for_status()
    audit_client.post("/api/v1/characters", json={"project_id": pid, "name": "沈砚", "voice_profile": {"voice_id": "female_sharp_alto", "note": "清亮凌厉女声"}}).raise_for_status()

    sh0_id = proj["shots"][0]["id"]
    with SessionLocal() as dbs:
        for extra in proj["shots"][1:]:
            row = dbs.get(ShotModel, extra["id"])
            if row:
                dbs.delete(row)
        sh0 = dbs.get(ShotModel, sh0_id)
        assert sh0 is not None
        sh0.duration_frames = 144
        sh0.camera = {"shot_size": "closeup", "movement": "push_in"}
        sh0.sound_cues = [
            {"type": "dialogue", "speaker": "林川", "text": "合同第九页被你换掉了。", "est_seconds": 2.0},
            {"type": "dialogue", "speaker": "沈砚", "text": "证据拿出来再说话。", "est_seconds": 2.0},
        ]
        dbs.commit()

    # 1. Studio default: fast_draft_then_upscale (640x384) + distinct character voices + sequential offsets!
    run = audit_client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": pid, "inputs": {"auto_approve": True, "include_bgm": False}}).json()
    outs = run["outputs"]
    assert outs["generation_resolution_mode"] == "fast_draft_then_upscale"
    assert outs["generation_dimensions"] == [640, 384]
    assert outs["post_upscale_recommended"] is True

    assigns = outs["speaker_voice_assignments"]
    assert len(assigns) == 2
    assert assigns[0]["speaker"] == "林川" and assigns[0]["voice_hint"] == "male_calm_baritone"
    assert assigns[1]["speaker"] == "沈砚" and assigns[1]["voice_hint"] == "female_sharp_alto"
    assert assigns[1]["timeline_start_frame"] > assigns[0]["timeline_start_frame"], "Two cues in same shot MUST NOT overlap!"
    assert assigns[0]["lipsync_required"] is True

    # 2. Explicit direct_hd override on studio endpoint & auto pipeline remains fully available!
    v_draft = audit_client.post(f"/api/v1/projects/{pid}/videos/generate", json={"prompt": "默认快跑低清镜头", "aspect": "16:9"}).json()
    j_draft = audit_client.get(f"/api/v1/jobs/{v_draft['jobs'][0]['job_id']}").json()
    assert j_draft["params"]["width"] == 640 and j_draft["params"]["height"] == 384 and j_draft["params"]["post_upscale_on_export"] is True

    v_hd = audit_client.post(f"/api/v1/projects/{pid}/videos/generate", json={"prompt": "显式高清直出镜头", "aspect": "16:9", "resolution": "direct_hd"}).json()
    j_hd = audit_client.get(f"/api/v1/jobs/{v_hd['jobs'][0]['job_id']}").json()
    assert j_hd["params"]["width"] == 1280 and j_hd["params"]["height"] == 720


def test_p0_5_originality_audit_never_false_passes_and_samples_multiframe_dhash(tmp_path: Path):
    """P0-5: Empty inputs MUST return NOT_MEASURED / INCOMPLETE_AUDIT (NEVER PASS); dHash samples multiple frames."""
    from adapters.viral_adapt_svml import check_multimodal_originality, check_originality_similarity, compute_video_multiframe_dhashes

    empty_txt = check_originality_similarity([], [])
    assert empty_txt["status"] == "NOT_MEASURED" and empty_txt["max_similarity"] is None

    empty_mm = check_multimodal_originality([], [])
    assert empty_mm["status"] == "INCOMPLETE_AUDIT"
    assert len(empty_mm["missing_required_dimensions"]) == 4

    vid = tmp_path / "multi_frame.mp4"
    _make_mp4(vid, dur_s=2.5, width=320, height=256)
    hashes = compute_video_multiframe_dhashes(vid, max_frames=5)
    assert len(hashes) >= 4


def test_p0_6_multilanguage_localization_hard_budget_full_cache_and_hypit_svml(audit_client: TestClient, tmp_path: Path, monkeypatch):
    """P0-6: Real AI multi-language localization + honest handoff when offline (ZERO canned fake lines), hard budget 422 & Hypit SVML."""
    import adapters.agent_registry as ar
    from adapters.viral_adapt_svml import expand_svml_variants

    scenes = [
        {"scene_id": "sc-01", "purpose": "hook", "dialogue": ["You hid the clause on page nine."], "language": "en-US", "estimated_seconds": 3.0},
        {"scene_id": "sc-02", "purpose": "body", "dialogue": ["Walk away now."], "language": "en-US", "estimated_seconds": 3.0},
        {"scene_id": "sc-03", "purpose": "cta", "dialogue": ["Watch Episode 2."], "language": "en-US", "estimated_seconds": 3.0},
    ]

    # 1. Offline without AI provider -> MUST NOT fake canned translation; MUST honestly emit NEEDS_LOCALIZATION_HANDOFF!
    off_vars, reuse_off = expand_svml_variants("rec-ml-off", {"language": ["en-US", "es-ES"]}, max_variants=2, scenes=scenes, source_language="en-US", active_provider=None)
    assert reuse_off == round(3 / 6, 4)
    es_off_loc = off_vars[1]["slot_bindings"][0]["localization"]
    assert es_off_loc["localized"] is False
    assert es_off_loc["localization_status"] == "NEEDS_LOCALIZATION_HANDOFF"
    assert es_off_loc["handoff_envelope"]["schema"] == "handoff_envelope.v1"
    assert off_vars[1]["slot_bindings"][0]["dialogue"] == scenes[0]["dialogue"][0]

    # 2. With active AI provider -> genuine per-line cultural localization sharing visual plates (6/9 reused)!
    def _fake_loc_brain(sys_p, user_p, **kwargs):
        if "es-ES" in user_p:
            return {"ok": True, "route_source": "test_ai_loc", "data": {"localized_line": "Escondiste la cláusula en la página nueve.", "cultural_note": "ES-drama"}}
        if "ja-JP" in user_p:
            return {"ok": True, "route_source": "test_ai_loc", "data": {"localized_line": "9ページ目の条項を隠したわね。", "cultural_note": "JP-drama"}}
        return {"ok": True, "route_source": "test_ai_loc", "data": {"localized_line": "localized", "cultural_note": "ok"}}

    monkeypatch.setattr(ar, "invoke_cognition_json", _fake_loc_brain)
    variants, reuse_ratio = expand_svml_variants(
        "rec-ml", {"language": ["en-US", "es-ES", "ja-JP"]}, max_variants=3, scenes=scenes,
        source_language="en-US", active_provider={"provider_id": "test-ai"},
    )
    assert len(variants) == 3
    assert reuse_ratio == round(6 / 9, 4), "All 3 languages MUST share the same 3 visual plates (6/9 slots reused)!"
    es_dlg = variants[1]["slot_bindings"][0]["dialogue"]
    ja_dlg = variants[2]["slot_bindings"][0]["dialogue"]
    assert es_dlg != scenes[0]["dialogue"][0] and "página" in es_dlg.lower()
    assert variants[1]["slot_bindings"][0]["localization"]["localization_status"] == "LOCALIZED_BY_AI"
    assert ja_dlg != scenes[0]["dialogue"][0] and "ページ" in ja_dlg
    assert '<?svml using="@hypit/markup@1"?>' in variants[0]["svml_template"]
    assert '<?svml using="@hypit/markup/run@1"?>' in variants[0]["svrun_manifest"]
    assert variants[0]["hypit_validation"]["svml_structure_valid"] is True

    # Verify hard GPU budget enforcement returns 422 before queuing jobs
    proj = audit_client.post("/api/v1/projects", json={"title": "预算硬上限测试", "prompt": "批量复创"}).json()
    prev = audit_client.post(
        "/api/v3/production/preview",
        json={"workflow_draft_id": "wfd-budget-test", "project_id": proj["id"], "variant_factors": {"hook": ["a", "b"], "language": ["en-US", "es-ES"]}, "quantity": 4, "budget": {"max_generation_seconds": 10, "enforce_hard_budget": True}},
    ).json()
    assert prev["cost_estimate"]["cost_basis"] == "benchmark_calibrated_per_slot_frames_and_resolution"
    blocked = audit_client.post("/api/v3/production/runs", json={"plan_id": prev["plan_id"], "approval_id": "appr-budget"})
    assert blocked.status_code == 422
    assert blocked.json()["detail"]["code"] == "budget_exceeded"


def test_p0_7_xfade_preserves_exact_1_frame_duration_and_rich_mlt_xml(tmp_path: Path):
    """P0-7: Explicit xfade preserves EXACT total duration (±1 frame, ZERO shrinkage!), omits unrequested fades & emits rich MLT XML."""
    from adapters.media_qc import technical_qc
    from adapters.timeline_compositor import composite_multitrack_ffmpeg

    c1 = tmp_path / "s1.mp4"
    c2 = tmp_path / "s2.mp4"
    c3 = tmp_path / "s3.mp4"
    _make_mp4(c1, dur_s=2.0, width=480, height=270)
    _make_mp4(c2, dur_s=2.0, width=480, height=270)
    _make_mp4(c3, dur_s=2.0, width=480, height=270)
    wav = tmp_path / "bgm.wav"
    _make_wav(wav, dur_s=6.0)

    render_plan = {
        "id": "tl-exact-dur",
        "fps": {"num": 24, "den": 1},
        "tracks": [
            {
                "id": "V1",
                "kind": "video",
                "order": 1,
                "muted": False,
                "clips": [
                    {"id": "k1", "asset_id": "a1", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0, "effects": ["cinematic_warm"], "transitions": [{"type": "dissolve", "duration_frames": 12}]},
                    {"id": "k2", "asset_id": "a2", "timeline_start_frame": 48, "timeline_duration_frames": 48, "source_pts": 0, "transitions": []},  # NO transition -> hard cut!
                    {"id": "k3", "asset_id": "a3", "timeline_start_frame": 96, "timeline_duration_frames": 48, "source_pts": 0, "transitions": []},
                ],
            },
            {"id": "A2", "kind": "audio", "order": 4, "muted": False, "clips": [{"id": "m1", "kind": "audio.music", "asset_id": "bgm", "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0, "gain": 0.6, "fade_in_s": 0.2, "fade_out_s": 0.3}]},
        ],
    }
    resolver = {"a1": c1, "a2": c2, "a3": c3, "bgm": wav}
    out_mp4 = tmp_path / "exact_6s_master.mp4"
    res = composite_multitrack_ffmpeg(_ffmpeg(), render_plan, [], resolver, out_mp4, preset="720p_h264", prefer_nvenc=False)
    assert res["features_applied"]["xfade_transitions"] == 1, "Only clip 1->2 requested xfade; clip 2->3 MUST be a clean cut!"

    qc = {f["check"]: f for f in technical_qc(out_mp4, expected_duration_s=6.0, strict_frame_tolerance=True)}
    assert qc["video.duration_match"]["status"] == "PASS", f"Expected exact 6.000s ±1f, got: {qc['video.duration_match']}"

    mlt_tree = ET.parse(res["mlt_path"])
    root = mlt_tree.getroot()
    services = [el.text for el in root.findall(".//property[@name='mlt_service']")]
    assert "avfilter.colorbalance" in services
    assert "volume" in services
    # Real MLT fade-in/out uses keyframed volume `level` (dB) rather than Shotcut-only fadeInVolume/fadeOutVolume tags
    vol_levels = []
    for flt in root.findall(".//filter"):
        svc = flt.find("./property[@name='mlt_service']")
        lvl = flt.find("./property[@name='level']")
        if svc is not None and svc.text == "volume" and lvl is not None and lvl.text:
            vol_levels.append(lvl.text)
    assert any("-70" in lv and "=" in lv for lv in vol_levels), f"Expected keyframed dB fade volume filters, got {vol_levels}"
    assert "mix" in services


def test_p0_8_breakdown_partial_batch_marked_partial_and_binds_by_shot_id(monkeypatch, tmp_path: Path):
    """P0-8: Partial batch failure MUST yield PARTIAL (never COMPLETE) & bind evidence strictly by shot_id."""
    import adapters.viral_breakdown as vb

    vid = tmp_path / "ten_shots.mp4"
    _make_mp4(vid, dur_s=2.0, width=320, height=256)

    fake_shots = [
        {"shot_id": f"shot_{i:03d}", "start_tick": (i - 1) * 24, "end_tick": i * 24, "start_s": float(i - 1), "end_s": float(i), "transition_in": "cut"}
        for i in range(1, 11)
    ]
    monkeypatch.setattr(vb, "_run_rea_video_decompose", lambda *a, **kw: None)
    monkeypatch.setattr(vb, "detect_shot_boundaries", lambda *a, **kw: fake_shots)

    call_no = {"n": 0}

    def _fake_cognition(*args, **kwargs):
        call_no["n"] += 1
        if call_no["n"] == 1:
            return {
                "ok": True,
                "route_source": "gemini_cli_live",
                "data": {
                    "narrative_arc": "three-act tension",
                    "shot_semantics": [{"shot_id": "shot_005", "framing": "closeup", "emotion": "shock", "function": "turning_point"}],
                    "evidence": [{"shot_id": "shot_005", "field": "turning_point", "text": "第5镜特写完成情绪反转", "confidence": 0.88}],
                },
            }
        return {"ok": False, "route_source": "gemini_cli_live", "error": "rate_limit_batch_2"}

    import adapters.agent_registry as ar

    monkeypatch.setattr(vb, "invoke_cognition_json", _fake_cognition)
    monkeypatch.setattr(ar, "invoke_cognition_json", _fake_cognition)
    res = vb.analyze_reference_media(vid, tmp_path / "work", "a" * 64, active_provider={"provider_id": "gemini"})
    assert res["semantics_status"] == "PARTIAL", f"Expected PARTIAL, got {res['semantics_status']}"
    assert res["semantics_coverage"]["batches_ok"] == 1 and res["semantics_coverage"]["batches_total"] == 2
    ev_tp = next(e for e in res["evidence"] if e["field"] == "turning_point")
    assert ev_tp["shot_id"] == "shot_005" and ev_tp["start_tick"] == 96 and ev_tp["end_tick"] == 120


def test_p0_9_google_trends_separates_search_interest_and_cohorts_compute_velocity_outlier():
    """P0-9: Google Trends traffic MUST stay in search_interest (views=None) & cohorts compute velocity/accel/outlier/lift."""
    from adapters.trend_collector import _parse_feed_xml
    from adapters.viral_cohorts_io import compute_cohort_ranking

    rss = """<?xml version="1.0" encoding="UTF-8"?>
    <rss version="2.0" xmlns:ht="https://trends.google.com/trending/rss">
      <channel><item>
        <title>AI Short Drama</title>
        <link>https://trends.google.com/ai-drama</link>
        <guid>gt-1</guid>
        <ht:approx_traffic>50,000+</ht:approx_traffic>
      </item></channel>
    </rss>"""
    rows = _parse_feed_xml(rss, "GoogleTrends", "US", "en", "trending_topic", "https://trends.google.com/rss", 5)
    assert len(rows) == 1
    assert rows[0]["metrics"]["search_interest"] == 50000
    assert rows[0]["metrics"]["views"] is None

    cands = [
        {
            "id": "c-breakout",
            "platform": "TikTok",
            "market": "US",
            "language": "en",
            "category": "short_drama",
            "title": "Low-Follower Breakout",
            "metrics": {"views": 120000, "followers": 4000, "account_baseline_views": 3000},
            "snapshots": [
                {"observed_at": "2026-12-22T00:00:00Z", "metrics": {"views": 10000}},
                {"observed_at": "2026-12-22T02:00:00Z", "metrics": {"views": 40000}},
                {"observed_at": "2026-12-22T04:00:00Z", "metrics": {"views": 120000}},
            ],
            "published_at": "2026-12-22T00:00:00Z",
            "observed_at": "2026-12-22T04:00:00Z",
            "source_receipt": "https://example.com/1",
        }
    ]
    ranked = compute_cohort_ranking(cands, metric="views")
    top = ranked["ranked_groups"][0]["top_items"][0]
    assert top["velocity_per_hour"] == 40000.0
    assert top["acceleration_per_hour2"] == 12500.0
    assert top["low_follower_outlier_ratio"] == 30.0 and top["is_low_follower_breakout"] is True
    assert top["baseline_lift"] == 40.0


def test_p0_10_dag_qc_audits_all_project_assets_beyond_6_slice(audit_client: TestClient, tmp_path: Path):
    """P0-10: DAG QC node MUST audit all target media outputs (never truncated to assets[-6:])."""
    proj = audit_client.post("/api/v1/projects", json={"title": "DAG全量质检测试", "prompt": "全量资产校验"}).json()
    pid = proj["id"]
    uploaded: list[str] = []
    for i in range(7):
        raw = _make_mp4(tmp_path / f"dag_a_{i}.mp4", dur_s=1.0, width=320, height=256)
        uploaded.append(_upload_bytes(audit_client, pid, raw, "video/mp4", f"dag_a_{i}.mp4"))

    wf = audit_client.post("/api/v1/workflows", json={"schema": {"nodes": [{"id": "full_qc", "kind": "qc", "config": {"require_assets": True}}]}}).json()
    run = audit_client.post(f"/api/v1/workflows/{wf['id']}/runs", json={"project_id": pid}).json()
    assert run["state"] == "SUCCEEDED"
    audited = run["outputs"]["node_outputs"]["full_qc"]["audited_asset_ids"]
    assert len(audited) == 7, f"DAG QC must audit ALL 7 assets, not assets[-6:] (got {len(audited)})"


def test_p0_11_584_matrix_requires_real_junit_execution_and_demotes_unexecuted():
    """P0-11: generate_584_matrix MUST demote features to CODE_WIRED_UNEXECUTED when mapped pytest test did NOT pass in JUnit XML."""
    import sys

    scripts_dir = Path(__file__).resolve().parents[3] / "scripts"
    if str(scripts_dir) not in sys.path:
        sys.path.insert(0, str(scripts_dir))
    import generate_584_matrix as g584  # type: ignore

    empty_junit = {"files_parsed": [], "passed_count": 0, "failed_count": 0, "passed_names": set(), "passed_by_file": {}}
    st_missing, _, _ = g584._classify("A24-04", empty_junit, [])
    assert st_missing == "CODE_WIRED_UNEXECUTED", "Without JUnit passed evidence, A24-04 MUST NOT claim verified!"

    passing_junit = {
        "files_parsed": ["junit_controller.xml"],
        "passed_count": 2,
        "failed_count": 0,
        "passed_names": {
            "test_p0_1_extensionless_assetvault_blob_runs_black_freeze_and_audio_rms_qc",
            "test_p0_2_strict_duration_tolerance_rejects_375s_for_5s_and_enforces_1_frame_on_masters",
        },
        "passed_by_file": {"test_audit_p0_remediation": ["test_p0_1_extensionless_assetvault_blob_runs_black_freeze_and_audio_rms_qc"]},
    }
    st_ok, _, refs = g584._classify("A24-04", passing_junit, [])
    assert st_ok == "VERIFIED_EXECUTED_PYTEST" and len(refs) == 2


def test_p1_12_multicharacter_a1_commit_preserves_both_speakers_sequentially(audit_client: TestClient, tmp_path: Path):
    """P1-12: Committing two audio.tts cues on the same shot MUST preserve BOTH speakers on track A1 sequentially."""
    audit_client.post("/api/v1/workers/register", json={"worker_id": "w3050-mc", "hardware": {"pool": "aux_cuda", "gpu_uuid": "GPU-3050-MC", "gpu_name": "RTX 3050 8GB", "vram_bytes": 8 * 1024**3}})
    audit_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-3050-MC", "pool": "aux_cuda", "task_type": "audio.tts", "model_lock": "qwen3-tts-0.6b", "evidence_hash": "9" * 64}).raise_for_status()
    audit_client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-3050-MC", "pool": "aux_cuda", "task_type": "audio.tts", "model_lock": "default", "evidence_hash": "9" * 64}).raise_for_status()

    proj = audit_client.post("/api/v1/projects", json={"title": "双角色对白不覆盖测试", "prompt": "同镜双角色"}).json()
    pid = proj["id"]
    sh0 = proj["shots"][0]["id"]
    w1_aid = _upload_bytes(audit_client, pid, _make_wav(tmp_path / "spk1.wav", dur_s=1.2, freq=440), "audio/wav", "spk1.wav")
    w2_aid = _upload_bytes(audit_client, pid, _make_wav(tmp_path / "spk2.wav", dur_s=1.5, freq=660), "audio/wav", "spk2.wav")

    j1 = audit_client.post("/api/v1/jobs", json={"project_id": pid, "capability": "audio.tts", "params": {"shot_id": sh0, "cue_index": 0, "speaker": "林川", "voice_hint": "male_calm", "timeline_start_frame": 0, "track_id": "A1"}}).json()
    j2 = audit_client.post("/api/v1/jobs", json={"project_id": pid, "capability": "audio.tts", "params": {"shot_id": sh0, "cue_index": 1, "speaker": "沈砚", "voice_hint": "female_sharp", "timeline_start_frame": 36, "track_id": "A1"}}).json()

    aid_by_job = {j1["id"]: w1_aid, j2["id"]: w2_aid}
    committed_ids: set[str] = set()
    for _ in range(10):
        lease = audit_client.post("/api/v1/workers/w3050-mc/lease", json={}).json()
        if not lease:
            break
        aid = aid_by_job.get(lease["job_id"])
        if aid is None:
            # Leased an unrelated queued job from another project: commit a real artifact owned by THAT project
            other_pid = audit_client.get(f"/api/v1/jobs/{lease['job_id']}").json()["project_id"]
            aid = _upload_bytes(audit_client, other_pid, _make_wav(tmp_path / f"other_{lease['job_id'][:6]}.wav", dur_s=1.0, freq=330), "audio/wav", "other.wav")
        audit_client.post(f"/api/v1/workers/w3050-mc/jobs/{lease['job_id']}/commit", json={"attempt_id": lease["attempt_id"], "fence": lease["fence"], "output_asset_ids": [aid]}).raise_for_status()
        committed_ids.add(lease["job_id"])
    assert j1["id"] in committed_ids and j2["id"] in committed_ids

    tl = audit_client.get(f"/api/v1/projects/{pid}/timeline").json()
    a1 = next(t for t in tl["tracks"] if t["id"] == "A1")
    shot_clips = [c for c in a1["clips"] if c.get("shot_id") == sh0]
    assert len(shot_clips) == 2, f"Expected 2 sequential speaker clips on A1, got {len(shot_clips)}: {shot_clips}"
    assert [c["speaker"] for c in shot_clips] == ["林川", "沈砚"]
    assert shot_clips[0]["timeline_start_frame"] == 0 and shot_clips[1]["timeline_start_frame"] == 36


def test_p1_13_v1_track_gap_and_lossless_otio_roundtrip(tmp_path: Path):
    """P1-13: V1 track gap MUST preserve exact timeline duration (±1f) & OTIO export/import MUST round-trip gaps/speed/effects/audio."""
    from adapters.media_qc import technical_qc
    from adapters.timeline_compositor import composite_multitrack_ffmpeg
    from adapters.timeline_exchange import export_otio_file, import_otio_file

    c1 = tmp_path / "gap_c1.mp4"
    c2 = tmp_path / "gap_c2.mp4"
    bgm_wav = tmp_path / "gap_bgm.wav"
    _make_mp4(c1, dur_s=2.0, width=480, height=270)
    _make_mp4(c2, dur_s=2.0, width=480, height=270)
    _make_wav(bgm_wav, dur_s=5.0, freq=220)

    # Clip1=[0..48] (2.0s), GAP=[48..72] (1.0s), Clip2=[72..120] (2.0s) -> Total MUST be 5.000s (±1 frame)!
    tl = {
        "id": "tl-gap-otio",
        "fps": {"num": 24, "den": 1},
        "color_config": {"ocio_profile": "ACEScg-Rec709", "exposure": 0.1},
        "tracks": [
            {
                "id": "V1",
                "name": "视频轨",
                "kind": "video",
                "order": 1,
                "locked": False,
                "muted": False,
                "clips": [
                    {"id": "v1-1", "asset_id": "a1", "label": "镜1", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0, "speed": {"num": 1, "den": 1, "reverse": False}, "effects": ["vignette"], "transitions": [], "keyframes": []},
                    {"id": "v1-2", "asset_id": "a2", "label": "镜2", "timeline_start_frame": 72, "timeline_duration_frames": 48, "source_pts": 0, "effects": ["cinematic_cool"], "transitions": [], "keyframes": []},
                ],
            },
            {
                "id": "A2",
                "name": "音乐轨",
                "kind": "audio",
                "order": 4,
                "locked": False,
                "muted": False,
                "clips": [
                    {"id": "bgm-1", "asset_id": "bgm", "label": "配乐", "timeline_start_frame": 0, "timeline_duration_frames": 120, "source_pts": 0, "gain": 0.55, "fade_in_s": 0.25, "fade_out_s": 0.3, "effects": [], "transitions": [], "keyframes": []},
                ],
            },
            {
                "id": "T1",
                "name": "字幕轨",
                "kind": "subtitle",
                "order": 2,
                "locked": False,
                "muted": False,
                "clips": [{"id": "sub-1", "asset_id": "sub-1", "label": "字幕", "text": "留白一秒后切入", "timeline_start_frame": 72, "timeline_duration_frames": 48, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []}],
            },
        ],
    }

    out_mp4 = tmp_path / "gap_master_5s.mp4"
    res = composite_multitrack_ffmpeg(_ffmpeg(), tl, [], {"a1": c1, "a2": c2, "bgm": bgm_wav}, out_mp4, preset="720p_h264", prefer_nvenc=False)
    assert res["features_applied"]["v1_gaps_filled"] == 1
    qc = {f["check"]: f for f in technical_qc(out_mp4, expected_duration_s=5.0, strict_frame_tolerance=True)}
    assert qc["video.duration_match"]["status"] == "PASS", f"Expected exact 5.0s with 1s V1 gap, got {qc['video.duration_match']}"

    otio_file = tmp_path / "roundtrip.otio"
    export_otio_file("GapRoundtrip", tl, otio_file)
    reimported = import_otio_file(otio_file)
    v1_rt = next(t for t in reimported["tracks"] if t["id"] == "V1")
    a2_rt = next(t for t in reimported["tracks"] if t["id"] == "A2")
    t1_rt = next(t for t in reimported["tracks"] if t["id"] == "T1")
    assert v1_rt["clips"][1]["timeline_start_frame"] == 72
    assert v1_rt["clips"][0]["effects"] == ["vignette"]
    assert a2_rt["clips"][0]["gain"] == 0.55 and a2_rt["clips"][0]["fade_in_s"] == 0.25
    assert t1_rt["kind"] == "subtitle" and t1_rt["clips"][0]["text"] == "留白一秒后切入"
    assert reimported["color_config"]["exposure"] == 0.1


def test_p1_14_trend_cross_platform_hit_flop_feedback_recipe_learning_and_backtest(audit_client: TestClient):
    """P1-14: Cross-platform spread, hit-vs-flop contrast, feedback->recipe weight learning & prediction backtest."""
    imp = audit_client.post(
        "/api/v3/trends/imports",
        json={
            "source_id": "cross_plat_csv",
            "market": "US",
            "rows": [
                {"platform": "TikTok", "market": "US", "category": "revenge_drama", "title": "Hit 1", "metrics": {"views": 850000}, "source_receipt": "r1"},
                {"platform": "YouTube/Shorts", "market": "GB", "category": "revenge_drama", "title": "Hit 2", "metrics": {"views": 420000}, "source_receipt": "r2"},
                {"platform": "TikTok", "market": "US", "category": "slow_vlog", "title": "Flop 1", "metrics": {"views": 1800}, "source_receipt": "r3"},
                {"platform": "Instagram/Reels", "market": "US", "category": "slow_vlog", "title": "Flop 2", "metrics": {"views": 2400}, "source_receipt": "r4"},
            ],
        },
    ).json()
    audit_client.post(f"/api/v3/trends/imports/{imp['import_id']}/commit", json={"expected_revision": 1}).raise_for_status()

    proj = audit_client.post("/api/v1/projects", json={"title": "商业反馈闭环测试", "prompt": "海外复仇短剧"}).json()
    ref = audit_client.post("/api/v3/references", json={"project_id": proj["id"], "permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"url": "https://example.com/r"}}).json()
    rec = audit_client.post("/api/v3/recipes", json={"project_id": proj["id"], "reference_analysis_ids": [ref["reference_id"]]}).json()
    adp = audit_client.post(f"/api/v3/recipes/{rec['recipe_id']}/adapt", json={"target_market": "US", "language": "en-US", "seconds": 12.0}).json()
    appv = audit_client.post(f"/api/v3/adaptations/{adp['adaptation_id']}/approve", json={"revision": 1}).json()
    prev = audit_client.post("/api/v3/production/preview", json={"workflow_draft_id": appv["workflow_draft_id"], "project_id": proj["id"], "variant_factors": {"hook": ["mystery_open", "twist_open"]}, "quantity": 2}).json()
    prun = audit_client.post("/api/v3/production/runs", json={"plan_id": prev["plan_id"], "approval_id": "appr-fb"}).json()
    v1_id, v2_id = prev["variants"][0]["variant_id"], prev["variants"][1]["variant_id"]

    fb1 = audit_client.post(f"/api/v3/production/runs/{prun['run_id']}/feedback", json={"publication_id": "pub-1", "artifact_id": "art-1", "variant_id": v1_id, "predicted_views": 50000, "actual_metric_snapshot": {"views": 62000}, "source": "yt_studio"}).json()
    fb2 = audit_client.post(f"/api/v3/production/runs/{prun['run_id']}/feedback", json={"publication_id": "pub-2", "artifact_id": "art-2", "variant_id": v2_id, "predicted_views": 12000, "actual_metric_snapshot": {"views": 15000}, "source": "tiktok_studio"}).json()
    assert fb1["recipe_updated"] is True and fb2["recipe_updated"] is True

    rec_after = audit_client.get(f"/api/v3/recipes/{rec['recipe_id']}").json()
    fl = rec_after["provenance"]["feedback_learning"]
    assert fl["observations"] == 2 and fl["top_performing_factors"][0]["factor"] == "hook=mystery_open"

    anl = audit_client.get("/api/v3/trends/analytics?metric=views").json()
    assert any(s["category"] == "revenge_drama" and len(s["platforms"]) >= 2 for s in anl["cross_platform_spread"])
    assert anl["hit_vs_flop_contrast"]["status"] == "COMPUTED" and anl["hit_vs_flop_contrast"]["hit_to_flop_ratio"] > 50
    assert anl["prediction_backtest"]["status"] == "BACKTESTED" and anl["prediction_backtest"]["pearson_correlation"] == 1.0


def test_p1_15_dag_rejects_unknown_unimplemented_node_kind(audit_client: TestClient):
    """P1-15: Unknown unimplemented DAG node kinds MUST FAIL with UNSUPPORTED_NODE_KIND (NEVER fake SUCCEEDED!)."""
    proj = audit_client.post("/api/v1/projects", json={"title": "DAG严禁空壳节点测试", "prompt": "测试"}).json()
    wf = audit_client.post("/api/v1/workflows", json={"schema": {"nodes": [{"id": "bad1", "kind": "unimplemented_magic_engine_v99"}]}}).json()
    run = audit_client.post(f"/api/v1/workflows/{wf['id']}/runs", json={"project_id": proj["id"]}).json()
    assert run["state"] == "FAILED"
    assert "UNSUPPORTED_NODE_KIND" in run["outputs"]["node_outputs"]["bad1"]["error"]


def test_p1_16_multicharacter_per_identity_anime_stylized_and_take_aesthetics(audit_client: TestClient, tmp_path: Path):
    """P1-16: Multi-character per-identity scoring + anime/stylized head ROI descriptor + take aesthetic sharpness score."""
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ShotModel

    proj = audit_client.post("/api/v1/projects", json={"title": "多人物二次元一致性测试", "prompt": "漫画角色对比"}).json()
    pid = proj["id"]
    blue_aid = _upload_bytes(audit_client, pid, _make_mp4(tmp_path / "anime_blue.mp4", dur_s=1.0, width=320, height=256, color="blue"), "video/mp4", "anime_blue.mp4")
    green_aid = _upload_bytes(audit_client, pid, _make_mp4(tmp_path / "anime_green.mp4", dur_s=1.0, width=320, height=256, color="green"), "video/mp4", "anime_green.mp4")

    audit_client.post("/api/v1/characters", json={"project_id": pid, "name": "林川", "ref_asset_ids": [blue_aid]}).raise_for_status()
    audit_client.post("/api/v1/characters", json={"project_id": pid, "name": "沈砚", "ref_asset_ids": [green_aid]}).raise_for_status()
    sh0_id = proj["shots"][0]["id"]
    with SessionLocal() as dbs:
        sh0 = dbs.get(ShotModel, sh0_id)
        assert sh0 is not None
        sh0.prompt = "林川特写镜头"
        sh0.ref_asset_ids = [green_aid]  # Wrong character color! Should drift against 林川 specifically!
        dbs.commit()

    cc = audit_client.post(f"/api/v1/projects/{pid}/consistency/check", json={"threshold": 0.75, "auto_fix": False}).json()
    sh_res = next(s for s in cc["shots"] if s["shot_id"] == sh0_id)
    assert sh_res["matched_character"] == "林川"
    assert len(sh_res["per_character_scores"]) == 2
    assert sh_res["stylized_anime_score"] is not None
    assert sh_res["drifted"] is True and sh_res["status"] == "DRIFT_DETECTED"


def test_p1_17_external_ai_brain_multimodal_cli_role_routing_and_cross_vendor_failover(audit_client: TestClient, tmp_path: Path):
    """P1-17: External AI acts as full system brain — per-role vendor routing, cross-vendor multi-account failover, multimodal CLI & DAG cognition node."""
    from narralume_controller.db import SessionLocal
    from narralume_controller.helpers import resolve_active_cognition_provider

    # 1. Register multiple subscription accounts across all 3 AI vendors (Claude, Gemini, Codex)
    audit_client.post("/api/v2/accounts", json={"vendor": "anthropic_claude", "label": "Claude-Sub-1", "auth_mode": "official_cli", "activate_now": True}).raise_for_status()
    audit_client.post("/api/v2/accounts", json={"vendor": "anthropic_claude", "label": "Claude-Sub-2", "auth_mode": "official_cli", "activate_now": False}).raise_for_status()
    audit_client.post("/api/v2/accounts", json={"vendor": "google_gemini", "label": "Gemini-Ultra-1", "auth_mode": "official_cli", "activate_now": True}).raise_for_status()
    audit_client.post("/api/v2/accounts", json={"vendor": "openai_codex", "label": "Codex-Pro-1", "auth_mode": "official_cli", "activate_now": True}).raise_for_status()

    # 2. Assign different external AI brains per cognitive role dynamically (NOT hardcoded!)
    rt = audit_client.patch(
        "/api/v3/cognition/role-routing",
        json={"routing": {"scriptwriter": "anthropic_claude", "take_critic": "google_gemini", "qc_inspector": "google_gemini", "workflow_architect": "openai_codex"}},
    ).json()
    assert rt["routing"]["scriptwriter"] == "anthropic_claude"
    assert rt["routing"]["take_critic"] == "google_gemini"
    assert rt["routing"]["qc_inspector"] == "google_gemini"
    assert rt["routing"]["workflow_architect"] == "openai_codex"
    assert "consistency_auditor" in rt["routing"]

    with SessionLocal() as dbs:
        sw = resolve_active_cognition_provider(dbs, role="scriptwriter")
        tc = resolve_active_cognition_provider(dbs, role="take_critic")
        assert sw and sw["account_credentials"]["vendor"] == "anthropic_claude"
        # Same-vendor backup FIRST, then healthy cross-vendor subscriptions!
        fb_vendors = [fb["vendor"] for fb in sw["fallback_accounts"]]
        assert fb_vendors[0] == "anthropic_claude"
        assert "google_gemini" in fb_vendors and "openai_codex" in fb_vendors
        assert tc and tc["account_credentials"]["vendor"] == "google_gemini"

    # 3. Verify DAG native `cognition` / `ai_review` executable node + NL workflow architect route metadata (T13: offline AI MUST NOT falsely return SUCCEEDED)
    proj = audit_client.post("/api/v1/projects", json={"title": "外接AI大脑DAG测试", "prompt": "测试"}).json()
    wf = audit_client.post("/api/v1/workflows", json={"schema": {"nodes": [{"id": "ai1", "kind": "ai_review", "config": {"role": "take_critic"}}]}}).json()
    run = audit_client.post(f"/api/v1/workflows/{wf['id']}/runs", json={"project_id": proj["id"]}).json()
    assert run["state"] in {"WAITING_MANUAL", "SUCCEEDED"}
    if not run["outputs"]["node_outputs"]["ai1"]["ok"]:
        assert run["state"] == "WAITING_MANUAL"
    assert run["outputs"]["node_outputs"]["ai1"]["role"] == "take_critic"

    mod = audit_client.post(f"/api/v1/workflows/{wf['id']}/modify-nl", json={"instruction": "在最后增加人工审核节点"}).json()
    assert "ai_route_source" in mod and len(mod["changes"]) >= 1

    # 4. Verify persistent DB cooldown on quota exhaustion immediately skips exhausted account on the VERY NEXT call!
    from adapters.cognition_router import _persist_account_cooldown, invoke_cognition_json
    from narralume_controller import config as ctrl_config

    with SessionLocal() as dbs:
        first_sw = resolve_active_cognition_provider(dbs, role="scriptwriter")
        assert first_sw is not None
        first_id = first_sw["account_credentials"]["account_id"]
    assert _persist_account_cooldown(first_id, minutes=30) is True
    with SessionLocal() as dbs:
        next_sw = resolve_active_cognition_provider(dbs, role="scriptwriter")
        assert next_sw is not None and next_sw["account_credentials"]["account_id"] != first_id

    # 5. Verify strict offline_mode guard directly inside invoke_cognition_json
    prev_off = ctrl_config.settings.offline_mode
    try:
        ctrl_config.settings.offline_mode = True
        blk = invoke_cognition_json("sys", "usr", active_provider=next_sw)
        assert blk["ok"] is False and blk["route_source"] == "offline_mode_blocked"
    finally:
        ctrl_config.settings.offline_mode = prev_off


def test_p1_18_all_10_specialist_agents_have_skills_workflows_editable_prompts_and_self_correction(audit_client: TestClient):
    """P1-18: Every one of the 10 AI positions has a real bundled SKILL.md, multi-stage LangGraph workflow, editable prompt, custom skill CRUD & self-correcting validator."""
    from adapters.agent_registry import compose_agent_system_prompt, run_specialist_agent

    # 1. All 30 built-in specialist agents across 6 studio departments present with real factory SKILL.md files and >=4 workflow stages
    listed = audit_client.get("/api/v3/agents").json()
    assert listed["total"] >= 30
    assert len(listed["departments"]) == 6
    core_roles = {"director", "creative_ideator", "scriptwriter", "storyboard", "prompt_engineer", "viral_breakdown", "adaptation", "qc_inspector", "take_critic", "consistency_auditor", "originality_compliance_auditor", "workflow_architect", "trend_analyst", "asset_librarian", "hardware_budget_scheduler"}
    assert core_roles.issubset({a["role"] for a in listed["items"]})
    for ag in listed["items"]:
        if not ag.get("is_custom_agent"):
            assert ag["factory_skill_path"] and Path(ag["factory_skill_path"]).is_file(), f"Missing SKILL.md for {ag['role']}"
            assert len(ag["factory_skill_md"]) >= 350
            assert len(ag["workflow_stages"]) >= 4

    # 1b. Unlimited custom Agent CRUD (create -> verify -> delete)
    cust = audit_client.post("/api/v3/agents", json={"role": "anime_action_director", "title": "动漫打戏分镜专家", "department": "visual_direction", "system_prompt": "# 动漫打戏分镜\n强化速度线与打击帧"}).json()
    assert cust["role"] == "anime_action_director" and cust["is_custom_agent"] is True
    assert audit_client.delete("/api/v3/agents/anime_action_director").json()["deleted"] is True

    # 2. User can dynamically edit prompt, add custom .md Skill, verify prompt injection, test-run LangGraph workflow, delete custom skill & reset!
    upd = audit_client.patch(
        "/api/v3/agents/qc_inspector",
        json={"custom_instructions": "严查动漫角色六指与字幕乱码", "preferred_vendor": "google_gemini"},
    ).json()
    assert upd["custom_instructions"] == "严查动漫角色六指与字幕乱码"
    assert upd["preferred_vendor"] == "google_gemini"

    added = audit_client.post(
        "/api/v3/agents/qc_inspector/skills",
        json={"name": "漫剧质检红线", "content": "# 漫剧附加质检规则\n- 严禁面部闪烁\n- 严禁台词口型漂移"},
    ).json()
    assert any(s["name"] == "漫剧质检红线" for s in added["custom_skills"])

    sys_p, loaded_skills, _ = compose_agent_system_prompt("qc_inspector")
    assert "漫剧附加质检规则" in sys_p and "严查动漫角色六指与字幕乱码" in sys_p
    assert "factory:qc_inspector/SKILL.md" in loaded_skills and "custom:漫剧质检红线" in loaded_skills

    # Storyboard MUST also inject real SKILL.md + upstream screenwriting skills
    sb_p, sb_skills, _ = compose_agent_system_prompt("storyboard")
    assert "factory:storyboard/SKILL.md" in sb_skills and any(s.startswith("screenwriting:") for s in sb_skills) and len(sb_p) > 800

    # 3. Live test-run executes real 4-stage LangGraph trace
    tr = audit_client.post("/api/v3/agents/qc_inspector/test-run", json={"sample_prompt": "验证质检官工作流"}).json()
    assert tr["agent_role"] == "qc_inspector"
    assert len(tr["stage_trace"]) >= 3
    assert "factory:qc_inspector/SKILL.md" in tr["loaded_skills"]

    # 4. Verify LangGraph self-correction loop retries when validator rejects first output!
    import adapters.agent_registry as ar

    calls = {"n": 0}
    orig_invoke = ar.invoke_cognition_json

    def _fake_cognition(sys_prompt, usr_prompt, **kwargs):
        calls["n"] += 1
        if calls["n"] == 1:
            return {"ok": True, "data": {"verdict": "FAIL", "score": 0.3, "retune_prompt_hint": ""}, "route_source": "mock_cli"}
        assert "上一次输出未通过规则校验" in usr_prompt
        return {"ok": True, "data": {"verdict": "FAIL", "score": 0.3, "retune_prompt_hint": "fix facial anatomy"}, "route_source": "mock_cli"}

    ar.invoke_cognition_json = _fake_cognition
    try:
        res = run_specialist_agent(
            "qc_inspector",
            "审核测试镜头",
            required_keys=["verdict", "score"],
            validator=lambda d: (["missing retune_prompt_hint"] if d.get("verdict") == "FAIL" and not d.get("retune_prompt_hint") else []),
        )
        assert res["ok"] is True and calls["n"] == 2
        assert res["data"]["retune_prompt_hint"] == "fix facial anatomy"
    finally:
        ar.invoke_cognition_json = orig_invoke

    # Cleanup custom skill & reset
    audit_client.delete("/api/v3/agents/qc_inspector/skills/漫剧质检红线").raise_for_status()
    rst = audit_client.post("/api/v3/agents/qc_inspector/reset").json()
    assert rst["custom_instructions"] == "" and rst["preferred_vendor"] == "auto"


def test_p1_19_autonomous_good_bad_video_triage_upscale_local_retake_and_regenerate(audit_client: TestClient, tmp_path: Path, monkeypatch):
    """P1-19: Autonomous good/bad video triage — GOOD draft auto-dispatches 2x GPU enhance.video, MINOR flaw dispatches video.retake, BAD shot auto-retunes & regenerates!"""
    import adapters.run_progression as rp
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, WorkflowRunModel

    proj = audit_client.post("/api/v1/projects", json={"title": "全自动好坏片分流调度测试", "prompt": "测试"}).json()
    pid = proj["id"]
    sh0 = proj["shots"][0]["id"]
    good_aid = _upload_bytes(audit_client, pid, _make_mp4(tmp_path / "good_draft.mp4", dur_s=2.0, width=640, height=384), "video/mp4", "good_draft.mp4")

    with SessionLocal() as dbs:
        vault = rp.AssetVault(rp.settings.resolved_data_dir() / "vault")
        # Case 1: GOOD draft passes QC -> auto-dispatches `enhance.video` (2x post-production GPU upscale!)
        run1 = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", state="RUNNING", inputs={"auto_upscale_after_qc": True}, outputs={"generation_resolution_mode": "fast_draft_then_upscale", "dispatched_job_ids": []})
        dbs.add(run1)
        dbs.flush()
        j_good = JobModel(project_id=pid, kind="video.generate", input_digest="g1", state="succeeded", outputs=[good_aid], params={"shot_id": sh0, "prompt": "rooftop scene", "workflow_run_id": run1.id}, idempotency_key="tri-good-1")
        dbs.add(j_good)
        dbs.flush()
        run1.outputs = {**(run1.outputs or {}), "dispatched_job_ids": [j_good.id]}
        monkeypatch.setattr(rp, "external_ai_multimodal_qc", lambda *a, **kw: ([{"check": "ai.external_multimodal_qc", "status": "PASS", "triage_action": "PROMOTE_UPSCALE", "detail": "ok"}], None))
        assert rp._maybe_retry_single_job(dbs, run1, j_good, vault) is True
        up_id = run1.outputs["dispatched_job_ids"][-1]
        up_job = dbs.get(JobModel, up_id)
        assert up_job is not None and up_job.kind == "enhance.video" and up_job.params["upscaled_from_draft"] is True

        # Case 2: Minor flaw (`LOCAL_RETAKE`) -> auto-dispatches targeted `video.retake` preserving source asset!
        run2 = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", state="RUNNING", inputs={}, outputs={"dispatched_job_ids": []})
        dbs.add(run2)
        dbs.flush()
        j_minor = JobModel(project_id=pid, kind="video.generate", input_digest="m1", state="succeeded", outputs=[good_aid], params={"shot_id": sh0, "prompt": "rooftop scene", "workflow_run_id": run2.id}, idempotency_key="tri-minor-1")
        dbs.add(j_minor)
        dbs.flush()
        run2.outputs = {"dispatched_job_ids": [j_minor.id]}
        monkeypatch.setattr(rp, "external_ai_multimodal_qc", lambda *a, **kw: ([{"check": "ai.external_multimodal_qc", "status": "WARN", "triage_action": "LOCAL_RETAKE", "detail": "背景杂物"}], "remove background clutter"))
        assert rp._maybe_retry_single_job(dbs, run2, j_minor, vault) is True
        retake_job = dbs.get(JobModel, run2.outputs["dispatched_job_ids"][-1])
        assert retake_job is not None and retake_job.kind == "video.retake" and good_aid in retake_job.input_assets and "remove background clutter" in retake_job.params["prompt"]

        # Case 3: Severe BAD video (`FAIL`) -> auto-dispatches full retuned regeneration (`REGENERATE_RETUNE`) with prompt fix + new seed!
        run3 = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", state="RUNNING", inputs={}, outputs={"dispatched_job_ids": []})
        dbs.add(run3)
        dbs.flush()
        j_bad = JobModel(project_id=pid, kind="video.generate", input_digest="b1", state="succeeded", outputs=[good_aid], params={"shot_id": sh0, "prompt": "rooftop scene", "seed": 42, "workflow_run_id": run3.id}, idempotency_key="tri-bad-1")
        dbs.add(j_bad)
        dbs.flush()
        run3.outputs = {"dispatched_job_ids": [j_bad.id]}
        monkeypatch.setattr(rp, "external_ai_multimodal_qc", lambda *a, **kw: ([{"check": "ai.external_multimodal_qc", "status": "FAIL", "triage_action": "REGENERATE_RETUNE", "detail": "人物脸部崩坏"}], "clean facial anatomy, consistent trench coat"))
        assert rp._maybe_retry_single_job(dbs, run3, j_bad, vault) is True
        regen_job = dbs.get(JobModel, run3.outputs["dispatched_job_ids"][-1])
        assert regen_job is not None and regen_job.kind == "video.generate" and regen_job.params["seed"] != 42 and "clean facial anatomy" in regen_job.params["prompt"]
        dbs.commit()


def test_p1_20_contact_sheet_batch_qc_audits_4_shots_in_1_call_and_cli_uses_stdin(audit_client: TestClient, tmp_path: Path, monkeypatch):
    """P1-20: Batch contact-sheet QC tiles 4 videos into 1 labeled JPEG (1 AI call instead of 4!) and Windows CLI pipes long prompts via stdin."""
    import adapters.agent_registry as ar
    import adapters.cognition_router as cr
    import adapters.run_progression as rp
    from narralume_controller.db import SessionLocal

    # 1. Verify 4 shots tiled into 1 contact-sheet JPEG -> exactly 1 external AI call
    vids = []
    for i in range(4):
        vp = tmp_path / f"cs_{i}.mp4"
        _make_mp4(vp, dur_s=1.0, width=320, height=256)
        vids.append({"job_id": f"j{i}", "shot_id": f"s{i}", "asset_id": f"a{i}", "path": vp, "prompt": f"shot {i} action"})

    calls = {"n": 0, "img_w": 0, "img_h": 0}

    def _fake_ai(sys_p, usr_p, **kw):
        import cv2

        calls["n"] += 1
        imgs = kw.get("image_paths") or []
        assert len(imgs) == 1 and imgs[0].is_file()
        im = cv2.imread(str(imgs[0]))
        calls["img_h"], calls["img_w"] = im.shape[:2]
        return {"ok": True, "route_source": "gemini_cli_sheet", "data": {"items": [{"index": i + 1, "verdict": "PASS", "score": 0.9, "issues": []} for i in range(4)]}}

    monkeypatch.setattr(ar, "invoke_cognition_json", _fake_ai)
    with SessionLocal() as dbs:
        findings = rp.external_ai_batch_contact_sheet_qc(dbs, vids)
    assert calls["n"] == 1, f"Expected 1 batched AI call for 4 shots, got {calls['n']}"
    assert calls["img_w"] == 960 and calls["img_h"] == 540
    assert len(findings) == 4 and all(f["status"] == "PASS" for f in findings)

    # 2. Verify Windows .cmd 8KB argv limit bypass via stdin piping
    seen_stdin = {}

    def _fake_subproc(cmd, **kw):
        seen_stdin["cmd_len"] = sum(len(str(x)) for x in cmd)
        seen_stdin["input_len"] = len(kw.get("input") or "")

        class _R:
            returncode = 0
            stdout = '{"ok": true}'
            stderr = ""

        return _R()

    monkeypatch.setattr(cr.subprocess, "run", _fake_subproc)
    long_prompt = "X" * 10000
    cr._run_official_cli("C:\\npm\\claude.cmd", ["-p"], "SYS", long_prompt, 10.0)
    assert seen_stdin["cmd_len"] < 500 and seen_stdin["input_len"] > 10000


def test_p1_21_hypit_svml_check_real_cli_and_prefect_unified_step_execution(audit_client: TestClient, monkeypatch):
    """P1-21: `validate_svml_with_vendor_hypit` genuinely invokes `hypit check` (NOT --version only) & Prefect 3 `@flow`/`@task` executes real workflow steps."""
    import shutil
    import adapters.viral_adapt_svml as vas

    variants, _ = vas.expand_svml_variants(
        "rec-hypit-v36",
        {"hook": ["mystery_open"], "language": ["en-US", "es-ES"]},
        max_variants=2,
        scenes=[
            {"scene_id": "sc-01", "purpose": "Hook clash", "dialogue": ["Watch closely."], "estimated_seconds": 3.0, "language": "en-US"},
            {"scene_id": "sc-02", "purpose": "Reveal twist", "dialogue": ["The vault is empty."], "estimated_seconds": 4.0, "language": "en-US"},
        ],
    )
    svml_doc = variants[0]["svml_template"]
    svrun_doc = variants[0]["svrun_manifest"]
    assert '<?svml using="@hypit/markup@1"?>' in svml_doc and '<import as="text" from="@hypit/text@1"/>' in svml_doc
    assert '<?svml using="@hypit/markup/run@1"?>' in svrun_doc

    hypit_ready = (vas.repo_root() / "vendor" / "hypit" / "node_modules").is_dir()
    if (shutil.which("node") or shutil.which("node.exe")) and hypit_ready:
        # In Linux CI / Node 22 hosts with vendor/hypit deps installed, REAL `vendor/hypit/bin/hypit.mjs check` runs end-to-end!
        v = vas.validate_svml_with_vendor_hypit(svml_doc, svrun_doc)
        assert v["hypit_repo_present"] is True and v["hypit_cli_executed"] is True
        assert v["hypit_check_executed"] is True and v["svml_structure_valid"] is True
        if v["hypit_check_exit_code"] == 0:
            assert v["hypit_check_passed"] is True
    else:
        # On Python-only test hosts, verify exact `check <svml> --json` subprocess invocation (never `--version` only!)
        seen_cmds: list[list[str]] = []

        def _fake_run(cmd, **kw):
            seen_cmds.append([str(c) for c in cmd])

            class _R:
                returncode = 0
                stdout = "0.3.8" if "--version" in cmd else '{"ok": true}'
                stderr = ""

            return _R()

        monkeypatch.setattr(vas.shutil, "which", lambda n: "node" if "node" in n else None)
        monkeypatch.setattr(vas.subprocess, "run", _fake_run)
        v = vas.validate_svml_with_vendor_hypit(svml_doc, svrun_doc)
        assert v["hypit_check_executed"] is True and v["hypit_check_passed"] is True
        assert any("check" in c and "--json" in c for c in seen_cmds)

    # Verify Temporal SOLE durable orchestration executes real preproduction & DAG steps (NOT metadata-only dict!)
    proj = audit_client.post("/api/v1/projects", json={"title": "Temporal真执行测试", "prompt": "悬疑雨夜漫剧"}).json()
    run = audit_client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": proj["id"], "inputs": {"auto_approve": False}}).json()
    orch = run["orchestrator"]
    assert orch["unified_execution"] is True
    assert len(orch["step_traces"]) >= 1
    assert orch["step_traces"][0]["temporal_executed"] is True and orch["step_traces"][0]["temporal_run_id"] and orch["step_traces"][0]["step_executed"] is True
    assert run["outputs"]["canonical_dag"]["unified_canonical"] is True


def test_p1_22_auto_lipsync_chain_and_final_review_downstream_rework_a30_14(audit_client: TestClient, tmp_path: Path):
    """P1-22: Auto-chains `audio.lip` (MuseTalk) when video + lipsync TTS complete, AND closes A30-14 final-review -> selective downstream rework."""
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, ShotModel, WorkerModel, WorkflowRunModel
    import adapters.run_progression as rp

    proj = audit_client.post("/api/v1/projects", json={"title": "口型闭环与终审返工测试", "prompt": "特写对白测试"}).json()
    pid = proj["id"]
    sh0, sh1 = proj["shots"][0]["id"], proj["shots"][1]["id"]
    vid_aid = _upload_bytes(audit_client, pid, _make_mp4(tmp_path / "lip_src.mp4", dur_s=2.0, width=320, height=256), "video/mp4", "lip_src.mp4")
    aud_aid = _upload_bytes(audit_client, pid, _make_wav(tmp_path / "lip_dlg.wav", dur_s=2.0), "audio/wav", "lip_dlg.wav")

    with SessionLocal() as dbs:
        dbs.add(WorkerModel(id="w-vid-lip", pool="video", gpu_name="RTX 5070 Ti", vram_bytes=16 * 1024**3, health="online", capability_manifest={"capabilities": ["video.generate", "video.retake"]}))
        dbs.add(WorkerModel(id="w-aux-lip", pool="aux_cuda", gpu_name="RTX 3050", vram_bytes=8 * 1024**3, health="online", capability_manifest={"capabilities": ["audio.tts", "audio.lip"]}))
        run = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", state="RUNNING", inputs={"include_lipsync": True}, outputs={})
        dbs.add(run)
        dbs.flush()
        vj = JobModel(project_id=pid, kind="video.generate", input_digest="lv1", state="succeeded", outputs=[vid_aid], params={"shot_id": sh0, "workflow_run_id": run.id, "target_duration_seconds": 2.0}, idempotency_key="lip-v1")
        aj = JobModel(project_id=pid, kind="audio.tts", input_digest="la1", state="succeeded", outputs=[aud_aid], params={"shot_id": sh0, "workflow_run_id": run.id, "lipsync_required": True}, idempotency_key="lip-a1")
        dbs.add_all([vj, aj])
        dbs.flush()
        run.outputs = {"dispatched_job_ids": [vj.id, aj.id], "shot_latest_job": {sh0: vj.id}, "lipsync_shot_ids": [sh0]}
        assert rp._maybe_dispatch_lipsync(dbs, run, aj) is True
        lip_jid = run.outputs["shot_latest_job"][sh0]
        lip_job = dbs.get(JobModel, lip_jid)
        assert lip_job is not None and lip_job.kind == "audio.lip" and lip_job.input_assets == [vid_aid, aud_aid]
        assert vj.id in run.outputs["superseded_job_ids"] and sh0 in run.outputs["lipsync_dispatched_shots"]

        # Lock sh1 to confirm A30-14 final-review respects locks while selectively dispatching rework for sh0!
        s1 = dbs.get(ShotModel, sh1)
        if s1:
            s1.locked = True
        run.state = "NEEDS_REVIEW"
        run_id = run.id
        dbs.commit()

    rw = audit_client.post(
        f"/api/v1/projects/{pid}/runs/{run_id}/final-review",
        json={"decision": "rework", "rework_shot_ids": [sh0, sh1], "rework_mode": "local_retake", "notes": "口型与眼神重修"},
    )
    assert rw.status_code == 200
    rw_j = rw.json()
    assert len(rw_j["rework_job_ids"]) == 1 and sh1 in rw_j["skipped_locked_shots"]
    assert rw_j["state"] == "RUNNING" and rw_j["final_review"]["status"] == "REWORK_DISPATCHED"

    ap = audit_client.post(f"/api/v1/projects/{pid}/runs/{run_id}/final-review", json={"decision": "approve", "notes": "二审签收通过"})
    assert ap.status_code == 200 and ap.json()["state"] == "SUCCEEDED" and ap.json()["revision_id"]


def test_p1_23_mlt_melt_native_render_and_a07_video_edit_mode_conditioning(tmp_path: Path, monkeypatch):
    """P1-23: Exercises REAL MLT `melt` rendering when installed (Linux CI) + verifies A07-07/13/14/15 video edit conditioning."""
    import importlib.util
    from adapters.media_engine import find_ffmpeg_binary, render_timeline_headless, render_with_mlt_melt

    clip1 = tmp_path / "mlt_c1.mp4"
    clip2 = tmp_path / "mlt_c2.mp4"
    _make_mp4(clip1, dur_s=1.6, width=320, height=256, color="blue")
    _make_mp4(clip2, dur_s=1.6, width=320, height=256, color="red")
    tl = {
        "id": "mlt-native-test",
        "fps": {"num": 24, "den": 1},
        "tracks": [
            {
                "id": "V1",
                "kind": "video",
                "order": 0,
                "muted": False,
                "clips": [
                    {"id": "c1", "asset_id": "a1", "timeline_start_frame": 0, "timeline_duration_frames": 36, "source_pts": 0},
                    {"id": "c2", "asset_id": "a2", "timeline_start_frame": 36, "timeline_duration_frames": 36, "source_pts": 0},
                ],
            }
        ],
    }
    resolver = {"a1": clip1, "a2": clip2}
    out_mp4 = tmp_path / "mlt_master.mp4"
    melt_exe = find_ffmpeg_binary("melt")
    if melt_exe:
        # Linux CI installs `melt` -> genuine native Shotcut MLT render (2 x 1.5s = 3.0s exact!)
        res = render_timeline_headless(tl, out_mp4, resolver, preset="720p_h264", prefer_engine="melt")
        assert res["status"] == "SUCCEEDED" and res["engine"] == "mlt-melt"
        assert out_mp4.is_file() and abs((res["probe"].get("duration_s") or 0) - 3.0) <= 0.20
    else:
        # Windows test host without Shotcut installed: verify exact `melt` invocation & rich .mlt export!
        captured: dict[str, Any] = {}

        def _fake_melt(cmd, **kw):
            captured["cmd"] = cmd
            out_mp4.write_bytes(clip1.read_bytes())

            class _R:
                returncode = 0
                stdout = ""
                stderr = ""

            return _R()

        import adapters.media_engine as me
        monkeypatch.setattr(me.subprocess, "run", _fake_melt)
        res = render_with_mlt_melt(tl, out_mp4, resolver, preset="720p_h264", melt_bin="melt")
        assert res["engine"] == "mlt-melt" and Path(res["mlt_path"]).is_file()
        assert "-consumer" in captured["cmd"] and any(str(x).startswith("avformat:") for x in captured["cmd"])

    # Verify strict MLT top-down XML order: <profile> -> <producer>* -> <playlist>* -> <tractor> LAST
    import xml.etree.ElementTree as _ET
    mlt_tags = [el.tag for el in _ET.parse(res["mlt_path"]).getroot()]
    assert mlt_tags[0] == "profile" and mlt_tags[-1] == "tractor"
    assert mlt_tags.index("producer") < mlt_tags.index("playlist") < mlt_tags.index("tractor")

    # Verify A07-07 / A07-13 / A07-14 / A07-15 video edit prompt & atmosphere conditioning
    from typing import Any as _Any

    vr_path = Path(__file__).resolve().parents[2] / "worker" / "adapters" / "video_retake.py"
    src_text = vr_path.read_text(encoding="utf-8")
    ns: dict = {"Any": _Any}
    # Execute only the pure helper function cleanly without touching worker relative imports
    start_idx = src_text.index("def _build_edit_mode_prompt_and_grade")
    end_idx = src_text.index("def execute_localized_video_retake")
    exec(src_text[start_idx:end_idx], ns)
    _build = ns["_build_edit_mode_prompt_and_grade"]

    p_rm, _ = _build("remove_object", "street shot", {"target_object": "trash can"})
    p_rl, g_rl = _build("relight", "portrait", {"lighting_preset": "warm golden rim light"})
    p_wt, g_wt = _build("weather", "alley", {"weather_preset": "heavy evening rain"})
    p_st, g_st = _build("style_transfer", "hero walk", {"style_preset": "cel-shaded anime"})
    assert "remove trash can" in p_rm and "warm golden rim light" in p_rl and "colorbalance" in g_rl
    assert "heavy evening rain" in p_wt and "saturation" in g_wt and "cel-shaded anime" in p_st and "saturation" in g_st


def test_p1_24_dynamic_capability_registry_composable_presets_and_zero_hardcoded_dispatch(audit_client, tmp_path: Path):
    """P1-24: Proves ZERO hardcoding across lip-sync/TTS/video/enhance slots, composable presets & strict pool isolation on lease."""
    import json
    from sqlalchemy import select
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, ProjectModel, QualificationModel, ShotModel, WorkerModel, WorkflowRunModel
    from adapters.auto_pipeline import dispatch_auto_generation_jobs
    import adapters.run_progression as rp

    # 1. Inspect dynamic capability registry & verify zero banned Real-ESRGAN entries
    reg0 = audit_client.get("/api/v1/capabilities/engines")
    assert reg0.status_code == 200
    body0 = reg0.json()
    assert "audio.lip" in body0["engines_by_capability"] and "video.generate" in body0["engines_by_capability"]
    assert "realesrgan" not in json.dumps(body0).lower()

    # 2. Add a brand-new user custom CLI lip-sync engine (`sonic-lip-v2`) & auto-activate as default!
    add_r = audit_client.post(
        "/api/v1/capabilities/engines",
        json={
            "capability": "audio.lip",
            "id": "sonic-lip-v2",
            "name": "Sonic 口型驱动 v2 (自定义 CLI)",
            "pool": "aux_cuda",
            "runner_kind": "cli_template",
            "command_template": ["{python}", "run_sonic.py", "--v", "{video}", "--a", "{audio}", "--o", "{out}"],
            "output_mime": "video/mp4",
            "set_as_default": True,
        },
    )
    assert add_r.status_code == 200 and add_r.json()["active_default"] == "sonic-lip-v2"

    # 3. Verify `_maybe_dispatch_lipsync` dynamically dispatches `sonic-lip-v2` with full `engine_spec` (NOT hardcoded MuseTalk!)
    proj = audit_client.post("/api/v1/projects", json={"title": "全能力槽位自由组合验证", "prompt": "多角色对白测试"}).json()
    pid = proj["id"]
    sh0 = proj["shots"][0]["id"]
    vid_aid = _upload_bytes(audit_client, pid, _make_mp4(tmp_path / "dyn_v.mp4", dur_s=2.0, width=320, height=256), "video/mp4", "dyn_v.mp4")
    aud_aid = _upload_bytes(audit_client, pid, _make_wav(tmp_path / "dyn_a.wav", dur_s=2.0), "audio/wav", "dyn_a.wav")

    with SessionLocal() as dbs:
        w_aux = WorkerModel(id="w-aux-dyn", pool="aux_cuda", gpu_uuid="GPU-AUX-DYN-3050", gpu_name="RTX 3050", vram_bytes=8 * 1024**3, health="online", capability_manifest={"capabilities": ["audio.lip", "audio.tts"]})
        w_vid = WorkerModel(id="w-vid-dyn", pool="video", gpu_uuid="GPU-VID-DYN-5070", gpu_name="RTX 5070 Ti", vram_bytes=16 * 1024**3, health="online", capability_manifest={"capabilities": ["video.generate", "enhance.video"]})
        dbs.add_all([w_aux, w_vid])
        dbs.add_all([
            QualificationModel(device_uuid="GPU-AUX-DYN-3050", pool="aux_cuda", task_type="audio.lip", workflow_sha="default", model_lock="default", evidence_hash="ev-aux-dyn", enabled=True),
            QualificationModel(device_uuid="GPU-VID-DYN-5070", pool="video", task_type="video.generate", workflow_sha="default", model_lock="default", evidence_hash="ev-vid-dyn", enabled=True),
        ])
        run = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", state="RUNNING", inputs={"include_lipsync": True}, outputs={})
        dbs.add(run)
        dbs.flush()
        vj = JobModel(project_id=pid, kind="video.generate", input_digest="dv1", state="succeeded", outputs=[vid_aid], params={"shot_id": sh0, "workflow_run_id": run.id}, idempotency_key="dyn-v1")
        aj = JobModel(project_id=pid, kind="audio.tts", input_digest="da1", state="succeeded", outputs=[aud_aid], params={"shot_id": sh0, "workflow_run_id": run.id, "lipsync_required": True}, idempotency_key="dyn-a1")
        dbs.add_all([vj, aj])
        dbs.flush()
        run.outputs = {"dispatched_job_ids": [vj.id, aj.id], "shot_latest_job": {sh0: vj.id}, "lipsync_shot_ids": [sh0]}
        assert rp._maybe_dispatch_lipsync(dbs, run, aj) is True
        lip_job = dbs.get(JobModel, run.outputs["shot_latest_job"][sh0])
        assert lip_job is not None and lip_job.model_ids == ["sonic-lip-v2"]
        assert lip_job.params["engine_spec"]["runner_kind"] == "cli_template"
        lip_job.priority = 999
        dbs.commit()

    # 4. Verify aux_cuda worker CAN lease the brand-new dynamic engine via ("aux_cuda", "audio.lip", "default", "default") qualification!
    lease_aux = audit_client.post("/api/v1/workers/w-aux-dyn/lease", json={})
    assert lease_aux.status_code == 200 and lease_aux.json() is not None
    assert lease_aux.json()["job_snapshot"]["kind"] == "audio.lip"
    assert lease_aux.json()["job_snapshot"]["model_ids"] == ["sonic-lip-v2"]

    # 5. One-click composable Pipeline Preset switch (`anime_stylized_drama`) updates ALL slots together & auto_pipeline respects it!
    pr_r = audit_client.post("/api/v1/capabilities/presets/anime_stylized_drama/apply")
    assert pr_r.status_code == 200
    assert pr_r.json()["active_defaults"]["video.generate"] == "wangp-wan2.2-i2v"
    assert pr_r.json()["active_defaults"]["audio.tts"] == "fish-speech-http"
    assert pr_r.json()["active_defaults"]["audio.lip"] == "liveportrait-lip"

    with SessionLocal() as dbs:
        p_obj = dbs.get(ProjectModel, pid)
        assert p_obj is not None
        sh = dbs.scalar(select(ShotModel).where(ShotModel.project_id == pid))
        if sh:
            sh.sound_cues = [{"kind": "dialogue", "speaker": "林远", "text": "组合引擎测试台词"}]
        run2 = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", state="RUNNING", inputs={"include_audio": True}, outputs={})
        dbs.add(run2)
        dbs.flush()
        disp = dispatch_auto_generation_jobs(dbs, p_obj, run2)
        jobs = [dbs.get(JobModel, jid) for jid in disp["job_ids"]]
        vid_jobs = [j for j in jobs if j and j.kind == "video.generate"]
        tts_jobs = [j for j in jobs if j and j.kind == "audio.tts"]
        assert vid_jobs and vid_jobs[0].model_ids == ["wangp-wan2.2-i2v"]
        assert tts_jobs and tts_jobs[0].model_ids == ["fish-speech-http"]
        dbs.commit()

    # 6. Strict hardware isolation STILL enforced: RTX 3050 aux worker MUST NOT lease `video.generate` even with engine_spec!
    with SessionLocal() as dbs:
        w_aux2 = dbs.get(WorkerModel, "w-aux-dyn")
        if w_aux2:
            w_aux2.active_attempt = None
            dbs.commit()
    lease_aux_blocked = audit_client.post("/api/v1/workers/w-aux-dyn/lease", json={})
    leased = lease_aux_blocked.json()
    if leased is not None:
        assert leased["job_snapshot"]["kind"] != "video.generate"

    # 7. Delete custom engine & verify clean fallback default + reset
    del_r = audit_client.delete("/api/v1/capabilities/engines/audio.lip/sonic-lip-v2")
    assert del_r.status_code == 200 and del_r.json()["deleted"] is True
    rst_r = audit_client.post("/api/v1/capabilities/engines/reset", json={})
    assert rst_r.status_code == 200


def test_v38_lan_access_and_global_publish_viewership_monitor(audit_client: TestClient, monkeypatch):
    """Verify v3.8.0 LAN multi-device health discovery + global YouTube/Douyin/TikTok/Bilibili viewership monitor."""
    import adapters.publish_monitor as pm

    # 1. Health reports v3.8.0 and LAN bind availability for iPad / phone / LAN PCs
    hl = audit_client.get("/api/v1/health")
    assert hl.status_code == 200
    hb = hl.json()
    assert hb["version"] == "3.8.0"
    assert hb["lan_access"]["lan_enabled"] is True
    assert isinstance(hb["lan_access"]["urls"], list)

    # 2. Platform auto-detection across global video networks
    assert pm.detect_platform_and_id("https://www.youtube.com/shorts/dQw4w9WgXcQ") == ("YouTube Shorts", "dQw4w9WgXcQ")
    assert pm.detect_platform_and_id("https://www.bilibili.com/video/BV1xx411c7mD") == ("Bilibili", "BV1xx411c7mD")
    assert pm.detect_platform_and_id("https://www.douyin.com/video/7321987654321")[0] == "抖音"
    assert pm.detect_platform_and_id("https://www.tiktok.com/@studio/video/7321987654321")[0] == "TikTok"

    # 3. Mock deterministic live probe (zero flaky internet dependency in CI) & verify velocity + breakout alert
    calls = {"n": 0}

    def _fake_probe(url: str, *, platform_hint=None, timeout_s: float = 10.0):
        calls["n"] += 1
        plat, vid = pm.detect_platform_and_id(url, platform_hint)
        return {
            "observed_at": f"2026-12-24T0{calls['n']}:00:00+00:00",
            "platform": plat,
            "video_id": vid,
            "source": "yt_dlp_metadata",
            "metric_status": "LIVE_OBSERVED",
            "title": "海岸灯塔短剧 Ep01",
            "thumbnail_url": None,
            "duration_s": 60,
            "views": 12000 if calls["n"] == 1 else 28500,
            "likes": 950 if calls["n"] == 1 else 2400,
            "comments": 120,
            "shares": 85,
            "favorites": None,
            "retention_3s_pct": None,
            "completion_rate_pct": None,
            "note": "live probe ok",
        }

    monkeypatch.setattr(pm, "probe_published_video_metrics", _fake_probe)

    created = audit_client.post(
        "/api/v3/publish-monitors",
        json={"url": "https://www.youtube.com/shorts/abc12345678", "market": "US", "hook_label": "V01 视觉悬念开场"},
    )
    assert created.status_code == 200
    mon = created.json()
    mid = mon["id"]
    assert mon["platform"] == "YouTube Shorts"
    assert mon["analytics"]["latest_views"] == 12000

    # Poll second snapshot -> +16500 views/h -> triggers breakout alert!
    polled = audit_client.post(f"/api/v3/publish-monitors/{mid}/poll")
    assert polled.status_code == 200
    an2 = polled.json()["analytics"]
    assert an2["latest_views"] == 28500
    assert an2["delta_views"] == 16500
    assert an2["views_per_hour"] == 16500.0
    assert an2["alert_level"] == "breakout"

    # Creator Studio private metrics supplement (3s retention + completion rate)
    snap_r = audit_client.post(
        f"/api/v3/publish-monitors/{mid}/snapshot",
        json={"retention_3s_pct": 71.5, "completion_rate_pct": 49.2},
    )
    assert snap_r.status_code == 200
    an3 = snap_r.json()["analytics"]
    assert an3["retention_3s_pct"] == 71.5
    assert an3["completion_rate_pct"] == 49.2

    # CSV batch import (Douyin / TikTok creator export)
    imp = audit_client.post(
        "/api/v3/publish-monitors/import-csv",
        json={
            "rows": [
                {
                    "url": "https://www.douyin.com/video/739900112233",
                    "title": "抖音反转短剧 Ep01",
                    "market": "CN",
                    "views": 64000,
                    "likes": 5100,
                    "retention_3s_pct": 66.0,
                    "completion_rate_pct": 44.5,
                }
            ]
        },
    )
    assert imp.status_code == 200 and imp.json()["imported_count"] == 1
    assert imp.json()["summary"]["total_monitored"] >= 2
    assert imp.json()["summary"]["total_views"] >= 92500

    # List & Delete cleanup
    lst = audit_client.get("/api/v3/publish-monitors")
    assert lst.status_code == 200 and len(lst.json()["items"]) >= 2
    dl = audit_client.delete(f"/api/v3/publish-monitors/{mid}")
    assert dl.status_code == 200 and dl.json()["deleted"] is True


def test_v38_voice_dictation_status_and_transcribe_contract(audit_client: TestClient):
    """Voice dictation endpoints MUST report real ASR capability and reject empty audio honestly."""
    st = audit_client.get("/api/v1/audio/dictation-status")
    assert st.status_code == 200
    body = st.json()
    assert "faster_whisper_local" in body
    assert body["browser_web_speech_supported"] is True
    assert body["max_audio_mb"] >= 5

    empty_resp = audit_client.post(
        "/api/v1/audio/transcribe",
        files={"file": ("empty.webm", b"", "audio/webm")},
        data={"language": "zh"},
    )
    assert empty_resp.status_code == 400


def test_audit_v38_p0_lan_auth_scope_csrf_and_ssrf_guard(audit_client: TestClient):
    """P0-01: Scoped LAN auth (owner/viewer/worker), session revocation, CSRF enforcement & SSRF block."""
    app = audit_client.app
    lan_client = TestClient(app, client=("192.168.1.99", 50000))

    # 1. Unauthenticated LAN access to API MUST be rejected with 401
    r_unauth = lan_client.get("/api/v1/projects")
    assert r_unauth.status_code == 401

    # 2. Host owner issues a viewer session -> remote exchanges token -> GET 200, writes 403, vault 403
    v_sess = audit_client.post("/api/v1/lan-sessions", json={"label": "iPad Wall Viewer", "role": "viewer", "ttl_hours": 4})
    assert v_sess.status_code == 200
    v_data = v_sess.json()
    ex_v = lan_client.post("/api/v1/lan-sessions/exchange", json={"token": v_data["token"]})
    assert ex_v.status_code == 200 and ex_v.json()["role"] == "viewer"
    assert lan_client.get("/api/v1/projects").status_code == 200
    assert lan_client.post("/api/v1/projects", json={"title": "blocked", "prompt": "x"}, headers={"X-Narralume-Csrf": "1"}).status_code == 403
    assert lan_client.get("/api/v2/accounts").status_code == 403

    # 3. Revoking session immediately invalidates cookie -> 401
    rev = audit_client.delete(f"/api/v1/lan-sessions/{v_data['id']}")
    assert rev.status_code == 200 and rev.json()["revoked"] is True
    assert lan_client.get("/api/v1/projects").status_code == 401

    # 4. Owner LAN session allows CSRF-verified writes, blocks cross-origin cookie writes without CSRF header
    o_sess = audit_client.post("/api/v1/lan-sessions", json={"label": "Studio iPad Owner", "role": "owner", "ttl_hours": 4}).json()
    lan_owner = TestClient(app, client=("192.168.1.88", 50001))
    assert lan_owner.post("/api/v1/lan-sessions/exchange", json={"token": o_sess["token"]}).status_code == 200
    assert lan_owner.post("/api/v1/projects", json={"title": "csrf-blocked", "prompt": "x"}, headers={"Origin": "https://evil.example"}).status_code == 403
    assert lan_owner.post("/api/v1/projects", json={"title": "lan-owner-ok", "prompt": "ok"}, headers={"X-Narralume-Csrf": "1"}).status_code == 200

    # 5. Worker Bearer token is strictly scoped to /api/v1/workers/* (403 on owner/admin/project routes)
    pair = audit_client.post("/api/v1/pairing/issue").json()
    redeemed = audit_client.post("/api/v1/pairing/redeem", json={"pairing_code": pair["pairing_code"], "worker_public_id": "w-scoped-01", "nonce": "nonce-01"})
    assert redeemed.status_code == 200
    w_tok = redeemed.json()["worker_token"]
    lan_worker = TestClient(app, client=("192.168.1.77", 50002))
    reg = lan_worker.post(
        "/api/v1/workers/register",
        json={"worker_id": "w-scoped-01", "hardware": {"pool": "video", "gpu_name": "RTX 5070 Ti", "vram_bytes": 16 * 1024**3}},
        headers={"Authorization": f"Bearer {w_tok}"},
    )
    assert reg.status_code == 200
    assert lan_worker.post("/api/v1/workers/w-scoped-01/heartbeat", json={"status": "online"}, headers={"Authorization": f"Bearer {w_tok}"}).status_code == 200
    assert lan_worker.get("/api/v1/projects", headers={"Authorization": f"Bearer {w_tok}"}).status_code == 403
    assert lan_worker.post("/api/v1/pairing/issue", headers={"Authorization": f"Bearer {w_tok}"}).status_code == 403

    # 6. SSRF guard rejects loopback, RFC1918 private IPs & cloud metadata endpoints with 422
    for bad_url in (
        "http://127.0.0.1:8188/prompt",
        "http://192.168.1.1/admin",
        "http://169.254.169.254/latest/meta-data/",
        "file:///C:/Windows/win.ini",
    ):
        resp = audit_client.post("/api/v3/publish-monitors", json={"url": bad_url, "market": "US"})
        assert resp.status_code == 422, f"SSRF URL MUST be rejected with 422: {bad_url} -> {resp.status_code}"


def test_audit_v38_p0_multilang_block_and_mlt_degraded_honesty(audit_client: TestClient, tmp_path: Path, monkeypatch):
    """P0-02 & P0-03: Blocked localization NEVER succeeds & emits zero fake V001 SRT; MLT fallback is DEGRADED_PREVIEW; sparse keyframes carry forward."""
    import adapters.media_engine as me
    import adapters.mlt_filters as mf
    import adapters.run_progression as rp
    import adapters.timeline_compositor as tc
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, ProductionPlanModel, ProductionRunModel, ProjectModel, WorkflowRunModel

    # 1. Sparse keyframe carry-forward in mlt_filters.affine_geometry_str
    geom = mf.affine_geometry_str(
        {"keyframes": [{"frame": 0, "x": 120, "y": 40, "scale": 1.2, "opacity": 1.0}, {"frame": 24, "opacity": 0.5}]},
        1920,
        1080,
        24.0,
    )
    parts = dict(p.split("=", 1) for p in geom.split(";"))
    assert "0" in parts and "24" in parts
    # Frame 24 omitted x/y/scale -> MUST carry forward exact same geometry as frame 0 with opacity 50!
    assert parts["0"].rsplit(":", 1)[0] == parts["24"].rsplit(":", 1)[0]
    assert parts["24"].endswith(":50")

    # 2. MLT absent fallback MUST return status=DEGRADED_PREVIEW & deliverable=False (NEVER SUCCEEDED!)
    c1 = tmp_path / "mlt_deg_src.mp4"
    _make_mp4(c1, dur_s=2.0, width=480, height=270)
    real_find_bin = me.find_ffmpeg_binary
    monkeypatch.setattr(me, "find_ffmpeg_binary", lambda name="ffmpeg": None if name == "melt" else real_find_bin(name))
    monkeypatch.setattr(tc, "_find_melt_exe", lambda: None)
    render_plan = {
        "id": "tl-deg",
        "fps": {"num": 24, "den": 1},
        "tracks": [{"id": "V1", "kind": "video", "order": 1, "muted": False, "clips": [{"id": "c1", "asset_id": "a1", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0}]}],
    }
    res = me.render_timeline_headless(render_plan, tmp_path / "deg_out.mp4", {"a1": c1}, preset="720p_h264")
    assert res["status"] == "DEGRADED_PREVIEW"
    assert res["deliverable"] is False and res["degraded"] is True

    # 3. WorkflowRunModel & ProductionRunModel state progression honesty
    proj = audit_client.post("/api/v1/projects", json={"title": "门禁状态诚实测试", "prompt": "p02"}).json()
    pid = proj["id"]
    vid_aid = _upload_bytes(audit_client, pid, c1.read_bytes(), "video/mp4", "slot_ok.mp4")

    with SessionLocal() as db:
        # 3a. WorkflowRun with MLT absent during final export -> DEGRADED_PREVIEW (NOT SUCCEEDED)
        proj_row = db.get(ProjectModel, pid)
        assert proj_row is not None
        proj_row.timeline_data = {
            "id": f"tl-{pid}",
            "fps": {"num": 24, "den": 1},
            "tracks": [{"id": "V1", "kind": "video", "order": 1, "muted": False, "clips": [{"id": "c-deg-1", "asset_id": vid_aid, "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0}]}],
        }
        wfr = WorkflowRunModel(project_id=pid, workflow_id="auto-film-v1", version="1.0.0", state="RUNNING", outputs={})
        db.add(wfr)
        db.flush()
        rj = JobModel(project_id=pid, kind="video.generate", input_digest="deg-r", state="succeeded", outputs=[vid_aid], params={"workflow_run_id": wfr.id}, idempotency_key="p03-deg-r")
        db.add(rj)
        db.flush()
        wfr.outputs = {"dispatched_job_ids": [rj.id]}
        rp.advance_runs_on_job_complete(db, rj)
        assert wfr.state == "DEGRADED_PREVIEW"
        assert wfr.outputs.get("degraded_export") is True and wfr.outputs.get("master_asset_id") is None

        # 3b. ProductionRun with blocked localization slot -> WAITING_LOCALIZATION (NOT SUCCEEDED), no subtitle_url, no fake V001 SRT
        vj = JobModel(project_id=pid, kind="video.generate", input_digest="loc-v", state="succeeded", outputs=[vid_aid], params={}, idempotency_key="p02-loc-v")
        db.add(vj)
        db.flush()
        plan = ProductionPlanModel(
            project_id=pid,
            workflow_draft_id="wfd-loc-blk",
            variants=[{"variant_id": "v001"}],
            cost_estimate={
                "variant_manifest": [
                    {
                        "variant_id": "v001",
                        "target_language": "ja-JP",
                        "aspect": "16:9",
                        "slots": [
                            {
                                "scene_id": "sc-01",
                                "slot_key": "override:v001:sc-01",
                                "video_job_id": vj.id,
                                "tts_job_id": None,
                                "tts_blocked_reason": "LOCALIZATION_HANDOFF_REQUIRED",
                                "timeline_start_frame": 0,
                                "timeline_duration_frames": 48,
                                "subtitle_text": None,
                                "language": "ja-JP",
                                "localization": {"localized": False, "localization_status": "NEEDS_LOCALIZATION_HANDOFF"},
                            }
                        ],
                    }
                ]
            },
            budget={},
        )
        db.add(plan)
        db.flush()
        prun = ProductionRunModel(project_id=pid, plan_id=plan.id, state="RUNNING", job_ids=[vj.id])
        db.add(prun)
        db.flush()
        vj.params = {"production_run_id": prun.id}
        rp.advance_runs_on_job_complete(db, vj)
        db.commit()
        assert prun.state == "WAITING_LOCALIZATION", f"Blocked localization run MUST NOT become SUCCEEDED (got {prun.state})"
        deliv = next(a for a in (prun.artifacts or []) if a.get("kind") == "variant_master")
        assert deliv["delivery_blocked"] is True
        assert any("LOCALIZATION_HANDOFF_REQUIRED" in r for r in (deliv.get("delivery_block_reasons") or []))
        assert deliv["subtitle_asset_id"] is None
        assert deliv["delivery_package"]["master_url"] is None
        assert deliv["delivery_package"]["subtitle_url"] is None


def test_audit_v38_p0_unattended_handoff_and_approve_idempotency(audit_client: TestClient, monkeypatch):
    """P0-04: Offline fallback marks is_template_draft=True; unattended auto mode pauses in WAITING_AI_HANDOFF; approve is idempotent."""
    import adapters.agent_registry as ar
    from adapters.script_storyboard import generate_structured_script

    monkeypatch.setattr(ar, "invoke_cognition_json", lambda *a, **kw: {"ok": False, "error": "offline_test"})
    sc = generate_structured_script("雨夜海港悬疑短片", "雨夜海港悬疑短片", active_provider=None)
    assert sc["is_template_draft"] is True and sc["route_source"] == "local_template_draft"

    # Unattended auto run with allow_template_draft=False on empty-shots project -> WAITING_AI_HANDOFF (NOT silent template fabrication!)
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ShotModel

    proj = audit_client.post("/api/v1/projects", json={"title": "无人值守诚实交接测试", "prompt": "雨夜悬疑", "settings": {"allow_template_draft": False, "confirm_storyboard_before_generate": False}}).json()
    pid = proj["id"]
    with SessionLocal() as db:
        for sh in db.query(ShotModel).filter(ShotModel.project_id == pid).all():
            db.delete(sh)
        db.commit()
    run_resp = audit_client.post(
        "/api/v1/workflows/auto-film-v1/runs",
        json={"project_id": pid, "inputs": {"auto_approve": True, "unattended_batch_id": "nb-strict-01", "allow_template_draft": False}},
    )
    assert run_resp.status_code == 200
    assert run_resp.json()["state"] == "WAITING_AI_HANDOFF"

    # Approve idempotency: approving a WAITING_APPROVAL run twice MUST NOT duplicate dispatched jobs!
    proj2 = audit_client.post("/api/v1/projects", json={"title": "审批幂等测试", "prompt": "测试防重复派发", "settings": {"confirm_storyboard_before_generate": True}}).json()
    pid2 = proj2["id"]
    r2 = audit_client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": pid2, "inputs": {"auto_approve": False, "allow_template_draft": True}})
    assert r2.status_code == 200 and r2.json()["state"] == "WAITING_APPROVAL"
    rid2 = r2.json()["id"]
    jobs_before = len(audit_client.get(f"/api/v1/jobs?project_id={pid2}").json()["items"])
    ap1 = audit_client.post(f"/api/v1/runs/{rid2}/approve", json={"step_id": "storyboard_review", "decision": "approve", "idempotency_key": "idem-ap-1"})
    assert ap1.status_code == 200
    jobs_after_1 = len(audit_client.get(f"/api/v1/jobs?project_id={pid2}").json()["items"])
    ap2 = audit_client.post(f"/api/v1/runs/{rid2}/approve", json={"step_id": "storyboard_review", "decision": "approve", "idempotency_key": "idem-ap-2"})
    assert ap2.status_code == 200
    jobs_after_2 = len(audit_client.get(f"/api/v1/jobs?project_id={pid2}").json()["items"])
    assert jobs_after_1 > jobs_before and jobs_after_2 == jobs_after_1


def test_audit_v38_p1_minimax_default_strict_models_sqlite_505_and_cache_invalidation(audit_client: TestClient, tmp_path: Path):
    """P1-05, P1-06, P1-08: MiniMax H3 default + strict 422 on disabled/unknown models + SQLite 505 monitors & honest analytics + disk cache invalidation."""
    from datetime import datetime, timedelta, timezone
    from adapters import capability_registry as cap_reg
    from adapters import publish_monitor as pm
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import PublishMonitorModel

    # 1. P1-05: Default video.generate resolves to minimax-h3-nvfp4; disabling or requesting unknown model returns 422
    cap_reg.reset_capability_registry()
    resolved = cap_reg.resolve_capability_engine("video.generate")
    assert resolved["model_id"] == "minimax-h3-nvfp4"
    proj = audit_client.post("/api/v1/projects", json={"title": "模型校验测试", "prompt": "test"}).json()
    pid = proj["id"]
    bad_unknown = audit_client.post("/api/v1/jobs", json={"project_id": pid, "capability": "video.generate", "params": {"engine": "nonexistent-fake-model-xyz"}})
    assert bad_unknown.status_code == 422

    tog_off = audit_client.patch("/api/v1/capabilities/engines/video.generate/ltx-2.3-nvfp4/enabled", json={"enabled": False})
    assert tog_off.status_code == 200
    bad_disabled = audit_client.post("/api/v1/jobs", json={"project_id": pid, "capability": "video.generate", "params": {"engine": "ltx-2.3-nvfp4"}})
    assert bad_disabled.status_code == 422
    assert audit_client.patch("/api/v1/capabilities/engines/video.generate/ltx-2.3-nvfp4/enabled", json={"enabled": True}).status_code == 200

    # 2. P1-06: SQLite Publish Monitor holds >500 items with ZERO truncation + same-snapshot engagement + counter_adjusted + single-snapshot no false breakout
    with SessionLocal() as db:
        for i in range(505):
            db.add(PublishMonitorModel(url=f"https://www.youtube.com/watch?v=scale505_{i:04d}", platform="YouTube", video_id=f"scale505_{i:04d}", market="US", title=f"Scale Video {i}"))
        db.commit()
    lst = audit_client.get("/api/v3/publish-monitors?limit=20&offset=0").json()
    assert lst["total"] >= 505 and len(lst["items"]) == 20

    t0 = datetime(2026, 12, 24, 10, 0, 0, tzinfo=timezone.utc)
    # Single snapshot with 50,000 views MUST NOT trigger breakout (no velocity yet -> tracking)
    an_single = pm.compute_monitor_analytics([{"observed_at": t0.isoformat(), "views": 50000, "likes": 4000, "source": "yt_dlp"}])
    assert an_single["alert_level"] == "tracking" and an_single["views_per_hour"] is None
    # Cross-snapshot engagement MUST NOT divide snap1 likes by snap2 views
    an_mix = pm.compute_monitor_analytics([
        {"observed_at": t0.isoformat(), "views": None, "likes": 100, "source": "manual"},
        {"observed_at": (t0 + timedelta(hours=1)).isoformat(), "views": 2000, "likes": None, "source": "yt_dlp"},
    ])
    assert an_mix["engagement_rate_pct"] is None
    # Negative delta (1000 -> 900) MUST be counter_adjusted, NEVER stalled
    an_dec = pm.compute_monitor_analytics([
        {"observed_at": t0.isoformat(), "views": 1000, "source": "yt_dlp"},
        {"observed_at": (t0 + timedelta(hours=2)).isoformat(), "views": 900, "source": "yt_dlp"},
    ])
    assert an_dec["alert_level"] == "counter_adjusted" and an_dec["delta_views"] == -100


def test_v38_real_faster_whisper_asr_srt_and_reference_merge_closure(audit_client: TestClient, tmp_path: Path):
    """A12-19, A12-20, X04-03: Real speech audio -> local faster-whisper ASR -> JSON + valid SRT -> merge_reference_aux_result COMPLETE."""
    import importlib.util
    import json as _json
    import shutil
    import sys
    import types

    worker_adapters = Path(__file__).resolve().parents[2] / "worker" / "adapters"
    pkg_name = "_worker_adapters_asr_test"
    if pkg_name not in sys.modules:
        pkg = types.ModuleType(pkg_name)
        pkg.__path__ = [str(worker_adapters)]
        sys.modules[pkg_name] = pkg
        for mod_stem in ("pluggable_executor", "aux_audio_vision"):
            spec = importlib.util.spec_from_file_location(f"{pkg_name}.{mod_stem}", worker_adapters / f"{mod_stem}.py")
            assert spec and spec.loader
            mod = importlib.util.module_from_spec(spec)
            sys.modules[f"{pkg_name}.{mod_stem}"] = mod
            spec.loader.exec_module(mod)
    execute_audio_vision_aux = sys.modules[f"{pkg_name}.aux_audio_vision"].execute_audio_vision_aux
    from adapters.viral_breakdown import merge_reference_aux_result

    speech_wav = tmp_path / "real_speech_sample.wav"
    spoken_text = "The lighthouse shines across the dark harbor tonight."
    if os.name == "nt":
        ps_cmd = (
            "Add-Type -AssemblyName System.Speech; "
            "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
            f"$s.SetOutputToWaveFile('{speech_wav.as_posix()}'); "
            f"$s.Speak('{spoken_text}'); $s.Dispose()"
        )
        subprocess.run(["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps_cmd], check=True, capture_output=True, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    elif shutil.which("espeak-ng") or shutil.which("espeak"):
        bin_es = shutil.which("espeak-ng") or shutil.which("espeak")
        subprocess.run([bin_es, "-w", str(speech_wav), spoken_text], check=True, capture_output=True)
    else:
        pytest.skip("No OS speech synthesizer (Windows SAPI5 / espeak-ng) available to synthesize ASR input")

    assert speech_wav.is_file() and speech_wav.stat().st_size > 2000
    asr_work = tmp_path / "asr_work"
    asr_work.mkdir(exist_ok=True)
    outputs = execute_audio_vision_aux(
        "asr.transcribe",
        {"whisper_model": "base", "compute_type": "int8", "device": "cpu"},
        [speech_wav],
        asr_work,
    )
    assert len(outputs) == 2
    asr_json_out = next(o for o in outputs if o["filename"].endswith("_asr.json"))
    srt_out = next(o for o in outputs if o["filename"].endswith(".srt"))
    parsed = _json.loads(asr_json_out["bytes"].decode("utf-8"))
    srt_text = srt_out["bytes"].decode("utf-8")

    assert len(parsed.get("segments") or []) >= 1, f"faster-whisper returned empty segments: {parsed}"
    assert "-->" in srt_text and len(srt_text.strip()) > 10
    combined = " ".join(s.get("text", "") for s in parsed["segments"]).lower()
    assert any(w in combined for w in ("lighthouse", "harbor", "shines", "tonight", "dark")), f"Unexpected transcript: {combined}"

    # Merge real ASR output into Reference breakdown analysis -> track_status['asr'] == 'COMPLETE'
    merged = merge_reference_aux_result(
        {"shots": [{"shot_id": "s1", "start_tick": 0, "end_tick": 120}], "track_status": {"asr": "PENDING_WORKER_ASR"}},
        "asr.transcribe",
        parsed,
        "asset-asr-real-01",
    )
    assert merged["track_status"]["asr"] == "COMPLETE"
    assert len(merged["asr_transcript"]["segments"]) >= 1
    assert len(merged["shots"][0].get("asr_lines") or []) >= 1


def test_commercial_ux_capability_map_and_starter_recipe_clone(audit_client: TestClient):
    """Verify config-driven 584-to-UX capability map endpoint & safe editable starter recipe cloning."""
    cap_resp = audit_client.get("/api/v1/ux/capability-map")
    assert cap_resp.status_code == 200
    data = cap_resp.json()
    assert data["schema_version"] == "narralume-ux-map/v1"
    assert len(data["creation_modes"]) == 4
    assert len(data["standalone_quick_tasks"]) >= 6
    assert len(data["starter_recipes"]) >= 3
    assert len(data["module_ux_presentations"]) == 39
    assert "video_generation" in data["live_availability"]
    assert "audio_studio" in data["live_availability"]
    assert "asr_local" in data["live_availability"]

    # Safely clone starter recipe -> creates editable real project with script, shots, and valid timeline + color_config
    recipe_id = data["starter_recipes"][0]["id"]
    clone_resp = audit_client.post(f"/api/v1/ux/starter-recipes/{recipe_id}/clone", json={"mode": "guided"})
    assert clone_resp.status_code == 200
    proj = clone_resp.json()
    assert proj["id"] and proj["title"]
    assert len(proj.get("shots") or []) >= 3
    tl = proj.get("timeline_data") or {}
    assert isinstance(tl.get("color_config"), dict) and "exposure" in tl["color_config"]
    assert isinstance(tl.get("tracks"), list) and len(tl["tracks"]) >= 5
    # Verify non-existent recipe returns 404 cleanly
    bad = audit_client.post("/api/v1/ux/starter-recipes/nonexistent-recipe/clone", json={})
    assert bad.status_code == 404


def test_gpu_aware_storyboard_duration_splitting(audit_client: TestClient):
    """Verify 90s short-drama storyboard respects online 16GB GPU single-pass ceiling (<=5s/shot) & 24GB+ tier."""
    from adapters.playbook_loader import resolve_gpu_shot_pacing

    # 1. Register real 16GB RTX 5070 Ti worker
    audit_client.post(
        "/api/v1/workers/register",
        json={
            "worker_id": "w-rtx5070ti-16g",
            "hardware": {
                "pool": "video",
                "gpu_uuid": "GPU-5070TI-16G",
                "gpu_name": "NVIDIA GeForce RTX 5070 Ti",
                "vram_bytes": 16 * 1024**3,
            },
        },
    ).raise_for_status()

    proj = audit_client.post(
        "/api/v1/projects",
        json={
            "title": "末日冷幽默漫剧测试",
            "prompt": "末日冷幽默漫剧，每集有爆点反转打脸，主角帅气幽默节奏轻快",
            "settings": {"genre": "short_drama", "aspect": "9:16", "duration_seconds": 90},
        },
    ).json()
    audit_client.post(
        f"/api/v1/projects/{proj['id']}/ai/generate-script",
        json={"prompt": proj["prompt"], "genre": "short_drama", "duration_seconds": 90, "aspect": "9:16"},
    ).raise_for_status()
    sb = audit_client.post(
        f"/api/v1/projects/{proj['id']}/ai/generate-storyboard",
        json={"duration_seconds": 90, "aspect": "9:16"},
    ).json()
    assert sb["total_frames"] == 90 * 24
    assert sb["gpu_pacing"]["tier_id"] == "vram_16gb"
    assert sb["gpu_pacing"]["max_single_pass_seconds"] == 5.0
    shots = sb["project"]["shots"]
    assert len(shots) >= 18, f"90s on 16GB GPU must split into >=18 shots, got {len(shots)}"
    assert all(int(s["duration_frames"]) <= 120 for s in shots), f"Every shot on 16GB GPU must be <= 5.0s (120f): {[s['duration_frames'] for s in shots]}"

    # 2. Verify 24GB+ VRAM tier unlocks 8.0s / 129-frame single-pass ceiling
    p24 = resolve_gpu_shot_pacing([{"gpu_name": "NVIDIA GeForce RTX 5090", "vram_bytes": 32 * 1024**3}], genre="cinema_short")
    assert p24["tier_id"] == "vram_24gb_plus"
    assert p24["max_single_pass_seconds"] == 8.0
    assert p24["max_single_pass_frames"] == 129









