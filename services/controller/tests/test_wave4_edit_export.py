"""Wave 4 Edit & Export Reinforcement E2E Test Suite (`补24`, `补18`, `补17`, `补19`).

Runs strictly under `NARRALUME_TEST_MODE=1` against an isolated temp SQLite DB and AssetVault
using real synthetic MP4/WAV/PNG media generated via FFmpeg & Pillow.
"""
from __future__ import annotations

import io
import json
import subprocess
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient


@pytest.fixture()
def wave4_env(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("NARRALUME_TEST_MODE", "1")
    monkeypatch.setenv("NARRALUME_OFFLINE_MODE", "1")
    monkeypatch.setenv("NARRALUME_NO_SEED", "1")
    monkeypatch.setenv("NARRALUME_DATA_DIR", str(tmp_path))
    monkeypatch.setenv("NARRALUME_DB_URL", f"sqlite:///{(tmp_path / 'wave4.db').as_posix()}")

    from narralume_controller import config, db, main
    from narralume_controller.routers import reinforce_v6

    config.settings = config.ControllerSettings()
    db.engine = db.build_engine(config.settings.resolved_db_url())
    db.SessionLocal.configure(bind=db.engine)
    db.init_db(db.engine)
    app = main.create_app()
    if not any(getattr(r, "path", "").startswith("/api/v6/reinforce") for r in app.routes):
        before = len(app.router.routes)
        app.include_router(reinforce_v6.router)
        added = app.router.routes[before:]
        del app.router.routes[before:]
        spa_idx = next((i for i, r in enumerate(app.router.routes) if getattr(r, "path", "") == "/{full_path:path}"), len(app.router.routes))
        app.router.routes[spa_idx:spa_idx] = added
    with TestClient(app) as client:
        yield client, tmp_path, db


def _make_synthetic_video(out_path: Path, *, with_silence: bool = True, duration_mode: str = "6s") -> Path:
    from adapters.media_engine import find_ffmpeg_binary

    ff = find_ffmpeg_binary("ffmpeg")
    assert ff, "FFmpeg must be available for Wave 4 tests"
    if duration_mode == "8s_scenes":
        # 8s 16:9 video with 4 distinct color scenes (2s each) + alternating tones & brief pauses
        cmd = [
            ff, "-y",
            "-f", "lavfi", "-i", "color=c=red:s=640x360:d=2:r=24",
            "-f", "lavfi", "-i", "color=c=blue:s=640x360:d=2:r=24",
            "-f", "lavfi", "-i", "color=c=green:s=640x360:d=2:r=24",
            "-f", "lavfi", "-i", "color=c=yellow:s=640x360:d=2:r=24",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=520:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=600:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=680:duration=2",
            "-filter_complex", "[0:v][1:v][2:v][3:v]concat=n=4:v=1:a=0[v];[4:a][5:a][6:a][7:a]concat=n=4:v=0:a=1[a]",
            "-map", "[v]", "-map", "[a]",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000",
            str(out_path),
        ]
    elif with_silence:
        # 6s video: 2s red + 440Hz, 2s blue + silence, 2s green + 660Hz
        cmd = [
            ff, "-y",
            "-f", "lavfi", "-i", "color=c=red:s=320x240:d=2:r=24",
            "-f", "lavfi", "-i", "color=c=blue:s=320x240:d=2:r=24",
            "-f", "lavfi", "-i", "color=c=green:s=320x240:d=2:r=24",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-f", "lavfi", "-i", "anullsrc=r=48000:cl=mono:d=2",
            "-f", "lavfi", "-i", "sine=frequency=660:duration=2",
            "-filter_complex", "[0:v][1:v][2:v]concat=n=3:v=1:a=0[v];[3:a][4:a][5:a]concat=n=3:v=0:a=1[a]",
            "-map", "[v]", "-map", "[a]",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000",
            str(out_path),
        ]
    else:
        cmd = [
            ff, "-y",
            "-f", "lavfi", "-i", "testsrc=duration=6:size=320x240:rate=24",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=6",
            "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "aac", "-ar", "48000",
            str(out_path),
        ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    assert res.returncode == 0 and out_path.is_file(), f"ffmpeg failed: {res.stderr[-300:]}"
    return out_path


def _make_synthetic_wav(out_path: Path, dur_s: float = 3.0) -> Path:
    from adapters.media_engine import find_ffmpeg_binary

    ff = find_ffmpeg_binary("ffmpeg")
    res = subprocess.run(
        [ff, "-y", "-f", "lavfi", "-i", f"sine=frequency=330:duration={dur_s}", "-c:a", "pcm_s16le", "-ar", "48000", str(out_path)],
        capture_output=True, text=True, check=False,
    )
    assert res.returncode == 0 and out_path.is_file(), res.stderr[-200:]
    return out_path


def _make_synthetic_png(out_path: Path) -> Path:
    from PIL import Image

    img = Image.new("RGB", (160, 90), color=(240, 120, 40))
    img.save(out_path, format="PNG")
    return out_path


def _register_asset(db_mod, project_id: str, file_path: Path, mime: str, original_name: str) -> str:
    from adapters.asset_vault import AssetVault
    from adapters.media_engine import probe_media
    from narralume_controller.config import settings
    from narralume_controller.models import AssetModel

    vault = AssetVault(settings.resolved_data_dir() / "vault")
    p, sz, digest = vault.store_bytes(file_path.read_bytes())
    with db_mod.SessionLocal() as sess:
        row = AssetModel(
            project_id=project_id,
            sha256=digest,
            size=sz,
            mime=mime,
            media_info=probe_media(p) if mime.startswith(("video/", "audio/")) else {},
            source={"kind": "test_upload"},
            original_name=original_name,
        )
        sess.add(row)
        sess.commit()
        return row.id


def _verify_jianying_zip(zip_bytes: bytes) -> dict:
    with zipfile.ZipFile(io.BytesIO(zip_bytes), "r") as zf:
        names = zf.namelist()
        content_name = next((n for n in names if n.endswith("/draft_content.json")), None)
        meta_name = next((n for n in names if n.endswith("/draft_meta_info.json")), None)
        compat_name = next((n for n in names if n.endswith("/compatibility_report.json")), None)
        material_files = [n for n in names if "/materials/" in n and not n.endswith("/")]
        assert content_name, f"missing draft_content.json in {names}"
        assert meta_name, f"missing draft_meta_info.json in {names}"
        assert compat_name, f"missing compatibility_report.json in {names}"
        assert len(material_files) >= 2, f"expected copied materials, got {material_files}"

        content = json.loads(zf.read(content_name).decode("utf-8"))
        meta = json.loads(zf.read(meta_name).decode("utf-8"))
        compat = json.loads(zf.read(compat_name).decode("utf-8"))
        assert len(content.get("tracks") or []) >= 3
        for bucket in ("videos", "audios"):
            for m in (content.get("materials") or {}).get(bucket) or []:
                mp = str(m.get("path", ""))
                assert (
                    mp.startswith("materials/")
                    or mp.startswith("##_draftpath_placeholder_0E685133-18CE-45ED-8CB8-2904A212EC80_##/materials/")
                ), f"non-portable path: {mp}"
        assert meta.get("draft_name")
        assert compat.get("library") == "pyJianYingDraft"
        assert compat.get("tested_jianying_versions")
        assert compat.get("clips_exported", 0) >= 2
        assert compat.get("subtitles_exported", 0) >= 1
        return {"content": content, "meta": meta, "compat": compat, "materials": material_files}


def test_bu24_jianying_draft_export_v1_and_v6(wave4_env):
    client, tmp_path, db_mod = wave4_env
    proj = client.post("/api/v1/projects", json={"title": "剪映导出实测作品", "prompt": "测试多轨导出"}).json()
    pid = proj["id"]

    vid_id = _register_asset(db_mod, pid, _make_synthetic_video(tmp_path / "main.mp4", with_silence=False), "video/mp4", "main_clip.mp4")
    wav_id = _register_asset(db_mod, pid, _make_synthetic_wav(tmp_path / "bgm.wav", dur_s=3.0), "audio/wav", "bgm_score.wav")
    png_id = _register_asset(db_mod, pid, _make_synthetic_png(tmp_path / "logo.png"), "image/png", "brand_logo.png")

    tracks = [
        {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": [
            {"id": "v2-1", "asset_id": png_id, "label": "Logo", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0}
        ]},
        {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": [
            {"id": "v1-1", "asset_id": vid_id, "label": "开场镜头", "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0, "transitions": ["dissolve"], "effects": [{"type": "custom_glow_shader"}]},
            {"id": "v1-2", "asset_id": vid_id, "label": "后续镜头", "timeline_start_frame": 72, "timeline_duration_frames": 48, "source_pts": 72},
        ]},
        {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": [
            {"id": "t1-1", "asset_id": "sub-1", "text": "欢迎来到叙光剪辑工作台", "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0}
        ]},
        {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "locked": False, "muted": False, "clips": [
            {"id": "a1-1", "asset_id": vid_id, "label": "原声", "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0, "gain": 0.9}
        ]},
        {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": [
            {"id": "a2-1", "asset_id": wav_id, "label": "BGM", "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0, "gain": 0.5}
        ]},
        {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "locked": False, "muted": False, "clips": []},
    ]
    r_tl = client.post(f"/api/v1/projects/{pid}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tracks}})
    assert r_tl.status_code == 200, r_tl.text

    # 1) Export via core_v1 POST /api/v1/projects/{id}/exports (format="jianying")
    r_v1 = client.post(f"/api/v1/projects/{pid}/exports", json={"format": "jianying"})
    assert r_v1.status_code == 200, r_v1.text
    d_v1 = r_v1.json()
    assert d_v1["download_mime"] == "application/zip"
    assert d_v1["asset_id"]
    assert d_v1["download_url"].startswith("/api/v1/assets/")
    assert any("custom_glow_shader" in s for s in d_v1["compatibility_report"]["unsupported_effects_list"])

    dl_v1 = client.get(d_v1["download_url"])
    assert dl_v1.status_code == 200
    parsed_v1 = _verify_jianying_zip(dl_v1.content)
    assert set(["V1", "V2", "A1", "A2", "T1"]).issubset(set(parsed_v1["compat"]["tracks_exported"]))

    # 2) Export via v6 reinforce POST /api/v6/reinforce/projects/{id}/export-jianying
    r_v6 = client.post(f"/api/v6/reinforce/projects/{pid}/export-jianying", json={"aspect": "9:16"})
    assert r_v6.status_code == 200, r_v6.text
    d_v6 = r_v6.json()
    assert d_v6["compatibility_report"]["canvas"] == [1080, 1920]
    dl_v6 = client.get(d_v6["download_url"])
    assert dl_v6.status_code == 200
    _verify_jianying_zip(dl_v6.content)


def test_bu18_transcript_clip_cut_and_undo_restore(wave4_env):
    client, tmp_path, db_mod = wave4_env
    proj = client.post("/api/v1/projects", json={"title": "按文字剪视频实测"}).json()
    pid = proj["id"]
    vid_id = _register_asset(db_mod, pid, _make_synthetic_video(tmp_path / "talk.mp4", with_silence=False), "video/mp4", "talk.mp4")

    # 6s (144 frames @24fps) with 3 crisp 2s sentences + V2/A2 preservation tracks
    orig_tracks = [
        {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": [
            {"id": "keep-v2", "asset_id": "overlay-1", "label": "角标", "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0}
        ]},
        {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": [
            {"id": "v1-full", "asset_id": vid_id, "label": "口播主画面", "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0}
        ]},
        {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": [
            {"id": "s1", "asset_id": "sub-1", "text": "第一句开场介绍产品亮点。", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0},
            {"id": "s2", "asset_id": "sub-2", "text": "第二句口误卡壳需要删除。", "timeline_start_frame": 48, "timeline_duration_frames": 48, "source_pts": 48},
            {"id": "s3", "asset_id": "sub-3", "text": "第三句核心总结与行动号召。", "timeline_start_frame": 96, "timeline_duration_frames": 48, "source_pts": 96},
        ]},
        {"id": "A1", "name": "对话轨", "kind": "audio", "order": 3, "locked": False, "muted": False, "clips": [
            {"id": "a1-full", "asset_id": vid_id, "label": "人声", "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0}
        ]},
        {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": [
            {"id": "keep-a2", "asset_id": "bgm-1", "label": "配乐", "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0}
        ]},
        {"id": "A3", "name": "音效轨", "kind": "audio", "order": 5, "locked": False, "muted": False, "clips": []},
    ]
    assert client.post(f"/api/v1/projects/{pid}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": orig_tracks}}).status_code == 200

    # Extract transcript
    r_ext = client.post(f"/api/v6/reinforce/projects/{pid}/transcript/extract", json={"asset_id": vid_id})
    assert r_ext.status_code == 200, r_ext.text
    segs = r_ext.json()["segments"]
    speech_segs = [s for s in segs if not s["is_silence"]]
    assert len(speech_segs) == 3

    # Delete middle sentence (seg #2)
    del_id = speech_segs[1]["segment_id"]
    r_cut = client.post(
        f"/api/v6/reinforce/projects/{pid}/transcript/apply-cuts",
        json={"segments": segs, "deleted_segment_ids": [del_id], "asset_id": vid_id},
    )
    assert r_cut.status_code == 200, r_cut.text
    cut_res = r_cut.json()
    undo_rev = cut_res["undo_revision_id"]
    assert undo_rev
    assert cut_res["total_frames"] == 96
    assert cut_res["removed_frames"] == 48

    tl_after = {t["id"]: t["clips"] for t in cut_res["timeline_data"]["tracks"]}
    assert sum(c["timeline_duration_frames"] for c in tl_after["V1"]) == 96
    assert sum(c["timeline_duration_frames"] for c in tl_after["A1"]) == 96
    assert sum(c["timeline_duration_frames"] for c in tl_after["T1"]) == 96
    assert [c["source_pts"] for c in tl_after["V1"]] == [0, 96]
    assert [c["source_pts"] for c in tl_after["A1"]] == [0, 96]
    assert [c["timeline_start_frame"] for c in tl_after["T1"]] == [0, 48]
    assert len(tl_after["T1"]) == 2
    assert len(tl_after["V2"]) == 1 and tl_after["V2"][0]["id"] == "keep-v2"
    assert len(tl_after["A2"]) == 1 and tl_after["A2"][0]["id"] == "keep-a2"

    # Undo via /api/v1/projects/{id}/restore and verify full V1/A1/T1 restoration
    r_undo = client.post(f"/api/v1/projects/{pid}/restore", json={"target_revision": undo_rev})
    assert r_undo.status_code == 200, r_undo.text
    proj_restored = client.get(f"/api/v1/projects/{pid}").json()
    tl_restored = {t["id"]: t["clips"] for t in proj_restored["timeline_data"]["tracks"]}
    assert sum(c["timeline_duration_frames"] for c in tl_restored["V1"]) == 144
    assert sum(c["timeline_duration_frames"] for c in tl_restored["A1"]) == 144
    assert len(tl_restored["T1"]) == 3
    assert sum(c["timeline_duration_frames"] for c in tl_restored["T1"]) == 144


def test_bu17_smart_rough_cut_talking_head_and_montage_mix(wave4_env):
    client, tmp_path, db_mod = wave4_env
    r_pre = client.get("/api/v6/reinforce/smart-rough-cut/presets")
    assert r_pre.status_code == 200
    modes = {m["id"] for m in r_pre.json()["modes"]}
    assert {"talking_head", "montage_mix", "movie_recap", "batch_ad"}.issubset(modes)

    proj = client.post("/api/v1/projects", json={"title": "智能粗剪实测"}).json()
    pid = proj["id"]
    vid_id = _register_asset(db_mod, pid, _make_synthetic_video(tmp_path / "speech_silence.mp4", with_silence=True), "video/mp4", "speech_silence.mp4")

    # 1) talking_head: auto-editor removes middle 2s silence & writes editable multi-track timeline
    r_th = client.post(f"/api/v6/reinforce/projects/{pid}/smart-rough-cut", json={"mode": "talking_head", "asset_ids": [vid_id]})
    assert r_th.status_code == 200, r_th.text
    th = r_th.json()
    assert th["editable"] is True
    assert th["clips_created"] >= 2
    assert th["removed_silence_s"] >= 0.8
    assert th["undo_revision_id"]
    tl_th = {t["id"]: t["clips"] for t in th["timeline_data"]["tracks"]}
    assert len(tl_th["V1"]) >= 2
    assert len(tl_th["A1"]) == len(tl_th["V1"])
    assert len(tl_th["T1"]) >= 1
    assert all("source_pts" in c and "rough_cut_reason" in c for c in tl_th["V1"])

    # Persisted on project in DB
    saved_tl = client.get(f"/api/v1/projects/{pid}").json()["timeline_data"]
    assert saved_tl["smart_rough_cut_meta"]["mode"] == "talking_head"
    assert saved_tl["smart_rough_cut_meta"]["editable"] is True

    # 2) montage_mix: PySceneDetect scene cutting + pacing
    r_mm = client.post(f"/api/v6/reinforce/projects/{pid}/smart-rough-cut", json={"mode": "montage_mix", "asset_ids": [vid_id]})
    assert r_mm.status_code == 200, r_mm.text
    mm = r_mm.json()
    assert mm["editable"] is True
    assert "pyscenedetect" in mm["engine_used"]
    assert mm["clips_created"] >= 2
    tl_mm = {t["id"]: t["clips"] for t in mm["timeline_data"]["tracks"]}
    assert len(tl_mm["V1"]) >= 2 and len(tl_mm["T1"]) >= 1


def test_bu19_long_to_shorts_analyze_and_create_9x16(wave4_env):
    client, tmp_path, db_mod = wave4_env
    proj = client.post("/api/v1/projects", json={"title": "长视频切短视频实测"}).json()
    pid = proj["id"]
    vid_id = _register_asset(db_mod, pid, _make_synthetic_video(tmp_path / "long_16x9.mp4", duration_mode="8s_scenes"), "video/mp4", "long_16x9.mp4")

    # 4 crisp 2-second sentences on T1 so we can verify ZERO mid-sentence chopping
    sentences = [
        {"id": "s1", "asset_id": "sub-1", "text": "为什么三条法则能决定爆款短视频？", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0},
        {"id": "s2", "asset_id": "sub-2", "text": "第一招是前两秒强视觉钩子。", "timeline_start_frame": 48, "timeline_duration_frames": 48, "source_pts": 48},
        {"id": "s3", "asset_id": "sub-3", "text": "第二招是严守句界绝不拦腰截断！", "timeline_start_frame": 96, "timeline_duration_frames": 48, "source_pts": 96},
        {"id": "s4", "asset_id": "sub-4", "text": "最后记得点击收藏获取完整清单。", "timeline_start_frame": 144, "timeline_duration_frames": 48, "source_pts": 144},
    ]
    tracks = [
        {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": [
            {"id": "v1-long", "asset_id": vid_id, "label": "长视频", "timeline_start_frame": 0, "timeline_duration_frames": 192, "source_pts": 0}
        ]},
        {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": sentences},
    ]
    assert client.post(f"/api/v1/projects/{pid}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tracks}}).status_code == 200

    r_ana = client.post(f"/api/v6/reinforce/projects/{pid}/long-to-shorts/analyze", json={"asset_id": vid_id, "clip_count": 2, "min_s": 3.0, "max_s": 6.0})
    assert r_ana.status_code == 200, r_ana.text
    ana = r_ana.json()
    assert ana["sentence_boundary_aligned"] is True
    assert "参考评分" in ana["score_label"]
    assert "参考评分" in ana["disclaimer"]
    clips = ana["clips"]
    assert len(clips) >= 1

    valid_boundaries = {0.0, 2.0, 4.0, 6.0, 8.0}
    for c in clips:
        assert c["sentence_boundary_aligned"] is True
        assert "参考评分" in c["score_label"]
        assert c["start_s"] in valid_boundaries, f"mid-sentence start cut: {c['start_s']}"
        assert c["end_s"] in valid_boundaries, f"mid-sentence end cut: {c['end_s']}"
        box = c["face_crop_box"]
        assert set(["x", "y", "w", "h", "center_x_norm", "faces_detected"]).issubset(box.keys())
        assert box["w"] < box["h"]  # 9:16 portrait crop inside 16:9 frame

    # Create editable 9:16 child projects (including real smart_reframe_video on first clip)
    r_create = client.post(
        f"/api/v6/reinforce/projects/{pid}/long-to-shorts/create",
        json={"asset_id": vid_id, "clips": clips[:1], "create_child_projects": True, "render_reframed": True, "target_aspect": "9:16"},
    )
    assert r_create.status_code == 200, r_create.text
    created = r_create.json()
    assert created["editable"] is True
    assert created["count"] == 1
    child = created["created_projects"][0]
    assert child["aspect"] == "9:16"
    assert child["reframed"] is True
    assert "参考评分" in child["score_label"]

    # Verify child project persisted as editable 9:16 project in DB
    child_proj = client.get(f"/api/v1/projects/{child['id']}").json()
    assert child_proj["settings"]["aspect"] == "9:16"
    assert child_proj["settings"]["width"] == 1080 and child_proj["settings"]["height"] == 1920
    child_tracks = {t["id"]: t["clips"] for t in child_proj["timeline_data"]["tracks"]}
    assert len(child_tracks["V1"]) == 1
    assert child_tracks["V1"][0]["target_aspect"] == "9:16"
    assert len(child_tracks["T1"]) >= 1

    # R7-BLOCK-4b: 16:9 target_aspect MUST persist 1920x1080 & V1 target_aspect == "16:9"
    r_create_169 = client.post(
        f"/api/v6/reinforce/projects/{pid}/long-to-shorts/create",
        json={"asset_id": vid_id, "selected_clips": clips[:1], "create_child_projects": True, "render_reframed": False, "target_aspect": "16:9"},
    )
    assert r_create_169.status_code == 200, r_create_169.text
    child_169_id = r_create_169.json()["created_projects"][0]["project_id"]
    child_169 = client.get(f"/api/v1/projects/{child_169_id}").json()
    assert child_169["settings"]["aspect"] == "16:9"
    assert child_169["settings"]["width"] == 1920 and child_169["settings"]["height"] == 1080
    v1_169 = next(t["clips"] for t in child_169["timeline_data"]["tracks"] if t["id"] == "V1")
    assert v1_169[0]["target_aspect"] == "16:9"


def test_r7_frozen_config_dir_resolution_for_smart_editing_and_jianying(tmp_path, monkeypatch):
    """Regression for R7-BLOCK-2: smart_rough_cut and jianying_exporter MUST resolve config via find_config_dir()."""
    from adapters.jianying_exporter import _load_jianying_cfg
    from adapters.smart_rough_cut import load_smart_editing_presets
    import narralume_controller.paths as paths_mod

    fake_cfg = tmp_path / "frozen_cfg"
    fake_cfg.mkdir()
    (fake_cfg / "smart_editing_presets.json").write_text(
        json.dumps(
            {
                "rough_cut_modes": {"talking_head": {"label": "Frozen Mode"}},
                "jianying_export": {"tested_jianying_versions": ["5.9.0-frozen"]},
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    monkeypatch.setattr(paths_mod, "find_config_dir", lambda: fake_cfg)
    presets = load_smart_editing_presets()
    assert presets["rough_cut_modes"]["talking_head"]["label"] == "Frozen Mode"
    assert _load_jianying_cfg()["tested_jianying_versions"] == ["5.9.0-frozen"]


def test_real_walkthrough_fixes_shifted_subtitles_and_preserved_v2_a2(wave4_env):
    """Regression for real click-through bugs: reframed short clips starting >0s keep T1 subtitles, and rough cut preserves V2/A2."""
    client, tmp_path, db_mod = wave4_env
    proj = client.post("/api/v1/projects", json={"title": "真点修复回归工程"}).json()
    pid = proj["id"]
    vid_id = _register_asset(db_mod, pid, _make_synthetic_video(tmp_path / "shift_test.mp4", with_silence=True), "video/mp4", "shift_test.mp4")

    # 1. Seed V2 + A2 tracks, then run smart_rough_cut -> V2 & A2 MUST remain preserved
    tracks = [
        {"id": "V2", "name": "叠加轨", "kind": "graphic", "order": 0, "locked": False, "muted": False, "clips": [
            {"id": "v2-keep", "asset_id": "overlay-keep", "label": "品牌角标", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0}
        ]},
        {"id": "V1", "name": "视频轨", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": [
            {"id": "v1-src", "asset_id": vid_id, "label": "原片", "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0}
        ]},
        {"id": "T1", "name": "字幕轨", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": [
            {"id": "s1", "asset_id": "sub-1", "text": "前段开场句。", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0},
            {"id": "s2", "asset_id": "sub-2", "text": "后段高光反转句！", "timeline_start_frame": 48, "timeline_duration_frames": 96, "source_pts": 48},
        ]},
        {"id": "A2", "name": "音乐轨", "kind": "audio", "order": 4, "locked": False, "muted": False, "clips": [
            {"id": "a2-keep", "asset_id": "bgm-keep", "label": "背景音乐", "timeline_start_frame": 0, "timeline_duration_frames": 144, "source_pts": 0}
        ]},
    ]
    assert client.post(f"/api/v1/projects/{pid}/timeline/commands", json={"command": "replace_tracks", "payload": {"tracks": tracks}}).status_code == 200
    r_rc = client.post(f"/api/v6/reinforce/projects/{pid}/smart-rough-cut", json={"mode": "talking_head", "asset_ids": [vid_id]})
    assert r_rc.status_code == 200, r_rc.text
    rc_tracks = {t["id"]: t["clips"] for t in r_rc.json()["timeline_data"]["tracks"]}
    assert len(rc_tracks["V2"]) == 1 and rc_tracks["V2"][0]["id"] == "v2-keep"
    assert len(rc_tracks["A2"]) == 1 and rc_tracks["A2"][0]["id"] == "a2-keep"

    # 2. Reframed short clip starting at 2.0s..6.0s MUST shift subtitle timestamps into [0.0, 4.0] so T1 is NOT empty!
    clip_non_zero = {
        "clip_id": "clip-shift-1",
        "title": "非零起点切片",
        "start_s": 2.0,
        "end_s": 6.0,
        "subtitles": [{"start_s": 2.2, "end_s": 5.5, "text": "后段高光反转句！"}],
        "sentence_boundary_aligned": True,
        "score_label": "参考评分（仅供参考）",
    }
    r_sh = client.post(
        f"/api/v6/reinforce/projects/{pid}/long-to-shorts/create",
        json={"asset_id": vid_id, "selected_clips": [clip_non_zero], "create_child_projects": True, "render_reframed": True, "target_aspect": "9:16"},
    )
    assert r_sh.status_code == 200, r_sh.text
    child_tl = r_sh.json()["created_projects"][0]["timeline_data"]
    t1_clips = next(t["clips"] for t in child_tl["tracks"] if t["id"] == "T1")
    assert len(t1_clips) == 1 and "高光反转" in t1_clips[0]["text"]
    assert t1_clips[0]["timeline_start_frame"] >= 0


