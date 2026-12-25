"""C1-A closure tests: tus 1.0, n8n Public API & flows A20-08/11/25/26, Desk SQL search, OCIO/MLT, Hyperframes, FunClip, Openverse, RSSHub & last30days."""
from __future__ import annotations

import base64
import csv
import hashlib
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from adapters import color_ocio
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import config, lineage, production, storage_gc
from narralume_controller import db as dbm
from narralume_controller.helpers import load_config
from narralume_controller.models import AssetModel, Base, CastModel, FlowBatchModel, FlowScheduleModel, ProjectModel, ShotModel, TakeModel, TrendAdviceModel, TrendCandidateModel
from narralume_controller.routers import color_motion, core_v1, desk, flows, stock, touchup, tus_upload, v3_viral_factory
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

REPO_ROOT = Path(__file__).resolve().parents[3]
NAMES = load_config("tests.json")["names"]


@pytest.fixture()
def ctx(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    Session = sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)
    monkeypatch.setattr(dbm, "SessionLocal", Session)
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    monkeypatch.setattr(config.settings, "offline_mode", False)
    monkeypatch.setattr(config.settings, "n8n_api_key", "")
    launched: list[str] = []

    async def _fake_launch(_db, job, *_same):
        launched.append(job.id)

    async def _fake_start_batch(_bid, _iids, _conc=4):
        return None

    async def _fake_upsert_sched(sid, _cron, _tz, _ov="SKIP"):
        return {"schedule_id": sid}

    async def _fake_del_sched(_sid):
        return True

    monkeypatch.setattr(production, "launch_job", _fake_launch)
    monkeypatch.setattr(production.orchestrator, "start_flow_batch", _fake_start_batch)
    monkeypatch.setattr(production.orchestrator, "upsert_cron_schedule", _fake_upsert_sched)
    monkeypatch.setattr(production.orchestrator, "delete_schedule", _fake_del_sched)
    app = FastAPI()
    for r in (core_v1.router, tus_upload.router, flows.router, desk.router, color_motion.router, touchup.router, stock.router, v3_viral_factory.router):
        app.include_router(r)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db
    return TestClient(app), Session, tmp_path, launched


def _b64(val: str) -> str:
    return base64.b64encode(val.encode("utf-8")).decode("ascii")


def test_c1a_tus_1_0_resumable_upload_and_tusd_lock(ctx):
    client, Session, _, _ = ctx
    bins = json.loads((REPO_ROOT / "locks" / "runtime-binaries.json").read_text(encoding="utf-8"))
    assert bins["tusd"]["version"] == "2.10.4"
    for plat in ("windows", "linux"):
        sha = bins["tusd"][plat]["sha256"]
        assert len(sha) == 64 and all(c in "0123456789abcdef" for c in sha.lower())

    opt = client.options("/api/v1/assets/tus")
    assert opt.status_code == 204 and opt.headers["tus-resumable"] == "1.0.0"
    for ext in ("creation", "creation-with-upload", "termination"):
        assert ext in opt.headers["tus-extension"]

    payload = b"hello-tus-part-1::hello-tus-part-2-final!"
    meta = f"filename {_b64('demo_clip.bin')},filetype {_b64('application/octet-stream')},project_id {_b64('p-tus')}"
    created = client.post("/api/v1/assets/tus", headers={"Tus-Resumable": "1.0.0", "Upload-Length": str(len(payload)), "Upload-Metadata": meta})
    assert created.status_code == 201 and created.headers["tus-resumable"] == "1.0.0"
    loc = created.headers["location"]

    h0 = client.head(loc, headers={"Tus-Resumable": "1.0.0"})
    assert h0.status_code == 200 and h0.headers["upload-offset"] == "0" and h0.headers["upload-length"] == str(len(payload)) and h0.headers["cache-control"] == "no-store"
    # Out-of-order offset rejected with 409
    bad_patch = client.patch(loc, content=payload[:5], headers={"Tus-Resumable": "1.0.0", "Content-Type": "application/offset+octet-stream", "Upload-Offset": "9"})
    assert bad_patch.status_code == 409

    p1 = client.patch(loc, content=payload[:16], headers={"Tus-Resumable": "1.0.0", "Content-Type": "application/offset+octet-stream", "Upload-Offset": "0"})
    assert p1.status_code == 204 and p1.headers["upload-offset"] == "16" and "x-asset-id" not in p1.headers
    assert client.head(loc, headers={"Tus-Resumable": "1.0.0"}).headers["upload-offset"] == "16"

    p2 = client.patch(loc, content=payload[16:], headers={"Tus-Resumable": "1.0.0", "Content-Type": "application/offset+octet-stream", "Upload-Offset": "16"})
    assert p2.status_code == 204 and p2.headers["upload-offset"] == str(len(payload))
    asset_id = p2.headers["x-asset-id"]
    with Session() as db:
        asset = db.get(AssetModel, asset_id)
        assert asset is not None and asset.project_id == "p-tus" and asset.sha256 == hashlib.sha256(payload).hexdigest()
        assert storage_gc.configured_vault().object_path(asset.sha256).read_bytes() == payload

    # Creation-with-upload & termination extension + legacy compatibility
    one = client.post("/api/v1/assets/tus", content=b"instant", headers={"Tus-Resumable": "1.0.0", "Upload-Length": "7", "Content-Type": "application/offset+octet-stream", "Upload-Metadata": f"filename {_b64('one.txt')}"})
    assert one.status_code == 201 and one.headers.get("x-asset-id")
    abort_loc = client.post("/api/v1/assets/tus", headers={"Tus-Resumable": "1.0.0", "Upload-Length": "100"}).headers["location"]
    assert client.delete(abort_loc, headers={"Tus-Resumable": "1.0.0"}).status_code == 204
    assert client.head(abort_loc, headers={"Tus-Resumable": "1.0.0"}).status_code == 404
    leg = client.post("/api/v1/assets/uploads", json={"sha256": hashlib.sha256(b"old").hexdigest(), "size": 3, "media_type": "text/plain", "filename": "old.txt"})
    assert leg.status_code == 200 and leg.json()["upload_id"]


def test_c1a_flows_public_api_and_a20_08_11_25_26(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _, _ = ctx
    seen_calls: list[tuple[str, str, dict[str, str]]] = []

    class _FakeResp:
        def __init__(self, body: Any, ok: bool = True) -> None:
            self._body, self.is_error, self.is_success, self.text = body, not ok, ok, json.dumps(body)

        def json(self):
            return self._body

        def raise_for_status(self):
            return self

    class _FakeClient:
        def __init__(self, **kw: Any) -> None:
            self.headers = kw.get("headers") or {}
            self.cookies = {"n8n-auth": "cookie-val"}

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return None

        def get(self, url: str, **_kw):
            seen_calls.append(("GET", url, dict(self.headers)))
            if url == "/rest/login":
                return _FakeResp({"ok": True})
            return _FakeResp({"data": [{"id": "wf-1", "name": "自动流程", "active": True, "updatedAt": "2026-12-25T00:00:00Z"}]})

    monkeypatch.setattr(flows.httpx, "Client", _FakeClient)
    monkeypatch.setattr(config.settings, "n8n_api_key", "n8n_test_key_abc")
    r_pub = client.get("/api/v1/flows")
    assert r_pub.status_code == 200 and r_pub.json()["api_mode"] == "public_v1"
    assert seen_calls[-1] == ("GET", "/api/v1/workflows", {"X-N8N-API-KEY": "n8n_test_key_abc", "Accept": "application/json"})

    monkeypatch.setattr(config.settings, "n8n_api_key", "")
    r_ck = client.get("/api/v1/flows")
    assert r_ck.status_code == 200 and r_ck.json()["api_mode"] == "local_cookie" and seen_calls[-1][1] == "/rest/workflows"

    with Session() as db:
        proj = production.create_project(db, "流程测试片", "剧本", settings={"aspect": NAMES["wide"]})
        s1 = ShotModel(project_id=proj.id, order_index=1, title="镜头1", prompt="开场")
        s2 = ShotModel(project_id=proj.id, order_index=2, title="镜头2", prompt="反转")
        db.add_all([s1, s2])
        db.flush()
        t1 = TakeModel(shot_id=s1.id, job_id="j1", scores=[{"id": "black", "name": "黑屏", "ok": True}])
        t2 = TakeModel(shot_id=s2.id, job_id="j2", scores=[{"id": "black", "name": "黑屏", "ok": False, "detail": "2.0s"}])
        db.add_all([t1, t2])
        db.flush()
        s1.selected_take_id, s2.selected_take_id = t1.id, t2.id
        a_root = AssetModel(id="a-root", project_id=proj.id, sha256="1" * 64, size=10, mime="video/mp4", original_name="root.mp4")
        a_down = AssetModel(id="a-down", project_id=proj.id, sha256="2" * 64, size=10, mime="video/mp4", original_name="down.mp4")
        a_keep = AssetModel(id="a-keep", project_id=proj.id, sha256="3" * 64, size=10, mime="audio/wav", original_name="keep.wav")
        db.add_all([a_root, a_down, a_keep])
        db.flush()
        lineage.record_edges(db, ["a-root"], ["a-down"], "derived_from", proj.id)
        db.commit()
        pid, s2_id, t2_id = proj.id, s2.id, t2.id

    # A20-08 quality-gate
    qg1 = client.get(f"/api/v1/flows/projects/{pid}/quality-gate").json()
    assert qg1["passed"] is False and qg1["failed_shot_ids"] == [s2_id] and qg1["recommended_action"] == "retry"
    with Session() as db:
        db.get(TakeModel, t2_id).approved = True
        db.commit()
    qg2 = client.get(f"/api/v1/flows/projects/{pid}/quality-gate").json()
    assert qg2["passed"] is True and qg2["failed_shot_ids"] == [] and qg2["recommended_action"] == "proceed"

    # A20-11 batches + bounded concurrency + retry
    assert client.post("/api/v1/flows/batches", json={"project_id": pid, "workflow_id": "wf-1", "items": [{"x": 1}], "max_concurrency": 99}).status_code == 422
    b_res = client.post("/api/v1/flows/batches", json={"project_id": pid, "workflow_id": "wf-1", "items": [{"x": i} for i in range(4)], "max_concurrency": 2}).json()
    bid = b_res["batch_id"]
    assert b_res["active_count"] == 2 and b_res["progress"]["queued"] == 2
    after_fail = client.patch(f"/api/v1/flows/batches/{bid}/items/item-001", json={"state": "failed", "error": "timeout"}).json()
    assert after_fail["active_count"] == 2 and after_fail["progress"]["failed"] == 1
    after_retry = client.post(f"/api/v1/flows/batches/{bid}/items/item-001/retry").json()
    assert after_retry["progress"]["failed"] == 0 and client.get(f"/api/v1/flows/batches/{bid}").json()["batch_id"] == bid
    with Session() as db:
        assert db.get(FlowBatchModel, bid) is not None

    # A20-25 invalidate preserves unaffected reusable hashes
    inv = client.post("/api/v1/flows/invalidate", json={"project_id": pid, "changed_node_ids": ["a-root"]}).json()
    assert set(inv["affected_asset_ids"]) == {"a-root", "a-down"} and inv["reusable_asset_ids"] == ["a-keep"]
    assert inv["reusable_assets"][0]["hash_unchanged"] is True and inv["reusable_assets"][0]["sha256"] == "3" * 64

    # A20-26 schedules validation + CRUD
    assert client.post("/api/v1/flows/schedules", json={"project_id": pid, "workflow_id": "wf-1", "cron": "bad cron", "timezone": "UTC"}).status_code == 422
    assert client.post("/api/v1/flows/schedules", json={"project_id": pid, "workflow_id": "wf-1", "cron": "0 9 * * *", "timezone": "No/Zone"}).status_code == 422
    sc = client.post("/api/v1/flows/schedules", json={"project_id": pid, "workflow_id": "wf-1", "cron": "0 9 * * *", "timezone": "Asia/Shanghai", "overlap_policy": "cancel_previous"}).json()
    assert sc["temporal_overlap_policy"] == "CANCEL_OTHER" and sc["next_run_at"]
    assert any(x["id"] == sc["id"] for x in client.get(f"/api/v1/flows/schedules?project_id={pid}").json()["items"])
    assert client.delete(f"/api/v1/flows/schedules/{sc['id']}").status_code == 200
    with Session() as db:
        assert db.get(FlowScheduleModel, sc["id"]) is None


def test_c1a_desk_sql_search_and_ocio_mlt_and_hyperframes(ctx):
    client, Session, _, _ = ctx
    with Session() as db:
        p_ok = production.create_project(db, "海风灯塔", "海边追光故事", settings={"aspect": NAMES["wide"]})
        p_trash = production.create_project(db, "海风废稿", "海边废稿", settings={"aspect": NAMES["wide"], "trashed_at": "2026-12-25T00:00:00Z"})
        db.add_all([
            ShotModel(project_id=p_ok.id, order_index=1, title="海风镜头", prompt="灯塔"),
            ShotModel(project_id=p_trash.id, order_index=1, title="海风废镜", prompt="废"),
            AssetModel(id="a-zh", project_id=p_ok.id, sha256="a" * 64, size=10, mime="image/png", original_name="scene.png", source={"tags": ["海风标签", "cyber"]}),
            AssetModel(id="a-tr", project_id=p_ok.id, sha256="b" * 64, size=10, mime="image/png", original_name="海风已删.png", source={"trashed": True, "tags": ["海风标签"]}),
            CastModel(kind="character", name="海风船长"),
        ])
        db.commit()
        pid = p_ok.id

    sr = client.get("/api/v1/search", params={"q": "海风", "limit": 5}).json()
    assert [p["title"] for p in sr["projects"]] == ["海风灯塔"]
    assert [s["title"] for s in sr["shots"]] == ["海风镜头"]
    assert [a["id"] for a in sr["assets"]] == ["a-zh"]
    assert [c["name"] for c in sr["cast"]] == ["海风船长"]

    # OpenColorIO 2.6 pipeline + MLT passthrough
    put_cp = client.put(f"/api/v1/projects/{pid}/color-pipeline", json={"working_space": "ACEScg", "input_space": "sRGB", "display_space": "Rec.2020", "lut_path": "look_film.cube"})
    assert put_cp.status_code == 200
    cp = put_cp.json()
    assert cp["ocio_version"] == "2.6.0" and cp["ocio_config_valid"] is True and cp["mlt_params"]["colorspace"] == "2020"
    assert "ocio_profile_version" in color_ocio.serialize_ocio_config(cp)
    assert client.get(f"/api/v1/projects/{pid}/color-pipeline").json()["lut_path"] == "look_film.cube"

    # Hyperframes motion graphic renders real playable MP4 + auto-inserts onto V2
    mg = client.post(
        f"/api/v1/projects/{pid}/motion-graphics",
        json={"kind": "data_chart", "title": "叙光增长", "subtitle": "季度数据", "data_points": [{"label": "Q1", "value": 30}, {"label": "Q2", "value": 90}], "duration_s": 1.2, "aspect": NAMES["wide"], "insert_at_frame": 24},
    )
    assert mg.status_code == 200, mg.text
    mg_body = mg.json()
    assert mg_body["engine"] == "hyperframes" and Path(mg_body["composition_path"], "index.html").is_file() and mg_body["inserted_clip"]["timeline_start_frame"] == 24
    with Session() as db:
        proj = db.get(ProjectModel, pid)
        v2_clips = next(t["clips"] for t in proj.timeline_data["tracks"] if t["id"] == "V2")
        assert any(c["asset_id"] == mg_body["asset_id"] for c in v2_clips)
        asset = db.get(AssetModel, mg_body["asset_id"])
        assert asset is not None and (asset.media_info.get("video") or {}).get("width") == 1920
        render_job = production.add_render_job(db, pid, "h264_standard", aspect=NAMES["wide"])
        mlt_xml = render_job.params["plan"]["mlt"]
        assert 'colorspace="2020"' in mlt_xml and "avfilter.colorspace" in mlt_xml and "avfilter.lut3d" in mlt_xml and "look_film.cube" in mlt_xml


def test_c1a_funclip_openverse_rsshub_last30days_and_locked_nodes(ctx, monkeypatch: pytest.MonkeyPatch):
    client, Session, _, launched = ctx
    with Session() as db:
        _, sz, sha = storage_gc.configured_vault().store_bytes(b"video-bytes")
        vid = AssetModel(id="v-clip", project_id="desk", sha256=sha, size=sz, mime="video/mp4", original_name="talk.mp4")
        db.add(vid)
        db.commit()

    assert client.post("/api/v1/touchup/funclip", json={"asset_id": "v-clip", "mode": "text"}).status_code == 422
    fc = client.post("/api/v1/touchup/funclip", json={"asset_id": "v-clip", "mode": "text", "target_text": "开场白", "use_funasr": True})
    assert fc.status_code == 200 and fc.json()["engine"] == "funclip" and fc.json()["job"]["kind"] == "media.funclip" and fc.json()["job"]["id"] in launched

    # Openverse + RSSHub offline block (503)
    monkeypatch.setattr(config.settings, "offline_mode", True)
    assert client.get("/api/v1/stock/openverse/search", params={"q": "ocean", "media_type": "image"}).status_code == 503
    assert client.post("/api/v1/stock/openverse/import", json={"openverse_id": "ov1", "media_type": "image", "url": "https://cdn.example.com/a.jpg", "license": "cc0"}).status_code == 503
    assert client.post("/api/v3/trends/rsshub", json={"route": "/bilibili/hot-search"}).status_code == 503

    monkeypatch.setattr(config.settings, "offline_mode", False)
    rss_xml = '<?xml version="1.0"?><rss version="2.0"><channel><title>B站热搜</title><item><title>AI短剧破亿</title><link>https://example.com/1</link><pubDate>Thu, 25 Dec 2026 08:00:00 GMT</pubDate></item></channel></rss>'

    class _MockHttp:
        def __init__(self, **_kw):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *_a):
            return None

        def get(self, url: str, **_kw):
            if "api.openverse.org" in url:
                return SimpleNamespace(raise_for_status=lambda: None, json=lambda: {"result_count": 1, "page_count": 1, "results": [{"id": "ov-42", "title": "Blue Sea", "url": "https://cdn.example.com/sea.png", "creator": "Alice", "license": "by", "license_version": "4.0", "source": "flickr"}]})
            if "cdn.example.com" in url:
                return SimpleNamespace(raise_for_status=lambda: None, content=b"\x89PNG\r\n\x1a\nsea", headers={"content-type": "image/png"})
            return SimpleNamespace(raise_for_status=lambda: None, text=rss_xml)

    monkeypatch.setattr(stock.httpx, "Client", _MockHttp)
    monkeypatch.setattr(v3_viral_factory.httpx, "Client", _MockHttp)
    ov_s = client.get("/api/v1/stock/openverse/search", params={"q": "sea", "media_type": "image"}).json()
    assert ov_s["items"][0]["id"] == "ov-42" and "Alice" in ov_s["items"][0]["attribution"]
    ov_i = client.post("/api/v1/stock/openverse/import", json={"openverse_id": "ov-42", "media_type": "image", "url": "https://cdn.example.com/sea.png", "title": "Blue Sea", "creator": "Alice", "license": "by", "license_version": "4.0"}).json()
    with Session() as db:
        ov_asset = db.get(AssetModel, ov_i["asset_id"])
        assert ov_asset is not None and ov_asset.source["license"] == "by" and ov_asset.source["creator"] == "Alice" and ov_asset.source["origin"] == "openverse"

    rh = client.post("/api/v3/trends/rsshub", json={"route": "/bilibili/hot-search"}).json()
    assert rh["engine"] == "rsshub" and rh["count"] == 1
    l30 = client.post("/api/v3/trends/last30days/ingest", json={"keyword": "AI影视", "generate_advice": True, "report": {"clusters": [{"title": "短剧工业化", "candidate_ids": ["c1"]}], "ranked_candidates": [{"candidate_id": "c1", "source_items": [{"source": "reddit", "title": "AI drama workflow", "url": "https://reddit.com/r/1", "engagement": {"score": 120}}]}], "source_status": {"reddit": {"state": "ok", "items_returned": 1}}}}).json()
    assert l30["engine"] == "last30days" and l30["count"] == 1 and l30["advice"]["ideas"]
    with Session() as db:
        assert db.query(TrendCandidateModel).count() >= 2 and db.query(TrendAdviceModel).count() >= 1

    # Verify all 9 locked repos + FunASR + FunClip + Hyperframes match 源码锁定表.csv exact commits
    with (REPO_ROOT / "spec" / "规范" / "源码锁定表.csv").open(encoding="utf-8-sig") as fh:
        csv_commits = {row["仓库"]: row["锁定提交号"] for row in csv.DictReader(fh)}
    nodes_txt = (REPO_ROOT / "config" / "custom_nodes_lock.json").read_text(encoding="utf-8")
    tools_txt = (REPO_ROOT / "config" / "tools.json").read_text(encoding="utf-8")
    for repo in ("AIMixer/ComfyUI_MiniMaxH3_Director", "FlashML-org/FreeVideo", "JuneYaooo/capsule-cinema", "jtydhr88/ComfyTV", "microsoft/TRELLIS.2", "nv-tlabs/kimodo", "Tencent-Hunyuan/HY-World-2.0", "Tencent-Hunyuan/HY-Motion-1.0", "kijai/ComfyUI-WanAnimatePreprocess"):
        assert csv_commits[repo] in nodes_txt and csv_commits[repo] in tools_txt
    for repo in ("heygen-com/hyperframes", "modelscope/FunASR", "modelscope/FunClip"):
        assert csv_commits[repo] in tools_txt
