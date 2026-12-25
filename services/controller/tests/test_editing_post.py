"""Unit & contract tests for editing post-production (F11 + F12 mix + A25-11 + A16-14 + cloud OpenReel)."""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from adapters.mlt_project import MltProject
from adapters.timeline_exchange import (
    chapter_frame_range,
    export_subtitles,
    media_frames,
    simulated_timeline_length,
    timeline_timing_deltas,
)
from fastapi import FastAPI
from fastapi.testclient import TestClient
from narralume_controller import production, quality
from narralume_controller.db import get_db
from narralume_controller.helpers import load_config
from narralume_controller.models import AssetModel, Base, ProjectModel
from narralume_controller.routers import core_v1, touchup
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

NAMES = load_config("tests.json")["names"]


def _sample_timeline(text: str = "短句") -> dict[str, Any]:
    return {
        "id": "tl-test",
        "fps": {"num": 24, "den": 1},
        "audio_sample_rate": 48000,
        "tracks": [
            {
                "id": "V1",
                "name": "视频轨",
                "kind": "video",
                "order": 1,
                "locked": False,
                "muted": False,
                "clips": [
                    {"id": "c1", "shot_id": "s1", "asset_id": "a1", "label": "镜1", "timeline_start_frame": 0, "timeline_duration_frames": 72, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []},
                    {"id": "c2", "shot_id": "s2", "asset_id": "a2", "label": "镜2", "timeline_start_frame": 60, "timeline_duration_frames": 72, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []},
                ],
            },
            {
                "id": "T1",
                "name": "字幕轨",
                "kind": "subtitle",
                "order": 2,
                "locked": False,
                "muted": False,
                "clips": [
                    {"id": "sub1", "shot_id": "s1", "asset_id": None, "label": text[:16], "text": text, "timeline_start_frame": 0, "timeline_duration_frames": 96, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []},
                ],
            },
            {
                "id": "A2",
                "name": "音乐轨",
                "kind": "audio",
                "order": 3,
                "locked": False,
                "muted": False,
                "clips": [
                    {"id": "m1", "shot_id": None, "asset_id": "a3", "label": "配乐", "timeline_start_frame": 0, "timeline_duration_frames": 142, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []},
                ],
            },
        ],
    }


def test_mlt_srt_wraps_long_chinese_with_budoux(tmp_path: Path):
    long_zh = "清晨渡口的白雾缓缓散开船夫解开系在木桩上的缆绳准备启航前往对岸茶馆"
    cfg = load_config("render.json")
    cfg["presets"]["h264_standard"] = {**cfg["presets"]["h264_standard"], "width": 1080, "height": 1920}
    cfg |= {k: v for k, v in load_config("sound.json").items() if k.startswith("duck_")}
    tl = _sample_timeline(long_zh)
    built = MltProject(tl, cfg, "h264_standard", {"a1": "video/mp4", "a2": "video/mp4", "a3": "audio/wav"}).build()
    cue_lines = [ln for ln in built["srt"].splitlines() if ln and not ln.isdigit() and "-->" not in ln]
    assert len(cue_lines) >= 2
    assert "".join(cue_lines) == long_zh
    assert all(len(ln) <= 18 for ln in cue_lines)

    out_srt = tmp_path / "export.srt"
    export_subtitles("test", tl, {}, out_srt)
    assert long_zh in out_srt.read_text(encoding="utf-8")


def test_otio_simulated_timeline_and_film_qc_tolerance():
    tl = _sample_timeline()
    deltas = timeline_timing_deltas(tl)
    assert deltas == {"video_sum_frames": 144, "overlap_frames": 12, "audio_tail_frames": 10, "timeline_frames": 142}
    assert simulated_timeline_length(tl, {"s1": 72, "s2": 72}) == 142
    assert simulated_timeline_length(tl, {"s1": 80, "s2": 72}) == 150
    assert media_frames(5.0, {"num": 24, "den": 1}) == 120

    ok_checks = quality.look({"video.txt": "", "audio.txt": ""}, 5.0, None, False, film=True, target_frames=120, fps={"num": 24, "den": 1})
    ok_item = next(c for c in ok_checks if c["id"] == "duration_match")
    assert ok_item["ok"] is True

    bad_checks = quality.look({"video.txt": "", "audio.txt": ""}, 5.25, None, False, film=True, target_frames=120, fps={"num": 24, "den": 1})
    bad_item = next(c for c in bad_checks if c["id"] == "duration_match")
    assert bad_item["ok"] is False and bad_item.get("ask_user") is True and "+6" in bad_item["detail"]


def test_chapter_frame_range_and_edited_software_encoder():
    tl = _sample_timeline()
    tl["tracks"][0]["clips"][1]["timeline_start_frame"] = 72
    chapters = [{"name": "第一章", "shot_id": "s1"}, {"name": "第二章", "shot_id": "s2"}]
    assert chapter_frame_range(tl, chapters, "s1") == (0, 72)
    assert chapter_frame_range(tl, chapters, "s2") == (72, 144)

    cfg = load_config("render.json")
    cfg["presets"]["h264_standard"] = {**cfg["presets"]["h264_standard"], "width": 1920, "height": 1080}
    base_plan = {"total_frames": 144, "srt": "", "range_frames": {"in": 72, "out": 143}}
    plan, order = production.edited.as_edited(tl, cfg, "h264_standard", base_plan, (1920, 1080))
    assert order["encoder"] == cfg["edited_encoder"] == "prefer-software"
    assert order["range"] == {"startTime": 3.0, "endTime": 6.0}
    assert "range_frames" not in plan


def test_edited_draw_writes_phase_log_and_ignores_same_progress(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    edited = production.edited
    monkeypatch.setenv("NARRALUME_LOG_DIR", str(tmp_path))
    real_cfg = load_config("render.json")
    monkeypatch.setattr(production, "load_config", lambda name: {**real_cfg, "edited_stuck_s": 0.1} if name == "render.json" else load_config(name))

    class FakePage:
        def __init__(self) -> None:
            self.handlers: dict[str, Any] = {}
            self.exposed: dict[str, Any] = {}

        async def expose_function(self, name: str, fn: Any) -> None:
            self.exposed[name] = fn

        def on(self, event: str, fn: Any) -> None:
            self.handlers[event] = fn

        async def route(self, _pat: Any, _fn: Any) -> None:
            return None

        async def wait_for_event(self, _event: str, timeout: int = 0) -> Any:
            await asyncio.sleep(5)

        async def goto(self, _url: str) -> None:
            self.handlers["console"](SimpleNamespace(type="debug", text="[export-phase] encoding start"))
            self.handlers["requestfailed"](SimpleNamespace(method="GET", url="http://127.0.0.1/bad", failure="net::ERR_ABORTED"))
            self.handlers["response"](SimpleNamespace(status=500, url="http://127.0.0.1/api"))
            self.exposed["narralumeDrawing"](0.25)
            await asyncio.sleep(0.06)
            self.exposed["narralumeDrawing"](0.25)

    async def _run() -> None:
        with pytest.raises(edited.ApplicationError) as exc:
            await edited._draw(FakePage(), "proj-1", {"timeline": {}, "encoder": "prefer-software", "frame": {"width": 640, "height": 360}}, lambda _p: None, job_id="job-log-1")
        assert "encoding start" in str(exc.value)

    asyncio.run(_run())
    log_text = (tmp_path / "edited_job-log-1.log").read_text(encoding="utf-8")
    assert "[export-phase] encoding start" in log_text
    assert "[requestfailed]" in log_text
    assert "[http_error] 500" in log_text


def test_touchup_reframe_follow_and_mix_params():
    tools = touchup._tools()
    asset = SimpleNamespace(media_info={"duration_s": 4.0, "video": {"width": 1920, "height": 1080}})
    reframe_req = touchup.TouchupReq(id="reframe_follow", asset_ids=["a1"], ratio=NAMES["tall"])
    p_reframe = touchup._params(tools["reframe_follow"], reframe_req, asset)
    assert (p_reframe["mode"], p_reframe["width"], p_reframe["height"]) == ("reframe", 1080, 1920)

    mix_req = touchup.TouchupReq(id="mix", asset_ids=["a1"], text="测试混剪文案")
    p_mix = touchup._params(tools["mix"], mix_req, asset)
    assert p_mix["font"] == "MicrosoftYaHeiBold.ttc"
    assert p_mix["subtitle_flag"] in {"--subtitle-enabled", "--no-subtitle-enabled"}


def test_versioned_delivery_naming_no_overwrite_and_batch_export(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    Session = sessionmaker(bind=engine, autoflush=False, autocommit=False)

    monkeypatch.setattr(core_v1.settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(production.settings, "data_dir", str(tmp_path))
    launched: list[str] = []

    async def fake_launch(_db: Any, job: Any, *_same: Any) -> None:
        launched.append(job.id)

    monkeypatch.setattr(production, "launch_job", fake_launch)
    monkeypatch.setattr(production, "emit_event", lambda *_a, **_kw: None)
    app = FastAPI()
    app.include_router(core_v1.router)

    def override_db():
        db = Session()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_db

    with Session() as db:
        vault = production.vault()
        _, size, sha = vault.store_bytes(b"mp4bytes")
        a1 = AssetModel(id="a1", project_id="p1", sha256=sha, size=size, mime="video/mp4", original_name="clip1.mp4")
        a2 = AssetModel(id="a2", project_id="p2", sha256=sha, size=size, mime="video/mp4", original_name="clip2.mp4")
        tl1 = {
            "id": "tl1", "fps": {"num": 24, "den": 1}, "audio_sample_rate": 48000,
            "tracks": [
                {"id": "V1", "name": "视频", "kind": "video", "order": 1, "locked": False, "muted": False, "clips": [{"id": "c1", "shot_id": "s1", "asset_id": "a1", "label": "镜1", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []}]},
                {"id": "T1", "name": "字幕", "kind": "subtitle", "order": 2, "locked": False, "muted": False, "clips": [{"id": "t1", "shot_id": "s1", "asset_id": None, "label": "词", "text": "你好世界", "timeline_start_frame": 0, "timeline_duration_frames": 48, "source_pts": 0, "effects": [], "transitions": [], "keyframes": []}]},
            ],
        }
        tl2 = json.loads(json.dumps(tl1).replace('"a1"', '"a2"'))
        p1 = ProjectModel(id="p1", title="春茶短片", prompt="p1", current_revision="rev111112222", settings={"aspect": NAMES["wide"], "render_preset": "h264_standard"}, timeline_data=tl1)
        p2 = ProjectModel(id="p2", title="秋水长片", prompt="p2", current_revision="rev222223333", settings={"aspect": NAMES["tall"], "render_preset": "h264_standard"}, timeline_data=tl2)
        db.add_all([a1, a2, p1, p2])
        db.commit()

    client = TestClient(app)
    r1 = client.post("/api/v1/projects/p1/exports", json={"format": "mp4", "preset": "h264_standard", "aspect": NAMES["wide"]})
    r2 = client.post("/api/v1/projects/p1/exports", json={"format": "mp4", "preset": "h264_standard", "aspect": NAMES["wide"]})
    assert r1.status_code == 200 and r2.status_code == 200
    f1, f2 = r1.json()["delivery_filename"], r2.json()["delivery_filename"]
    assert "vrev11111" in f1 and f1 != f2

    s1 = client.post("/api/v1/projects/p1/exports", json={"format": "srt"})
    s2 = client.post("/api/v1/projects/p1/exports", json={"format": "srt"})
    assert s1.status_code == 200 and s2.status_code == 200
    assert s1.json()["delivery_filename"] != s2.json()["delivery_filename"]
    assert client.get(s1.json()["download_url"]).status_code == 200
    assert client.get(s2.json()["download_url"]).status_code == 200

    deliveries = client.get("/api/v1/projects/p1/deliveries").json()["items"]
    assert len(deliveries) >= 4

    batch = client.post(
        "/api/v1/exports/batch",
        json={"items": [{"project_id": "p1", "aspects": [NAMES["wide"], NAMES["tall"]]}, {"project_id": "p2"}, {"project_id": "missing-id"}]},
    )
    assert batch.status_code == 200
    items = batch.json()["items"]
    assert len(items) == 4
    assert sum(1 for x in items if x["job"] is not None) == 3
    assert any(x["project_id"] == "missing-id" and x["state"] == "failed" for x in items)
    assert len(launched) >= 5
