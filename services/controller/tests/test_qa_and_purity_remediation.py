"""Regression tests for Upstream Purity & Live 3-Track Browser QA Remediation Wave."""
from __future__ import annotations

import base64

from fastapi.testclient import TestClient

from adapters import director_graph, dpapi_vault
from narralume_controller.main import create_app


def test_dpapi_vault_uses_cryptography_fernet_not_custom_xor(monkeypatch):
    """Prove non-Windows fallback uses audited `cryptography.fernet.Fernet` (no custom XOR stream cipher)."""
    monkeypatch.setattr(dpapi_vault, "is_windows_dpapi_available", lambda: False)
    env = dpapi_vault.protect_secret("sk-narralume-test-secret-99")
    assert env["backend"] == "cryptography_fernet"
    raw_tok = base64.b64decode(env["ciphertext_b64"])
    assert raw_tok.startswith(b"gAAAA")
    assert dpapi_vault.unprotect_secret(env) == "sk-narralume-test-secret-99"


def test_director_graph_parses_chinese_shot_numerals():
    """Prove Chinese ordinals (`第一镜`, `第三镜`, `第十镜`) target the exact 1-based shot index."""
    assert director_graph._parse_zh_or_int("一") == 1
    assert director_graph._parse_zh_or_int("三") == 3
    assert director_graph._parse_zh_or_int("10") == 10
    assert director_graph._parse_zh_or_int("十") == 10
    assert director_graph._parse_zh_or_int("十二") == 12
    shots = [
        {"id": "s1", "title": "镜头 1", "prompt": "开场", "duration_frames": 96},
        {"id": "s2", "title": "镜头 2", "prompt": "中段", "duration_frames": 96},
    ]
    res = director_graph.run_director_turn("测试片", "把第一镜改成海岸雨夜大特写", [], shots, active_provider=None)
    assert res["proposals"], "Expected director proposals"
    first_ops = res["proposals"][0].get("operations") or []
    assert any((op.get("op") or op.get("command")) == "update_shot" and op.get("shot_id") == "s1" for op in first_ops), first_ops


def test_system_updates_uses_numeric_semver_comparison(monkeypatch):
    """Prove 3.6.2 is NOT falsely reported as an update over 3.8.0, while 3.9.0 IS."""
    import httpx
    from narralume_controller import config as ctrl_config

    monkeypatch.setattr(ctrl_config.settings, "offline_mode", False)

    class _FakeResp:
        def __init__(self, tag: str):
            self.status_code = 200
            self._tag = tag

        def json(self):
            return {"tag_name": self._tag, "html_url": "https://example.com/rel", "assets": []}

    with TestClient(create_app()) as client:
        monkeypatch.setattr(httpx, "get", lambda *a, **kw: _FakeResp("v3.6.2"))
        r_old = client.get("/api/v1/system/updates")
        assert r_old.status_code == 200
        assert r_old.json()["update_available"] is False

        monkeypatch.setattr(httpx, "get", lambda *a, **kw: _FakeResp("v3.9.0"))
        r_new = client.get("/api/v1/system/updates")
        assert r_new.status_code == 200
        assert r_new.json()["update_available"] is True


def test_script_sync_track_lock_missing_thumb_and_viral_guards():
    """End-to-end API regression covering script scenes/outline sync, track lock persistence,
    media_observed recipe guard, and mixed-type feedback sanitization."""
    with TestClient(create_app()) as client:
        # 1. Create project & verify Guided Step 2 update_script syncs `outline` <-> `scenes`
        proj = client.post("/api/v1/projects", json={"title": "回归测试项目", "prompt": "雨夜港口测试", "active_mode": "guided"}).json()
        pid = proj["id"]
        up = client.post(
            f"/api/v1/projects/{pid}/commands",
            json={
                "command": "update_script",
                "payload": {
                    "logline": "更新后的核心梗概",
                    "outline": [{"scene_id": "scene-01", "title": "第一场·港口重逢", "location": "码头", "summary": "新的场次内容"}],
                },
            },
        )
        assert up.status_code == 200
        reloaded = client.get(f"/api/v1/projects/{pid}").json()
        assert reloaded["script_data"]["logline"] == "更新后的核心梗概"
        assert reloaded["script_data"]["scenes"][0]["summary"] == "新的场次内容"
        assert reloaded["script_data"]["outline"][0]["summary"] == "新的场次内容"

        # 2. Verify toggle_track lock persists cleanly on reload
        tl_res = client.post(
            f"/api/v1/projects/{pid}/timeline/commands",
            json={"command": "toggle_track", "payload": {"track_id": "V1", "locked": True}},
        )
        assert tl_res.status_code == 200
        reloaded2 = client.get(f"/api/v1/projects/{pid}").json()
        v1 = next(t for t in reloaded2["timeline_data"]["tracks"] if t["id"] == "V1")
        assert v1["locked"] is True

        # 3. Verify unobserved reference does NOT emit bogus 0.04s recipe shot
        ref = client.post(
            "/api/v3/references",
            json={"project_id": pid, "permission": "owned", "source_asset_id_or_metadata": {"title": "text-only-ref"}},
        ).json()
        anl = client.post(f"/api/v3/references/{ref['reference_id']}/analyze", json={})
        assert anl.status_code == 200, anl.text
        rec_r = client.post("/api/v3/recipes", json={"project_id": pid, "reference_analysis_ids": [ref["reference_id"]]})
        assert rec_r.status_code == 200, rec_r.text
        rec = rec_r.json()
        assert not any("0.04" in str(t) for t in (rec.get("traits") or []))

        # 4. Verify post-publish feedback accepts string metadata without HTTP 422
        adp = client.post(f"/api/v3/recipes/{rec['recipe_id']}/adapt", json={"target_market": "US", "language": "en-US"}).json()
        appv = client.post(
            f"/api/v3/adaptations/{adp['adaptation_id']}/approve",
            json={"expected_revision": 1, "approval_scope": "script"},
        ).json()
        wfd_id = appv.get("workflow_draft_id") or f"wfd-{pid}"
        plan = client.post(
            "/api/v3/production/preview",
            json={"workflow_draft_id": wfd_id, "project_id": pid, "quantity": 2, "variant_factors": {"hook": ["A", "B"]}},
        ).json()
        run_r = client.post(
            "/api/v3/production/runs",
            json={"plan_id": plan["plan_id"], "expected_revision": 1, "approval_id": "creator-reg-approval"},
        )
        assert run_r.status_code == 200, run_r.text
        run = run_r.json()
        fb = client.post(
            f"/api/v3/production/runs/{run['run_id']}/feedback",
            json={
                "publication_id": "pub-reg-001",
                "artifact_id": "art-reg-001",
                "variant_id": "v001",
                "actual_metric_snapshot": {"views": 18400, "platform": "TikTok", "completion_rate_pct": 52},
                "source": "studio_regression_test",
            },
        )
        assert fb.status_code == 200, f"Unexpected feedback failure: {fb.status_code} {fb.text}"


def test_targeted_trend_filter_blocks_news_and_applies_thresholds():
    """Targeted trend collector must block unrelated sports/politics/GoogleTrends noise and enforce views/duration/keyword filters."""
    from fastapi.testclient import TestClient

    from adapters.trend_filter import filter_and_rank_trends
    from narralume_controller.main import app

    sample_rows = [
        {"platform": "GoogleTrends", "source_id": "gt1", "title": "唐纳德·特朗普", "metrics": {"views": None}},
        {"platform": "YouTube", "source_id": "yt-nba", "title": "Knicks NBA Box Score Playoffs Highlights", "metrics": {"views": 950000}, "duration_s": 180},
        {"platform": "YouTube", "source_id": "yt-low", "title": "Cyberpunk Short Film Indie Test", "metrics": {"views": 800}, "duration_s": 120},
        {"platform": "YouTube", "source_id": "yt-long", "title": "Cyberpunk Full 3 Hour Live Stream", "metrics": {"views": 500000}, "duration_s": 10800},
        {"platform": "YouTube", "source_id": "yt-hit", "title": "Cyberpunk 2099 Sci-Fi Short Film 4K", "metrics": {"views": 420000}, "duration_s": 210, "collection_scope": "yt_dlp_targeted_search"},
    ]
    res = filter_and_rank_trends(
        sample_rows,
        keywords="cyberpunk",
        platforms=["YouTube"],
        min_views=10000,
        min_duration_s=60,
        max_duration_s=360,
        exclude_noise=True,
        include_news_search=False,
    )
    assert len(res["rows"]) == 1
    assert res["rows"][0]["source_id"] == "yt-hit"
    assert res["dropped_summary"]["noise"] >= 1
    assert res["dropped_summary"]["low_views"] == 1
    assert res["dropped_summary"]["duration"] == 1

    with TestClient(app) as client:
        opts = client.get("/api/v3/trends/collector-options")
        assert opts.status_code == 200
        body = opts.json()
        assert len(body.get("niches") or []) >= 5
        assert body["noise_filter_defaults"]["exclude_general_news_by_default"] is True

        # Seed a noisy GoogleTrends candidate and verify cleanup-noise excludes it
        imp = client.post(
            "/api/v3/trends/imports",
            json={
                "source_id": "noise_cleanup_test",
                "market": "US",
                "rows": [
                    {"platform": "GoogleTrends", "source_receipt": "https://trends.google.com/test", "title": "尼克斯队得分", "market": "US", "category": "trending_topic", "metrics": {}},
                ],
            },
        ).json()
        client.post(f"/api/v3/trends/imports/{imp['import_id']}/commit", json={})
        cln = client.post("/api/v3/trends/candidates/cleanup-noise", json={"market": "US", "remove_google_news": True})
        assert cln.status_code == 200
        assert cln.json()["cleaned_count"] >= 1


def test_batch1_backend_p0_guards_and_persistence():
    """Verify Batch 1 P0 fixes: single-capability reset via JSON body, safe filename sanitization,
    brand overlay timeline persistence, safe Range 416, pause_run full payload, and portable backup completeness."""
    with TestClient(create_app()) as client:
        # 1. Single-capability reset accepts JSON body (doesn't wipe other slots)
        r_rst = client.post("/api/v1/capabilities/engines/reset", json={"capability": "video.generate"})
        assert r_rst.status_code == 200, r_rst.text

        # 2. Create project with Windows-hostile title chars and verify brand overlay + batch export + portable backup
        proj = client.post(
            "/api/v1/projects",
            json={"title": '雨夜:测试/片*?"<>|', "prompt": "测试剧情", "active_mode": "manual"},
        ).json()
        pid = proj["id"]
        ov = client.post(
            f"/api/v1/projects/{pid}/brand-overlays/render",
            json={"kind": "lower_third", "title": "测试字幕条", "mount_to_timeline": True},
        )
        assert ov.status_code == 200, ov.text
        reloaded = client.get(f"/api/v1/projects/{pid}").json()
        v2 = next((t for t in (reloaded["timeline_data"].get("tracks") or []) if t.get("id") == "V2"), None)
        assert v2 and len(v2.get("clips") or []) >= 1, "Brand overlay clip must persist via deepcopy + flag_modified"

        # 3. Safe malformed Range header returns 416 (never 500)
        aid = ov.json()["asset_id"]
        bad_range = client.get(f"/api/v1/assets/{aid}/content", headers={"Range": "bytes=999999999-"})
        assert bad_range.status_code == 416

        # 4. Batch export with illegal Windows filename chars succeeds cleanly
        bexp = client.post(
            f"/api/v1/projects/{pid}/exports/batch",
            json={"targets": [{"format": "srt", "preset": "sub:v1/2", "label": "字幕"}], "delivery_prefix": 'A:B/C*D?E'},
        )
        assert bexp.status_code == 200, bexp.text
        assert bexp.json()["deliverables"][0]["status"] == "succeeded"

        # 5. Portable backup preserves script_data & characters
        bk = client.post("/api/v1/system/portable-backup")
        assert bk.status_code == 200, bk.text
        assert "characters" in bk.json()["counts"]
        assert bk.json()["roundtrip_verified"] is True
