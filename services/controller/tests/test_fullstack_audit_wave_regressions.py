"""Regression tests for the 93-file Full-Stack Audit Remediation Wave & Re-Audit #15 fixes.

Covers:
1. R15-BLOCK-1: cognition_router Ollama isolation under ambient OPENAI_API_KEY (empty & custom key)
   + DB vault anthropic_claude account under ambient OPENAI_API_KEY (no cross-vendor hijacking).
2. R15-P1-1: /api/v1/health and /api/v1/ux/capability-map pass request `db` to probe_provider_capabilities.
3. New Wave API endpoints & P0 fixes:
   - create_reference_pack with string `voice_profile` (no HTTP 500) + CharacterBible sync
   - PATCH /api/v1/characters/{character_id}
   - POST /api/v1/runs/{run_id}/cancel
   - POST /api/v1/agent/plans/{plan_id}/reject
   - DELETE /api/v1/assets/{asset_id} + project_id isolation & vector cleanup in semantic search
   - audio.lip text-only TTS chaining & unlock via run_progression
"""
from __future__ import annotations

import hashlib
import io
import json
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[3]
if str(REPO_ROOT / "services" / "controller") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "services" / "controller"))
if str(REPO_ROOT / "services" / "controller" / "src") not in sys.path:
    sys.path.insert(0, str(REPO_ROOT / "services" / "controller" / "src"))


@pytest.fixture()
def wave_client(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("NARRALUME_TEST_MODE", "1")
    monkeypatch.setenv("NARRALUME_NO_SEED", "1")
    monkeypatch.setenv("NARRALUME_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("NARRALUME_DB_URL", f"sqlite:///{(tmp_path / 'wave_reg.db').as_posix()}")
    monkeypatch.setenv("NARRALUME_DEV_NO_LAN_AUTH", "1")
    monkeypatch.setenv("NARRALUME_ALLOW_EMBEDDED_DEV_FALLBACK", "1")

    from narralume_controller import config, db, main

    config.settings = config.ControllerSettings()
    db.engine = db.build_engine(config.settings.resolved_db_url())
    db.SessionLocal.configure(bind=db.engine)
    db.init_db(db.engine)
    app = main.create_app()
    with TestClient(app) as client:
        yield client, db.SessionLocal, tmp_path


def test_r15_block1_ollama_and_cross_vendor_vault_isolation(monkeypatch):
    """Ambient OPENAI_API_KEY must NEVER hijack local Ollama or DB vault anthropic_claude calls."""
    import adapters.cognition_router as cr

    monkeypatch.setenv("OPENAI_API_KEY", "sk-ambient-openai-secret")
    monkeypatch.delenv("NARRALUME_LITELLM_MODEL", raising=False)
    monkeypatch.delenv("NARRALUME_LITELLM_API_BASE", raising=False)
    monkeypatch.setattr(cr, "_is_offline_mode", lambda: False)
    monkeypatch.setattr(cr, "_discover_local_openai_server", lambda: {"provider": "ollama", "api_base": "http://127.0.0.1:11434/v1", "model": "qwen2.5:14b"})

    captured: list[dict] = []

    def fake_completion(**kw):
        captured.append(dict(kw))
        return SimpleNamespace(choices=[SimpleNamespace(message=SimpleNamespace(content='{"ok": true}'))])

    monkeypatch.setattr(cr.litellm, "completion", fake_completion)

    # Case 1: Ollama with empty api_key & empty model under ambient OPENAI_API_KEY
    res1 = cr.invoke_cognition_json(
        "sys",
        "usr",
        account_credentials={"vendor": "ollama", "auth_mode": "api_key", "api_key": "", "model": "", "api_base": ""},
    )
    assert res1["ok"] is True
    assert captured[-1]["api_key"] == "local-narralume-llm"
    assert captured[-1]["api_base"] == "http://127.0.0.1:11434/v1"
    assert captured[-1]["api_key"] != "sk-ambient-openai-secret"
    assert "gpt-4o" not in str(captured[-1]["model"]).lower()

    # Case 2: Ollama with custom local api_key & empty api_base under ambient OPENAI_API_KEY
    res2 = cr.invoke_cognition_json(
        "sys",
        "usr",
        account_credentials={"vendor": "ollama", "auth_mode": "api_key", "api_key": "local-token-xyz", "model": "qwen2.5:7b", "api_base": ""},
    )
    assert res2["ok"] is True
    assert captured[-1]["api_key"] == "local-token-xyz"
    assert captured[-1]["api_base"] == "http://127.0.0.1:11434/v1"
    assert captured[-1]["model"] == "openai/qwen2.5:7b"

    # Case 3: DB vault anthropic_claude with empty model under ambient OPENAI_API_KEY -> MUST NOT hijack to openai/gpt-4o
    res3 = cr.invoke_cognition_json(
        "sys",
        "usr",
        account_credentials={"vendor": "anthropic_claude", "auth_mode": "api_key", "api_key": "sk-ant-vault-key", "model": ""},
    )
    assert res3["ok"] is True
    assert captured[-1]["api_key"] == "sk-ant-vault-key"
    assert "claude" in str(captured[-1]["model"]).lower()
    assert "gpt" not in str(captured[-1]["model"]).lower()


def test_r15_wave_endpoints_character_refpack_cancel_reject_search_lipsync_health(wave_client, monkeypatch):
    client, SessionTest, tmp_path = wave_client
    from narralume_controller.models import AccountProfileModel, AgentPlanModel, AssetModel, WorkflowRunModel

    # 1. R15-P1-1: /health & /ux/capability-map inspect request db vault API-key account
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)
    monkeypatch.delenv("NARRALUME_LITELLM_API_KEY", raising=False)
    monkeypatch.delenv("NARRALUME_LITELLM_MODEL", raising=False)
    with SessionTest() as db:
        db.add(
            AccountProfileModel(
                id="acc-vault-reg-1",
                label="Vault Key Test",
                vendor="google_gemini",
                auth_mode="api_key",
                api_key="AIza-test-vault-key",
                quota_status="active",
                is_active=True,
            )
        )
        db.commit()
    h = client.get("/api/v1/health").json()
    assert h["cognition"]["live_llm_available"] is True
    ux = client.get("/api/v1/ux/capability-map").json()
    assert ux["live_availability"]["ai_brain"]["ready"] is True

    # 2. Create two projects + upload a PNG to project A
    p1 = client.post("/api/v1/projects", json={"title": "Proj Alpha", "prompt": "海边灯塔"}).json()
    p2 = client.post("/api/v1/projects", json={"title": "Proj Beta", "prompt": "雨夜街角"}).json()
    pid1, pid2 = p1["id"], p2["id"]

    buf = io.BytesIO()
    Image.new("RGB", (320, 180), color=(30, 60, 90)).save(buf, format="PNG")
    png_bytes = buf.getvalue()
    png_sha = hashlib.sha256(png_bytes).hexdigest()
    init_up = client.post(
        "/api/v1/assets/uploads",
        json={"sha256": png_sha, "size": len(png_bytes), "media_type": "image/png", "filename": "lighthouse_hero.png"},
    )
    assert init_up.status_code == 200, init_up.text
    up_id = init_up.json()["upload_id"]
    put_res = client.put(f"/api/v1/assets/uploads/{up_id}/chunks/0", content=png_bytes)
    assert put_res.status_code == 200, put_res.text
    commit_res = client.post(f"/api/v1/assets/uploads/{up_id}/commit", json={"sha256": png_sha, "project_id": pid1})
    assert commit_res.status_code == 200, commit_res.text
    asset_json = commit_res.json()
    asset_id = asset_json["id"]
    assert asset_json.get("media_info", {}).get("width") == 320 and asset_json.get("media_info", {}).get("height") == 180

    # 3. String voice_profile on create_reference_pack MUST NOT HTTP 500 + PATCH /characters/{id}
    rp = client.post(
        "/api/v1/reference-packs",
        json={
            "project_id": pid1,
            "pack_type": "character",
            "name": "林汐",
            "description": "炭灰风衣女主角",
            "ref_asset_ids": [asset_id],
            "attributes": {"voice_profile": "cool_female", "costume": "炭灰风衣"},
        },
    )
    assert rp.status_code == 200, rp.text
    chars = client.get("/api/v1/characters", params={"project_id": pid1}).json()["items"]
    assert len(chars) >= 1
    cid = chars[0]["id"]
    patched = client.patch(
        f"/api/v1/characters/{cid}",
        json={"costume": "藏青长风衣", "ref_asset_ids": [asset_id], "voice_profile": "warm_female"},
    )
    assert patched.status_code == 200, patched.text
    assert patched.json()["costume"] == "藏青长风衣"

    # 4. Semantic search respects project_id isolation + DELETE /assets/{id} removes from vector index
    hits_p1 = client.get("/api/v1/assets/search", params={"query": "lighthouse", "project_id": pid1}).json()["results"]
    hits_p2 = client.get("/api/v1/assets/search", params={"query": "lighthouse", "project_id": pid2}).json()["results"]
    assert any((h.get("metadata") or {}).get("asset_id") == asset_id for h in hits_p1)
    assert not any((h.get("metadata") or {}).get("asset_id") == asset_id for h in hits_p2)

    del_res = client.delete(f"/api/v1/assets/{asset_id}")
    assert del_res.status_code == 200, del_res.text
    hits_after_del = client.get("/api/v1/assets/search", params={"query": "lighthouse", "project_id": pid1}).json()["results"]
    assert not any((h.get("metadata") or {}).get("asset_id") == asset_id for h in hits_after_del)

    # 5. POST /api/v1/runs/{run_id}/cancel sets CANCELLED cleanly
    with SessionTest() as db:
        r = WorkflowRunModel(id="run-cancel-reg-1", workflow_id="wf-auto", project_id=pid1, state="RUNNING", inputs={}, outputs={})
        db.add(r)
        db.commit()
    cancel_res = client.post("/api/v1/runs/run-cancel-reg-1/cancel")
    assert cancel_res.status_code == 200, cancel_res.text
    assert cancel_res.json()["state"] == "CANCELLED"

    # 6. POST /api/v1/agent/plans/{plan_id}/reject persists rejection and blocks subsequent apply
    with SessionTest() as db:
        pl = AgentPlanModel(
            id="plan-rej-reg-1",
            project_id=pid1,
            session_id="sess-1",
            proposals=[{"option_id": "opt-a", "title": "A", "operations": []}],
            diff_preview={},
            applied=False,
        )
        db.add(pl)
        db.commit()
    rej = client.post("/api/v1/agent/plans/plan-rej-reg-1/reject")
    assert rej.status_code == 200, rej.text
    assert rej.json()["rejected"] is True
    app_after_rej = client.post(
        "/api/v1/agent/plans/plan-rej-reg-1/apply",
        json={"option_id": "opt-a", "approval_id": "appr-reg-1", "expected_revision": p1["current_revision"]},
    )
    assert app_after_rej.status_code == 409

    # 7. Text-only audio.lip chains prerequisite audio.tts job and unlocks on TTS commit
    with SessionTest() as db:
        vid_asset = AssetModel(
            id="vid-lip-reg-1",
            project_id=pid1,
            original_name="face.mp4",
            mime="video/mp4",
            sha256="a" * 64,
            size=1024,
            media_info={"duration": 3.0},
            source={"origin": "test"},
            immutable=True,
        )
        db.add(vid_asset)
        db.commit()
    lip_res = client.post(
        "/api/v1/jobs",
        json={
            "project_id": pid1,
            "capability": "audio.lip",
            "asset_ids": ["vid-lip-reg-1"],
            "params": {"text": "你好，这是口型自动配音联调测试", "seed": 777},
        },
    )
    assert lip_res.status_code == 200, lip_res.text
    lip_job = lip_res.json()
    assert str(lip_job["state"]).upper() == "WAITING_DEPENDENCY"
    tts_jid = lip_job["params"].get("depends_on_job_id") or lip_job["params"].get("tts_job_id")
    assert tts_jid
    assert lip_job.get("seed") == 777

    # Also verify TTS commit unlocks the chained audio.lip job with the synthesized audio asset
    from adapters.run_progression import _unlock_chained_lipsync_on_tts
    from narralume_controller.models import JobModel

    with SessionTest() as db:
        tts_job = db.get(JobModel, tts_jid)
        assert tts_job is not None
        tts_job.state = "succeeded"
        tts_job.outputs = ["aud-tts-reg-1"]
        _unlock_chained_lipsync_on_tts(db, tts_job)
        db.commit()
        unlocked = db.get(JobModel, lip_job["id"])
        assert unlocked is not None
        assert unlocked.state != "WAITING_DEPENDENCY"
        assert "aud-tts-reg-1" in (unlocked.input_assets or [])
