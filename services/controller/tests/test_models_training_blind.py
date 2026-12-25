"""Controller tests for LoRA training, resolution/VRAM gate, FPS, lineage, cache, and F13 blind/explicit selection."""
from __future__ import annotations

import itertools
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient
from narralume_controller import db as dbm
from narralume_controller import (
    lineage,
    loras,
    model_library,
    production,
    scheduling,
    toolbox,
)
from narralume_controller.db import get_db
from narralume_controller.helpers import load_config
from narralume_controller.models import (
    AssetModel,
    Base,
    CastModel,
    CharacterBibleModel,
    EventLogModel,
    JobModel,
    ProjectModel,
    QualificationModel,
    ReferenceModel,
    ShotModel,
    ToolboxItemModel,
    WorkerModel,
)
from narralume_controller.routers import blind, desk, models_ops
from safetensors.numpy import save_file as save_safetensors
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

NAMES = load_config("tests.json")["names"]


@pytest.fixture()
def env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    engine = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    session_cls = sessionmaker(bind=engine, autoflush=False, autocommit=False)
    monkeypatch.setattr(dbm, "SessionLocal", session_cls)
    monkeypatch.setattr(production.settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(loras.settings, "data_dir", str(tmp_path))
    monkeypatch.setattr(model_library.settings, "data_dir", str(tmp_path))

    seq = itertools.count(1)

    def _emit(db: Any, event_type: str, payload: dict[str, Any], project_id: str | None = None) -> EventLogModel:
        ev = EventLogModel(id=next(seq), event_type=event_type, project_id=project_id, payload=payload)
        db.add(ev)
        db.flush()
        return ev

    for mod in (lineage, loras, production, models_ops):
        monkeypatch.setattr(mod, "emit_event", _emit)

    launched: list[str] = []

    async def _fake_launch(_db: Any, job: Any, *_same: Any) -> None:
        launched.append(job.id)

    async def _fake_cancel(_db: Any, job: Any, reason: str = "") -> None:
        job.state = "cancelled"
        job.wait_reason = reason

    monkeypatch.setattr(production, "launch_job", _fake_launch)
    monkeypatch.setattr(production, "cancel_job", _fake_cancel)

    app = FastAPI()
    for r in (models_ops.router, desk.router, blind.router):
        app.include_router(r)

    def _override_db():
        with session_cls() as session:
            yield session

    app.dependency_overrides[get_db] = _override_db
    return TestClient(app), session_cls, tmp_path, launched


def _store_safetensors(tmp_path: Path, name: str, data: float = 1.0) -> tuple[Path, str, int]:
    vault = production.vault()
    src = tmp_path / name
    save_safetensors({"weight": np.array([data], dtype=np.float32)}, str(src), metadata={"format": "pt"})
    raw = src.read_bytes()
    obj, size, sha = vault.store_bytes(raw)
    return obj, sha, size


def test_character_lora_training_consent_versioning_and_rollback(env, monkeypatch: pytest.MonkeyPatch):
    client, session_cls, tmp_path, _ = env
    with session_cls() as db:
        proj = ProjectModel(id="p-lora", title="训练测试", settings={"aspect": NAMES["wide"], "shot_size": "480p"})
        char = CharacterBibleModel(id="c-lead", project_id="p-lora", name="林霜", role="lead")
        cast_item = CastModel(id="cast-1", kind="character", name="林霜", design={"intake": {}}, pictures={}, voice={}, tags=[])
        samples = [AssetModel(id=f"img-{i}", project_id="p-lora", sha256=f"{i:064x}", size=100, mime="image/png", original_name=f"s{i}.png") for i in range(4)]
        unlicensed = AssetModel(id="img-bad", project_id="p-lora", sha256="b" * 64, size=100, mime="image/png", original_name="public.png")
        db.add_all([proj, char, cast_item, *samples, unlicensed])
        db.add(ReferenceModel(id="ref-1", project_id="p-lora", source_asset_id="img-bad", permission="public_study_only", immutable_source_hash="b" * 64))
        db.commit()

    # Missing consent -> 403; unlicensed public reference -> 403
    base_req = {"name": "林霜角色", "family": NAMES["h3"], "trigger_word": "linshuang", "asset_ids": ["img-0", "img-1", "img-2"], "character_id": "c-lead", "cast_id": "cast-1", "project_id": "p-lora"}
    assert client.post("/api/v1/loras/train", json={**base_req, "consent": {"owner_confirmed": False, "rights_basis": "self_created"}}).status_code == 403
    assert client.post("/api/v1/loras/train", json={**base_req, "asset_ids": ["img-0", "img-1", "img-bad"], "consent": {"owner_confirmed": True, "rights_basis": "self_created"}}).status_code == 403

    # Valid training request creates manifest asset & lora.train job
    res = client.post("/api/v1/loras/train", json={**base_req, "consent": {"owner_confirmed": True, "rights_basis": "self_created"}})
    assert res.status_code == 200, res.text
    job_id = res.json()["job"]["id"]
    assert res.json()["job"]["kind"] == "lora.train" and "low_vram: true" in res.json()["job"]["params"]["train_yaml"]

    # Complete v1 training -> registers LoRA item & updates character lora_lock_id
    _, sha1, size1 = _store_safetensors(tmp_path, "linshuang_v1.safetensors", 1.0)
    with session_cls() as db:
        out1 = AssetModel(id="lora-out-1", project_id="p-lora", sha256=sha1, size=size1, mime="application/octet-stream", original_name="linshuang_v1.safetensors")
        db.add(out1)
        db.flush()
        job = db.get(JobModel, job_id)
        job.outputs = [out1.id]
        item = loras.on_train_done(db, job, {"base_model_hash": "blake3:base1", "checkpoints": [{"step": 500, "filename": "linshuang_v1.safetensors", "sha256": sha1}]})
        assert item is not None and len(item.versions) == 1
        assert db.get(CharacterBibleModel, "c-lead").lora_lock_id == item.id
        assert db.get(CastModel, "cast-1").design["lora_item_id"] == item.id
        shot = ShotModel(id="s-1", project_id="p-lora", title="镜1", camera={"references": ["林霜"]})
        assert loras.character_lora_ids(db, db.get(ProjectModel, "p-lora"), shot) == [item.id]
        item_id = item.id
        db.commit()

    # Failed re-train (no outputs) does NOT overwrite existing lora_lock_id or item version
    res2 = client.post("/api/v1/loras/train", json={**base_req, "existing_lora_item_id": item_id, "consent": {"owner_confirmed": True, "rights_basis": "self_created"}})
    job2_id = res2.json()["job"]["id"]
    with session_cls() as db:
        job2 = db.get(JobModel, job2_id)
        job2.outputs = []
        assert loras.on_train_done(db, job2, {}) is None
        assert len(db.get(ToolboxItemModel, item_id).versions) == 1
        assert db.get(CharacterBibleModel, "c-lead").lora_lock_id == item_id
    assert client.post(f"/api/v1/loras/train/{job2_id}/cleanup").json()["cleaned"] is True


def test_resolution_vram_gate_thermal_throttle_and_fps(env):
    client, session_cls, _, _ = env
    # Oversized 4K video is rejected with 422 resolution_exceeds_limit (never silently downgraded)
    with pytest.raises(HTTPException) as exc:
        scheduling.validate_resolution_for_hardware("video.generate", {"width": 3840, "height": 2160, "megapixels": 8.29}, [NAMES["h3"]])
    assert exc.value.status_code == 422 and exc.value.detail["code"] == "resolution_exceeds_limit"

    # Desk make validates fps & passes valid fps
    assert client.post("/api/v1/make", json={"kind": "video", "text": "海岸", "size": "480p", "fps": 17}).status_code == 422
    ok = client.post("/api/v1/make", json={"kind": "video", "text": "海岸", "size": "480p", "fps": 30})
    assert ok.status_code == 200 and ok.json()["items"][0]["params"]["fps"] == 30

    # 12GB GPU cannot run 1080p (min_vram_gb=16); thermal hysteresis blocks hot GPU until cooled <= 75C
    now = datetime.now(UTC)
    with session_cls() as db:
        w12 = WorkerModel(id="w-12g", pool="video", gpu_uuid=NAMES["gpu_small"], gpu_name="RTX 12G", vram_bytes=12 << 30, last_seen=now, metrics={"heat": 60})
        w16 = WorkerModel(id="w-16g", pool="video", gpu_uuid=NAMES["gpu_big"], gpu_name="RTX 5080", vram_bytes=16 << 30, last_seen=now, metrics={"heat": 85})
        db.add_all([w12, w16])
        for gpu in (NAMES["gpu_small"], NAMES["gpu_big"]):
            db.add(QualificationModel(device_uuid=gpu, pool="video", task_type="video.generate", model_lock="default", evidence_hash="e" * 64, enabled=True, expiry=now + timedelta(days=1)))
        job_1080 = JobModel(id="j-1080", project_id="p1", kind="video.generate", model_ids=["default"], params={"width": 1920, "height": 1080, "megapixels": 2.07}, idempotency_key="k1")
        db.add(job_1080)
        db.commit()
        abilities = scheduling._abilities(db)
        assert scheduling.able(w12, job_1080, abilities) is False
        assert scheduling.throttle_reason(w16) is not None and scheduling.able(w16, job_1080, abilities) is False
        w16.metrics = {"heat": 78}  # Hysteresis holds until <= 75C
        assert scheduling.throttle_reason(w16) is not None
        w16.metrics = {"heat": 74}
        assert scheduling.throttle_reason(w16) is None and scheduling.able(w16, job_1080, abilities) is True


def test_lineage_cascade_stale_acknowledge_and_cache_endpoints(env):
    client, session_cls, _, _ = env
    with session_cls() as db:
        db.add(ProjectModel(id="p-lin", title="血缘测试", settings={"film": {"asset_id": "a-film"}}))
        for aid in ("a-cast", "a-sheet", "a-take", "a-film"):
            db.add(AssetModel(id=aid, project_id="p-lin", sha256=aid.ljust(64, "0"), size=10, mime="video/mp4", original_name=f"{aid}.mp4"))
        db.flush()
        lineage.record_edges(db, ["a-cast"], ["a-sheet"], "sheet_from_cast", "p-lin")
        lineage.record_edges(db, ["a-sheet"], ["a-take"], "take_from_sheet", "p-lin")
        lineage.record_edges(db, ["a-take"], ["a-film"], "film_from_take", "p-lin")
        affected = lineage.mark_downstream_stale(db, "a-cast", None, "造型主图重挑", "p-lin")
        db.commit()
    assert set(affected) == {"a-sheet", "a-take", "a-film"}
    assert client.get("/api/v1/projects/p-lin/affected-assets").json()["total"] == 3
    assert set(client.get("/api/v1/assets/a-cast/dependencies").json()["all_downstream_ids"]) == {"a-sheet", "a-take", "a-film"}
    assert client.post("/api/v1/assets/a-film/acknowledge-stale").json()["acknowledged"] is True
    assert client.get("/api/v1/projects/p-lin/affected-assets").json()["total"] == 2

    # Cache overview, quota update, and eviction job
    with session_cls() as db:
        db.add(WorkerModel(id="w-cache", pool="video", gpu_uuid="GPU-C", gpu_name="RTX 5080", vram_bytes=16 << 30, last_seen=datetime.now(UTC), metrics={"cache": {"total_bytes": 50 << 30, "sources": {}}}))
        db.commit()
    assert client.put("/api/v1/models/cache/quota", json={"disk_quota_gb": 40, "worker_id": "w-cache"}).status_code == 200
    overview = client.get("/api/v1/models/cache").json()
    assert overview["workers"][0]["over_quota"] is True
    evict = client.post("/api/v1/models/cache/evict", json={"worker_id": "w-cache", "quota_gb": 30, "dry_run": True})
    assert evict.status_code == 200 and evict.json()["kind"] == "model.cache_evict"


def test_f13_explicit_priority_dynamic_models_blind_vbench_and_make_again(env):
    client, session_cls, _, _ = env
    with session_cls() as db:
        proj = ProjectModel(id="p-f13", title="显式优先", settings={"aspect": NAMES["wide"], "shot_size": "480p"})
        shot = ShotModel(id="s-f13", project_id="p-f13", title="长镜", prompt="海边", duration_frames=480, camera={})
        dyn = ToolboxItemModel(id="dyn-1", stage="video.generate", kind="workflow", name="动态官方新模型", versions=[{"at": "2026-12-25", "note": "lib", "body": {"nodes": []}, "from": "new_vid", "slots": [{"address": "1.text"}], "missing": [], "fill": {"slots": {"prompt": "1.text"}, "inputs": {}}}], current=0)
        db.add_all([proj, shot, dyn])
        db.commit()

        # Explicit engine="comfyui" MUST NOT be overridden by >15s duration rule
        toolbox.choose(db, "p-f13", "video.generate", {"model": "", "prompt": "", "workflow": "", "skills": [], "loras": [], "only_mine": False, "engine": "comfyui"})
        db.commit()
        assert toolbox.engine(db, "p-f13", "video.generate", {"duration_s": 25.0}, ["default"]) == ["default@comfyui"]

        # Dynamic model appears in unified_models, toolbox.models, and blind candidates
        assert "workflow:dyn-1" in {m["id"] for m in model_library.unified_models(db, "video.generate")}
        assert "workflow:dyn-1" in {m["id"] for m in toolbox.models(toolbox.stage("video.generate"), db)}
        blind_state = client.get("/api/v1/projects/p-f13/shots/s-f13/blind").json()
        assert "workflow:dyn-1" in {m["id"] for m in blind_state["models"]}
        assert blind_state["overridden_by_explicit"] is True

        # Disabling dynamic model removes it from blind candidates & favourite
        model_library.switch("workflow:dyn-1", False, db=db)
        assert "workflow:dyn-1" not in {m["id"] for m in client.get("/api/v1/projects/p-f13/shots/s-f13/blind").json()["models"]}
        model_library.switch("workflow:dyn-1", True, db=db)

        # make_again locks expected_workflow_sha, expected_models, and marks downstream stale
        a_in = AssetModel(id="a-in", project_id="desk", sha256="1" * 64, size=10, mime="image/png", original_name="in.png")
        a_out = AssetModel(id="a-out", project_id="desk", sha256="2" * 64, size=10, mime="video/mp4", original_name="out.mp4")
        a_child = AssetModel(id="a-child", project_id="desk", sha256="3" * 64, size=10, mime="video/mp4", original_name="child.mp4")
        orig = JobModel(id="j-orig", project_id="desk", kind="image.generate", input_assets=["a-in"], outputs=["a-out"], model_ids=[NAMES["qwen_image_comfyui"]], params={"prompt": "灯塔", "seed": 42}, state="succeeded", idempotency_key="orig1", events=[{"state": "succeeded", "metrics": {"model_used": NAMES["qwen_image_comfyui"], "workflow_sha": "wf123", "models": {"q.safetensors": "blake3:abcd"}}}])
        db.add_all([a_in, a_out, a_child, orig])
        db.flush()
        lineage.record_edges(db, ["a-out"], ["a-child"], "upscaled", "desk")
        db.commit()

    again = client.post("/api/v1/make/j-orig/again")
    assert again.status_code == 200
    p_again = again.json()["params"]
    assert p_again["expected_workflow_sha"] == "wf123" and p_again["expected_models"] == {"q.safetensors": "blake3:abcd"}
    with session_cls() as db:
        assert lineage.stale_info(db.get(AssetModel, "a-child")) is not None

    # /object_info regression detector catches missing node class and renamed input port
    reg = model_library.check_object_info_regression(
        [{"name": "wf1", "graph": {"nodes": [{"id": 1, "type": "GoneNode"}, {"id": 2, "type": "KSampler", "inputs": [{"name": "old_port"}]}]}}],
        {"KSampler": {"input": {"required": {"seed": ["INT"]}}}},
    )
    assert reg["ok"] is False and len(reg["drifts"]) == 2
