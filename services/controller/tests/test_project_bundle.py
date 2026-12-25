"""Wave 2 backend tests: A02-08 bundle, A21-08 seed, A21-12 search, A21-22 templates, A29-07 proxy."""
from __future__ import annotations

import io
import shutil
import zipfile
from pathlib import Path
from typing import Any

import av
import numpy as np
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import helpers, production
from narralume_controller.db import get_db
from narralume_controller.helpers import load_config
from narralume_controller.models import AssetModel, Base, CharacterBibleModel, ProjectModel, RevisionModel, ShotModel, TakeModel
from narralume_controller.routers import core_v1, desk
from sqlalchemy import create_engine, delete, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

NAMES = load_config("tests.json")["names"]


def _make_real_mp4(path: Path, frames: int = 8) -> bytes:
    with av.open(str(path), mode="w", format="mp4") as container:
        stream = container.add_stream("mpeg4", rate=24)
        stream.width, stream.height, stream.pix_fmt = 64, 36, "yuv420p"
        for i in range(frames):
            arr = np.full((36, 64, 3), (i * 20) % 255, dtype=np.uint8)
            frame = av.VideoFrame.from_ndarray(arr, format="rgb24")
            for pkt in stream.encode(frame):
                container.mux(pkt)
        for pkt in stream.encode():
            container.mux(pkt)
    return path.read_bytes()


@pytest.fixture()
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    monkeypatch.setattr(core_v1.settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(production.settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(desk.settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(helpers.settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(production.dbm, "SessionLocal", Session)
    launched: list[str] = []

    async def fake_launch(_db: Any, job: Any, *_same: Any) -> None:
        launched.append(job.id)

    monkeypatch.setattr(production, "launch_job", fake_launch)
    app = FastAPI()
    app.include_router(core_v1.router)
    app.include_router(desk.router)

    def override_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db
    return TestClient(app), Session, tmp_path, launched


def test_a02_08_export_and_offline_import_roundtrip(env, tmp_path: Path):
    client, Session, data_dir, _ = env
    video_bytes = _make_real_mp4(tmp_path / "sample.mp4")
    img_bytes = b"\x89PNG\r\n\x1a\n" + b"0" * 64

    created = client.post("/api/v1/projects", json={"title": "灯塔离线工程", "prompt": "海上灯塔与归船", "settings": {"aspect": NAMES["wide"]}}).json()
    pid = created["id"]
    with Session() as db:
        vault = production.vault()
        _, vsz, vsha = vault.store_bytes(video_bytes)
        _, isz, isha = vault.store_bytes(img_bytes)
        v_asset = AssetModel(project_id=pid, sha256=vsha, size=vsz, mime="video/mp4", media_info={"bytes": vsz}, source={"origin": "local_upload"}, original_name="lighthouse.mp4")
        i_asset = AssetModel(project_id=None, sha256=isha, size=isz, mime="image/png", media_info={"bytes": isz}, source={"origin": "library"}, original_name="poster.png")
        db.add_all([v_asset, i_asset])
        db.flush()
        vid_id, img_id = v_asset.id, i_asset.id
        db.commit()

    assert client.post(f"/api/v1/projects/{pid}/assets", json={"asset_ids": [img_id]}).status_code == 200
    c1 = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "远景灯塔", "prompt": "海雾中的红白灯塔"}})
    c2 = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "甲板特写", "prompt": "海浪打湿木甲板"}})
    assert c1.status_code == 200 and c2.status_code == 200
    shots = c2.json()["project"]["shots"]
    assert client.post(f"/api/v1/projects/{pid}/shots/{shots[0]['id']}/media", json={"asset_id": vid_id}).status_code == 200
    assert client.post("/api/v1/characters", json={"project_id": pid, "name": "守塔人", "role": "lead", "appearance": "风衣白发", "ref_asset_ids": [img_id]}).status_code == 200
    dir_file = data_dir / "director" / pid / "story.txt"
    dir_file.parent.mkdir(parents=True, exist_ok=True)
    dir_file.write_text("守塔人在暴风雨夜点亮了最后一把煤油灯。", encoding="utf-8")

    orig_revs = client.get(f"/api/v1/projects/{pid}/revisions").json()["items"]
    assert len(orig_revs) >= 4

    exp = client.post(f"/api/v1/projects/{pid}/bundle")
    assert exp.status_code == 200
    exp_body = exp.json()
    assert exp_body["manifest"]["format_version"] == 1
    assert {"project.json", "revisions.json", "timeline.otio", "timeline.json"} <= set(exp_body["manifest"]["files"])
    dl = client.get(exp_body["download_url"])
    assert dl.status_code == 200 and len(dl.content) == exp_body["size_bytes"]
    bundle_bytes = dl.content
    assert client.get(f"/api/v1/projects/{pid}/bundle/..bad").status_code == 422

    # Simulate a clean offline host by deleting DB records, media files, and director files
    with Session() as db:
        vault = production.vault()
        for a in db.scalars(select(AssetModel)).all():
            vault.object_path(a.sha256).unlink(missing_ok=True)
        for tbl in (TakeModel, ShotModel, CharacterBibleModel, RevisionModel, AssetModel, ProjectModel):
            db.execute(delete(tbl))
        db.commit()
    shutil.rmtree(data_dir / "director" / pid, ignore_errors=True)

    imp = client.post("/api/v1/projects/import", files={"file": ("offline.narralume.zip", bundle_bytes, "application/zip")})
    assert imp.status_code == 200
    imp_body = imp.json()
    new_pid = imp_body["id"]
    assert new_pid != pid and imp_body["title"] == "灯塔离线工程"
    assert len(imp_body["shots"]) == 2
    assert imp_body["imported_revisions"] == len(orig_revs)
    assert imp_body["imported_assets"] == 2 and imp_body["reused_assets"] == 0
    restored_revs = client.get(f"/api/v1/projects/{new_pid}/revisions").json()["items"]
    assert len(restored_revs) == len(orig_revs)
    restored_chars = client.get("/api/v1/characters", params={"project_id": new_pid}).json()["items"]
    assert len(restored_chars) == 1 and restored_chars[0]["name"] == "守塔人"
    assert (data_dir / "director" / new_pid / "story.txt").read_text(encoding="utf-8").startswith("守塔人")
    v_url = imp_body["shots"][0]["preview_url"]
    assert v_url and client.get(v_url).content == video_bytes
    with Session() as db:
        v_restored = db.scalar(select(AssetModel).where(AssetModel.mime == "video/mp4"))
        assert v_restored is not None and (v_restored.media_info or {}).get("video", {}).get("width") == 64

    # Second import reuses existing assets without duplicating bytes or overwriting projects
    imp2 = client.post("/api/v1/projects/import", files={"file": ("offline.narralume.zip", bundle_bytes, "application/zip")})
    assert imp2.status_code == 200 and imp2.json()["id"] != new_pid and imp2.json()["reused_assets"] == 2

    # Negative 1: tampered member fails SHA-256 verification with 422 and leaves no dirty DB rows
    before_count = client.get("/api/v1/projects").json()["total"]
    tampered_buf = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(bundle_bytes), "r") as zin, zipfile.ZipFile(tampered_buf, "w") as zout:
        for info in zin.infolist():
            raw = zin.read(info.filename)
            if info.filename == "project.json":
                raw = raw + b" "
            zout.writestr(info.filename, raw)
    bad_sha = client.post("/api/v1/projects/import", files={"file": ("tampered.zip", tampered_buf.getvalue(), "application/zip")})
    assert bad_sha.status_code == 422 and bad_sha.json()["detail"]["code"] == "bundle_checksum_mismatch"
    assert client.get("/api/v1/projects").json()["total"] == before_count

    # Negative 2: Zip-Slip traversal member is rejected with 422
    slip_buf = io.BytesIO()
    with zipfile.ZipFile(slip_buf, "w") as zslip:
        zslip.writestr("../evil.txt", b"escape")
    bad_slip = client.post("/api/v1/projects/import", files={"file": ("slip.zip", slip_buf.getvalue(), "application/zip")})
    assert bad_slip.status_code == 422 and bad_slip.json()["detail"]["code"] == "invalid_bundle_path"
    assert client.get("/api/v1/projects").json()["total"] == before_count


def test_a21_08_optional_seed_passed_to_job_params(env):
    client, _, _, _ = env
    fixed = client.post("/api/v1/make", json={"kind": "image", "text": "霓虹雨夜街角", "count": 2, "seed": 424242})
    assert fixed.status_code == 200
    fixed_jobs = fixed.json()["items"]
    assert [j["params"]["seed"] for j in fixed_jobs] == [424242, 424243]

    auto = client.post("/api/v1/make", json={"kind": "image", "text": "清晨港口薄雾", "count": 2})
    assert auto.status_code == 200
    auto_seeds = [j["params"]["seed"] for j in auto.json()["items"]]
    assert all(isinstance(s, int) and 0 <= s < 2**31 for s in auto_seeds) and len(set(auto_seeds)) == 2

    proj = client.post("/api/v1/projects", json={"title": "种子测试", "settings": {"aspect": NAMES["wide"]}}).json()
    shot_id = client.post(f"/api/v1/projects/{proj['id']}/commands", json={"command": "add_shot", "payload": {"title": "开场镜头", "prompt": "空镜"}}).json()["project"]["shots"][0]["id"]
    t_fixed = client.post(f"/api/v1/projects/{proj['id']}/shots/{shot_id}/takes", json={"seed": 777888})
    assert t_fixed.status_code == 200 and t_fixed.json()["job"]["params"]["seed"] == 777888
    t_auto = client.post(f"/api/v1/projects/{proj['id']}/shots/{shot_id}/takes", json={})
    assert t_auto.status_code == 200 and isinstance(t_auto.json()["job"]["params"]["seed"], int)


def test_a21_12_search_matches_projects_assets_tags_and_tools(env):
    client, Session, _, _ = env
    client.post("/api/v1/projects", json={"title": "雨夜茶馆", "prompt": "茶馆门口停着黑伞"})
    with Session() as db:
        _, sz, sha = production.vault().store_bytes(b"asset-bytes")
        db.add(AssetModel(project_id=None, sha256=sha, size=sz, mime="image/png", source={"origin": "local_upload", "tags": ["赛博霓虹", "Rainy_Dock"]}, original_name="plain_frame.png"))
        db.commit()

    by_zh_tag = client.get("/api/v1/search", params={"q": "赛博霓虹"}).json()
    assert len(by_zh_tag["assets"]) == 1 and "赛博霓虹" in by_zh_tag["assets"][0]["tags"]
    by_ci_tag = client.get("/api/v1/search", params={"q": "rainy_dock"}).json()
    assert len(by_ci_tag["assets"]) == 1

    quick_name = load_config("quick.json")["kinds"][0]["name"]
    touchup_name = load_config("touchup.json")["groups"][0]["items"][0]["name"]
    cap_name = next(iter(load_config("tools.json")["capabilities"].values()))[0]["name"]
    for kw in (quick_name, touchup_name, cap_name):
        res = client.get("/api/v1/search", params={"q": kw}).json()
        assert res["tools"], f"expected tool match for {kw}"
        assert {"id", "name", "description", "route", "kind"} <= set(res["tools"][0])


def test_a21_22_templates_have_no_hardcoded_model_binding(env):
    client, _, _, _ = env
    opts = client.get("/api/v1/platform/options").json()
    tpls = opts["templates"]
    assert {"ad", "short_drama", "music_video"} <= {t["id"] for t in tpls}
    valid_types = {t["id"] for t in load_config("director.json")["production_types"]}
    known_models = set(load_config("generation_workflows.json").get("model_names", {}).keys())

    def _walk(node: Any) -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                assert "model" not in k.lower(), f"template must not bind model key: {k}"
                _walk(v)
        elif isinstance(node, list):
            for item in node:
                _walk(item)
        elif isinstance(node, str):
            low = node.lower()
            for m in known_models:
                if len(m) >= 5:
                    assert m.lower() not in low, f"template string references model {m}"

    _walk(load_config("templates.json"))
    for t in tpls:
        assert t["production_type"] in valid_types and t["why"] and t["starter_outline"]
    assert opts["default_shortcuts"]["playback.toggle"] == "space"
    assert opts["delivery"]["naming_template"] == "{project}_{version}_{aspect}_{preset}"
    assert opts["setting_hints"]["auto_redo"]["why"]
    assert all(a["why"] for a in opts["aspects"])
    assert all(p["why"] for p in opts["render_presets"])
    assert all(x["why"] for x in opts["loudness_targets"])
    assert all(s["why"] for s in opts["shot_sizes"])
    assert all(f["why"] for f in opts["fps_options"])
    assert opts["recent_setup"] is None

    created = client.post("/api/v1/projects", json={"title": "模板短剧", "active_mode": "guided", "template_id": "short_drama", "settings": {"aspect": NAMES["tall"], "duration_seconds": 60, "production_type": "drama"}})
    assert created.status_code == 200
    opts_after = client.get("/api/v1/platform/options").json()
    assert opts_after["recent_setup"] == {"aspect": NAMES["tall"], "duration_seconds": 60, "active_mode": "guided", "production_type": "drama", "template_id": "short_drama"}
    prefs = client.get("/api/v1/platform/preferences").json()
    assert {c["id"] for c in prefs["ai"]} == {"claude", "gemini", "codex"}
    assert prefs["defaults"]["recent_setup"]["template_id"] == "short_drama"
    assert client.put("/api/v1/platform/preferences", json={"defaults": {"shortcuts": {"playback.toggle": "k"}}}).status_code == 200
    assert client.put("/api/v1/platform/preferences", json={"defaults": {"unknown_key": 1}}).status_code == 422


def test_a29_07_proxy_creation_and_original_asset_preserved(env, tmp_path: Path):
    client, Session, _, _ = env
    orig_bytes = _make_real_mp4(tmp_path / "master.mp4", frames=10)
    proxy_bytes = _make_real_mp4(tmp_path / "proxy.mp4", frames=6)
    with Session() as db:
        vault = production.vault()
        _, osz, osha = vault.store_bytes(orig_bytes)
        _, psz, psha = vault.store_bytes(proxy_bytes)
        proxy = AssetModel(project_id="p-proxy", sha256=psha, size=psz, mime="video/mp4", original_name="proxy.mp4")
        db.add(proxy)
        db.flush()
        orig = AssetModel(project_id="p-proxy", sha256=osha, size=osz, mime="video/mp4", proxy_ids=[proxy.id], original_name="master.mp4")
        plain = AssetModel(project_id="p-proxy", sha256=osha, size=osz, mime="video/mp4", proxy_ids=[], original_name="plain.mp4")
        db.add_all([orig, plain])
        db.commit()
        orig_id, proxy_id, plain_id = orig.id, proxy.id, plain.id
        ser_with = core_v1._serialize_asset(orig)
        ser_without = core_v1._serialize_asset(plain)

    assert ser_with["proxy_ids"] == [proxy_id] and ser_with["proxy_url"] == f"/api/v1/assets/{proxy_id}/content"
    assert ser_without["proxy_ids"] == [] and ser_without["proxy_url"] is None
    listed = client.get("/api/v1/assets", params={"project_id": "p-proxy"}).json()["items"]
    found_orig = next(a for a in listed if a["id"] == orig_id)
    assert found_orig["sha256"] == osha and found_orig["proxy_url"] == f"/api/v1/assets/{proxy_id}/content"
    assert client.get(f"/api/v1/assets/{orig_id}/content").content == orig_bytes
    assert client.get(found_orig["proxy_url"]).content == proxy_bytes
    pr = client.post(f"/api/v1/assets/{orig_id}/proxy", json={})
    assert pr.status_code == 200 and pr.json()["proxy_ids"] == [proxy_id] and pr.json()["proxy_url"] == f"/api/v1/assets/{proxy_id}/content"
    assert client.get(f"/api/v1/assets/{orig_id}/content").headers["x-asset-sha256"] == osha
    assert plain_id in {a["id"] for a in listed}
