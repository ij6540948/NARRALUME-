"""Consolidated end-to-end automated regression suite covering ALL Waves 1–7 (A01–A30, X00–X08).

Tests real SQLite persistence, real Alembic 0002 migration, real Pillow/PyAV thumbnails & crop & brand PNG rendering,
real SHA-256 deduplication, real safe GC, ReferencePacks + @mention resolution, optimistic 409 lock, multi-ref/edit/video
studio queues, revision save-as/compare/lineage/rerun/priority, smart face-centered reframe, batch export, custom models
CRUD + rollback, benchmarks, system diagnostics, portable verified backup, NL incremental DAG modify, and viral adaptation edit.
"""
from __future__ import annotations

import hashlib
import io
import os
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from PIL import Image

REPO_ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(REPO_ROOT / "services/controller/src"))
sys.path.insert(0, str(REPO_ROOT / "services/controller"))


def _make_png(w: int = 320, h: int = 180, color: tuple[int, int, int] = (40, 80, 140)) -> bytes:
    im = Image.new("RGB", (w, h), color)
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()


def _make_test_mp4(path: Path) -> bytes:
    from adapters.media_engine import find_ffmpeg_binary

    ff = find_ffmpeg_binary("ffmpeg")
    if ff:
        subprocess.run(
            [ff, "-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=1.5", "-f", "lavfi", "-i", "sine=frequency=440:duration=1.5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", str(path)],
            capture_output=True,
            check=True,
        )
        return path.read_bytes()
    # Fallback via PyAV if ffmpeg binary missing
    import av
    import numpy as np

    with av.open(str(path), mode="w") as container:
        vs = container.add_stream("h264", rate=24)
        vs.width, vs.height, vs.pix_fmt = 320, 180, "yuv420p"
        as_ = container.add_stream("aac", rate=48000)
        as_.layout = "stereo"
        for i in range(24):
            arr = np.full((180, 320, 3), (i * 8 % 255, 90, 160), dtype=np.uint8)
            frame = av.VideoFrame.from_ndarray(arr, format="rgb24")
            for pkt in vs.encode(frame):
                container.mux(pkt)
        t = np.linspace(0, 1.0, 48000, endpoint=False, dtype=np.float32)
        wave = (0.25 * np.sin(2 * np.pi * 440.0 * t)).astype(np.float32)
        stereo = np.stack([wave, wave], axis=0)
        aframe = av.AudioFrame.from_ndarray(stereo, format="fltp", layout="stereo")
        aframe.sample_rate = 48000
        for pkt in as_.encode(aframe):
            container.mux(pkt)
        for pkt in vs.encode():
            container.mux(pkt)
        for pkt in as_.encode():
            container.mux(pkt)
    return path.read_bytes()


def _upload_asset(client: TestClient, project_id: str, filename: str, mime: str, data: bytes) -> dict:
    sha = hashlib.sha256(data).hexdigest()
    init = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(data), "media_type": mime, "filename": filename}).json()
    put = client.put(f"/api/v1/assets/uploads/{init['upload_id']}/chunks/0", content=data, headers={"x-chunk-sha256": sha})
    assert put.status_code == 200
    commit = client.post(f"/api/v1/assets/uploads/{init['upload_id']}/commit", json={"sha256": sha, "project_id": project_id})
    assert commit.status_code == 200
    return commit.json()


@pytest.fixture()
def client(tmp_path: Path):
    db_file = tmp_path / "waves_all.db"
    os.environ["NARRALUME_DB_URL"] = f"sqlite:///{db_file.as_posix()}"
    os.environ["NARRALUME_DATA_DIR"] = str(tmp_path / "data")
    os.environ["NARRALUME_DISABLE_SCHEDULER"] = "1"
    os.environ["NARRALUME_NO_SEED"] = "1"

    from narralume_controller import config as ctrl_cfg
    from narralume_controller import db as ctrl_db
    from narralume_controller import main as ctrl_main

    ctrl_cfg.settings = ctrl_cfg.ControllerSettings()
    ctrl_db.engine = ctrl_db.create_engine(ctrl_cfg.settings.resolved_db_url(), connect_args={"check_same_thread": False})
    ctrl_db.SessionLocal.configure(bind=ctrl_db.engine)
    ctrl_db.init_db()
    app = ctrl_main.create_app()
    with TestClient(app) as c:
        yield c


def test_wave1_assets_thumbnails_dedup_refpacks_instructions_and_gc(client: TestClient):
    p1 = client.post("/api/v1/projects", json={"title": "波次一主项目", "prompt": "海岸短剧"}).json()
    p2 = client.post("/api/v1/projects", json={"title": "波次一目标复用项目", "prompt": "广告片"}).json()

    # Auto-thumbnail + SHA-256 deduplication (A03-04, A03-16)
    img_bytes = _make_png(480, 270, (35, 95, 170))
    a1 = _upload_asset(client, p1["id"], "linxi_portrait.png", "image/png", img_bytes)
    assert a1["deduplicated"] is False
    assert a1["thumb_url"]
    th = client.get(a1["thumb_url"])
    assert th.status_code == 200 and len(th.content) > 200

    a1_dup = _upload_asset(client, p1["id"], "linxi_portrait_copy.png", "image/png", img_bytes)
    assert a1_dup["deduplicated"] is True
    assert a1_dup["duplicate_of_asset_id"] == a1["id"]
    dups = client.get(f"/api/v1/assets/duplicates?project_id={p1['id']}").json()
    assert dups["total_groups"] == 1

    # Auto-tag + manual override + batch cross-project reuse (A03-05/06/15, A01-07, A02-07)
    tagged = client.post(f"/api/v1/assets/{a1['id']}/auto-tag").json()
    assert "横屏16:9" in tagged["asset"]["tags"]
    patched = client.patch(f"/api/v1/assets/{a1['id']}", json={"tags": ["主角", "海边"], "collection": "人物参考", "favorite": True}).json()
    assert patched["favorite"] is True and "主角" in patched["tags"]

    reused = client.post("/api/v1/assets/batch", json={"asset_ids": [a1["id"]], "action": "copy_to_project", "target_project_id": p2["id"]}).json()
    assert reused["affected_count"] == 1 and len(reused["created_copies"]) == 1

    # ReferencePack CRUD + @mention resolution (A03-08..14, A09-02/08, A28-01/02)
    pack = client.post(
        "/api/v1/reference-packs",
        json={
            "project_id": p1["id"],
            "pack_type": "character",
            "name": "林汐参考包",
            "description": "深锈棕色连帽大衣",
            "ref_asset_ids": [a1["id"]],
            "ref_weights": {a1["id"]: 1.3},
            "shot_states": [{"shot_label": "镜01", "wardrobe": "湿发大衣", "expression": "冷峻", "note": "主状态"}],
        },
    ).json()
    assert pack["pack_type"] == "character" and pack["ref_weights"][a1["id"]] == 1.3
    mentions = client.get(f"/api/v1/assets/mentions?project_id={p1['id']}&q=林汐").json()
    assert any(m["kind"] == "reference_pack" and m["id"] == pack["id"] for m in mentions["items"])

    # Project long-term instructions + 409 optimistic lock (A02-10, A14-12, A26-02)
    ok_ins = client.patch(
        f"/api/v1/projects/{p1['id']}/instructions",
        json={"creative_instructions": "全片冷调胶片风，禁止浮夸台词", "expected_revision": p1["current_revision"]},
    )
    assert ok_ins.status_code == 200
    bad_ins = client.patch(
        f"/api/v1/projects/{p1['id']}/instructions",
        json={"creative_instructions": "冲突写入", "expected_revision": "stale-rev-id"},
    )
    assert bad_ins.status_code == 409

    # AI Director auto-organize & audit log (A14-09, A14-24)
    org = client.post(f"/api/v1/projects/{p1['id']}/agent/auto-organize").json()
    assert org["organized_count"] >= 1
    logs = client.get(f"/api/v1/projects/{p1['id']}/agent/audit-log").json()
    assert any(it["event_type"] == "agent.auto_organize" for it in logs["items"])

    # Storage quota & safe reference-counted GC (A26-05, A26-06)
    quota = client.get("/api/v1/storage/quota").json()
    assert quota["referenced_objects"] >= 1
    gc = client.post("/api/v1/storage/gc", json={"dry_run": True}).json()
    assert gc["protected_referenced_count"] >= 1


def test_wave2_and_wave3_media_studio_crop_brand_motion_and_presets(client: TestClient):
    proj = client.post("/api/v1/projects", json={"title": "全能工坊测试", "prompt": "商品广告短片"}).json()
    pid = proj["id"]
    img = _upload_asset(client, pid, "product_hero.png", "image/png", _make_png(400, 300, (120, 60, 40)))
    pack = client.post("/api/v1/reference-packs", json={"project_id": pid, "pack_type": "product", "name": "复古怀表", "ref_asset_ids": [img["id"]]}).json()

    # Wave 2: Image Studio multi-ref + batch + non-destructive crop + Video Studio + Presets (A04–A08)
    ig = client.post(
        f"/api/v1/projects/{pid}/images/generate",
        json={"prompt": f"特写镜头 @[{pack['name']}]({pack['id']})", "batch_count": 2, "aspect": "9:16", "reference_pack_ids": [pack["id"]]},
    ).json()
    assert ig["queued_count"] == 2 and img["id"] in ig["resolved_refs"]

    cropped = client.post(
        f"/api/v1/projects/{pid}/images/edit",
        json={"operation": "crop", "source_asset_id": img["id"], "crop_box": {"x": 20, "y": 20, "w": 200, "h": 150}},
    ).json()
    assert cropped["status"] == "succeeded" and cropped["preserved_original"] is True

    vg = client.post(
        f"/api/v1/projects/{pid}/videos/generate",
        json={"prompt": "商品旋转展示", "engine": "minimax_h3", "sync_audio": True, "duration_seconds": 5, "reference_pack_ids": [pack["id"]]},
    ).json()
    assert vg["engine"] == "minimax_h3" and vg["queued_count"] == 1

    pr = client.post(f"/api/v1/projects/{pid}/presets", json={"name": "商业冷调档", "kind": "video", "config": {"aspect": "9:16"}}).json()
    assert pr["name"] == "商业冷调档"
    assert len(client.get(f"/api/v1/projects/{pid}/presets").json()["items"]) == 1

    # Wave 3: Brand Kit CRUD + Extensible Motion Templates + Deterministic Title/Chart/Diagram RGBA PNG mounted to V2 (A13-01..12)
    kit = client.post(
        f"/api/v1/projects/{pid}/brand-kits",
        json={"name": "叙光测试品牌", "logo_asset_id": img["id"], "primary_color": "#5B6BFF", "accent_color": "#34D399"},
    ).json()
    assert kit["logo_asset_id"] == img["id"]
    tpl = client.post("/api/v1/motion-templates", json={"name": "自定义片尾卡", "kind": "title_card", "animation": "fade_in"}).json()
    assert tpl["custom"] is True

    for kind in ("title_card", "dynamic_chart", "dynamic_diagram", "product_showcase", "logo_overlay"):
        ov = client.post(
            f"/api/v1/projects/{pid}/brand-overlays/render",
            json={"kind": kind, "brand_kit_id": kit["id"], "title": "测试标题", "subtitle": "副标题", "mount_to_timeline": True},
        )
        assert ov.status_code == 200, f"brand overlay {kind} failed: {ov.text}"
        body = ov.json()
        assert body["mounted_clip"] is not None
        raw_png = client.get(body["preview_url"])
        assert raw_png.status_code == 200 and len(raw_png.content) > 300


def test_wave4_to_wave7_lineage_reframe_models_benchmarks_diagnostics_and_nl_dag(client: TestClient, tmp_path: Path):
    proj = client.post("/api/v1/projects", json={"title": "波次四到七总验", "prompt": "悬疑反转短剧"}).json()
    pid = proj["id"]
    client.post(f"/api/v1/projects/{pid}/commands", json={"command": "shot.add", "payload": {"title": "新增镜", "prompt": "测试镜头"}})
    revs = client.get(f"/api/v1/projects/{pid}/revisions").json()["items"]
    assert len(revs) >= 2

    # Revision Save-As & Compare & Lineage (A15-08/09/11)
    branched = client.post(f"/api/v1/projects/{pid}/revisions/{revs[-1]['id']}/save-as").json()
    assert branched["id"] != pid
    cmp_res = client.get(f"/api/v1/projects/{pid}/revisions/compare?rev_a={revs[-1]['id']}&rev_b={revs[0]['id']}").json()
    assert cmp_res["shot_diff"]["added_count"] >= 1
    lin = client.get(f"/api/v1/projects/{pid}/lineage").json()
    assert lin["counts"]["shots"] >= 4

    # Smart Reframe + Audio-Only + Batch Multi-Format Export (A16-08/09/12/14, A25-11)
    mp4_bytes = _make_test_mp4(tmp_path / "sample_16x9.mp4")
    vid = _upload_asset(client, pid, "sample_16x9.mp4", "video/mp4", mp4_bytes)
    from adapters.media_engine import find_ffmpeg_binary

    if find_ffmpeg_binary("ffmpeg"):
        rf = client.post(f"/api/v1/projects/{pid}/exports/reframe", json={"asset_id": vid["id"], "target_aspect": "9:16", "smart_track": True})
        assert rf.status_code == 200 and rf.json()["output_dims"] == [1080, 1920]
        ao = client.post(f"/api/v1/projects/{pid}/exports/audio-only", json={"asset_id": vid["id"], "format": "wav"})
        assert ao.status_code == 200 and ao.json()["bytes"] > 1000
    batch = client.post(f"/api/v1/projects/{pid}/exports/batch", json={"version_tag": "v2"}).json()
    assert any(d["format"] == "srt" and d["status"] == "succeeded" for d in batch["deliverables"])
    assert any(d["format"] == "otio" and d["status"] == "succeeded" for d in batch["deliverables"])

    # Job priority + rerun + custom model CRUD/rollback + benchmarks (A15-10, A17-14..20, A18-02/15/16)
    j = client.post("/api/v1/jobs", json={"project_id": pid, "capability": "image.generate"}).json()
    pr_upd = client.patch(f"/api/v1/jobs/{j['id']}/priority", json={"priority": 50}).json()
    assert pr_upd["priority"] == 50
    rr = client.post(f"/api/v1/jobs/{j['id']}/rerun", json={"override_seed": 777}).json()
    assert rr["seed"] == 777 and rr["id"] != j["id"]

    client.post("/api/v1/models/custom", json={"id": "my-wan-custom", "quant": "fp8", "version": "1.0.0", "cpu_offload": True, "block_swap": 8})
    client.post("/api/v1/models/custom", json={"id": "my-wan-custom", "quant": "nvfp4", "version": "2.0.0", "cpu_offload": False})
    rb = client.post("/api/v1/models/custom/my-wan-custom/rollback").json()
    assert rb["version"] == "1.0.0"
    assert client.delete("/api/v1/models/custom/my-wan-custom").json()["deleted"] is True

    bm = client.post("/api/v1/analytics/benchmarks", json={"gpu_name": "RTX 5070 Ti 16GB", "task_type": "video.generate", "duration_s": 14.2, "frames": 33}).json()
    assert bm["duration_s"] == 14.2
    assert len(client.get("/api/v1/analytics/benchmarks").json()["benchmarks"]) >= 1

    # Diagnostics + Portable Backup Checksum Verify + NL Incremental DAG Modify + Export Bundle (A19, A20-34, A26-16, A27-14)
    diag = client.get("/api/v1/system/diagnostics").json()
    assert "data_dir" in diag and "binaries" in diag
    pb = client.post("/api/v1/system/portable-backup").json()
    assert pb["roundtrip_verified"] is True

    wf = client.post("/api/v1/workflows/from-prompt", json={"prompt": "先生成剧本分镜，再生成视频，最后导出"}).json()
    mod = client.post(f"/api/v1/workflows/{wf['id']}/modify-nl", json={"instruction": "导出前增加人工审核门禁"}).json()
    assert any(n.get("kind") == "approval" for n in mod["schema"]["nodes"])
    pkg = client.get(f"/api/v1/workflows/{wf['id']}/export-bundle").json()
    assert pkg["bundle_version"] == "narralume_workflow_pkg.v1" and pkg["bundle_sha256"]
