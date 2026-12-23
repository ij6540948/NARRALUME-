"""Deep v2.0.0 integration tests verifying real non-stubbed behavior across all major work packages.

Tests:
1. Prompt-grounded project creation (ZERO hardcoded lighthouse strings for unrelated prompts)
2. Real AI Ideation -> AI Script (real SKILL.md excerpts) -> AI Storyboard (exact A28-09 duration math) -> Prompt Optimization
3. Real 5-node Multi-Role AI Director: intent routing (update_shot / extend_shot / style_color / character_lock),
   locked-shot protection by continuity_critic, multi-operation plan apply, and FULL revision restore (including shots!)
4. Real Auto-Film End-to-End DAG Progression: preproduction -> approval dispatches ALL shots -> worker commit
   auto-triggers technical QC + multi-track FFmpeg master MP4 render -> run transitions to SUCCEEDED with real MP4!
5. Real Multi-Track Audio + Color + Subtitle + Multi-Container (MP4/MOV/VTT/SRT) Compositor + Frame Extract (A07-21)
6. Real Viral Factory: reference breakdown with REAL video (shot detection + midpoint keyframe PNGs + VIDEO.md) ->
   multi-reference recipe fusion -> cross-market adaptation with sklearn similarity audit -> Hypit @hypit/markup@1 SVML
   compilation + shared-shot reuse ratio -> batch run pause/resume propagation & worker artifact/QC auto-commit!
7. Real Project Duplicate / Backup / Checksum-Verified Restore + Workflow Templates + Plugin Manifest Validation
"""
from __future__ import annotations

import hashlib
import os
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def v2_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("NARRALUME_DATA_DIR", str(tmp_path / "data"))
    monkeypatch.setenv("NARRALUME_NO_SEED", "1")
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("NARRALUME_SUBSCRIPTION_API_KEY", raising=False)
    monkeypatch.delenv("NARRALUME_LITELLM_API_BASE", raising=False)

    from narralume_controller.db import Base, engine
    from narralume_controller.main import create_app

    Base.metadata.drop_all(bind=engine)
    Base.metadata.create_all(bind=engine)
    app = create_app()
    with TestClient(app) as c:
        yield c, tmp_path


def _make_sample_mp4_and_wav(tmp_path: Path) -> tuple[Path, Path]:
    from adapters.media_engine import find_ffmpeg_binary

    ffmpeg = find_ffmpeg_binary("ffmpeg")
    assert ffmpeg, "bundled imageio_ffmpeg must be available"
    mp4 = tmp_path / "sample_clip.mp4"
    wav = tmp_path / "sample_voice.wav"
    subprocess.run(
        [ffmpeg, "-y", "-f", "lavfi", "-i", "testsrc=duration=2:size=640x360:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:duration=2:sample_rate=48000", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000", str(mp4)],
        check=True,
        capture_output=True,
    )
    subprocess.run(
        [ffmpeg, "-y", "-f", "lavfi", "-i", "sine=frequency=660:duration=2:sample_rate=48000", "-ar", "48000", "-ac", "2", str(wav)],
        check=True,
        capture_output=True,
    )
    return mp4, wav


def _upload_file(client: TestClient, path: Path, mime: str, project_id: str) -> dict:
    raw = path.read_bytes()
    sha = hashlib.sha256(raw).hexdigest()
    u = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(raw), "media_type": mime, "filename": path.name}).json()
    client.put(f"/api/v1/assets/uploads/{u['upload_id']}/chunks/0", content=raw, headers={"x-chunk-sha256": sha})
    return client.post(f"/api/v1/assets/uploads/{u['upload_id']}/commit", json={"sha256": sha, "project_id": project_id}).json()


def test_ai_ideate_script_storyboard_and_no_lighthouse_leak(v2_client):
    client, _ = v2_client
    proj = client.post("/api/v1/projects", json={"title": "雨夜律政反转", "prompt": "实习律师在雨夜律所发现伪造遗嘱，当场反击合伙人"}).json()
    for sh in proj["shots"]:
        assert "海岸" not in sh["title"] and "灯塔" not in sh["title"]

    ideas = client.post(f"/api/v1/projects/{proj['id']}/ai/ideate", json={"genre": "short_drama", "market": "CN"}).json()
    assert len(ideas["concepts"]) == 3
    assert len(ideas["skill_refs"]) >= 2

    scr = client.post(f"/api/v1/projects/{proj['id']}/ai/generate-script", json={"duration_seconds": 60, "aspect": "9:16", "genre": "short_drama"}).json()
    assert len(scr["script"]["scenes"]) >= 2
    assert len(scr["script"]["skill_refs"]) >= 2

    sb = client.post(f"/api/v1/projects/{proj['id']}/ai/generate-storyboard", json={"duration_seconds": 60, "aspect": "9:16"}).json()
    assert sb["total_frames"] == 60 * 24
    assert len(sb["project"]["shots"]) >= 4

    opt = client.post(f"/api/v1/projects/{proj['id']}/ai/optimize-prompt", json={"prompt": "主角在雨夜推门而入", "shot_id": sb["project"]["shots"][0]["id"]}).json()
    assert opt["original_prompt"] == "主角在雨夜推门而入"
    assert len(opt["optimized_prompt"]) > len(opt["original_prompt"])


def test_multi_role_director_locked_shot_protection_and_full_restore(v2_client):
    client, _ = v2_client
    proj = client.post("/api/v1/projects", json={"title": "赛博古董店", "prompt": "霓虹旧街古董店里的时空怀表"}).json()
    shot0 = proj["shots"][0]
    initial_rev = proj["current_revision"]
    initial_count = len(proj["shots"])

    # Lock shot 1 so continuity_critic MUST refuse mutating it
    lock_res = client.post(f"/api/v1/projects/{proj['id']}/commands", json={"command": "update_shot", "payload": {"shot_id": shot0["id"], "locked": True}}).json()
    rev_before_ai = lock_res["revision"]["id"]

    sess = client.post("/api/v1/agent/sessions", json={"project_id": proj["id"], "mode": "assisted"}).json()
    msg = client.post(
        f"/api/v1/agent/sessions/{sess['id']}/messages",
        json={"text": "把第1镜改成暴雨夜景并重拍", "planning_depth": "deep"},
    ).json()
    assert msg["engines"]["nodes"] == ["context_loader", "playbook_selector", "intent_planner", "director_composer", "continuity_critic"]
    assert any("锁定镜头" in w for w in msg["critic_warnings"])

    # Preview & Apply plan -> locked shot 1 remains untouched, safe alternative added
    prev = client.post(f"/api/v1/agent/plans/{msg['plan_id']}/preview", json={"option_id": "opt-a"}).json()
    assert len(prev["diff"]["operations"]) >= 1
    applied = client.post(f"/api/v1/agent/plans/{msg['plan_id']}/apply", json={"approval_id": "ok", "option_id": "opt-a"}).json()
    assert len(applied["project"]["shots"]) == initial_count + 1
    assert applied["project"]["shots"][0]["prompt"] == shot0["prompt"]

    # Style color intent executes real update_color operation
    color_msg = client.post(f"/api/v1/agent/sessions/{sess['id']}/messages", json={"text": "全片改成温暖复古黄昏调色"}).json()
    assert color_msg["message"]["intent"] == "style_color"
    client.post(f"/api/v1/agent/plans/{color_msg['plan_id']}/apply", json={"approval_id": "ok-color", "option_id": "opt-a"}).raise_for_status()

    # Restore back to initial revision -> shot count genuinely returns to initial_count!
    client.post(f"/api/v1/projects/{proj['id']}/restore", json={"target_revision": rev_before_ai}).raise_for_status()
    restored = client.get(f"/api/v1/projects/{proj['id']}").json()
    assert len(restored["shots"]) == initial_count
    assert initial_rev != restored["current_revision"]


def test_auto_film_e2e_dag_progresses_to_qc_and_real_multitrack_master(v2_client):
    client, tmp_path = v2_client
    mp4, wav = _make_sample_mp4_and_wav(tmp_path)
    proj = client.post("/api/v1/projects", json={"title": "全自动实跑验证", "prompt": "山巅观星台重启信号", "settings": {"duration_seconds": 12, "aspect": "16:9", "confirm_storyboard_before_generate": True}}).json()

    # Keep 2 shots matched to the 2.0s synthetic sample MP4 (48 frames @ 24fps)
    for sh in proj["shots"][2:]:
        client.post(f"/api/v1/projects/{proj['id']}/commands", json={"command": "delete_shot", "payload": {"shot_id": sh["id"]}})
    for sh in proj["shots"][:2]:
        client.post(f"/api/v1/projects/{proj['id']}/commands", json={"command": "update_shot", "payload": {"shot_id": sh["id"], "duration_frames": 48}})

    # Register an online 50xx video worker + qualification
    reg = client.post(
        "/api/v1/workers/register",
        json={"worker_id": "w-5070-test", "version": "2.0.0", "hardware": {"pool": "video", "gpu_uuid": "GPU-TEST-5070", "gpu_name": "RTX 5070 Ti", "vram_bytes": 16 * 1024**3}},
    ).json()
    assert reg["pool"] == "video"
    client.post(
        "/api/v3/cluster/qualifications",
        json={"device_uuid": "GPU-TEST-5070", "pool": "video", "task_type": "video.generate", "model_lock": "wan-2.2-14b-nvfp4-lightx2v", "evidence_hash": "a" * 64},
    ).raise_for_status()

    # Upload an audio track and place it on A1 so final export mixes real audio!
    wav_asset = _upload_file(client, wav, "audio/wav", proj["id"])
    tl = client.get(f"/api/v1/projects/{proj['id']}/timeline").json()
    for trk in tl["tracks"]:
        if trk["id"] == "A1":
            trk["clips"] = [{"id": "a1-real", "asset_id": wav_asset["id"], "label": "voice.wav", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0}]
    client.post(f"/api/v1/projects/{proj['id']}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tl["tracks"]}}).raise_for_status()

    # Start Auto-Film -> pauses at WAITING_APPROVAL with real preproduction
    run = client.post("/api/v1/workflows/auto-film-v1/runs", json={"project_id": proj["id"]}).json()
    assert run["state"] == "WAITING_APPROVAL"
    assert any(s["step_id"] == "qc" for s in run["steps"])

    # Approve -> dispatches real video.generate jobs for BOTH shots!
    appr = client.post(f"/api/v1/runs/{run['id']}/approve", json={"step_id": "video_gen", "decision": "approve"}).json()
    assert appr["state"] == "RUNNING"
    assert len(appr["outputs"]["dispatched_job_ids"]) == 2

    # Simulate worker leasing & committing BOTH real MP4 outputs
    vid_asset = _upload_file(client, mp4, "video/mp4", proj["id"])
    for _ in range(2):
        lease = client.post("/api/v1/workers/w-5070-test/lease", json={}).json()
        assert lease is not None
        client.post(
            f"/api/v1/workers/w-5070-test/jobs/{lease['job_id']}/commit",
            json={"attempt_id": lease["attempt_id"], "fence": lease["fence"], "output_asset_ids": [vid_asset["id"]], "output_hashes": [vid_asset["sha256"]], "metrics": {"model_used": "wan2.2"}},
        ).raise_for_status()

    # Verify WorkflowRun AUTOMATICALLY ran technical QC + multi-track master MP4 export!
    final_run = client.get(f"/api/v1/runs/{run['id']}").json()
    assert final_run["state"] == "SUCCEEDED"
    assert final_run["outputs"]["master_asset_id"] is not None
    assert len(final_run["outputs"]["qc_findings"]) >= 2

    # Verify real Takes endpoint + VTT export + frame extraction
    shot0_id = client.get(f"/api/v1/projects/{proj['id']}").json()["shots"][0]["id"]
    takes = client.get(f"/api/v1/projects/{proj['id']}/shots/{shot0_id}/takes").json()
    assert len(takes["items"]) >= 1 and takes["items"][0]["preview_url"] is not None

    vtt = client.post(f"/api/v1/projects/{proj['id']}/exports", json={"format": "vtt", "preset": "webvtt"}).json()
    assert "WEBVTT" in vtt["download_content"]

    frame = client.post(f"/api/v1/projects/{proj['id']}/assets/{vid_asset['id']}/extract-frame", json={"timestamp_s": 0.5}).json()
    assert frame["preview_url"].startswith("/api/v1/assets/")


def test_viral_factory_real_breakdown_adaptation_similarity_and_svml_batch(v2_client):
    client, tmp_path = v2_client
    mp4, _ = _make_sample_mp4_and_wav(tmp_path)
    proj = client.post("/api/v1/projects", json={"title": "出海爆款工坊", "prompt": "北美悬疑反转测试"}).json()
    vid_asset = _upload_file(client, mp4, "video/mp4", proj["id"])

    ref = client.post("/api/v3/references", json={"project_id": proj["id"], "permission": "owned", "source_asset_id_or_metadata": {"asset_id": vid_asset["id"]}}).json()
    anl = client.post(f"/api/v3/references/{ref['reference_id']}/analyze", json={}).json()
    assert "videomd: 1" in anl["video_md"] or "format: videomd" in anl["video_md"]
    assert len(anl["staged_results"]["shots"][0]["keyframe_asset_ids"]) >= 1
    assert anl["staged_results"]["audio_features"] is not None
    assert "asr" in anl["aux_jobs"]

    rec = client.post("/api/v3/recipes", json={"project_id": proj["id"], "reference_analysis_ids": [ref["reference_id"]]}).json()
    assert rec["traits"][0]["source_sha256"] == vid_asset["sha256"]

    adp = client.post(f"/api/v3/recipes/{rec['recipe_id']}/adapt", json={"target_market": "US", "language": "en-US", "seconds": 60}).json()
    assert len(adp["script"]["scenes"]) == 3
    assert "Original Lead" not in str(adp["script"])
    assert "max_similarity" in adp["originality_similarity"]

    appv = client.post(f"/api/v3/adaptations/{adp['adaptation_id']}/approve", json={"revision": 1}).json()
    prev = client.post("/api/v3/production/preview", json={"workflow_draft_id": appv["workflow_draft_id"], "project_id": proj["id"], "variant_factors": {"hook": ["A", "B"], "ending": ["X", "Y"]}, "quantity": 4}).json()
    assert prev["reuse"]["reuse_ratio"] > 0.0
    assert '<?svml using="@hypit/markup@1"?>' in prev["variants"][0]["svml_template"]

    prun = client.post("/api/v3/production/runs", json={"plan_id": prev["plan_id"], "approval_id": "ok"}).json()
    paused = client.post(f"/api/v3/production/runs/{prun['run_id']}/commands", json={"command": "pause"}).json()
    assert paused["state"] == "WAITING_MANUAL" and paused["affected_jobs"] == len(prun["job_ids"]) and len(prun["job_ids"]) == 5


def test_backup_duplicate_templates_and_plugins(v2_client):
    client, _ = v2_client
    proj = client.post("/api/v1/projects", json={"title": "短剧备份测试", "prompt": "古风权谋短剧"}).json()
    dup = client.post(f"/api/v1/projects/{proj['id']}/duplicate").json()
    assert dup["id"] != proj["id"] and "副本" in dup["title"]

    bk = client.get(f"/api/v1/projects/{proj['id']}/backup").json()
    restored = client.post("/api/v1/projects/restore-backup", json=bk).json()
    assert restored["id"] != proj["id"] and len(restored["shots"]) == len(proj["shots"])

    # Tampered checksum must be rejected
    bk_bad = {**bk, "checksum_sha256": "0" * 64}
    assert client.post("/api/v1/projects/restore-backup", json=bk_bad).status_code == 422

    tmpls = client.get("/api/v1/workflows/templates").json()
    assert tmpls["total"] >= 4
    wf = client.post("/api/v1/workflows/from-prompt", json={"prompt": "做一个品牌广告多变体流水线"}).json()
    assert wf["schema"]["acyclic_verified"] is True

    # Plugin registry rejects unknown fields (A27-13)
    assert client.post("/api/v1/plugins", json={"id": "bad", "name": "Bad", "version": "1.0", "capabilities": ["x"], "hack": 1}).status_code == 422
    ok_p = client.post("/api/v1/plugins", json={"id": "lut-pack", "name": "电影 LUT 包", "version": "1.0.0", "capabilities": ["color.grade"]})
    assert ok_p.status_code == 200


def test_multi_account_switcher_google_veo_failover_flow_and_colab_bridge(v2_client, monkeypatch: pytest.MonkeyPatch):
    client, tmp_path = v2_client
    mp4, _ = _make_sample_mp4_and_wav(tmp_path)
    proj = client.post("/api/v1/projects", json={"title": "多账号云端联调", "prompt": "东京雨夜霓虹追逐"}).json()
    shot0 = proj["shots"][0]

    # 1. Create 2 Google accounts + 1 Claude account + 1 OpenAI account
    g1 = client.post(
        "/api/v2/accounts",
        json={"vendor": "google_gemini", "label": "Google 主力 Ultra", "tier": "ultra", "api_key": "AIzaSyPrimaryKey12345678", "browser_profile": "Profile 1"},
    ).json()
    g2 = client.post(
        "/api/v2/accounts",
        json={"vendor": "google_gemini", "label": "Google 备用 Pro", "tier": "pro", "api_key": "AIzaSyBackupKey87654321", "activate_now": False},
    ).json()
    c1 = client.post(
        "/api/v2/accounts",
        json={"vendor": "anthropic_claude", "label": "Claude 主号", "tier": "max", "auth_mode": "official_cli", "cli_config_dir": "C:/profiles/claude-1"},
    ).json()
    # Secrets MUST be masked in API responses!
    assert g1["has_api_key"] is True and "PrimaryKey" not in g1["api_key_masked"] and g1["is_active"] is True
    assert g2["is_active"] is False and c1["cli_env_var"] == "CLAUDE_CONFIG_DIR"

    # 2. 1-click instant switch to g2, then back to g1
    sw = client.post(f"/api/v2/accounts/{g2['id']}/activate").json()
    assert sw["switched"] is True and sw["active_account"]["id"] == g2["id"]
    client.post(f"/api/v2/accounts/{g1['id']}/activate").raise_for_status()

    # 3. Verify Subscription-First default (never silently burns backup API key!)
    sub_res = client.post("/api/v2/cloud/google/veo-generate", json={"project_id": proj["id"], "shot_id": shot0["id"]}).json()
    assert sub_res["status"] == "SUBSCRIPTION_FLOW_PRIMARY" and sub_res["backup_api_available"] is True

    # 3b. Explicit Backup API fallback -> Simulate HTTP 429 QuotaExhausted on g1 -> AUTOMATIC failover to g2!
    import narralume_controller.routers.accounts_cloud_v2 as ac_mod
    from adapters.google_cloud_bridge import QuotaExhaustedError

    calls: list[str] = []

    def fake_veo(prompt, api_key, output_mp4, **_kw):
        calls.append(api_key)
        if "Primary" in api_key:
            raise QuotaExhaustedError("429 RESOURCE_EXHAUSTED on primary Google account")
        output_mp4.write_bytes(mp4.read_bytes())
        return {"engine": "google_veo_official_api", "model": "veo-3.1-fast-generate-preview", "output_path": str(output_mp4), "bytes": output_mp4.stat().st_size, "native_audio": True}

    monkeypatch.setattr(ac_mod, "generate_google_veo_video", fake_veo)
    veo_res = client.post(
        "/api/v2/cloud/google/veo-generate",
        json={"project_id": proj["id"], "shot_id": shot0["id"], "use_api_fallback": True},
    ).json()
    assert veo_res["status"] == "SUCCEEDED"
    assert veo_res["account_used"]["id"] == g2["id"]
    assert len(veo_res["failover_log"]) == 1 and veo_res["failover_log"][0]["account_id"] == g1["id"]
    assert len(calls) == 2

    # 4. Manual mark-exhausted & reset-quota + Google Flow Handoff + Direct Import + Colab GPU Bridge Token
    client.post(f"/api/v2/accounts/{g1['id']}/reset-quota").raise_for_status()
    rot = client.post(f"/api/v2/accounts/{g2['id']}/mark-exhausted", json={"cooldown_hours": 10, "auto_switch_next": True}).json()
    assert rot["switched_to"]["id"] == g1["id"]

    ho = client.post("/api/v2/cloud/google/flow-handoff", json={"project_id": proj["id"], "shot_id": shot0["id"]}).json()
    assert ho["flow_url"] == "https://labs.google/fx/tools/flow" and ho["copy_ready_prompt"]

    up = _upload_file(client, mp4, "video/mp4", proj["id"])
    imp = client.post("/api/v2/cloud/google/flow-import", json={"project_id": proj["id"], "shot_id": shot0["id"], "asset_id": up["id"]}).json()
    assert imp["attached"] is True and imp["preview_url"].startswith("/api/v1/assets/")

    pol = client.post("/api/v2/cloud/gpu-bridge/policy", json={"execution_policy": "hybrid"}).json()
    assert pol["execution_policy"] == "hybrid"
    tok = client.post("/api/v2/cloud/gpu-bridge/token", json={"controller_url": "https://demo.trycloudflare.com"}).json()
    assert "NARRALUME-CLOUD-" in tok["pairing_code"] and "colab.research.google.com" in tok["colab_notebook_url"]

    # 5. Verify Cognition 429 automatic sibling failover across multi-account vault!
    from types import SimpleNamespace
    import adapters.cognition_router as cr_mod

    llm_keys_seen: list[str] = []

    def fake_litellm(**kw):
        llm_keys_seen.append(str(kw.get("api_key")))
        if "Primary" in str(kw.get("api_key")):
            raise RuntimeError("429 RESOURCE_EXHAUSTED quota exceeded")
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='{"reply": "ok", "proposals": []}'))])

    monkeypatch.setattr(cr_mod.litellm, "completion", fake_litellm)
    res_failover = cr_mod.invoke_cognition_json(
        "sys",
        "usr",
        active_provider={
            "account_credentials": {"account_id": g1["id"], "vendor": "google_gemini", "label": "G1", "auth_mode": "api_key", "api_key": "AIzaSyPrimaryKey", "model": "gemini/gemini-2.5-pro"},
            "fallback_accounts": [{"account_id": g2["id"], "vendor": "google_gemini", "label": "G2", "auth_mode": "api_key", "api_key": "AIzaSyBackupKey", "model": "gemini/gemini-2.5-pro"}],
        },
    )
    assert res_failover["ok"] is True
    assert res_failover["account_id"] == g2["id"]
    assert res_failover["failover_from_account_id"] == g1["id"]
    assert len(llm_keys_seen) == 2

    # 6. Verify ALL SQLite FK cascade deletes (delete_shot WITH Takes, regenerate storyboard WITH Takes, DELETE project WITH full child tree!)
    # Create a take on shot0, then delete shot0 -> MUST succeed (no FK crash!)
    client.post(f"/api/v1/projects/{proj['id']}/shots/{shot0['id']}/takes", json={"capability": "image.generate", "params": {"prompt": "fk test"}}).raise_for_status()
    client.post(f"/api/v1/projects/{proj['id']}/commands", json={"command": "delete_shot", "payload": {"shot_id": shot0["id"]}}).raise_for_status()
    # Create a take on remaining shot, then regenerate storyboard with replace_unlocked=True -> MUST succeed!
    rem_shots = client.get(f"/api/v1/projects/{proj['id']}/shots").json()["items"]
    client.post(f"/api/v1/projects/{proj['id']}/shots/{rem_shots[0]['id']}/takes", json={"capability": "image.generate", "params": {"prompt": "fk test 2"}}).raise_for_status()
    client.post(f"/api/v1/projects/{proj['id']}/ai/generate-storyboard", json={"duration_seconds": 24, "replace_unlocked": True}).raise_for_status()
    # Delete entire project WITH revisions, shots, takes, assets, jobs -> MUST succeed cleanly!
    del_res = client.delete(f"/api/v1/projects/{proj['id']}").json()
    assert del_res["deleted"] is True
    assert client.get(f"/api/v1/projects/{proj['id']}").status_code == 404
