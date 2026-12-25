"""Comprehensive contract & real-adapter tests for NARRALUME Controller (86 REST/SSE contracts)."""
from __future__ import annotations

import hashlib
import io
import json
import os
import socket
import subprocess
import threading
import time
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace

import pytest
import uvicorn
from fastapi import HTTPException
from fastapi.staticfiles import StaticFiles
from fastapi.testclient import TestClient

REPO_ROOT = Path(__file__).resolve().parents[3]
NAMES = json.loads((REPO_ROOT / "config/tests.json").read_text(encoding="utf-8"))["names"]


@pytest.fixture(scope="module")
def client(tmp_path_factory, request):
    data_dir = tmp_path_factory.mktemp("narralume_test_data") / "data"
    os.environ |= {"NARRALUME_DATA_DIR": str(data_dir), "NARRALUME_DATABASE_PORT": "17498"}

    from narralume_controller import config, db, main

    config.settings.data_dir = str(data_dir)
    config.settings.database_port = 17498
    main.production.orchestrator = main.production.Orchestrator(
        config.settings.temporal_address,
        config.settings.temporal_namespace,
        main.production.TemporalTokens(config.settings.resolved_data_dir() / "temporal-signing-key.pem"),
    )
    database = config.settings.database()
    request.addfinalizer(database.stop)
    database.up()
    db.engine = db.build_engine()  # 口令是刚刚建库时才有的
    db.SessionLocal.configure(bind=db.engine)
    app = main.create_app()
    # 测试里主控不占真端口，单独把它的公钥放到一个地址上，供调度服务核对令牌
    keys = data_dir / "keys/api/v1/auth/jwks.json"
    keys.parent.mkdir(parents=True)
    keys.write_text(json.dumps(main.production.orchestrator.tokens.jwks()), encoding="utf-8")
    door = socket.create_server(("127.0.0.1", 0))
    site = uvicorn.Server(uvicorn.Config(StaticFiles(directory=data_dir / "keys"), lifespan="off", log_level="warning"))
    threading.Thread(target=site.run, kwargs={"sockets": [door]}, daemon=True).start()
    temporal = subprocess.Popen(
        [os.environ["TEMPORAL_SERVER_EXE"], "--config-file", str(REPO_ROOT / "config/temporal-server.yaml"), "start", "--service", "history", "--service", "matching", "--service", "frontend", "--service", "internal-frontend", "--service", "worker"],
        env={**os.environ, "TEMPORAL_DYNAMIC_FILE": (REPO_ROOT / "config/temporal-dynamic.yaml").as_posix(), "NARRALUME_DATABASE_KEY": str(database.key_file), "NARRALUME_PORT": str(door.getsockname()[1])},
        stdout=subprocess.DEVNULL,
    )
    try:
        with TestClient(app) as c:
            for _ in range(60):
                if c.get("/api/v1/health").json()["orchestrator"]["connected"]:
                    break
                time.sleep(1)
            yield c
    finally:
        temporal.kill()
        temporal.wait()
        db.engine.dispose()


def test_other_computers_need_pairing(client: TestClient):
    """局域网里没配对的电脑用不了接口；配对后也只能用执行机该用的，看不了项目、删不了模型、发不了片子。"""
    from fastapi.testclient import TestClient as Remote

    far = Remote(client.app, client=(NAMES["far_away"], 50000))
    assert far.get("/api/v1/projects").status_code == 401
    assert far.get("/api/v1/health").status_code == 200
    assert far.get("/api/v1/pairing/code").status_code in {401, 403}
    code = client.get("/api/v1/pairing/code").json()["pairing_code"]
    paired = far.post("/api/v1/pairing/redeem", json={"pairing_code": code, "worker_public_id": "far", "nonce": "1"}).json()
    far.headers["Authorization"] = f"Bearer {paired['worker_token']}"
    assert far.post("/api/v1/workers/far/heartbeat", json={}).status_code != 403 and far.get("/api/v1/assets/none/content").status_code == 404
    assert far.post("/api/v1/workers/other/heartbeat", json={}).json()["detail"]["code"] == "wrong_worker"
    for refused in (far.get("/api/v1/projects"), far.post("/api/v1/models/remove", json={}), far.post("/api/v1/publish", json={})):
        assert refused.json()["detail"]["code"] == "not_for_workers"


def test_all_86_contracts_registered_in_openapi(client: TestClient):
    schema = client.get("/openapi.json").json()
    registered = set()
    for path, methods in schema["paths"].items():
        norm = path
        for m in methods:
            if m.lower() in {"get", "post", "put", "delete", "patch"}:
                # Normalize path parameter names to {*} for structural comparison
                parts = ["{*}" if seg.startswith("{") and seg.endswith("}") else seg for seg in norm.split("/")]
                registered.add((m.upper(), "/".join(parts)))

    def _norm(prefix: str, path: str) -> str:
        full = f"{prefix}{path}"
        return "/".join("{*}" if seg.startswith("{") and seg.endswith("}") else seg for seg in full.split("/"))

    baseline = json.loads((REPO_ROOT / "spec/验收基线/baseline_snapshot/contracts.json").read_text(encoding="utf-8"))
    overlay = json.loads((REPO_ROOT / "spec/验收基线/spec/overlay_contracts.json").read_text(encoding="utf-8"))
    lifecycle = json.loads((REPO_ROOT / "spec/验收基线/specialist/lifecycle_contracts.json").read_text(encoding="utf-8"))

    expected = set()
    for ep in baseline["endpoints"]:
        expected.add((ep["method"].upper(), _norm("/api/v1", ep["path"])))
    for ep in overlay["endpoints"]:
        expected.add((ep["method"].upper(), _norm("/api", ep["path"])))
    for ep in lifecycle["contracts"]:
        expected.add((ep["method"].upper(), _norm("/api", ep["path"])))

    assert len(expected) == 86
    missing = sorted(expected - registered)
    assert not missing, f"Missing contract endpoints: {missing}"


def test_health_and_honest_waiting_device(client: TestClient):
    r = client.get("/api/v1/health")
    assert r.status_code == 200
    body = r.json()
    assert body["brand"] == "NARRALUME · 叙光"
    assert body["hardware_honesty"]["gpu_generation_ready"] is False
    assert body["hardware_honesty"]["video_50xx_online"] == 0


def test_project_lifecycle_idempotency_revision_and_otio(client: TestClient, tmp_path: Path):
    payload = {"title": "海岸尽头的光", "prompt": "一位女孩在海岸寻找失落的灯塔", "idempotency_key": "proj-k1"}
    r1 = client.post("/api/v1/projects", json=payload)
    assert r1.status_code == 200
    p1 = r1.json()
    # Replay same idempotency_key returns identical project
    r2 = client.post("/api/v1/projects", json=payload)
    assert r2.status_code == 200
    assert r2.json()["id"] == p1["id"]
    # Different payload with same idempotency_key -> 409
    r_bad = client.post("/api/v1/projects", json={**payload, "title": "冲突标题"})
    assert r_bad.status_code == 409

    # Revision conflict guard
    r_conf = client.post(
        f"/api/v1/projects/{p1['id']}/commands",
        json={"expected_revision": "stale-rev", "command": "update_meta", "payload": {"title": "改名"}},
    )
    assert r_conf.status_code == 409

    # Valid command + restore
    r_ok = client.post(
        f"/api/v1/projects/{p1['id']}/commands",
        json={"expected_revision": p1["current_revision"], "command": "add_shot", "payload": {"title": "新增镜5", "duration_frames": 96}},
    )
    assert r_ok.status_code == 200
    new_rev = r_ok.json()["revision"]["id"]
    assert [s["title"] for s in r_ok.json()["project"]["shots"]] == ["新增镜5"]

    # Real OpenTimelineIO export
    r_exp = client.post(f"/api/v1/projects/{p1['id']}/exports", json={"format": "otio"})
    assert r_exp.status_code == 200
    assert r_exp.json()["state"] == "succeeded"
    import opentimelineio as otio

    tl = otio.adapters.read_from_string(client.get(r_exp.json()["download_url"]).text, "otio_json")
    assert [c.name for track in tl.tracks for c in track] == ["新增镜5"]
    # 没有字幕就明说，不拿别的内容凑
    assert client.post(f"/api/v1/projects/{p1['id']}/exports", json={"format": "srt"}).status_code == 409

    # Restore to initial revision
    r_rest = client.post(
        f"/api/v1/projects/{p1['id']}/restore",
        json={"expected_revision": new_rev, "target_revision": p1["current_revision"]},
    )
    assert r_rest.status_code == 200


def test_real_chunked_upload_pyav_probe_and_range_stream(client: TestClient, tmp_path: Path):
    from adapters.media_engine import find_ffmpeg_binary

    mp4 = tmp_path / "sample.mp4"
    ffmpeg_bin = find_ffmpeg_binary("ffmpeg") or "ffmpeg"
    subprocess.run(
        [ffmpeg_bin, "-y", "-f", "lavfi", "-i", "testsrc=duration=1:size=320x180:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:duration=1:sample_rate=48000", "-c:v", "libx264", "-c:a", "aac", str(mp4)],
        check=True,
        capture_output=True,
    )
    data = mp4.read_bytes()
    sha = hashlib.sha256(data).hexdigest()

    u = client.post("/api/v1/assets/uploads", json={"sha256": sha, "size": len(data), "media_type": "video/mp4", "filename": "sample.mp4"}).json()
    put = client.put(f"/api/v1/assets/uploads/{u['upload_id']}/chunks/0", content=data, headers={"x-chunk-sha256": sha})
    assert put.status_code == 200
    committed = client.post(f"/api/v1/assets/uploads/{u['upload_id']}/commit", json={"sha256": sha}).json()
    assert committed["sha256"] == sha
    assert committed["media_info"]["video"]["width"] == 320

    # HTTP Range request
    rng = client.get(f"/api/v1/assets/{committed['id']}/content", headers={"Range": "bytes=0-127"})
    assert rng.status_code == 206
    assert len(rng.content) == 128


def _pair(client: TestClient, worker_id: str) -> dict[str, str]:
    code = client.get("/api/v1/pairing/code").json()["pairing_code"]
    r = client.post("/api/v1/pairing/redeem", json={"pairing_code": code, "worker_public_id": worker_id, "nonce": uuid.uuid4().hex})
    return {"Authorization": f"Bearer {r.json()['worker_token']}"}


def test_only_paired_machines_can_work(client: TestClient):
    redeem = {"worker_public_id": "w-x", "nonce": "1"}
    for wrong in ("NARRALUME-LOCAL-PAIR", "NARRALUME-ANYTHING", ""):
        assert client.post("/api/v1/pairing/redeem", json={"pairing_code": wrong, **redeem}).status_code == 401
    body = {"worker_id": "w-x", "hardware": {"pool": "cpu", "gpu_uuid": "CPU-X", "gpu_name": "cpu", "vram_bytes": 0}}
    assert client.post("/api/v1/workers/register", json=body).status_code == 401
    old = _pair(client, "w-x")
    assert client.post("/api/v1/workers/register", json=body, headers=_pair(client, "w-y")).status_code == 403
    assert client.post("/api/v1/workers/w-y/heartbeat", json={"version": "1"}, headers=old).status_code == 403
    new = _pair(client, "w-x")  # 重新配对后旧令牌作废
    assert client.post("/api/v1/workers/register", json=body, headers=old).status_code == 401
    assert client.post("/api/v1/workers/register", json=body, headers=new).status_code == 200


def test_gpu_isolation_and_route_guard(client: TestClient):
    h3050, h5080 = _pair(client, "w-3050"), _pair(client, "w-5080")
    # Register 3050 aux worker & 5080 video worker
    client.post(
        "/api/v1/workers/register",
        json={"worker_id": "w-3050", "hardware": {"pool": "aux_cuda", "gpu_uuid": NAMES["gpu_small"], "gpu_name": "RTX 3050 8GB", "vram_bytes": 8 * 1024**3}},
        headers=h3050,
    )
    client.post(
        "/api/v1/workers/register",
        json={"worker_id": "w-5080", "hardware": {"pool": "video", "gpu_uuid": NAMES["gpu_big"], "gpu_name": "RTX 5080 16GB", "vram_bytes": 16 * 1024**3}},
        headers=h5080,
    )
    # Trying to qualify 3050 for video.generate MUST be blocked (422)
    bad_q = client.post(
        "/api/v3/cluster/qualifications",
        json={"device_uuid": NAMES["gpu_small"], "pool": "aux_cuda", "task_type": "video.generate", "model_lock": NAMES["wan_fast"], "evidence_hash": "a" * 64},
        headers=h3050,
    )
    assert bad_q.status_code == 422
    # Trying to qualify 5080 for asr.transcribe MUST be blocked (422)
    bad_q2 = client.post(
        "/api/v3/cluster/qualifications",
        json={"device_uuid": NAMES["gpu_big"], "pool": "video", "task_type": "asr.transcribe", "model_lock": "faster-whisper", "evidence_hash": "b" * 64},
        headers=h5080,
    )
    assert bad_q2.status_code == 422

    # Valid qualification on 5080 -> lease admitted
    ok_q = client.post(
        "/api/v3/cluster/qualifications",
        json={"device_uuid": NAMES["gpu_big"], "pool": "video", "task_type": "video.generate", "model_lock": "default", "evidence_hash": "c" * 64},
        headers=h5080,
    )
    assert ok_q.status_code == 200

    job = client.post("/api/v1/jobs", json={"project_id": "p-gpu", "capability": "video.generate"}).json()
    # 3050 CANNOT lease video.generate
    assert client.post("/api/v1/workers/w-3050/lease", json={"job_id": job["id"]}, headers=h3050).status_code == 403
    # 5080 CAN lease video.generate
    lease = client.post("/api/v1/workers/w-5080/lease", json={"job_id": job["id"]}, headers=h5080).json()
    assert lease is not None and lease["job_id"] == job["id"]
    # 出片显卡不接改图这类杂活，但能给自己下模型，不能替别的机器下
    assert client.post("/api/v3/cluster/qualifications", json={"device_uuid": NAMES["gpu_big"], "pool": "video", "task_type": "image.edit", "model_lock": "default", "evidence_hash": "d" * 64}, headers=h5080).status_code == 422
    for target, status in (("w-5080", 200), ("w-3050", 403)):
        fetch = client.post("/api/v1/jobs", json={"project_id": "p-gpu", "capability": "model.download", "params": {"worker_id": target}}).json()
        assert client.post("/api/v1/workers/w-5080/lease", json={"job_id": fetch["id"]}, headers=h5080).status_code == status


def test_director_cognition_and_viral_factory_e2e(client: TestClient):
    proj = client.post("/api/v1/projects", json={"title": "爆款短剧测试", "prompt": "悬疑反转短剧"}).json()
    sess = client.post("/api/v1/agent/sessions", json={"project_id": proj["id"], "mode": "assisted"}).json()
    # 没装 AI 客户端就如实报错，不给假方案
    path, os.environ["PATH"] = os.environ["PATH"], ""
    msg = client.post(f"/api/v1/agent/sessions/{sess['id']}/messages", json={"text": "下一镜头让她走向灯塔"})
    os.environ["PATH"] = path
    assert msg.status_code == 503 and msg.json()["detail"]["code"] == "director_unavailable"

    # Single-subscription cognition handoff_envelope.v1 schema enforcement
    task = client.post("/api/v3/cognition/tasks", json={"project_id": proj["id"], "role": "script.adapt", "schema_id": "Script"}).json()
    assert task["state"] == "WAITING_MANUAL"
    bad_h = client.post(f"/api/v3/cognition/tasks/{task['task_id']}/handoff", json={"action": "import", "payload": {"invalid": True}})
    assert bad_h.status_code == 422



def _upload(client: TestClient, path: Path, *, rights_basis: str = "owned") -> dict:
    data = path.read_bytes()
    sha = hashlib.sha256(data).hexdigest()
    mime = {".json": "application/json", ".mp4": "video/mp4", ".png": "image/png", ".wav": "audio/wav"}.get(path.suffix, "text/markdown")
    base = f"/api/v1/assets/uploads/{client.post('/api/v1/assets/uploads', json={'sha256': sha, 'size': len(data), 'media_type': mime, 'filename': path.name}).json()['upload_id']}"
    client.put(f"{base}/chunks/0", content=data, headers={"x-chunk-sha256": sha})
    return client.post(f"{base}/commit", json={"sha256": sha, "rights_basis": rights_basis}).json()


def _do_job(client: TestClient, headers: dict, job_id: str, outputs: list[Path], worker: str = "w-cpu") -> None:
    """替采集机交回上游真跑出来的结果文件。"""
    lease = client.post(f"/api/v1/workers/{worker}/lease", json={"job_id": job_id}, headers=headers)
    assert lease.status_code == 200, lease.text
    ids = [_upload(client, p)["id"] for p in outputs]
    r = client.post(f"/api/v1/workers/{worker}/jobs/{job_id}/commit", json={"attempt_id": lease.json()["attempt_id"], "fence": lease.json()["fence"], "output_asset_ids": ids}, headers=headers)
    assert r.status_code == 200, r.text


def test_viral_line_from_trends_to_batch(client: TestClient, monkeypatch, tmp_path):
    from adapters.ai_director import Director

    headers = _pair(client, "w-cpu")
    client.post("/api/v1/workers/register", json={"worker_id": "w-cpu", "hardware": {"pool": "cpu", "gpu_uuid": "CPU-V", "gpu_name": "cpu", "vram_bytes": 0}}, headers=headers)
    for task in ("trend.collect", "media.ingest", "media.breakdown"):
        q = {"device_uuid": "CPU-V", "pool": "cpu", "task_type": task, "model_lock": "default", "evidence_hash": "0" * 64}
        assert client.post("/api/v3/cluster/qualifications", json=q, headers=headers).status_code == 200
    files = Path(__file__).parent / "fixtures" / "rea"

    # 热点：没写题材不让搜；采到的带真实播放量，再采一次就有前后对比
    assert client.post("/api/v3/trends/collect", json={"source": "video_search"}).status_code == 422
    for _ in range(2):
        job = client.post("/api/v3/trends/collect", json={"source": "video_search", "keyword": "短剧"}).json()
        _do_job(client, headers, job["job_id"], [files / "videos.json"])
    items = client.get("/api/v3/trends/candidates?sort=views").json()["items"]
    views = [i["metrics"]["views"] for i in items]
    assert len(items) == 5 and views == sorted(views, reverse=True)
    assert all(len(i["snapshots"]) == 2 for i in items)
    cohorts = client.get("/api/v3/trends/cohorts").json()
    assert cohorts["engine"] == "scikit-learn" and cohorts["ranked_groups"][0]["top_items"][0]["percentile"] == 1.0

    # 参考片：无下载授权的公开链接先硬拦截 403，登记 authorized_analysis_only 后允许取片并自动接着拆
    assert client.post("/api/v3/references", json={"permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"url": "不是链接"}}).status_code == 422
    ref = client.post("/api/v3/references", json={"permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"url": items[0]["provenance"]["source_receipt"]}}).json()["reference_id"]
    assert client.post("/api/v3/recipes", json={"reference_analysis_ids": [ref]}).status_code == 409
    assert client.post(f"/api/v3/references/{ref}/analyze", json={}).status_code == 403
    assert client.post(f"/api/v3/references/{ref}/rights", json={"permission": "authorized_analysis_only", "rights_scope": ["analyze", "play"]}).status_code == 200
    job = client.post(f"/api/v3/references/{ref}/analyze", json={}).json()
    video = tmp_path / "video.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc=d=1:s=320x180", str(video)], check=True)
    _do_job(client, headers, job["run_id"], [video])
    state = next(r for r in client.get("/api/v3/references").json()["items"] if r["id"] == ref)
    assert state["job"]["kind"] == "media.breakdown" and not state["ready"]
    _do_job(client, headers, state["job"]["id"], [files / n for n in ("breakdown.json", "VIDEO.md", "timeline.md")])
    analysis = client.get(f"/api/v3/references/{ref}/analysis").json()
    assert len(analysis["shots"]) == 10 and "videomd-timeline" in analysis["video_md"]
    second = analysis["shots"][1]
    cut = {"command": "split", "expected_revision": 1, "payload": {"shot_id": second["shot_id"], "tick": second["start_tick"] + 5}}
    assert len(client.post(f"/api/v3/references/{ref}/analysis/commands", json=cut).json()["analysis"]["shots"]) == 11

    # 看懂画面：没点同意不许把画面发出去；同意后只有正在拆的这一条能问，看完每个镜头有说明，改了以改的为准
    from adapters import ai_director

    assert {"ai", "local"} == {e["id"] for e in client.get("/api/v3/references/eyes").json()["items"]}
    assert client.post(f"/api/v3/references/{ref}/analyze", json={"engine_policy": "ai"}).status_code == 403
    ask = {"messages": [{"role": "user", "content": [{"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,/9j/"}}, {"type": "text", "text": "看这张"}]}]}
    assert client.post(f"/api/v1/jobs/{state['job']['id']}/eyes/chat/completions", json=ask).status_code == 403
    ingest2 = client.post(f"/api/v3/references/{ref}/analyze", json={"engine_policy": "ai", "consent_id": "frames"}).json()["run_id"]
    _do_job(client, headers, ingest2, [video])
    looking = next(r for r in client.get("/api/v3/references").json()["items"] if r["id"] == ref)["job"]["id"]
    sent = []
    monkeypatch.setattr(ai_director, "ask", lambda c, t, w, prompt, cwd, stop, title, pictures, **__: sent.append((prompt, [p.read_bytes() for p in pictures])) or "看到了")
    assert client.post(f"/api/v1/jobs/{looking}/eyes/chat/completions", json=ask).json()["choices"][0]["message"]["content"] == "看到了"
    assert sent == [("看这张", [b"\xff\xd8\xff"])]
    _do_job(client, headers, looking, [files / "seen" / "breakdown.json", files / "VIDEO.md", files / "timeline.md"])
    seen = client.get(f"/api/v3/references/{ref}/analysis").json()
    first = seen["shots"][0]["shot_id"]
    assert seen["looks"][first]["emotion"] == "得意" and seen["track_status"]["vision"] == "COMPLETE"
    change = {"command": "describe", "expected_revision": seen["revision"], "payload": {"shot_id": first, "look": {"emotion": "其实很紧张"}}}
    assert client.post(f"/api/v3/references/{ref}/analysis/commands", json=change).status_code == 200
    seen = client.get(f"/api/v3/references/{ref}/analysis").json()
    assert seen["looks"][first]["emotion"] == "其实很紧张" and "其实很紧张" in seen["video_md"]

    # 改编：AI 拿到的是真拆解；版本改完确认后各开一部真项目
    asked = []

    def answer(self, prompt, cwd, stop=None, title="", model="", pictures=None, **__):
        asked.append(prompt)
        return json.dumps({"summary": "学它三秒亮出冲突", "alternatives": [{"title": f"版本{n}", "change": f"换开头{n}", "idea": f"故事{n}"} for n in "甲乙"]}, ensure_ascii=False)

    monkeypatch.setattr(Director, "_ask", answer)
    # 深拆剧本：带真实播放量去问；缺段落的回答不收；拆完写版本、审稿都带上
    study = {"one_line": "店员三秒亮出冲突，最后翻盘", "genre": "职场", "want": "看小人物赢", "beats": [{"from": 0, "to": 3, "role": "钩子", "what": "被骂", "why": "替他不平", "feeling": 6}, {"from": 3, "to": 20, "role": "兑现", "what": "亮出工牌", "why": "解气", "feeling": 9}], "promises": [{"what": "他是谁", "at": 1, "paid": 18}], "people": [], "lines": [], "reasons": [{"why": "开头就有不公平", "proof": "第一句就是骂", "from": 0, "to": 2, "sure": "中"}], "weak": ["结尾太急"], "keep": [{"name": "先压后扬", "how": "先让人受气再翻盘", "fits": "短片", "fails": "铺垫太长", "swap": "身份"}], "avoid": ["工牌这个道具"], "unsure": []}
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: asked.append(prompt) or json.dumps(study, ensure_ascii=False))
    assert client.post(f"/api/v3/references/{ref}/study", json={"answer": json.dumps({**study, "beats": []}, ensure_ascii=False)}).status_code == 422
    assert client.post(f"/api/v3/references/{ref}/study", json={}).json()["study"]["unit"] == "second"
    assert "videomd-timeline" in asked[0] and '"views": ' in asked[0] and "情绪模块" in asked[0] and "拆解维度" in asked[0]
    assert next(r for r in client.get("/api/v3/references").json()["items"] if r["id"] == ref)["studied"]
    words = client.post("/api/v3/references", json={"permission": "public_reference_abstract_only", "source_asset_id_or_metadata": {"text": "第一场。她把离婚协议推过来。"}}).json()["reference_id"]
    assert client.post(f"/api/v3/references/{words}/analyze", json={}).status_code == 422
    assert client.post(f"/api/v3/references/{words}/study", json={}).json()["study"]["unit"] == "percent" and "百分之几" in asked[1]
    assert client.get(f"/api/v3/references/{words}/study").json()["text"].startswith("第一场") and client.post("/api/v3/recipes", json={"reference_analysis_ids": [words]}).status_code == 200
    asked.clear()
    monkeypatch.setattr(Director, "_ask", answer)
    rec = client.post("/api/v3/recipes", json={"reference_analysis_ids": [ref]}).json()["recipe_id"]
    adp = client.post(f"/api/v3/recipes/{rec}/adapt", json={"target_market": "US", "language": "en-US", "mode": "localize", "vary": ["hook"], "quantity": 2, "request": "卖我的咖啡"}).json()
    assert "videomd-timeline" in asked[0] and "卖我的咖啡" in asked[0] and "开头" in asked[0] and "不是逐字翻译" in asked[0]
    assert "先压后扬" in asked[0] and "工牌这个道具" in asked[0] and "一句话故事核" in asked[0] and "改编压缩" not in asked[0]
    # 审稿：只给代号，不说是谁写的；照意见改完留着原稿
    url, marks = f"/api/v3/adaptations/{adp['adaptation_id']}", [{"item": n, "score": s, "why": "有依据"} for n, s in (("开头", 4), ("转折", 2), ("新鲜", 3))]
    assert client.post(f"{url}/improve", json={"alternatives": adp["alternatives"], "variant_id": "v001"}).status_code == 409
    said = {"pick": "B", "pick_why": "转折更狠", "versions": [{"version": v, "scores": marks, "best": "开头", "weakest": "转折太软", "fix": "让她先输一次", "close": ""} for v in "AB"]}
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: asked.append(prompt) or json.dumps(said, ensure_ascii=False))
    judged = client.post(f"{url}/judge", json={"alternatives": adp["alternatives"]}).json()
    assert judged["pick"] == "v002" and judged["alternatives"][0]["judge"]["total"] == 3.0 and "版本甲" not in asked[1] and "AI 拍得出来" in asked[1]
    better = {"title": "版本甲", "change": "先输后赢", "idea": "她先丢了客户，再用同一只壶赢回来，结尾递给老板一杯。", "changed": "加了一次失败"}
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: asked.append(prompt) or json.dumps(better, ensure_ascii=False))
    fixed = client.post(f"{url}/improve", json={"alternatives": judged["alternatives"], "variant_id": "v001"}).json()["alternatives"]
    assert fixed[0]["before"]["idea"] == "故事甲" and fixed[0]["changed"] == "加了一次失败" and "judge" not in fixed[0] and "让她先输一次" in asked[2]
    assert client.post(f"/api/v3/writing/{rec}/stop").json() == {"stopped": False}
    del asked[1:]
    monkeypatch.setattr(Director, "_ask", answer)
    # 没装客户端也能做：问的内容拿走，回答贴回来
    take = client.post(f"/api/v3/recipes/{rec}/adapt", json={"request": "卖我的咖啡", "handoff": True}).json()["prompt"]
    assert "videomd-timeline" in take and len(asked) == 1
    assert client.post(f"/api/v3/recipes/{rec}/adapt", json={"answer": '{"summary": "少了版本"}'}).status_code == 422
    assert client.post(f"/api/v3/recipes/{rec}/adapt", json={"answer": answer(None, "", "")}).json()["alternatives"][1]["title"] == "版本乙"
    asked.pop()
    edited_alts = [{**adp["alternatives"][0], "title": "改过的名字"}, adp["alternatives"][1]]
    client.post(f"/api/v3/adaptations/{adp['adaptation_id']}/commands", json={"expected_revision": 1, "alternatives": edited_alts})
    blocked_unverified = client.post(f"/api/v3/adaptations/{adp['adaptation_id']}/approve", json={"revision": 2})
    assert blocked_unverified.status_code == 409 and blocked_unverified.json()["detail"]["code"] == "originality_check_required"
    from narralume_controller.helpers import load_config

    orig_items = load_config("director.json")["original"]["items"]
    orig_pass = {"versions": [{"version": v, "skin_swap_detected": False, "skin_swap_evidence": "", "originality_verdict": "pass", "structural_distance_score": 5, "rewrite_directives": [], "findings": [{"item": it, "level": "没撞", "theirs": "", "mine": "", "why": "结构独立重造", "fix": ""} for it in orig_items]} for v in "AB"]}
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: asked.append(prompt) or json.dumps(orig_pass, ensure_ascii=False))
    assert client.post(f"{url}/original", json={"alternatives": edited_alts}).status_code == 200
    appv = client.post(f"/api/v3/adaptations/{adp['adaptation_id']}/approve", json={"revision": 2}).json()
    plan = client.post("/api/v3/production/preview", json={"workflow_draft_id": appv["workflow_draft_id"]}).json()
    late = client.post("/api/v3/production/preview", json={"workflow_draft_id": appv["workflow_draft_id"]}).json()
    assert client.post("/api/v3/production/preview", json={"workflow_draft_id": appv["workflow_draft_id"], "variant_ids": ["没有的"]}).json()["detail"]["code"] == "no_variants"
    monkeypatch.undo()
    start = {"plan_id": plan["plan_id"], "expected_revision": plan["revision"], "approval_id": "ok"}
    run = client.post("/api/v3/production/runs", json=start).json()["run_id"]
    assert client.post("/api/v3/production/runs", json=start).json()["run_id"] == run, "再点一次还是同一批"
    batch = next(b for b in client.get("/api/v3/production/runs").json()["items"] if b["run_id"] == run)
    assert (batch["wanted"], batch["missing"]) == (2, 0)
    client.post(f"{url}/commands", json={"expected_revision": 2, "alternatives": adp["alternatives"]})
    assert client.post("/api/v3/production/runs", json={"plan_id": late["plan_id"], "approval_id": "ok"}).json()["detail"]["code"] == "revision_conflict", "确认以后又改过的不能开做"
    assert [i["title"] for i in batch["items"]] == ["改过的名字", "版本乙"]
    mine = batch["items"][0]["project_id"]
    assert client.post(f"/api/v1/projects/{mine}/assets", json={"asset_ids": [state["asset_id"]]}).status_code == 200
    assert state["asset_id"] in [a["id"] for a in client.get(f"/api/v1/assets?project_id={mine}").json()["items"]]
    made = client.get(f"/api/v1/projects/{batch['items'][0]['project_id']}").json()
    assert made["prompt"] == "故事甲" and made["settings"]["reference_ids"] == [ref] and made["settings"]["aspect"] == NAMES["tall"]
    assert client.post(f"/api/v3/production/runs/{run}/commands", json={"command": "cancel"}).json()["state"] in {"CANCELED", "FAILED", "PARTIAL"}

    # 回流：只认真成片，并带进下一次改编
    fb = {"publication_id": "p1", "variant_id": "v001", "actual_metric_snapshot": {"views": 5400}, "source": "后台导出"}
    assert client.post(f"/api/v3/production/runs/{run}/feedback", json={**fb, "artifact_id": "没有的成片"}).status_code == 404
    assert client.post(f"/api/v3/production/runs/{run}/feedback", json={**fb, "artifact_id": state["asset_id"]}).status_code == 200
    monkeypatch.setattr(Director, "_ask", answer)
    client.post(f"/api/v3/recipes/{rec}/adapt", json={"quantity": 2})
    assert '"views": 5400' in asked[-1]


def test_preferences_and_handing_a_stage_to_any_ai(client: TestClient):
    prefs = client.get("/api/v1/platform/preferences").json()
    assert {c["id"] for c in prefs["ai"]} == {"claude", "gemini", "codex"}
    saved = client.put("/api/v1/platform/preferences", json={"ai": "gemini", "ai_model": "gemini-x", "defaults": {"aspect": NAMES["tall"]}}).json()
    assert next(c for c in saved["ai"] if c["active"])["model"] == "gemini-x"
    assert client.put("/api/v1/platform/preferences", json={"defaults": {"乱写": 1}}).status_code == 422
    proj = client.post("/api/v1/projects", json={"title": "转交", "prompt": "灯塔下的告别", "settings": {"production_type": "drama"}}).json()
    assert proj["settings"]["aspect"] == NAMES["tall"]
    client.put("/api/v1/platform/preferences", json={"ai": "claude", "defaults": {"aspect": NAMES["wide"]}})
    url = f"/api/v1/projects/{proj['id']}/director/handoff"
    step = client.get(url).json()
    assert step["stage"] == "style" and "灯塔下的告别" in step["prompt"]
    again = client.post(url, json={"stage": "style", "answer": '{"id": "不存在的风格"}'}).json()
    assert again["stage"] == "style" and "没有这个选项" in again["problems"]
    style = client.get("/api/v1/director/styles").json()["items"][0]["skill_id"]
    story = client.post(url, json={"stage": "style", "answer": f'好的：{{"id": "{style}"}}'}).json()
    assert story["stage"] == "story"
    assert client.post(url, json={"stage": "story", "answer": "从前有一座灯塔。"}).json()["stage"] == "outline"
    assert client.post(url, json={"stage": "story", "answer": "重复提交"}).status_code == 409


def test_tables_can_go_up_and_back(client: TestClient):
    """表结构：代码里的定义和升级步骤对得上；另开一个库，能升到最新，也能退回去。"""
    from alembic import command
    from narralume_controller import config, db
    from sqlalchemy import create_engine, inspect, text

    command.check(db.migrations())  # 改了表定义却没写升级步骤，这里就会报
    with db.engine.connect().execution_options(isolation_level="AUTOCOMMIT") as c:
        c.execute(text("create database try_up"))
    live, db.engine = db.engine, create_engine(config.settings.resolved_db_url().set(database="try_up"))
    try:
        command.upgrade(db.migrations(), "head")
        assert {"projects", "jobs", "assets"} <= set(inspect(db.engine).get_table_names())
        command.downgrade(db.migrations(), "base")
        assert set(inspect(db.engine).get_table_names()) == {"alembic_version"}
    finally:
        db.engine.dispose()
        db.engine = live


def test_project_format_is_not_fixed(client):
    """竖屏、30 帧、非短剧类型都按项目设置走，不套固定规格。"""
    settings = {"aspect": NAMES["tall"], "fps": {"num": 30, "den": 1}, "production_type": "documentary"}
    p = client.post("/api/v1/projects", json={"title": "竖屏纪录片", "settings": settings}).json()
    assert (p["settings"]["width"], p["settings"]["height"]) == (1080, 1920)
    assert p["timeline_data"]["fps"] == {"num": 30, "den": 1}
    assert client.post("/api/v1/projects", json={"title": "x", "settings": {"aspect": "5:1"}}).status_code == 422
    # 镜头按多清楚生成：新项目默认、这部片子、这个镜头，一层盖一层
    from narralume_controller import production

    sizes = {s["id"]: s["megapixels"] for s in production.load_config("platform.json")["shot_sizes"]}
    low, middle, high = sizes

    def film(**own):
        return SimpleNamespace(settings={**p["settings"], **own})

    assert production.shot_frame(film(shot_size=middle))["megapixels"] == sizes[middle]
    assert production.shot_frame(film(shot_size=low), {"size": high})["megapixels"] == sizes[high]
    assert p["settings"]["shot_size"] == production.load_config("platform.json")["project_defaults"]["shot_size"]
    assert [s["id"] for s in client.get("/api/v1/platform/options").json()["shot_sizes"]] == list(sizes)
    styles = client.get("/api/v1/director/styles").json()["items"]
    assert len(styles) == 50 and client.get("/api/v1/director/styles/brand-manifesto-film/preview").status_code == 200


def test_every_production_type_has_its_own_pipeline(client, tmp_path):
    """每种影片类型都有自己的步骤，方法文件齐全，最后都能落到镜头。"""
    from narralume_controller import production

    d = production.director()
    assert len(client.get("/api/v1/director/production-types").json()["items"]) == 13
    for kind in d.production_types():
        (tmp_path / "production.json").write_text(json.dumps({"id": kind["id"]}), encoding="utf-8")
        stages = d.stages(tmp_path)
        assert [s["step"] for s in stages.values()][-1] == "storyboard", kind["id"]
        assert all(len(d._methods(s)) > 500 for s in stages.values() if s["methods"]), kind["id"]


def test_documentary_import_marks_own_footage(client):
    p = client.post("/api/v1/projects", json={"title": "老街", "prompt": "一条老街的一天"}).json()
    brief = {"version": "1.0", "title": "老街", "hook": "天没亮，灯先亮了", "key_points": ["早市"], "tone": "平静", "style": "纪实", "target_platform": "generic", "target_duration_seconds": 12}
    scenes = [
        {"id": "s1", "type": "broll", "description": "清晨的老街，早点摊冒着热气", "start_seconds": 0, "end_seconds": 6, "shot_language": {"shot_size": "wide", "camera_movement": "dolly_in", "lighting_key": "blue_hour"}},
        {"id": "s2", "type": "talking_head", "description": "摊主说起年轻时候", "start_seconds": 6, "end_seconds": 12},
    ]
    files = {"brief": brief, "scene_plan": {"version": "1.0", "scenes": scenes}}
    url = f"/api/v1/projects/{p['id']}/director/import"
    assert client.post(url, json={"files": files}).status_code == 422
    bad = {**files, "scene_plan": {"version": "1.0", "scenes": [{**scenes[0], "type": "随便"}]}}
    assert client.post(url, json={"production_type": "documentary", "files": bad}).status_code == 422
    r = client.post(url, json={"production_type": "documentary", "files": files})
    assert r.status_code == 200, r.text
    shots = r.json()["project"]["shots"]
    assert [s["status"] for s in shots] == ["storyboard_ready", "needs_media"]
    assert "dolly in" in shots[0]["prompt"] and "早点摊" in shots[0]["prompt"]


def test_shots_timeline_and_restore_stay_together(client):
    p = client.post("/api/v1/projects", json={"title": "镜头与时间线"}).json()

    def cmd(command, payload):
        r = client.post(f"/api/v1/projects/{p['id']}/commands", json={"command": command, "payload": payload})
        assert r.status_code == 200, r.text
        return r.json()["project"]

    def clips(project):
        return [c for t in project["timeline_data"]["tracks"] if t["id"] == "V1" for c in t["clips"]]

    one = cmd("add_shot", {"title": "一"})
    two = cmd("add_shot", {"title": "二", "duration_frames": 48})
    assert [c["label"] for c in clips(two)] == ["一", "二"]
    flipped = cmd("reorder_shots", {"shot_ids": [s["id"] for s in reversed(two["shots"])]})
    assert [c["label"] for c in clips(flipped)] == ["二", "一"]
    # 用户亲手剪过以后，新镜头接在后面，剪法不动
    tracks = flipped["timeline_data"]["tracks"]
    next(t for t in tracks if t["id"] == "V1")["clips"][0]["timeline_duration_frames"] = 20
    # 剪辑器的完整工程跟着轨道一起存，读出来一样；之后加镜头也不丢
    doc = {"project": {"id": p["id"], "textClips": [{"id": "t"}]}, "assets": {}, "base": tracks}
    client.post(f"/api/v1/projects/{p['id']}/timeline/commands", json={"command": "save_editor", "payload": {"tracks": tracks, "editor": doc}}).raise_for_status()
    three = cmd("add_shot", {"title": "三"})
    assert [(c["label"], c["timeline_duration_frames"]) for c in clips(three)][0] == ("二", 20)
    assert client.get(f"/api/v1/projects/{p['id']}/timeline").json()["editor"] == doc
    last = clips(three)[-1]
    assert last["label"] == "三" and last["timeline_start_frame"] == max(c["timeline_start_frame"] + c["timeline_duration_frames"] for c in clips(three)[:-1])
    # 恢复到只有一个镜头的版本，镜头也跟着回来
    client.post(f"/api/v1/projects/{p['id']}/restore", json={"target_revision": one["current_revision"]}).raise_for_status()
    back = client.get(f"/api/v1/projects/{p['id']}").json()
    assert [s["title"] for s in back["shots"]] == ["一"] and len(clips(back)) == 1
    assert client.post(f"/api/v1/projects/{p['id']}/commands", json={"command": "没有的操作"}).status_code == 422


def test_script_is_readable_and_editable(client, tmp_path):
    p = client.post("/api/v1/projects", json={"title": "解说", "prompt": "讲潮汐", "settings": {"production_type": "explainer"}}).json()
    url = f"/api/v1/projects/{p['id']}/director/script"
    assert client.get(url).json() == {"production": "知识解说", "scenes": []}
    from narralume_controller import db as dbm, production
    from narralume_controller.models import ProjectModel

    with dbm.SessionLocal() as db:
        cwd = production.director_dir(db.get(ProjectModel, p["id"]))
    script = {"version": "1.0", "title": "潮汐", "total_duration_seconds": 5, "sections": [{"id": "s1", "text": "月亮拉着海水。", "start_seconds": 0, "end_seconds": 5}]}
    (cwd / "script.json").write_text(json.dumps(script), encoding="utf-8")
    (cwd / "scene_plan.json").write_text("{}", encoding="utf-8")
    block = client.get(url).json()["scenes"][0]["blocks"][0]
    assert block["text"] == "月亮拉着海水。"
    assert client.put(url, json={"edits": {block["key"]: "月亮牵着海水走。"}}).json()["scenes"][0]["blocks"][0]["text"] == "月亮牵着海水走。"
    assert not (cwd / "scene_plan.json").exists()  # 按旧剧本写的分镜作废
    assert client.put(url, json={"edits": {"sections/9/text": "乱改"}}).status_code == 422


def test_ai_writing_is_visible(client: TestClient, tmp_path):
    """AI 边写界面边看得到；用户叫停就真停下。客户端用按官方流式格式吐字的小程序代替。"""
    import sys
    import threading
    import time

    from adapters.ai_director import DirectorError
    from narralume_controller import live, production

    say = tmp_path / "say.py"
    say.write_text(
        "import json, sys, time\n"
        "p = sys.stdin.read()\n"
        "for s in ['{\"title\": \"雾里', '渡口\", \"id\": \"s01\", \"lines\": [\"第一', '句\"]}']:\n"
        "    print(json.dumps({'type': 'stream_event', 'event': {'type': 'content_block_delta', 'delta': {'type': 'text_delta', 'text': s}}}), flush=True)\n"
        "    time.sleep(60 if '叫停' in p else 0.3)\n"
        "print(json.dumps({'type': 'result', 'result': '写完了'}), flush=True)\n",
        encoding="utf-8",
    )
    d = production.director("p-live")
    d.client = {**d.cfg["clients"]["claude"], "command": [sys.executable, "-X", "utf8", str(say)]}
    said, stop = [], threading.Event()
    worker = threading.Thread(target=lambda: said.append(d._ask("写", tmp_path, None, "剧本")))
    worker.start()
    seen = []
    while worker.is_alive():
        seen.append(live.writing("p-live"))
        time.sleep(0.05)
    assert said == ["写完了"] and live.writing("p-live") is None
    assert any(w and w["title"] == "剧本" and w["lines"] == ["雾里渡口", "第一"] for w in seen)
    threading.Timer(1, stop.set).start()
    began = time.time()
    with pytest.raises(DirectorError, match="已停止"):
        d._ask("叫停", tmp_path, stop)
    assert time.time() - began < 10


def test_canvas_round_trip(client, tmp_path):
    """项目送进画布，画布里改了提示词、做出了画面，收回来都对得上镜头；别的素材进项目。"""
    from narralume_controller.config import settings

    p = client.post("/api/v1/projects", json={"title": "画布往返"}).json()
    shot = client.post(f"/api/v1/projects/{p['id']}/commands", json={"command": "add_shot", "payload": {"title": "开场", "prompt": "雾里的渡口"}}).json()["project"]["shots"][0]
    # 画布服务没开时说清楚，项目内容照样已经备好
    assert client.post(f"/api/v1/projects/{p['id']}/canvas", json={}).json()["detail"]["code"] == "canvas_offline"
    home = settings.resolved_data_dir() / "canvas"
    file = home / "workspaces" / p["id"] / "分镜画布.json"
    doc = json.loads(file.read_text(encoding="utf-8"))
    node = next(n for n in doc["nodes"] if n["id"] == f"prompt-{shot['id']}")
    provider, model = json.loads(node["data"]["model"])
    assert node["data"]["prompt"] == "雾里的渡口" and f'"id": "{model}"' in (home / "providers" / f"{provider}.ts").read_text(encoding="utf-8")

    made = file.parent / "assets" / node["id"] / "新画面.png"
    made.parent.mkdir(parents=True)
    made.write_bytes(b"\x89PNG\r\n\x1a\n-canvas")
    (file.parent / "三维预演" / "assets").mkdir()
    (file.parent / "三维预演" / "assets" / "机位.png").write_bytes(b"\x89PNG\r\n\x1a\n-stage")
    node["data"] |= {"prompt": "雾散了，船靠岸", "outputs": {"image": {"dataType": "IMAGE", "value": {"url": f"assets/{node['id']}/新画面.png", "mimeType": "image/png"}}}}
    file.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    assert client.post(f"/api/v1/projects/{p['id']}/canvas/collect").json() == {"added": 2, "changed": 2}
    after = client.get(f"/api/v1/projects/{p['id']}").json()["shots"][0]
    names = {a["original_name"]: a["id"] for a in client.get(f"/api/v1/assets?project_id={p['id']}").json()["items"]}
    assert after["prompt"] == "雾散了，船靠岸" and names["新画面.png"] in after["preview_url"] and "机位.png" in names
    assert client.post(f"/api/v1/projects/{p['id']}/canvas/collect").json() == {"added": 0, "changed": 0}

    job = client.post("/api/v1/canvas/jobs", json={"project_id": p["id"], "model": "image.generate/qwen-image", "prompt": "渡口", "ratio": NAMES["wide"], "size": "1K"}).json()
    assert job["kind"] == "image.generate" and job["model_ids"] == [NAMES["qwen_image"]] and (job["params"]["width"], job["params"]["height"]) == (1360, 768)


def test_previz_goes_to_shots(client, tmp_path):
    """预演台导出的小样收回来，对到镜头上，出片就交给会照小样拍的第二引擎。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller.config import settings

    p = client.post("/api/v1/projects", json={"title": "预演出片"}).json()
    url = f"/api/v1/projects/{p['id']}"
    shot = client.post(f"{url}/commands", json={"command": "add_shot", "payload": {"title": "开场", "prompt": "雾里的渡口"}}).json()["project"]["shots"][0]
    client.post(f"{url}/canvas", json={})
    for n, seconds in ((1, 3), (2, 2)):
        clip = settings.resolved_data_dir() / "canvas/assets/渡口分镜包" / f"第0{n}镜" / "分镜视频.mp4"
        clip.parent.mkdir(parents=True)
        subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-f", "lavfi", "-i", f"testsrc=duration={seconds}:size=320x180:rate=24", "-metadata", f"title={n}", str(clip)], check=True)
        assert client.post(f"{url}/stage/exports").json() == {"items": []}  # 还在往里写，先不收
        os.utime(clip, (1, 1))
    batch = client.post(f"{url}/stage/exports").json()["items"][0]
    assert [(s["number"], round(s["seconds"])) for s in batch["shots"]] == [(1, 3), (2, 2)]
    links = [{"shot_id": shot["id"], "asset_id": batch["shots"][0]["asset_id"], "prompt": "船靠岸"}, {"asset_id": batch["shots"][1]["asset_id"], "prompt": "她上船", "title": "预演第 2 镜"}]
    shots = client.post(f"{url}/commands", json={"command": "follow_previz", "payload": {"links": links}}).json()["project"]["shots"]
    assert [(s["prompt"], s["duration_frames"] / 24) for s in shots] == [("船靠岸", 3), ("她上船", 2)]
    client.post(f"{url}/stage/done", json={"folder": batch["folder"]})
    assert client.post(f"{url}/stage/exports").json() == {"items": []}
    job = client.post(f"{url}/shots/{shot['id']}/takes", json={}).json()["job"]
    assert job["model_ids"] == ["previz@wangp"] and job["input_assets"][0] == batch["shots"][0]["asset_id"]


def test_timeline_goes_to_jianying(client, tmp_path, monkeypatch):
    """转到剪映：写进用户在剪映里设的草稿位置，时间、变速、叠化、音量、字幕都对得上；重名不覆盖。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller import production

    monkeypatch.setenv("LOCALAPPDATA", str(tmp_path))
    p = client.post("/api/v1/projects", json={"title": "转剪映: 试"}).json()
    url = f"/api/v1/projects/{p['id']}"
    raw = tmp_path / "a.mp4"
    subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=640x360:rate=24", "-f", "lavfi", "-i", "sine=duration=6", str(raw)], check=True)
    asset = _upload(client, raw)["id"]
    clip = {"label": "x", "asset_id": asset, "timeline_duration_frames": 48, "source_pts": 24, "source_time_base": {"num": 1, "den": 24}, "transform": {"x": 0.25, "y": 0, "scale": 1, "rotation": 0, "fill": True}, "effects": [], "transitions": [], "keyframes": []}
    line = {"fps": {"num": 24, "den": 1}, "tracks": [
        {"id": "t", "kind": "subtitle", "name": "字幕轨", "order": 0, "locked": False, "muted": False, "clips": [{"id": "s", "label": "", "text": "上船喽", "timeline_start_frame": 0, "timeline_duration_frames": 24}]},
        {"id": "v", "kind": "video", "name": "视频轨", "order": 1, "locked": False, "muted": False, "clips": [
            {**clip, "id": "a", "timeline_start_frame": 0, "speed": {"num": 2, "den": 1}, "volume_db": -6}, {**clip, "id": "b", "timeline_start_frame": 36, "fade_out": 12}]},
        {"id": "m", "kind": "audio", "name": "音乐轨", "order": 2, "locked": False, "muted": True, "clips": [{**clip, "id": "c", "timeline_start_frame": 0}]},
    ]}
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ProjectModel

    with SessionLocal() as db:
        db.get(ProjectModel, p["id"]).timeline_data = line
        db.commit()
    assert client.post(f"{url}/exports", json={"format": "jianying"}).json()["detail"]["code"] == "no_jianying"
    moved = tmp_path / "我的 草稿"
    moved.mkdir()
    settings = Path(os.path.expandvars(production.load_config("platform.json")["jianying"]["settings"]))
    settings.parent.mkdir(parents=True)
    settings.write_text("a=1\ncurrentCustomDraftPath=" + str(moved).replace("\\", "\\\\") + "\n", encoding="utf-8")
    made = [client.post(f"{url}/exports", json={"format": "jianying"}).json() for _ in range(2)]
    assert [m.get("draft", m) for m in made] == ["转剪映_ 试", "转剪映_ 试 2"]
    made = json.loads((moved / "转剪映_ 试" / "draft_content.json").read_text(encoding="utf-8"))
    kinds = {t["type"]: t for t in made["tracks"]}
    first, second = kinds["video"]["segments"]
    assert first["target_timerange"] == {"start": 0, "duration": 1_500_000} and first["source_timerange"] == {"start": 1_000_000, "duration": 3_000_000} and first["speed"] == 2
    assert second["target_timerange"]["start"] == 1_500_000 and first["clip"]["transform"]["x"] == 0.5 and abs(first["volume"] - 0.501) < 0.01
    assert made["materials"]["transitions"][0]["name"] == "叠化" and "上船喽" in made["materials"]["texts"][0]["content"]
    assert (made["canvas_config"]["width"], made["canvas_config"]["height"]) == (1920, 1080) and Path(made["materials"]["videos"][0]["path"]).is_file()


def test_cut_and_dub_by_words(client, tmp_path, monkeypatch):
    """照台词剪、AI 挑精彩段、逐句翻译再配音：时间和文字都来自听出来的台词，交给工具的参数对得上。"""
    from adapters.ai_director import Director
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel

    raw = tmp_path / "long.mp4"
    subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=6:size=320x180:rate=24", str(raw)], check=True)
    asset = _upload(client, raw)["id"]
    url = "/api/v1/touchup"
    assert client.get(f"{url}/words?asset_id={asset}").json()["lines"] == []
    assert client.post(f"{url}/highlights", json={"asset_id": asset, "count": 1, "seconds": 15}).json()["detail"]["code"] == "no_words"
    heard = client.post(url, json={"id": "transcribe", "asset_ids": [asset]}).json()["items"][0]
    assert client.get(f"{url}/words?asset_id={asset}").json()["job"]["id"] == heard["id"]
    said = tmp_path / "long.json"
    said.write_text(json.dumps({"segments": [{"start": 0.0, "end": 2.004, "text": " 上船喽", "words": [{"word": "上", "start": 0.0, "end": 0.5}, {"word": "3"}]}, {"start": 2.5, "end": 4.0, "text": "雾要变天"}]}), encoding="utf-8")
    with SessionLocal() as db:
        job = db.get(JobModel, heard["id"])
        job.state, job.outputs = "succeeded", [_upload(client, said)["id"]]
        db.commit()
    lines = client.get(f"{url}/words?asset_id={asset}").json()["lines"]
    assert lines == [{"start": 0.0, "end": 2.0, "text": "上船喽", "words": [{"text": "上", "start": 0.0, "end": 0.5}]}, {"start": 2.5, "end": 4.0, "text": "雾要变天", "words": []}]

    asked = []
    answers = [{"clips": [{"first": 2, "last": 2, "title": "变天", "why": "悬念"}, {"first": 2, "last": 9, "title": "编的", "why": "x"}]}, {"lines": [{"n": 1, "text": "All aboard"}, {"n": 2, "text": "The fog is turning"}]}]
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *a, **k: (asked.append(prompt), json.dumps(answers.pop(0), ensure_ascii=False))[1])
    assert client.post(f"{url}/highlights", json={"asset_id": asset, "count": 1, "seconds": 15}).json()["clips"] == [{"first": 2, "last": 2, "title": "变天", "why": "悬念", "start": 2.5, "end": 4.0}]
    to = client.post(f"{url}/translate", json={"language": "英语", "lines": lines}).json()["lines"]
    assert to == ["All aboard", "The fog is turning"] and "译成英语" in asked[1] and "限 1.5 秒：雾要变天" in asked[1]

    assert client.post(url, json={"id": "by_words", "asset_ids": [asset]}).status_code == 422
    cut = client.post(url, json={"id": "highlights", "asset_ids": [asset], "cuts": [[0, 2.5], [4, 6]], "title": "变天"}).json()["items"][0]
    assert (cut["kind"], cut["params"]["mode"], cut["params"]["cuts"]) == ("media.proxy", "cut", ["0.0sec,2.5sec", "4.0sec,6.0sec"])
    assert client.post(url, json={"id": "dub", "asset_ids": [asset], "lines": [{**lines[0], "to": ""}]}).json()["detail"]["code"] == "not_translated"
    dub = client.post(url, json={"id": "dub", "asset_ids": [asset], "choices": {"who": 1}, "lines": [{**x, "to": t} for x, t in zip(lines, to)]}).json()["items"][0]["params"]
    assert (dub["from"], dub["to"], dub["voice"], dub["subtitles"]) == ("zh-cn", "en", "en-US-JennyNeural", 1)
    assert "00:00:02,500 --> 00:00:04,000\nThe fog is turning" in dub["srt_to"] and "上船喽" in dub["srt_from"]


def test_publish_only_when_asked_and_only_once(client, tmp_path):
    """发布：扫码登录才能发；标题超长、不能定时的、发过的都拦下；只做一遍不自动重试；登录过期会说。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel

    url = "/api/v1/publish"
    raw = tmp_path / "film.mp4"
    subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x180:rate=24", str(raw)], check=True)
    film = _upload(client, raw)["id"]
    headers = _pair(client, "publisher")
    client.post("/api/v1/workers/register", json={"worker_id": "publisher", "hardware": {"pool": "cpu", "gpu_uuid": "CPU-PUB", "gpu_name": "cpu", "vram_bytes": 0}}, headers=headers)
    client.post("/api/v3/cluster/qualifications", json={"device_uuid": "CPU-PUB", "pool": "cpu", "task_type": "publish.video", "model_lock": "default", "evidence_hash": "d" * 64}, headers=headers)

    def end(job_id: str, state: str, why: str = "", **event) -> None:
        with SessionLocal() as db:
            job = db.get(JobModel, job_id)
            job.state, job.wait_reason, job.events = state, why, [*(job.events or []), {"state": state, **event}]
            db.commit()

    def last(mode: str) -> JobModel:
        with SessionLocal() as db:
            return next(j for j in db.query(JobModel).order_by(JobModel.created_at.desc()) if j.kind == "publish.video" and j.params["mode"] == mode)

    accounts = {p: client.post(f"{url}/accounts", json={"platform": p, "name": "叙光"}).json() for p in ("douyin", "weibo")}
    assert accounts["douyin"]["state"] == "waiting" and client.post(f"{url}/accounts", json={"platform": "nope", "name": "x"}).status_code == 422
    post = {"asset_id": film, "posts": [{"account_id": accounts["douyin"]["id"], "title": "渡口", "tags": ["#悬疑", "短剧"]}]}
    assert client.post(url, json=post).json()["detail"]["code"] == "not_logged_in"
    login = last("login")
    assert login.params["platform"] == "weibo" and login.params["login"] == "headless" and login.budget == {"retries": 1}
    assert client.post(f"{url}/accounts", json={"platform": "youtube", "name": "叙光"}).json()["detail"]["code"] == "no_window"  # 没指定用哪台电脑开窗口，不拿别的顶上
    end(login.id, "running", picture="data:image/png;base64,AA==")
    assert next(a for a in client.get(url).json()["accounts"] if a["platform"] == "weibo")["code"] == "data:image/png;base64,AA=="
    with SessionLocal() as db:
        for j in db.query(JobModel).filter(JobModel.kind == "publish.video"):
            j.state = "succeeded"
        db.commit()
    assert {a["state"] for a in client.get(url).json()["accounts"]} == {"ready"}

    assert client.post(url, json={**post, "posts": [{**post["posts"][0], "title": "字" * 31}]}).json()["detail"]["code"] == "title_too_long"
    later = (datetime.now() + timedelta(days=1)).strftime("%Y-%m-%dT%H:%M")
    assert client.post(url, json={**post, "schedule": later, "posts": [{"account_id": accounts["weibo"]["id"], "title": "渡口"}]}).json()["detail"]["code"] == "no_schedule"
    assert client.post(url, json={**post, "schedule": datetime.now().strftime("%Y-%m-%dT%H:%M")}).json()["detail"]["code"] == "bad_time"
    cover = client.post(f"{url}/cover", json={"asset_id": film, "at": 1}).json()["asset_id"]
    assert client.post(url, json={**post, "posts": post["posts"] * 2}).json()["detail"]["code"] == "same_account"
    assert client.post(url, json={**post, "cover_id": film}).json()["detail"]["code"] == "bad_cover"
    asked = client.post(url, json=post).json()["detail"]
    assert (asked["code"], asked["agree"]) == ("not_checked", "seen")
    post["seen"] = True
    weibo = {**post, "posts": [{"account_id": accounts["weibo"]["id"], "title": "渡口"}]}
    half = client.post(url, json=weibo).json()["items"][0]["id"]
    with SessionLocal() as db:  # 电脑领走做到一半断了，发没发出去说不准
        db.get(JobModel, half).attempt_id = "a1"
        db.commit()
    end(half, "failed", "断开了")
    asked = client.post(url, json=weibo).json()["detail"]
    assert (asked["code"], asked["agree"]) == ("maybe_sent", "again")
    sent =client.post(url, json={**post, "schedule": later, "cover_id": cover}).json()["items"][0]
    assert (sent["params"]["tags"], sent["params"]["schedule"], sent["input_assets"]) == ("悬疑,短剧", later.replace("T", " "), [film, cover])
    assert client.post(url, json=post).json()["detail"]["code"] == "already_sent"
    end(sent["id"], "failed", "Douyin cookie is missing or expired")
    assert next(a for a in client.get(url).json()["accounts"] if a["platform"] == "douyin")["state"] == "expired"
    client.delete(f"{url}/accounts/{accounts['douyin']['id']}")
    assert last("forget").params["account"] == accounts["douyin"]["id"] and len(client.get(url).json()["accounts"]) == 1


def test_continuity_goes_with_every_take(client, monkeypatch):
    """场记：AI 记下的状态跟着每次出片走；用户定的不被覆盖；改过会提醒重拍；参考图超量先说；时长对不齐不收。"""
    from narralume_controller import production
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel
    from narralume_controller.routers import continuity

    pid = client.post("/api/v1/projects", json={"title": "渡口", "settings": {"duration_seconds": 10}}).json()["id"]
    url, asked, answers = f"/api/v1/projects/{pid}", [], {}
    monkeypatch.setattr(continuity, "ask_ai", lambda name, context, *a, **k: asked.append(context) or answers[name])
    assert client.post(f"{url}/continuity", json={}).json()["detail"]["code"] == "no_shots"
    for title in ("靠岸", "离岸"):
        client.post(f"{url}/commands", json={"command": "add_shot", "payload": {"title": title, "prompt": f"船夫{title}"}})

    def state(now, **more):
        return {"who": "船夫", "kind": "服装", "now": now, "since": 1, "why": "", **more}

    answers["continuity"] = {
        "shots": [{"number": n, "states": [state("灰蓑衣")]} for n in (1, 2)],
        "locks": [{"name": "船夫", "phrase": "grey straw rain cape", "shots": [1]}],
        "conflicts": [{"number": 2, "what": "蓑衣没了", "prompt": "船夫穿着蓑衣离岸"}],
    }
    now = client.post(f"{url}/continuity", json={}).json()
    first, second = now["shots"]
    assert [c["shot_id"] for c in now["conflicts"]] == [second["id"]] and second["states"] == [state("灰蓑衣")]

    def spec(shot_id):
        with SessionLocal() as db:
            return production.shot_job(db.get(ProjectModel, pid), db.get(ShotModel, shot_id))["params"]

    sent = spec(first["id"])
    assert "灰蓑衣" in sent["prompt"] and "grey straw rain cape" in sent["prompt"] and sent["made_from"]["states"] == [{"who": "船夫", "kind": "服装", "now": "灰蓑衣"}]
    assert "grey straw rain cape" not in spec(second["id"])["prompt"]  # 哪条用在哪个镜头照 AI 说的来
    with SessionLocal() as db:  # 当它照这份拍过一版
        job = JobModel(project_id=pid, kind="video.generate", params=sent, state="succeeded", idempotency_key=f"seen:{first['id']}")
        db.add(job)
        db.flush()
        take = TakeModel(shot_id=first["id"], job_id=job.id)
        db.add(take)
        db.flush()
        db.get(ShotModel, first["id"]).selected_take_id = take.id
        db.commit()
    assert client.get(f"{url}/out-of-date").json()["items"] == []

    states = f"{url}/shots/{first['id']}/states"
    assert client.put(states, json={"states": [state("蓑衣", kind="没有这类")]}).status_code == 422
    client.put(states, json={"states": [state("黑斗篷")]})
    assert client.get(f"{url}/out-of-date").json()["items"][0]["why"] == ["前后要接上的状态改过"]
    again = client.post(f"{url}/continuity", json={}).json()
    assert asked[-1]["shots"][0]["states"][0]["mine"] and again["shots"][0]["states"] == [state("黑斗篷", mine=True)]
    client.post(f"{url}/commands", json={"command": "update_shot", "payload": {"shot_id": second["id"], "prompt": "船夫穿着蓑衣离岸"}})
    assert client.get(f"{url}/continuity").json()["conflicts"] == []

    # 参考图放多了先说清，不悄悄丢
    model = production.load_config("platform.json")["video_models"]["with_references"]
    most = client.get("/api/v1/platform/options").json()["most_pictures"]
    assert most == production.most_pictures(model)
    with SessionLocal() as db:
        pictures = [AssetModel(sha256=f"{i:064d}", mime="image/png") for i in range(most + 1)]
        db.add_all(pictures)
        db.flush()
        shot = db.get(ShotModel, second["id"])
        shot.camera = {**shot.camera, "references": [p.id for p in pictures]}
        db.commit()
    with pytest.raises(HTTPException) as refused:
        spec(second["id"])
    assert refused.value.detail["code"] == "too_many_references"

    # 时长：总数正好才收，锁着的不许动
    with SessionLocal() as db:
        target = 10 * production.project_fps(db.get(ProjectModel, pid))
    answers["fit_length"] = {"say": "太短了", "shots": [{"number": 1, "frames": 1, "why": ""}, {"number": 2, "frames": 1, "why": ""}]}
    assert client.post(f"{url}/fit", json={}).json()["detail"]["message"] == "太短了"
    answers["fit_length"]["shots"][1]["frames"] = int(target) - 1
    plan = client.post(f"{url}/fit", json={}).json()
    assert plan["target"] == target == sum(s["frames"] for s in plan["shots"])
    client.post(f"{url}/commands", json={"command": "update_shot", "payload": {"shot_id": first["id"], "locked": True}})
    assert client.post(f"{url}/fit", json={}).status_code == 409


def test_clips_and_style_go_with_every_take(client, tmp_path):
    """照着片段拍：真截出那几秒，出片时一起交、改了会提醒；风格包每次记版本。"""
    from narralume_controller import production
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel

    def made(name: str, source: str, *more: str) -> str:
        file = tmp_path / name
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", NAMES[source], *more, str(file)], check=True)
        return _upload(client, file)["id"]

    video = made("舞.mp4", "small_film")
    picture = made("图.png", "small_picture", "-frames:v", "1")
    pid = client.post("/api/v1/projects", json={"title": "跳舞"}).json()["id"]
    url = f"/api/v1/projects/{pid}"
    shot = client.post(f"{url}/commands", json={"command": "add_shot", "payload": {"title": "起舞", "prompt": "她起舞"}}).json()["project"]["shots"][0]["id"]
    rule, clips = client.get("/api/v1/platform/options").json()["clip_rule"], f"{url}/shots/{shot}/clips"
    assert client.post(clips, json={"asset_id": picture, "start": 0, "end": rule["least"]}).status_code == 422
    assert client.post(clips, json={"asset_id": video, "start": 0, "end": rule["least"] / 2}).status_code == 422
    kept = client.post(clips, json={"asset_id": video, "start": 1, "end": 1 + rule["least"]}).json()["clips"]
    assert (kept[0]["source"], kept[0]["from"], kept[0]["to"]) == (video, 1, 1 + rule["least"])

    def spec():
        with SessionLocal() as db:
            return production.shot_job(db.get(ProjectModel, pid), db.get(ShotModel, shot))

    with pytest.raises(HTTPException) as refused:
        spec()
    assert refused.value.detail["code"] == "clips_not_ready"  # 还没挂参考图
    with SessionLocal() as db:
        project, row = db.get(ProjectModel, pid), db.get(ShotModel, shot)
        style = production.director().styles()[0]
        project.settings = {**project.settings, "style_skill": style["id"]}
        row.camera = {**row.camera, "references": [picture]}
        db.commit()
        cut = db.get(AssetModel, kept[0]["asset"])
        rate = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v", "-show_entries", "stream=r_frame_rate,duration", "-of", "csv=p=0", str(production.vault().object_path(cut.sha256))], capture_output=True, text=True, check=True).stdout.strip().split(",")
    assert rate[0] == f"{rule['fps']}/1" and round(float(rate[1])) == rule["least"]
    sent = spec()
    assert sent["model_ids"] == [production.load_config("platform.json")["video_models"]["with_clips"]] and sent["asset_ids"][-1] == kept[0]["asset"]
    assert "<Video 1>" in sent["params"]["prompt"] and sent["params"]["made_from"]["style"] == {"id": style["id"], "version": style["version"]}
    with SessionLocal() as db:  # 当它照这份拍过一版
        job = JobModel(project_id=pid, kind="video.generate", params=sent["params"], state="succeeded", idempotency_key=f"seen:{shot}")
        db.add(job)
        db.flush()
        take = TakeModel(shot_id=shot, job_id=job.id)
        db.add(take)
        db.flush()
        db.get(ShotModel, shot).selected_take_id = take.id
        db.commit()
    assert client.get(f"{url}/out-of-date").json()["items"] == []
    assert client.delete(f"{clips}/{kept[0]['asset']}").json()["clips"] == []
    assert client.get(f"{url}/out-of-date").json()["items"][0]["why"] == ["照着拍的片段改过"]


def test_film_goes_out_in_other_languages_and_shapes(client, tmp_path, monkeypatch):
    """成片配字幕：没听出台词不做；翻译在任务里做，没译全写明原因、能重来；几个画幅用同一份译文；用登记的命令真出文件。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller.db import SessionLocal
    from narralume_controller.helpers import load_config
    from narralume_controller.models import JobModel, ProjectModel
    from narralume_controller.routers import touchup

    ffmpeg = str(find_ffmpeg_binary("ffmpeg"))
    raw = tmp_path / "film.mp4"
    subprocess.run([ffmpeg, "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=2:size=320x180:rate=24", "-f", "lavfi", "-i", "sine=duration=2", str(raw)], check=True)
    pid = client.post("/api/v1/projects", json={"title": "渡口"}).json()["id"]
    ask, url = {"project_id": pid, "language": "英语", "aspects": [NAMES["wide"], NAMES["tall"]]}, "/api/v1/touchup/subtitled"
    assert client.post(url, json=ask).json()["detail"]["code"] == "no_film"
    film = _upload(client, raw)["id"]
    with SessionLocal() as db:
        project = db.get(ProjectModel, pid)
        project.settings = {**project.settings, "film": {"asset_id": film}}
        db.commit()
    assert client.post(url, json=ask).json()["detail"]["code"] == "no_words"
    monkeypatch.setattr(touchup, "_lines", lambda db, asset_id: (None, [{"start": 0.0, "end": 1.0, "text": "到了", "words": []}]))
    assert client.post(url, json={**ask, "language": "没有这种"}).json()["detail"]["code"] == "unknown_choice"

    asked, answer = [], {"lines": []}
    monkeypatch.setattr(touchup, "ask_ai", lambda name, *a, **k: asked.append(k["language"]) or answer)

    def until(ids: list[str], fine) -> list[JobModel]:
        for _ in range(60):
            with SessionLocal() as db:
                rows = [db.get(JobModel, i) for i in ids]
                if all(fine(r) for r in rows):
                    return rows
            time.sleep(0.5)
        raise AssertionError([(r.state, r.wait_reason) for r in rows])

    ids = [j["id"] for j in client.post(url, json=ask).json()["items"]]
    assert all("还有台词没有译文" in r.wait_reason for r in until(ids, lambda r: r.state == "failed")) and asked == ["英语"]
    answer = {"lines": [{"n": 1, "text": "We are here"}]}
    assert client.post(f"/api/v1/jobs/{ids[0]}/retry", json={}).status_code == 200
    until(ids[:1], lambda r: "srt" in r.params)
    asked.clear()
    ids = [j["id"] for j in client.post(url, json=ask).json()["items"]]
    rows = until(ids, lambda r: "srt" in r.params)
    assert asked == ["英语"] and rows[0].params["srt"] == rows[1].params["srt"] and [r.params["aspect"] for r in rows] == ask["aspects"]

    how, params, out = load_config("render.json")["subtitle_versions"], rows[1].params, tmp_path / "out"
    out.mkdir()
    (out / "subtitles.srt").write_text(params["srt"], encoding="utf-8")
    subprocess.run([ffmpeg, *(a.format(**params, input=raw, out=out.as_posix()) for a in load_config("tools.json")["capabilities"][how["capability"]][0]["command"][1:])], check=True)
    said = subprocess.run([ffmpeg, "-hide_banner", "-i", str(out / "film.mp4")], capture_output=True, text=True, encoding="utf-8").stderr
    assert f"{params['width']}x{params['height']}" in said and "mov_text" in said and "Audio: aac" in said
    for i in ids:
        client.post(f"/api/v1/jobs/{i}/cancel", json={})


def test_shots_are_checked_and_better_take_wins(client, tmp_path):
    """出片后自动查黑屏、卡住、突然跳切、太短；坏的一版会被好的一版换下，用户自己定的不换；没过的请用户看。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller import quality
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import AssetModel, JobModel, ShotModel, TakeModel

    black = "lavfi.black_start=0\nlavfi.black_end=1.2\nlavfi.freezedetect.freeze_start=3.2\n"
    found = {c["id"]: c for c in quality.look({"video.txt": black + "lavfi.scd.time=2.5\n"}, 6.0, 10.0, True)}
    assert [k for k, c in found.items() if not c["ok"]] == ["black", "freeze", "silence", "jump", "short"] and found["freeze"]["detail"] == "第 3.2 秒起，2.8 秒"
    assert all(c["ok"] for c in quality.look({"video.txt": "lavfi.scd.mafd=0.1\n", "audio.txt": "lavfi.silence_start=1\nlavfi.silence_end=2\n"}, 6.0, 6.0, True))
    assert [c["id"] for c in quality.look({"video.txt": black}, 60.0, None, False, film=True) if not c["ok"]] == ["freeze", "mute"]  # 整片尺度宽，但不能从头到尾没声音
    dumb = TakeModel(scores=quality.look({"video.txt": ""}, 6.0, 6.0, True))
    assert quality.passed(dumb) and quality.unspoken(dumb)  # 没声音不重拍，去配音

    project = client.post("/api/v1/projects", json={"title": "质检", "prompt": "x"}).json()["id"]
    shot = client.post(f"/api/v1/projects/{project}/commands", json={"command": "add_shot", "payload": {"title": "一", "prompt": "雾"}}).json()
    shot_id = client.get(f"/api/v1/projects/{project}/shots").json()["items"][0]["id"]
    assert shot
    raw = tmp_path / "take.mp4"
    subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-f", "lavfi", "-i", "testsrc=duration=3:size=320x180:rate=24", str(raw)], check=True)
    video, bad, good = _upload(client, raw)["id"], tmp_path / "b" / "video.txt", tmp_path / "g" / "video.txt"
    for f, text in ((bad, black), (good, "lavfi.scd.mafd=0.1\n")):
        f.parent.mkdir()
        f.write_text(text, encoding="utf-8")

    def checked(report: Path) -> str:
        """出一版，再把检查结果交回来。"""
        written = _upload(client, report)["id"]
        with SessionLocal() as db:
            made = JobModel(project_id=project, kind="video.generate", idempotency_key=uuid.uuid4().hex, params={"shot_id": shot_id}, input_assets=[], outputs=[video], state="succeeded")
            db.add(made)
            db.flush()
            take = TakeModel(shot_id=shot_id, job_id=made.id, output_asset_ids=[video])
            db.add(take)
            db.flush()
            s = db.get(ShotModel, shot_id)
            s.selected_take_id = s.selected_take_id or take.id
            check = quality.after(db, made)[0]
            check.outputs = [written]
            quality.after(db, check)
            db.commit()
            assert check.outputs == [] and db.get(AssetModel, written) is None  # 检查记录不混进素材库
            return take.id

    first = checked(bad)
    ask = client.get(f"/api/v1/projects/{project}/activity").json()["attention"]
    assert ask[0]["kind"] == "check" and "画面黑掉（第 0.0 秒起，1.2 秒）" in ask[0]["reason"]
    second = checked(good)
    takes = {t["id"]: t for t in client.get(f"/api/v1/projects/{project}/shots/{shot_id}/takes").json()["items"]}
    assert takes[second]["selected"] and takes[second]["passed"] and takes[first]["passed"] is False
    assert not client.get(f"/api/v1/projects/{project}/activity").json()["attention"]
    client.post(f"/api/v1/projects/{project}/shots/{shot_id}/select", json={"take_id": first})
    checked(good)
    assert next(t for t in client.get(f"/api/v1/projects/{project}/shots/{shot_id}/takes").json()["items"] if t["id"] == first)["selected"]


def test_sound_desk(client, tmp_path):
    """声音：角色定声音要说明来源；对白照角色声音念、太长稍微加快、标出超出；音乐在说话时让路；剪过的时间线只换声音。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller import production, sound
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel, ProjectModel, ShotModel

    def tone(seconds: float) -> str:
        f = tmp_path / f"{seconds}.wav"
        subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", "-f", "lavfi", "-i", f"sine=duration={seconds}", str(f)], check=True)
        return _upload(client, f)["id"]

    def finish(job_id: str, asset: str) -> None:
        with SessionLocal() as db:
            job = db.get(JobModel, job_id)
            job.outputs, job.state = [asset], "succeeded"
            sound.on_job_done(db, job)
            db.commit()

    pid = client.post("/api/v1/projects", json={"title": "声音", "prompt": "x"}).json()["id"]
    url = f"/api/v1/projects/{pid}/sound"
    for title in ("一", "二"):
        client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": title, "prompt": "雾", "duration_frames": 96}})
    one, two = [s["id"] for s in client.get(f"/api/v1/projects/{pid}/shots").json()["items"]]
    assert client.put(f"{url}/lines", json={"shot_id": one, "index": 0, "text": "上船喽", "who": "老周", "how": "扯着嗓子", "at": 1, "seconds": 2}).json()["lines"] == 1
    client.put(f"{url}/lines", json={"shot_id": two, "index": 0, "text": "等等我", "who": "胡二爷", "at": 0, "seconds": 3})

    voice = tone(5)
    assert client.post(f"{url}/voices", json={"who": "老周", "asset_id": voice}).json()["detail"]["code"] == "need_consent"
    client.post(f"{url}/voices", json={"who": "老周", "asset_id": voice, "consent": "mine"})
    client.post(f"{url}/voices", json={"who": "胡二爷", "say": "中年男声，热络"})
    jobs = client.post(f"{url}/speak", json={}).json()["items"]
    assert [(j["input_assets"], j["params"]["control"]) for j in jobs] == [([voice], "扯着嗓子"), ([], "中年男声，热络")]
    assert client.get(url).json()["people"][0]["consent"]["kind"] == "mine" and client.get(url).json()["shots"][0]["lines"][0]["job"]

    finish(jobs[0]["id"], tone(2.4))
    finish(jobs[1]["id"], tone(6))
    song = client.post(f"{url}/music", json={"text": "slow piano, 70 bpm, instrumental"}).json()["items"][0]
    assert song["params"]["duration_s"] == 10
    finish(song["id"], tone(12))
    desk = client.get(url).json()
    assert [x["lines"][0]["over"] for x in desk["shots"]] == [0, 0.8] and desk["shots"][0]["own_sound"] == "off"
    tracks = {t["id"]: t for t in client.get(f"/api/v1/projects/{pid}/timeline").json()["tracks"]}
    first, second = tracks["A1"]["clips"]
    assert (first["timeline_start_frame"], first["speed"]["num"], first["timeline_duration_frames"]) == (24, 1200, 48) and second["speed"]["num"] == 1250
    assert tracks["A2"]["clips"][0]["duck"] and tracks["A2"]["clips"][0]["timeline_duration_frames"] == 192 and tracks["V1"]["clips"][0]["volume_db"] == -60

    with SessionLocal() as db:  # 剪过：第一个镜头挪到第 100 帧，配音跟着它走
        project = db.get(ProjectModel, pid)
        data = json.loads(json.dumps(project.timeline_data)) | {"edited": True}
        next(t for t in data["tracks"] if t["id"] == "V1")["clips"][0]["timeline_start_frame"] = 100
        project.timeline_data = data
        db.commit()
    client.put(f"{url}/lines", json={"shot_id": one, "index": 0, "text": "上船", "who": "老周"})
    finish(client.post(f"{url}/speak", json={}).json()["items"][0]["id"], tone(1))
    tracks = {t["id"]: t for t in client.get(f"/api/v1/projects/{pid}/timeline").json()["tracks"]}
    assert next(c for c in tracks["A1"]["clips"] if c["shot_id"] == one)["timeline_start_frame"] == 124
    client.delete(f"{url}/music")
    assert not next(t for t in client.get(f"/api/v1/projects/{pid}/timeline").json()["tracks"] if t["id"] == "A2")["clips"]

    # 对口型：没视频先出片；几句混成和画面一样长的一条；做好就换上，换了配音要重新对
    assert client.post(f"{url}/lips", json={"shot_ids": [one]}).json()["detail"]["code"] == "no_film"
    film = tmp_path / "film.mp4"
    subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=4:s=64x64:r=24", str(film)], check=True)
    client.post(f"/api/v1/projects/{pid}/shots/{one}/media", json={"asset_id": _upload(client, film)["id"]})
    job = client.post(f"{url}/lips", json={"shot_ids": [one]}).json()["items"][0]
    said = next(a for a in client.get(f"/api/v1/assets?project_id={pid}").json()["items"] if a["id"] == job["input_assets"][1])
    assert abs(said["media_info"]["duration_s"] - 4) < 0.05
    film2 = tmp_path / "film2.mp4"
    subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=d=4:s=64x64:r=24", str(film2)], check=True)
    made = _upload(client, film2)["id"]
    finish(job["id"], made)
    now = client.get(url).json()["shots"][0]
    assert now["lips"] and made in now["preview_url"] and now["own_sound"] == "off"
    finish(client.post(f"{url}/speak", json={"items": [[one, 0]]}).json()["items"][0]["id"], tone(1.5))
    assert not client.get(url).json()["shots"][0]["lips"]

    # 自己的素材里有人说话：听出来就成了这个镜头的对白和字幕
    client.put(f"{url}/lines", json={"shot_id": one, "index": 0, "text": ""})
    heard = tmp_path / "said.json"
    heard.write_text(json.dumps({"segments": [{"start": 0.5, "end": 1.8, "text": " 船到了 "}, {"start": 9, "end": 10, "text": "超出镜头"}]}), encoding="utf-8")
    finish(client.post(f"{url}/hear", json={"shot_id": one}).json()["items"][0]["id"], _upload(client, heard)["id"])
    assert [(x["text"], x["at"]) for x in client.get(url).json()["shots"][0]["lines"]] == [("船到了", 0.5)]

    with SessionLocal() as db:  # 有设定图的镜头出片，带上角色的声音样本，提示词写明是谁
        shot, project = db.get(ShotModel, one), db.get(ProjectModel, pid)
        project.script_data = {"sheets": {"老周": {"kind": "character", "prompt": "x", "asset_id": "图"}}}
        shot.camera = {**(shot.camera or {}), "references": ["老周"]}
        shot.sound_cues = [{"at": 0, "seconds": 1, "text": "上船", "who": "老周"}]
        spec = production.shot_job(project, shot)
        assert spec["asset_ids"] == ["图", voice] and "<Audio 1> is the voice reference of (S1)" in spec["params"]["prompt"]


def test_cast_studio(client: TestClient, tmp_path, monkeypatch):
    """造型室：说一句话设计角色，挑一张候选，其余角度照着它画，配好声音请进片子；方法库的检查和版本判断都是真跑。"""
    from adapters.ai_director import Director

    template = subprocess.run(["node", str(REPO_ROOT / "vendor/shuohao-skills/skills/character-refs/scripts/character-refs.mjs"), "intake-template"], capture_output=True, encoding="utf-8", check=True).stdout
    intake = {**json.loads(template), "name": "沈知微", "voice": "年轻女声，清冷，语速偏慢"}
    said = [json.dumps({**intake, "face": {**intake["face"], "en": "anime style face"}}, ensure_ascii=False), json.dumps(intake, ensure_ascii=False)]
    asked = []

    def answer(self, prompt, cwd, stop=None, title="", model="", pictures=None, **__):
        asked.append(prompt)
        return said[len(asked) - 1]

    monkeypatch.setattr(Director, "_ask", answer)
    assert client.post("/api/v1/cast", json={"kind": "scene"}).status_code == 422
    looks = client.get("/api/v1/cast/options").json()["looks"]
    assert [x["id"] for x in looks][:2] == ["realistic-photo", "anime"] and len(looks) > 2
    item = client.post("/api/v1/cast", json={"kind": "character", "description": "民国女学生，抱着旧皮箱"}).json()
    item = client.post(f"/api/v1/cast/{item['id']}/design", json={}).json()
    assert item["name"] == "沈知微" and len(asked) == 2 and "画风词" in asked[1] and item["voice"]["say"].startswith("年轻女声")
    assert item["facts"][0]["text"].startswith("19 岁") and [v["view"] for v in item["views"]][:4] == ["front-full", "face-front", "side-full", "back-full"]

    headers = _pair(client, "w-cast")
    client.post("/api/v1/workers/register", json={"worker_id": "w-cast", "hardware": {"pool": "aux_cuda", "gpu_uuid": "GPU-CAST", "gpu_name": "RTX 3060", "vram_bytes": 12 << 30}}, headers=headers)
    for task in ("image.generate", "image.edit", "audio.tts"):
        q = {"device_uuid": "GPU-CAST", "pool": "aux_cuda", "task_type": task, "model_lock": "default", "evidence_hash": "0" * 64}
        assert client.post("/api/v3/cluster/qualifications", json=q, headers=headers).status_code == 200

    def finish(kind: str, name: str) -> None:
        for n, job in enumerate(j for j in client.get(f"/api/v1/cast/{item['id']}").json()["jobs"] if j["kind"] == kind and j["state"] != "failed"):
            file = tmp_path / f"{name}{n}.{'wav' if kind == 'audio.tts' else 'png'}"
            source = "sine=d=1" if kind == "audio.tts" else f"color=white:s={job['params']['width']}x{job['params']['height']}:r=1:d=1,drawbox=x=300:y=300:w={100 + n}:h=100"
            subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", source, *([] if kind == "audio.tts" else ["-frames:v", "1"]), str(file)], check=True)
            _do_job(client, headers, job["id"], [file], "w-cast")

    path = f"/api/v1/cast/{item['id']}"
    assert client.post(f"{path}/draw", json={"view": "face-front"}).status_code == 409
    jobs = client.post(f"{path}/draw", json={"view": "front-full"}).json()["jobs"]
    assert len(jobs) == 4 and len({j["params"]["seed"] for j in jobs}) == 4 and "straight and faces the camera" in jobs[0]["params"]["prompt"]
    finish("image.generate", "候选")
    front = client.get(path).json()["views"][0]
    assert len(front["all"]) == 4 and front["current"] is None
    drawn = client.post(f"{path}/pick", json={"view": "front-full", "asset_id": front["all"][1]}).json()
    chosen = drawn["views"][0]["current"]
    assert {j["params"]["cast"]["view"] for j in drawn["jobs"]} == {"face-front", "side-full", "back-full"} and all(j["input_assets"] == [chosen] for j in drawn["jobs"])
    finish("image.edit", "角度")
    views = client.get(path).json()["views"]
    assert all(v["current"] and not v["stale"] for v in views[:4])

    client.post(f"{path}/speak", json={"say": "年轻女声，清冷"})
    finish("audio.tts", "声音")
    voice = client.get(path).json()["voice"]["current"]
    film = client.post("/api/v1/projects", json={"title": "请人来演", "prompt": "渡口"}).json()["id"]
    assert client.post(f"/api/v1/projects/{film}/cast", json={"cast_id": item["id"]}).json()["sheets"]["沈知微"]["asset_id"] == chosen
    role = next(c for c in client.get(f"/api/v1/characters?project_id={film}").json()["items"])
    assert role["voice_profile"]["asset_id"] == voice and len(role["ref_asset_ids"]) == 4

    # 换一张正面，照旧正面画的几张自己会说对不上了
    again = client.post(f"{path}/pick", json={"view": "front-full", "asset_id": front["all"][0]}).json()
    assert all(v["stale"] for v in again["views"][1:4])
    assert client.delete(path).json() == {"deleted": item["id"]} and client.get(path).status_code == 404


def test_each_stage_keeps_its_own_toolbox(client: TestClient, monkeypatch, tmp_path):
    """每个环节各存各的：提示词有版本能恢复，技能能传，工作流由显卡电脑认过才能用，片子可以单独设置。"""
    from sqlalchemy import update

    from adapters.ai_director import Director
    from narralume_controller import db, production
    from narralume_controller.helpers import load_config
    from narralume_controller.models import WorkerModel

    box, film = "/api/v1/toolbox", client.post("/api/v1/projects", json={"title": "工具箱", "prompt": "灯塔"}).json()["id"]
    stages = {s["id"]: s for g in client.get(box).json()["groups"] for s in g["stages"]}
    cfg_stages = [s for g in load_config("toolbox.json")["groups"] for s in g["stages"]]
    director_cfg = load_config("director.json")
    expected_ids = {s["id"] for s in cfg_stages}
    assert set(stages) == expected_ids and len(stages) >= 39
    for spec in cfg_stages:
        if "path" in spec:
            node = director_cfg
            for part in spec["path"].split("."):
                node = node[part]
            assert isinstance(node, dict) and "prompt" in node
    assert stages["storyboard"]["kinds"] == ["model", "prompt", "skill"] and stages["video.generate"]["kinds"] == ["model", "prompt", "workflow", "lora"]

    # 提示词：漏了系统要填的位置不收；改动另存一版，旧版能恢复
    tip = client.get(f"{box}/stages/tip").json()
    assert "{context}" in tip["builtin"]["prompt"] and tip["builtin"]["skills"][0]["body"]
    assert client.post(f"{box}/stages/tip/items", json={"kind": "prompt", "name": "短", "body": "随便写"}).status_code == 422
    mine = client.post(f"{box}/stages/tip/items", json={"kind": "prompt", "name": "狠一点", "body": "狠狠改：{message}{context}"}).json()
    mine = client.put(f"{box}/items/{mine['id']}", json={"body": "再狠一点：{message}{context}"}).json()
    assert [h["note"] for h in mine["history"]] == ["新建", "改了内容"] and client.post(f"{box}/items/{mine['id']}/restore", json={"version": 0}).json()["body"].startswith("狠狠改")
    pack = client.get(f"{box}/items/{mine['id']}/export").content
    assert client.post(f"{box}/stages/assist/upload", files={"file": ("狠一点.json", pack)}).json()["detail"]["code"] == "other_stage"
    assert client.post(f"{box}/stages/tip/upload", files={"file": ("狠一点.json", pack)}).json()["name"] == "狠一点"

    # 技能包：说明文字全收，脚本不收；别的环节的东西选不上
    file = io.BytesIO()
    with zipfile.ZipFile(file, "w") as z:
        z.writestr("k/references/a.md", "第二篇")
        z.writestr("k/SKILL.md", "第一篇")
        z.writestr("k/run.py", "print(1)")
    skill = client.post(f"{box}/stages/tip/upload?kind=skill", files={"file": ("镜头语言.zip", file.getvalue())}).json()
    assert skill["body"].index("第一篇") < skill["body"].index("第二篇") and "print" not in skill["body"]
    assert client.put(f"{box}/stages/assist/choice", json={"skills": [skill["id"]]}).status_code == 422

    # 只给这部片子换：导演真的用上了，别的片子不受影响
    client.put(f"{box}/stages/tip/choice", json={"project_id": film, "prompt": mine["id"], "skills": [skill["id"]], "only_mine": True, "model": "sonnet"})
    asked = production.director(project_id=film)
    said = asked.question("tip", {"a": "{message}"}, "换个机位")
    assert "狠狠改：换个机位" in said and "第一篇" in said and '"{message}"' in said and "【方法 " not in said and asked.cfg["tip"]["model"] == "sonnet"
    assert "狠狠改" not in production.director().question("tip", {}, "x")
    assert client.put(f"{box}/stages/tip/choice", json={"project_id": film, "follow": True}).json()["own"] is False
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, cwd, *_, **__: json.dumps({"text": "改好：{message}{context}", "why": "更直接"}, ensure_ascii=False))
    assert client.post(f"{box}/stages/tip/polish", json={"body": "原文{message}", "want": "直接点"}).json()["why"] == "更直接"

    # 工作流：先存着，显卡电脑认过才能选；做任务时绑定那一版
    assert client.post(f"{box}/stages/image.generate/upload", files={"file": ("接口.json", b'{"3": {}}')}).status_code == 422
    with db.SessionLocal() as s:  # 前面检查里登记过的电脑都算离线
        s.execute(update(WorkerModel).values(last_seen=datetime(2020, 1, 1, tzinfo=timezone.utc)))
        s.commit()
    flow = client.post(f"{box}/stages/image.generate/upload", files={"file": ("我的出图.json", b'{"nodes": [{"id": 6}]}')}).json()
    assert client.put(f"{box}/stages/image.generate/choice", json={"workflow": flow["id"]}).json()["detail"]["code"] == "not_checked"
    assert client.post(f"{box}/items/{flow['id']}/recognize").status_code == 409
    headers = _pair(client, "w-box")
    client.post("/api/v1/workers/register", json={"worker_id": "w-box", "hardware": {"pool": "aux_cuda", "gpu_uuid": "GPU-BOX", "gpu_name": "RTX 3060", "vram_bytes": 12 << 30}}, headers=headers)
    assert client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-BOX", "pool": "aux_cuda", "task_type": "image.generate", "model_lock": "default", "evidence_hash": "0" * 64}, headers=headers).status_code == 200
    client.post(f"{box}/items/{flow['id']}/recognize")
    check = next(j for j in client.get("/api/v1/jobs?project_id=toolbox").json()["items"] if j["kind"] == "workflow.check")
    lease = client.post("/api/v1/workers/w-box/lease", json={"job_id": check["id"]}, headers=headers).json()
    slot = lambda a, t, n, **m: {"address": a, "name": a.split(".")[1], "type": t, "node_type": n, "current_value": "", **m}  # noqa: E731
    slots = [slot("9.text", "STRING", "CLIPTextEncode", linked_from="8"), slot("6.text", "STRING", "CLIPTextEncode"), slot("7.text", "STRING", "CLIPTextEncode"), slot("3.seed", "INT", "KSampler"), slot("5.width", "INT", "EmptyLatentImage")]
    found = {"graph": lease["workflow"]["graph"], "slots": slots, "missing": [{"filename": "a.safetensors", "folder": "vae", "url": None}]}
    client.post(f"/api/v1/workers/w-box/jobs/{check['id']}/commit", json={"attempt_id": lease["attempt_id"], "fence": lease["fence"], "metrics": {"worker_id": "w-box", "found": found}}, headers=headers)
    flow = client.get(f"{box}/items/{flow['id']}").json()
    assert flow["fill"]["slots"] == {"prompt": "6.text", "negative_prompt": "7.text", "width": "5.width", "seed": "3.seed"} and flow["missing"][0]["folder"] == "vae"
    flow = client.put(f"{box}/items/{flow['id']}", json={"slots": {"prompt": "7.text", "seed": "3.seed"}}).json()
    assert flow["fill"]["slots"]["prompt"] == "7.text" and client.put(f"{box}/items/{flow['id']}", json={"slots": {"prompt": "99.text"}}).status_code == 422
    look = client.post(f"{box}/stages/image.generate/items", json={"kind": "prompt", "name": "胶片", "body": "{prompt}, 35mm film"}).json()
    client.put(f"{box}/stages/image.generate/choice", json={"workflow": flow["id"], "prompt": look["id"]})
    job = client.post("/api/v1/jobs", json={"project_id": film, "capability": "image.generate", "params": {"prompt": "灯塔"}}).json()
    assert job["params"]["prompt"] == "灯塔, 35mm film" and job["params"]["original_prompt"] == "灯塔"
    sent = client.post("/api/v1/workers/w-box/lease", json={"job_id": job["id"]}, headers=headers).json()["workflow"]
    assert sent["graph"] == {"nodes": [{"id": 6}]} and sent["slots"]["prompt"] == "7.text"
    client.put(f"{box}/stages/image.generate/choice", json={})
    assert client.delete(f"{box}/items/{flow['id']}").status_code == 200


def test_project_wall_and_search(client: TestClient):
    """项目墙：整部复制互不影响，回收站能拿回来，彻底删只在回收站里做；一处搜到项目、镜头和素材。"""
    a = client.post("/api/v1/projects", json={"title": "潮汐信", "prompt": "守塔人"}).json()
    made = client.post(f"/api/v1/projects/{a['id']}/commands", json={"command": "add_shot", "payload": {"title": "礁石远景", "prompt": "浪"}}).json()["project"]
    copy = client.post(f"/api/v1/projects/{a['id']}/duplicate").json()
    assert copy["title"] == "潮汐信（副本）" and copy["shots"][0]["title"] == "礁石远景" and copy["shots"][0]["id"] != made["shots"][0]["id"]
    clip = next(t for t in copy["timeline_data"]["tracks"] if t["id"] == "V1")["clips"][0]
    assert clip["shot_id"] == copy["shots"][0]["id"]
    found = client.get("/api/v1/search?q=礁石").json()
    assert {s["project"] for s in found["shots"]} == {"潮汐信", "潮汐信（副本）"}

    series = client.post("/api/v1/series", json={"title": "海边三部曲"}).json()["id"]
    assert client.post("/api/v1/projects/arrange", json={"project_ids": [a["id"], copy["id"]], "series_id": series}).json()["items"][0]["series_id"] == series
    assert client.delete(f"/api/v1/series/{series}").status_code == 200 and client.get(f"/api/v1/projects/{a['id']}").json()["series_id"] is None

    ids = [copy["id"]]
    assert client.post("/api/v1/projects/purge", json={"project_ids": ids}).status_code == 409
    client.post("/api/v1/projects/trash", json={"project_ids": ids})
    listed = lambda f="": {p["id"] for p in client.get(f"/api/v1/projects?filters={f}").json()["items"]}  # noqa: E731
    assert copy["id"] not in listed() and copy["id"] in listed("trash")
    assert len(client.get("/api/v1/search?q=礁石").json()["shots"]) == 1
    client.post("/api/v1/projects/trash", json={"project_ids": ids, "on": False})
    assert copy["id"] in listed()
    client.post("/api/v1/projects/trash", json={"project_ids": ids})
    assert client.post("/api/v1/projects/purge", json={"project_ids": ids}).status_code == 200
    assert client.get(f"/api/v1/projects/{copy['id']}").status_code == 404 and len(client.get(f"/api/v1/projects/{a['id']}").json()["shots"]) == 1


def test_make_things_without_a_project(client: TestClient):
    """工作台直接做：给了参考图就走改图，一次几份随机数各不相同，画幅换算成宽高。"""
    assert [k["id"] for k in client.get("/api/v1/make/options").json()["kinds"]] == ["image", "video", "keys", "talk", "voice", "music", "sfx", "cover", "condition", "inpaint", "keyframe", "replace_element"]
    jobs = client.post("/api/v1/make", json={"kind": "image", "text": "雨夜老街", "ratio": NAMES["tall"], "size": "高清", "count": 3, "negative": "文字"}).json()["items"]
    assert len({j["params"]["seed"] for j in jobs}) == 3 and jobs[0]["kind"] == "image.generate" and jobs[0]["params"]["height"] > jobs[0]["params"]["width"]
    assert client.post("/api/v1/make", json={"kind": "voice", "text": "你好", "say": "低沉"}).json()["items"][0]["params"]["control"] == "低沉"
    assert client.post("/api/v1/make", json={"kind": "video", "text": "跑", "count": 101}).status_code == 422
    assert client.post("/api/v1/make", json={"kind": "image", "text": "改", "asset_ids": ["没有"]}).status_code == 404
    assert len(client.get("/api/v1/make").json()["items"]) == 4


def test_made_things_can_be_traced_repeated_and_kept(client: TestClient, tmp_path: Path):
    """工作台做过的每一份：查得到怎么做的，能原样再做，能存成常用做法；当时用的东西没了就说清楚，不悄悄换。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller import db
    from narralume_controller.models import AssetModel, JobModel

    pics = []
    for i, c in enumerate(("red", "green", "blue", "white")):
        file = tmp_path / f"{i}.png"
        subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c={c}:s=64x{36 + 2 * i}", "-frames:v", "1", str(file)], check=True)
        pics.append(_upload(client, file)["id"])
    make = lambda **q: client.post("/api/v1/make", json=q)  # noqa: E731

    # 多图连片：每两张之间一段；少了多了都不收
    keys = make(kind="keys", text="往前推", ratio=NAMES["wide"], size="480p", length="短", asset_ids=pics).json()["items"][0]
    assert make(kind="keys", text="推", asset_ids=pics).json()["detail"]["message"] == "没有这一档长短"
    assert keys["model_ids"] == ["wan-keyframes"] and keys["params"]["length"] == 49 and keys["input_assets"] == pics
    assert make(kind="keys", text="推", asset_ids=pics[:1]).json()["detail"]["code"] == "need_more_files" and make(kind="keys", text="推", asset_ids=[*pics, *pics]).status_code == 422

    # 画风写进描述，原话另外留着；怎么做的都查得到，包括电脑报回来的校验值
    looks = client.get("/api/v1/make/options").json()["looks"]
    assert make(kind="image", text="灯塔", look="没有").status_code == 422
    client.put("/api/v1/toolbox/stages/image.generate/choice", json={"model": NAMES["qwen_image"]})
    job = make(kind="image", text="灯塔", look=looks[-1]["id"], size="高清").json()["items"][0]
    assert job["params"]["original_prompt"] == "灯塔" and job["params"]["prompt"].startswith("灯塔\n\n") and job["model_ids"] == [NAMES["qwen_image"]]
    with db.SessionLocal() as s:
        row = s.get(JobModel, job["id"])
        row.state, row.events = "succeeded", [*row.events, {"state": "succeeded", "metrics": {"engine": "comfyui:image_qwen_image", "model_used": NAMES["qwen_image_comfyui"], "worker_id": "w-1", "workflow_sha": "ab12", "models": {"q.safetensors": "cd34"}}}]
        s.commit()
    how = client.get(f"/api/v1/make/{job['id']}/how").json()
    rows = {r["name"]: r["value"] for r in how["rows"]}
    assert rows["描述"] == "灯塔" and rows["画风"] == looks[-1]["name"] and "Qwen Image" in rows["模型"] and rows["随机数"] == str(job["params"]["seed"])
    assert rows["工作流校验值"] == "ab12" and rows["模型文件 q.safetensors"] == "cd34" and rows["哪台电脑"] == "w-1"

    # 换了默认模型，原样再做和常用做法还是用当时那个
    kept = client.post("/api/v1/make/presets", json={"name": "我的灯塔", "asked": how["asked"]}).json()
    client.put("/api/v1/toolbox/stages/image.generate/choice", json={"model": NAMES["z_image"]})
    again = client.post(f"/api/v1/make/{job['id']}/again").json()
    assert again["id"] != job["id"] and again["model_ids"][0].startswith(NAMES["qwen_image"]) and again["params"]["seed"] == job["params"]["seed"]
    asked = next(p for p in client.get("/api/v1/make/presets").json()["items"] if p["id"] == kept["id"])["asked"]
    assert make(**asked).json()["items"][0]["model_ids"] == [NAMES["qwen_image"]] and make(kind="image", text="灯塔").json()["items"][0]["model_ids"] == [NAMES["z_image"]]

    # 当时的模型停用了、素材没了，直接说
    client.put("/api/v1/models/qwen-image", json={"on": False})
    assert "停用" in make(**asked).json()["detail"]["message"] and client.post(f"/api/v1/make/{job['id']}/again").json()["detail"]["code"] == "gone"
    client.put("/api/v1/models/qwen-image", json={"on": True})
    client.put("/api/v1/toolbox/stages/image.generate/choice", json={})
    with db.SessionLocal() as s:
        s.delete(s.get(AssetModel, pics[0]))
        s.commit()
    assert "参考素材" in make(**keys["params"]["asked"]).json()["detail"]["message"]
    assert client.post(f"/api/v1/make/{keys['id']}/again").json()["detail"]["code"] == "model_unrecorded"  # 电脑没报用了什么模型，不去猜
    with db.SessionLocal() as s:
        row = s.get(JobModel, keys["id"])
        row.params = {**row.params, "asked": {k: v for k, v in row.params["asked"].items() if k != "length"}}  # 以前做的没记每段长短
        row.state, row.events = "succeeded", [*row.events, {"state": "succeeded", "metrics": {"model_used": "wan-keyframes@comfyui"}}]
        s.commit()
    assert "参考素材" in client.post(f"/api/v1/make/{keys['id']}/again").json()["detail"]["message"]
    assert client.get(f"/api/v1/make/{keys['id']}/how").status_code == 200
    assert client.delete(f"/api/v1/toolbox/items/{kept['id']}").status_code == 200


def test_photo_talks_and_hum_becomes_a_song(client: TestClient, tmp_path):
    """口播：先配音，配好接着拿照片出片，长的换长口播模型；哼成歌要先给素材。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller import sound
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import JobModel

    def media(name: str, *args: str) -> str:
        subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-y", "-f", "lavfi", *args, str(tmp_path / name)], check=True)
        return _upload(client, tmp_path / name)["id"]

    for kind in ("talk", "cover"):
        assert client.post("/api/v1/make", json={"kind": kind, "text": "你好"}).json()["detail"]["code"] == "need_file"
    photo = media("脸.png", "-i", "testsrc=s=90x160", "-frames:v", "1")
    voice = client.post("/api/v1/make", json={"kind": "talk", "text": "大家好", "say": "亲切", "asset_ids": [photo]}).json()["items"][0]
    assert voice["kind"] == "audio.tts" and not voice["input_assets"]
    for seconds, model in ((3, NAMES["talk"]), (20, "longcat-avatar")):
        said = media(f"{seconds}.wav", "-i", f"sine=duration={seconds}")
        with SessionLocal() as db:
            job = db.get(JobModel, voice["id"])
            job.outputs = [said]
            film = sound.talk(db, job)[0]
            assert film.input_assets == [photo, said] and film.model_ids[0].startswith(model) and film.params["height"] > film.params["width"] and round(film.params["duration_s"]) == seconds
    song = client.post("/api/v1/make", json={"kind": "cover", "text": "民谣", "lyrics": "风吹过", "asset_ids": [said]}).json()["items"][0]
    assert song["kind"] == "audio.music" and song["model_ids"] == ["yue2-cover"]


def test_lips_are_only_pointed_out():
    """嘴型没跟上只提醒，不算不合格，不会为它自动重拍。"""
    from narralume_controller import quality
    from narralume_controller.models import TakeModel

    ok = {"id": "black", "name": "画面黑掉", "ok": True, "detail": ""}
    assert quality.passed(TakeModel(scores=[ok, {"id": "lips", "name": "嘴型", "ok": False, "soft": True, "detail": ""}])) is True
    assert quality.passed(TakeModel(scores=[{**ok, "ok": False}])) is False


def test_many_shots_at_once_and_undo(client: TestClient):
    """分镜板：插在中间、一批换场、一批删除，再退回上一版，镜头和顺序都回来。"""
    pid = client.post("/api/v1/projects", json={"title": "批量"}).json()["id"]

    def do(command: str, **payload):
        r = client.post(f"/api/v1/projects/{pid}/commands", json={"command": command, "payload": payload})
        assert r.status_code == 200, r.text
        return r.json()["project"]

    a, b = (do("add_shot", title=t)["shots"][-1]["id"] for t in "甲乙")
    shots = do("add_shot", title="丙", after=a, scene_id="scene-02")["shots"]
    assert [s["title"] for s in shots] == ["甲", "丙", "乙"] and [s["order"] for s in shots] == [1, 2, 3]
    assert {s["scene_id"] for s in do("update_shot", shot_ids=[a, b], scene_id="scene-09")["shots"] if s["id"] in (a, b)} == {"scene-09"}
    before = client.get(f"/api/v1/projects/{pid}").json()["current_revision"]
    assert [s["title"] for s in do("delete_shot", shot_ids=[a, b])["shots"]] == ["丙"]
    assert client.post(f"/api/v1/projects/{pid}/restore", json={"target_revision": before}).status_code == 200
    assert [s["title"] for s in client.get(f"/api/v1/projects/{pid}").json()["shots"]] == ["甲", "丙", "乙"]
    assert client.post(f"/api/v1/projects/{pid}/commands", json={"command": "delete_shot", "payload": {"shot_ids": ["没有"]}}).status_code == 404


def test_director_talk_item_by_item(client: TestClient, monkeypatch):
    """跟导演聊：AI 只给出想怎么改（这里用固定回答代替联网），逐条采用、拒绝、撤销都落到项目上，互不牵连。"""
    pid = client.post("/api/v1/projects", json={"title": "对话"}).json()["id"]
    for t in "甲乙丙":
        client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": t, "prompt": f"原来的{t}"}})

    def titles():
        return [s["title"] for s in client.get(f"/api/v1/projects/{pid}").json()["shots"]]

    asked = []
    answer = {
        "reply": "好，动三处。",
        "proposals": [],
        "changes": [
            {"do": "change", "shot": 2, "title": "乙改", "prompt": "新的乙", "seconds": 6, "why": "更紧凑"},
            {"do": "move", "shot": 3, "after": 0, "why": "先抑后扬"},
            {"do": "delete", "shot": 1, "why": "重复了"},
            {"do": "add", "after": 2, "title": "丁", "prompt": "远景", "seconds": 4, "why": "收尾"},
        ],
    }

    def consult(self, name, prompt, cwd):
        asked.append(prompt)
        return self.read_answer(name, json.dumps(answer, ensure_ascii=False))

    monkeypatch.setattr("adapters.ai_director.Director.consult", consult)
    client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_meta", "payload": {"settings": {"always": "全片不出现血", "depth": "deep"}}})
    sid = client.post("/api/v1/agent/sessions", json={"project_id": pid}).json()["id"]
    shot = client.get(f"/api/v1/projects/{pid}").json()["shots"][1]
    talk = client.post(f"/api/v1/agent/sessions/{sid}/messages", json={"text": "收紧一点 @乙", "mentions": [{"kind": "shot", "id": shot["id"], "name": "乙"}]}).json()
    assert "全片不出现血" in asked[0] and '"shot": 2' in asked[0]
    said = talk["messages"][-1]
    plan, items = said["plan_id"], said["changes"]
    assert items[0]["was"] == {"title": "乙", "prompt": "原来的乙", "seconds": items[0]["was"]["seconds"]} and [i["state"] for i in items] == ["pending"] * 4

    def do(n: int, action: str = "apply"):
        if action == "apply":
            return client.post(f"/api/v1/agent/plans/{plan}/apply", json={"approval_id": "测试", "option_id": items[n]["option_id"]})
        return client.post(f"/api/v1/agent/plans/{plan}/items/{items[n]['option_id']}/{action}")

    for n in range(4):
        assert do(n).status_code == 200, do(n).text
    assert titles() == ["丙", "乙改", "丁"]
    assert do(0).status_code == 409
    assert do(2, "undo").status_code == 200 and titles() == ["丙", "甲", "乙改", "丁"]  # 只有删掉的甲回来，别的改动还在
    assert do(0, "undo").status_code == 200 and "乙" in titles() and "丁" in titles()
    assert do(2, "reject").status_code == 200
    assert [i["state"] for i in client.get(f"/api/v1/agent/sessions/{sid}").json()["messages"][-1]["changes"]] == ["pending", "applied", "rejected", "applied"]
    # 锁着的不动；另开对话不影响旧的；选了直接改就马上落下去
    client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_shot", "payload": {"shot_id": shot["id"], "locked": True}})
    assert do(0).json()["detail"]["code"] == "locked"
    new = client.post("/api/v1/agent/sessions", json={"project_id": pid, "fresh": True}).json()
    assert new["id"] != sid and new["messages"] == []
    answer["changes"] = [{"do": "add", "after": 0, "title": "片头", "prompt": "黑场", "seconds": 2, "why": "定调"}]
    client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_meta", "payload": {"settings": {"assist_auto": True}}})
    assert client.post(f"/api/v1/agent/sessions/{new['id']}/messages", json={"text": "加个片头"}).json()["messages"][-1]["changes"][0]["state"] == "applied"
    assert titles()[0] == "片头"
    assert [s["title"] for s in client.get(f"/api/v1/agent/sessions?project_id={pid}").json()["items"]] == ["加个片头", "收紧一点 @乙"]
    assert client.delete(f"/api/v1/agent/sessions/{sid}").status_code == 200 and titles()[0] == "片头"


def test_touch_up_any_asset(client: TestClient, tmp_path: Path):
    """一键处理：每一项用的能力和模型都登记过；补全说法、按原片时长和画幅、接着最后一帧拍；从镜头上做就是新一版。"""
    clip = tmp_path / "片子.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=d=2:s=360x640:r=24", "-pix_fmt", "yuv420p", str(clip)], check=True)
    video = _upload(client, clip)["id"]

    flows, tools = (json.loads((REPO_ROOT / "config" / f).read_text(encoding="utf-8"))["capabilities"] for f in ("generation_workflows.json", "tools.json"))
    items = [t for g in client.get("/api/v1/touchup/options").json()["groups"] for t in g["items"]]
    for t in items:
        assert "model" not in t or any(e["model"] == t["model"] for e in flows[t["capability"]]), t["id"]
        assert t["capability"] in flows or t["capability"] in tools, t["id"]

    def do(tool: str, **body):
        return client.post("/api/v1/touchup", json={"id": tool, "asset_ids": [video], **body})

    erased = do("erase_video", text="背包的人", more="空雪坡").json()["items"][0]
    assert erased["kind"] == "video.retake" and erased["model_ids"] == ["void"] and erased["params"]["subject"] == "背包的人" and erased["params"]["duration_s"] == 2.0
    assert do("erase_video", text="背包的人").status_code == 422
    assert do("cutout").status_code == 422 and do("swap_person_video").status_code == 422
    assert do("tighten", choices={"margin": 2}).json()["items"][0]["params"]["margin"] == 0.08
    longer = do("continue", text="她回头", seconds=8).json()["items"][0]
    frame = client.get("/api/v1/assets").json()["items"]
    assert next(a for a in frame if a["id"] == longer["input_assets"][0])["mime"] == "image/png" and longer["params"]["aspect_ratio"] == NAMES["tall"] and longer["params"]["duration_s"] == 8

    pid = client.post("/api/v1/projects", json={"title": "镜头处理"}).json()["id"]
    shot = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "一"}}).json()["project"]["shots"][0]["id"]
    job = do("smooth", shot_id=shot, choices={"times": 1}).json()["items"][0]
    assert job["project_id"] == pid and job["params"]["times"] == 4
    assert [t["job_id"] for t in client.get(f"/api/v1/projects/{pid}/shots/{shot}/takes").json()["items"]] == [job["id"]]
    assert {r["name"] for r in client.get(f"/api/v1/touchup/results?asset_id={video}").json()["items"]} == {"擦掉一样东西", "剪掉停顿", "接着往后拍", "动作更顺"}


def test_two_local_video_engines(client: TestClient, tmp_path: Path):
    """两个本地视频引擎按情况分工：平常的不指定，超过 15 秒给第二引擎，也能自己指定；每台电脑能单独装。"""
    pid = client.post("/api/v1/projects", json={"title": "长镜头"}).json()["id"]

    def models(seconds: float) -> list[str]:
        return client.post("/api/v1/jobs", json={"project_id": pid, "capability": "video.generate", "params": {"prompt": "河边", "duration_s": seconds}}).json()["model_ids"]

    assert models(6) == ["default"] and models(20) == ["default@wangp"]
    stage = client.get("/api/v1/toolbox/stages/video.generate").json()
    assert [e["id"] for e in stage["engines"]] == ["comfyui", "wangp"] and all(e["good_for"] for e in stage["engines"])
    assert all("gen_video" not in w["template"] for w in stage["builtin"]["workflows"])
    client.put("/api/v1/toolbox/stages/video.generate/choice", json={"project_id": pid, "engine": "wangp", "model": NAMES["h3"]})
    assert models(6) == [NAMES["h3_wangp"]]
    client.put("/api/v1/toolbox/stages/video.generate/choice", json={"project_id": pid, "engine": "comfyui"})
    assert models(6) == ["default@comfyui"] and models(20) == ["default@comfyui"]

    head = _pair(client, "gpu-second")
    manifest = {"pool": "video", "live_engines": {"comfyui": {"installed": True, "ready": [["video.generate", NAMES["h3"]]]}, "wangp": {"installed": False, "ready": []}}}
    client.post("/api/v1/workers/register", headers=head, json={"worker_id": "gpu-second", "capability_manifest": manifest, "hardware": {"pool": "video", "gpu_name": "RTX 5080"}})
    machine = next(w for w in client.get("/api/v1/cluster").json()["workers"] if w["id"] == "gpu-second")
    assert [(e["id"], e["installed"]) for e in machine["engines"]] == [("comfyui", True), ("wangp", False)]
    assert [m["id"] for m in machine["models"]] == [NAMES["h3"]]
    job = client.post("/api/v1/workers/gpu-second/engines/wangp/install").json()
    assert job["kind"] == "engine.install" and job["params"]["worker_id"] == "gpu-second"
    assert client.post("/api/v1/workers/gpu-second/engines/wangp/install").json()["id"] == job["id"]  # 正在装就不重复排
    assert client.post("/api/v1/workers/gpu-second/engines/nope/install").status_code == 404


def test_models_can_be_added_switched_renewed_and_removed(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    """官方模型库：加进环节、关掉就不再挑、有新版存新的能退回；删文件时别的模型也要用的留下，缺什么跟着变。"""
    from narralume_controller import model_library

    box, graph = "/api/v1/toolbox", {"nodes": [{"id": 1}]}
    official = {"name": "new_flf", "title": "首尾帧新模型", "description": "两张图中间补出动作", "mediaSubtype": "webp", "tags": ["首尾帧视频"], "models": ["新"], "date": "2026-12-01", "openSource": True, "size": 5 << 30}
    monkeypatch.setattr(model_library, "_catalog", lambda: [official])
    monkeypatch.setattr(model_library, "_get", lambda name: json.loads(json.dumps(graph)))
    look = lambda q="": client.get("/api/v1/models/library", params={"stage": "video.generate", "query": q}).json()["items"]  # noqa: E731
    assert look("首尾")[0]["added"] == "" and look("没有这个") == []

    head = _pair(client, "gpu-shelf")
    shared, own, mine = ({"folder": "vae", "filename": n} for n in ("shared.safetensors", "own.safetensors", "mine.safetensors"))
    flows = model_library.load_config("generation_workflows.json")["capabilities"]["video.generate"]
    h3, wan = (next(e["template"] for e in flows if e["model"] == m and "engine" not in e) for m in (NAMES["h3"], NAMES["wan"]))
    live = {"comfyui": {"installed": True, "ready": [["video.generate", NAMES["h3"]], ["video.generate", NAMES["wan"]]], "files": {h3: [shared], wan: [shared, own, mine]}}}
    client.post("/api/v1/workers/register", headers=head, json={"worker_id": "gpu-shelf", "capability_manifest": {"pool": "video", "live_engines": live}, "hardware": {"pool": "video", "gpu_name": "RTX 5080", "gpu_uuid": "GPU-SHELF", "vram_bytes": 16 << 30}})
    machine = next(w for w in client.get("/api/v1/cluster").json()["workers"] if w["id"] == "gpu-shelf")
    assert {m["id"]: m["files"] for m in machine["models"]} == {NAMES["h3"]: 1, NAMES["wan"]: 3}

    item = client.post(f"{box}/stages/video.generate/library", json={"template": "new_flf"}).json()
    assert item["official"] and look()[0]["added"] == item["id"]
    assert client.post(f"{box}/stages/video.generate/library", json={"template": "new_flf"}).json()["id"] == item["id"]  # 加过的不重复加

    def finish(job: dict, metrics: dict | None = None) -> None:
        lease = client.post("/api/v1/workers/gpu-shelf/lease", json={"job_id": job["id"]}, headers=head)
        assert lease.status_code == 200, lease.text
        done = client.post(f"/api/v1/workers/gpu-shelf/jobs/{job['id']}/commit", json={"attempt_id": lease.json()["attempt_id"], "fence": lease.json()["fence"], "metrics": metrics or {}}, headers=head)
        assert done.status_code == 200, done.text

    from narralume_controller import db, toolbox
    from narralume_controller.models import JobModel, ToolboxItemModel

    linked = {**mine, "url": "https://huggingface.co/a/mine.safetensors"}
    with db.SessionLocal() as s:  # 显卡电脑认完交回来的样子
        job = JobModel(id="shelf-check", project_id="toolbox", kind="workflow.check", params={"item": item["id"], "version": 0})
        toolbox.on_job_done(s, job, {"worker_id": "gpu-shelf", "found": {"graph": graph, "slots": [{"address": "1.text", "name": "text", "type": "STRING", "node_type": "CLIPTextEncode"}], "models": [linked], "missing": []}})
        s.commit()
        assert s.get(ToolboxItemModel, item["id"]).versions[0]["models"] == [linked]

    # 自己加的也在用 mine，共用的 shared 也留下，只删 own
    job = client.post("/api/v1/models/remove", json={"worker_id": "gpu-shelf", "model": NAMES["wan"]}).json()
    assert job["kind"] == "model.remove" and job["params"]["files"] == [own]
    assert client.post("/api/v1/models/remove", json={"worker_id": "gpu-shelf", "model": NAMES["h3"]}).json()["detail"]["code"] == "nothing_to_remove"
    assert client.post("/api/v1/models/remove", json={"item": item["id"]}).json()["detail"]["code"] == "nothing_to_remove"

    # 它的文件没别人用时能删，删完显示缺、能再下，下完又齐
    live["comfyui"]["files"][wan] = [shared, own]
    client.post("/api/v1/workers/register", headers=head, json={"worker_id": "gpu-shelf", "capability_manifest": {"pool": "video", "live_engines": live}, "hardware": {"pool": "video", "gpu_name": "RTX 5080", "gpu_uuid": "GPU-SHELF", "vram_bytes": 16 << 30}})
    for task in ("model.remove", "model.download"):
        assert client.post("/api/v3/cluster/qualifications", json={"device_uuid": "GPU-SHELF", "pool": "video", "task_type": task, "model_lock": "default", "evidence_hash": "0" * 64}, headers=head).status_code == 200
    finish(client.post("/api/v1/models/remove", json={"item": item["id"]}).json())
    assert client.get(f"{box}/items/{item['id']}").json()["missing"] == [linked]
    fetching = client.post(f"{box}/items/{item['id']}/download").json()["job_id"]
    finish({"id": fetching})
    assert client.get(f"{box}/items/{item['id']}").json()["missing"] == []

    # 更新存成新一版，旧版能退回
    assert client.post(f"{box}/items/{item['id']}/renew").json()["changed"] is False
    graph["nodes"].append({"id": 2})
    newer = client.post(f"{box}/items/{item['id']}/renew").json()
    assert newer["changed"] and newer["current"] == 1 and not newer["recognized"]
    assert client.post(f"{box}/items/{item['id']}/restore", json={"version": 0}).json()["recognized"]
    client.delete(f"{box}/items/{item['id']}")

    # 关掉：自动挑选不再用它，环节里也选不到；打开就恢复
    pid = client.post("/api/v1/projects", json={"title": "换模型"}).json()["id"]
    ask = lambda: client.post("/api/v1/jobs", json={"project_id": pid, "capability": "video.generate", "params": {"prompt": "河边"}}).json()["params"].get("not_models")  # noqa: E731
    assert client.put("/api/v1/models/minimax-h3", json={"on": False}).json()["off"] == [NAMES["h3"]] and ask() == [NAMES["h3"]]
    assert NAMES["h3"] not in {m["id"] for m in client.get(f"{box}/stages/video.generate").json()["models"]}
    assert client.put("/api/v1/models/minimax-h3", json={"on": True}).json()["off"] == [] and ask() is None
    assert client.put("/api/v1/models/nope", json={"on": False}).status_code == 404


def test_arrange_library(client: TestClient, tmp_path: Path):
    """素材能改名、贴标签、收藏、进回收站；彻底删掉时，片子里在用的留下并说明在哪里用。"""
    ids = []
    for i in range(2):
        f = tmp_path / f"{i}.png"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=0x{i}0{i}0{i}0:s=64x36", "-frames:v", "1", str(f)], check=True)
        ids.append(_upload(client, f)["id"])
    used, spare = ids
    shown = lambda filters="": {a["id"]: a for a in client.get("/api/v1/assets", params={"filters": filters} if filters else {}).json()["items"]}  # noqa: E731
    client.post("/api/v1/assets/arrange", json={"asset_ids": ids, "add_tags": ["雪景", " 雪景 "], "starred": True})
    client.post("/api/v1/assets/arrange", json={"asset_ids": [spare], "name": "空镜.png", "remove_tags": ["雪景"]})
    assert shown()[used]["tags"] == ["雪景"] and shown()[used]["starred"] and shown()[spare]["tags"] == [] and shown()[spare]["original_name"] == "空镜.png"

    pid = client.post("/api/v1/projects", json={"title": "渡口"}).json()["id"]
    shot = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "一"}}).json()["project"]["shots"][0]["id"]
    assert client.post(f"/api/v1/projects/{pid}/shots/{shot}/media", json={"asset_id": used}).status_code == 200
    assert client.post("/api/v1/assets/purge", json={"asset_ids": ids}).status_code == 409
    client.post("/api/v1/assets/arrange", json={"asset_ids": ids, "trashed": True})
    assert not set(ids) & shown().keys() and set(ids) <= shown("trash").keys()
    result = client.post("/api/v1/assets/purge", json={"asset_ids": ids}).json()
    assert result == {"deleted": 1, "kept": [{"name": "0.png", "used_in": "《渡口》"}]}
    assert client.get(f"/api/v1/assets/{spare}/content").status_code == 404 and client.get(f"/api/v1/assets/{used}/content").status_code == 200


def test_names_bring_their_pictures_and_changes_are_pointed_out(client: TestClient, tmp_path: Path):
    """写到名字就带上他的参考图；全片照一张画面的气质拍；换了样子，照旧样子拍的镜头会列出来。"""
    pid = client.post("/api/v1/projects", json={"title": "茶馆"}).json()["id"]

    def do(command: str, **payload):
        r = client.post(f"/api/v1/projects/{pid}/commands", json={"command": command, "payload": payload})
        assert r.status_code == 200, r.text
        return r.json()["project"]

    pictures = []
    for i in range(4):
        f = tmp_path / f"{i}.png"
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=c=0x{i}0{i}0{i}0:s=64x36", "-frames:v", "1", str(f)], check=True)
        pictures.append(_upload(client, f)["id"])
    rain, tea, other, mood = pictures
    do("update_script", sheets={"小雨": {"kind": "character", "prompt": "短发女孩", "asset_id": rain}, "茶馆": {"kind": "scene", "prompt": "老茶馆", "asset_id": tea}, "小雨伞": {"kind": "prop", "prompt": "红伞", "asset_id": None}})
    shot = do("add_shot", title="进门", prompt="小雨走进茶馆")["shots"][0]
    assert sorted(shot["camera"]["references"]) == ["小雨", "茶馆"]
    camera = {**shot["camera"], "references": ["小雨"]}
    shot = do("update_shot", shot_id=shot["id"], prompt="小雨走进茶馆坐下", camera=camera)["shots"][0]
    assert shot["camera"]["references"] == ["小雨"]  # 自己拿掉的不再加回来
    assert do("update_shot", shot_id=shot["id"], prompt="小雨走进茶馆坐下，看窗外")["shots"][0]["camera"]["references"] == ["小雨"]
    do("update_meta", settings={"look": mood})

    def film() -> dict:
        r = client.post(f"/api/v1/projects/{pid}/shots/{shot['id']}/takes", json={})
        assert r.status_code == 200, r.text
        return r.json()["job"]

    job = film()
    assert job["input_assets"] == [rain, mood] and job["model_ids"] == [NAMES["h3_ref"]]
    assert "<Picture 1> is the reference of 小雨" in job["params"]["prompt"] and "texture of <Picture 2>" in job["params"]["prompt"]
    from narralume_controller import db as dbm
    from narralume_controller.models import ShotModel, TakeModel

    with dbm.SessionLocal() as db:
        db.get(ShotModel, shot["id"]).selected_take_id = db.query(TakeModel.id).filter_by(job_id=job["id"]).scalar()
        db.commit()

    def old() -> list[str]:
        return [w for i in client.get(f"/api/v1/projects/{pid}/out-of-date").json()["items"] for w in i["why"]]

    assert old() == []
    client.post(f"/api/v1/projects/{pid}/sheets/小雨/media", json={"asset_id": other})
    do("update_meta", settings={"look": None})
    assert old() == ["“小雨”换了样子", "全片气质换了"]
    do("fine_as_is", shot_id=shot["id"])
    assert old() == []


def test_faces_clothes_and_joins_are_compared(client: TestClient, tmp_path: Path):
    """拿设定图和上一个镜头对照这个镜头：问什么看有什么；脸不对算不合格，衣服只提醒。"""
    from narralume_controller import db as dbm
    from narralume_controller import quality
    from narralume_controller.models import ShotModel, TakeModel

    pid = client.post("/api/v1/projects", json={"title": "对照"}).json()["id"]
    pic, film = tmp_path / "脸.png", tmp_path / "片.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=c=red:s=64x36", "-frames:v", "1", str(pic)], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=2:s=64x36", str(film)], check=True)
    face, video = _upload(client, pic)["id"], _upload(client, film)["id"]
    client.post(f"/api/v1/projects/{pid}/commands", json={"command": "update_script", "payload": {"sheets": {"小雨": {"kind": "character", "prompt": "短发", "asset_id": face}}}})
    for words in ("小雨进门", "小雨坐下"):
        client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": words, "prompt": words}})
    answers = {}
    for bad in ("clothes", "face"):
        said = tmp_path / f"{bad}.json"
        said.write_text(json.dumps({k: {"ok": k != bad, "why": "" if k != bad else "变了"} for k in ("face", "clothes", "follows")}), encoding="utf-8")
        answers[bad] = _upload(client, said)["id"]
    with dbm.SessionLocal() as db:
        first, second = db.query(ShotModel).filter_by(project_id=pid).order_by(ShotModel.order_index).all()
        takes = [TakeModel(shot_id=s.id, job_id="", output_asset_ids=[video], params={}) for s in (first, second)]
        db.add_all(takes)
        db.flush()
        first.selected_take_id = takes[0].id
        assert "follows" not in json.loads(quality._match(db, takes[0], first)["params"]["shape"])["required"]
        job = quality._check(db, takes[1], pid, quality.MATCH)
        assert job.input_assets == [video, video, face] and job.params["before"] and job.params["rate"] == 1.5
        assert "Picture 1 is the approved design of 小雨" in job.params["ask"] and "Picture 3 shows three moments" in job.params["ask"]
        assert json.loads(job.params["shape"])["required"] == ["face", "clothes", "follows"]
        for bad in ("clothes", "face"):
            job.outputs = [answers[bad]]
            quality._record(db, job)
            assert quality.passed(takes[1]) is (bad == "clothes")
        db.rollback()


def test_one_scene_in_one_go(client: TestClient, tmp_path: Path):
    """一场几个镜头连着拍：写成上游要的分段格式，拍完按帧切回每个镜头；太长的分批，后一批先看前一批。"""
    from narralume_controller import db as dbm
    from narralume_controller import one_scene
    from narralume_controller.models import CharacterBibleModel, JobModel, ShotModel, TakeModel

    pid = client.post("/api/v1/projects", json={"title": "一场"}).json()["id"]

    def do(command: str, **payload):
        r = client.post(f"/api/v1/projects/{pid}/commands", json={"command": command, "payload": payload})
        assert r.status_code == 200, r.text
        return r.json()["project"]["shots"]

    film = tmp_path / "一场.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=2:s=64x36:r=25", "-f", "lavfi", "-i", "sine=d=2", str(film)], check=True)
    whole = _upload(client, film)["id"]
    with dbm.SessionLocal() as db:
        db.add(CharacterBibleModel(project_id=pid, name="小雨", appearance="短发，蓝雨衣"))
        db.commit()
    do("update_script", sheets={"小雨": {"kind": "character", "prompt": "三视图", "asset_id": None}})
    assert client.post(f"/api/v1/projects/{pid}/scenes/scene-01/film").status_code == 404
    shots = [do("add_shot", title=f"第{i}个", prompt="<Picture 1>走进来\n\n说：“早”", duration_frames=29 * 24)[-1] for i in range(1, 4)]
    r = client.post(f"/api/v1/projects/{pid}/scenes/scene-01/film")
    assert r.status_code == 200, r.text
    job = r.json()["job"]
    assert job["model_ids"] == ["one-scene@wangp"] and job["params"]["rest"] == [shots[2]["id"]]
    windows = job["params"]["prompt"].split("\n\n")
    assert len(windows) == 2 and windows[1].startswith("[/duration=721,/new_shot,/store_mem=shot2]") and "三视图" not in windows[0]
    assert job["params"]["frames"] == 721 * 2 <= 60 * 25
    with dbm.SessionLocal() as db:
        row = db.get(JobModel, job["id"])
        row.outputs = [whole]
        first, second, more = one_scene.on_job_done(db, row)
        assert first.params["cuts"] == ["28.84sec,end"] and second.params["cuts"] == ["0sec,28.84sec"]
        assert db.query(TakeModel).filter_by(job_id=second.id).one().shot_id == shots[1]["id"]
        assert more.input_assets == [whole] and [p["shot_id"] for p in more.params["one_scene"]] == [shots[2]["id"]]
        more.outputs = [whole]
        assert one_scene.on_job_done(db, more) == [] and db.get(ShotModel, shots[2]["id"]).preview_url
        db.rollback()


def test_blind_comparison_sets_the_default(client: TestClient, tmp_path: Path):
    """盲比：不告诉是谁拍的，选完才揭晓；比够三次，默认就换成赢的那个。"""
    from narralume_controller import db as dbm
    from narralume_controller.models import TakeModel

    film = tmp_path / "片.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=1:s=64x36", str(film)], check=True)
    video = _upload(client, film)["id"]
    pid = client.post("/api/v1/projects", json={"title": "盲比"}).json()["id"]
    shot = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "一", "prompt": "雾里的船"}}).json()["project"]["shots"][0]["id"]
    url = f"/api/v1/projects/{pid}/shots/{shot}"
    model_info = client.get(f"{url}/blind").json()["models"]
    models = [m["id"] for m in model_info]
    assert client.post(f"{url}/blind", json={"models": models[:1] * 2}).status_code == 422
    for _ in range(3):
        began = client.post(f"{url}/blind", json={"models": models[:2]})
        assert began.status_code == 200, began.text
        assert [set(s) for s in began.json()["sides"]] == [{"side", "state", "asset_id", "preview_url"}] * 2  # 不漏模型名
        sides_text = json.dumps(began.json()["sides"], ensure_ascii=False)
        for m in model_info[:2]:
            assert m["id"] not in sides_text and m["name"] not in sides_text
        assert client.post(f"{url}/blind", json={"models": models[:2]}).status_code == 409
        assert client.post(f"{url}/blind/vote", json={"vote": "left"}).status_code == 409
        with dbm.SessionLocal() as db:
            takes = [t for t in db.query(TakeModel).filter_by(shot_id=shot) if "vote" not in t.params["blind"]]
            jobs = {t.params["blind"]["side"]: t.job_id for t in takes}
            liked = next(t.params["blind"]["side"] for t in takes if t.params["blind"]["model"] == models[1])
            for t in takes:
                t.output_asset_ids = [video]
            db.commit()
        done = [client.get(f"/api/v1/jobs/{j}").json() for j in jobs.values()]
        assert done[0]["params"]["seed"] == done[1]["params"]["seed"] and {p["model_ids"][0] for p in done} == set(models[:2])
        assert set(client.post(f"{url}/blind/vote", json={"vote": liked}).json()["names"]) == {"left", "right"}
    assert client.get(f"{url}/blind").json()["favourite"] == models[1]
    assert client.post(f"{url}/takes", json={}).json()["job"]["model_ids"] == [models[1]]


def test_own_style_model_travels_with_the_shot(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    """画风、人物模型：两家模型站都认得出底子模型和校验值；只跟着它配得上的模型走，触发词写进描述。"""
    from narralume_controller import loras

    from huggingface_hub.hf_api import ModelInfo

    hf_info = ModelInfo(id="me/gongbi", sha="abc", cardData={"base_model": ["Qwen/Qwen-Image"], "instance_prompt": "gongbi"}, siblings=[{"rfilename": "v1/gongbi.safetensors", "size": 5 * 2**20, "lfs": {"size": 5 * 2**20, "sha256": "1" * 64, "pointerSize": 134}}, {"rfilename": "gongbi.ckpt", "size": 9, "lfs": {"size": 9, "sha256": "2" * 64, "pointerSize": 134}}])
    civitai = {"model": {"name": "老街", "type": "LORA"}, "baseModel": "Wan Video 2.2 T2V-A14B", "trainedWords": ["laojie"], "files": [{"name": "laojie_high.safetensors", "sizeKB": 1024, "hashes": {"SHA256": "3F" * 32}, "downloadUrl": "https://civitai.com/api/download/models/7"}]}
    asked: list[str] = []
    monkeypatch.setattr(loras.HfApi, "model_info", lambda self, repo, **kw: asked.append(f"hf:{repo}") or hf_info)
    monkeypatch.setattr(loras, "_get", lambda url: asked.append(url) or civitai)
    look = lambda link: client.post("/api/v1/models/look", json={"link": link})  # noqa: E731
    page = "https://huggingface.co/me/gongbi"
    found = look(page).json()
    assert (found["family"], found["words"], [f["filename"] for f in found["files"]]) == (NAMES["qwen_image"], "gongbi", ["gongbi.safetensors"])  # 能夹带程序的格式不列
    assert found["files"][0]["url"] == "https://huggingface.co/me/gongbi/resolve/abc/v1/gongbi.safetensors"
    assert look("https://civitai.com/models/5?modelVersionId=7").json()["family"] == NAMES["wan"] and asked[-1].endswith("/model-versions/7")
    assert [look(x).status_code for x in ("http://huggingface.co/a/b", "https://127.0.0.1/a/b", "https://huggingface.co.evil.com/a/b", "https://huggingface.co/../x")] == [422, 422, 422, 404]

    body = {"stage": "image.generate", "family": NAMES["qwen_image"], "name": "工笔", "words": "gongbi", "link": page, "sha256": "1" * 64}
    assert client.post("/api/v1/models/import", json={**body, "family": "没有"}).status_code == 422
    item = client.post("/api/v1/models/import", json=body).json()["id"]
    assert item in {i["id"] for i in client.get("/api/v1/toolbox/stages/image.edit").json()["items"]}  # 同一个底子模型的别的环节也用得上
    assert item not in {i["id"] for i in client.get("/api/v1/toolbox/stages/video.generate").json()["items"]}
    pid = client.post("/api/v1/projects", json={"title": "画风"}).json()["id"]
    assert client.put("/api/v1/toolbox/stages/image.generate/choice", json={"project_id": pid, "loras": [item]}).status_code == 200
    draw = lambda **more: client.post("/api/v1/jobs", json={"project_id": pid, "capability": "image.generate", "params": {"prompt": "桃花"}, **more}).json()  # noqa: E731
    job = draw()
    assert job["model_ids"] == [NAMES["qwen_image"]] and job["params"]["prompt"] == "桃花\ngongbi"
    assert job["params"]["loras"] == [{"filename": "gongbi.safetensors", "url": found["files"][0]["url"], "sha256": "1" * 64, "strength": 0.8}]
    assert "loras" not in draw(model_selection=[NAMES["z_image"]])["params"]
    tuned = client.put(f"/api/v1/toolbox/items/{item}", json={"strength": 0.5}).json()
    assert tuned["lora"]["strength"] == 0.5 and len(tuned["history"]) == 2


def test_redo_only_a_few_seconds(client: TestClient, tmp_path: Path):
    """只重做其中几秒：交出首尾两帧，做好后接回原片，接好的才是镜头的新一版。"""
    from narralume_controller import db as dbm
    from narralume_controller import part
    from narralume_controller.models import AssetModel, JobModel, TakeModel

    film = tmp_path / "片.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=6:s=64x36:r=24", str(film)], check=True)
    video = _upload(client, film)["id"]
    pid = client.post("/api/v1/projects", json={"title": "重做几秒"}).json()["id"]
    shot = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "一", "prompt": "船"}}).json()["project"]["shots"][0]["id"]
    ask = lambda **more: client.post("/api/v1/touchup", json={"id": "redo_part", "asset_ids": [video], "text": "她停一下再回头", "project_id": pid, "shot_id": shot, **more})  # noqa: E731
    assert ask().status_code == 422 and ask(part=[1, 1.4]).status_code == 422
    job = ask(part=[2, 9]).json()["items"][0]  # 超出片尾的收回来
    assert job["params"]["part"] == {"source": video, "from": 2.0, "to": 6.0, "sound": "old", "shot_id": shot} and job["params"]["duration_s"] == 4.0
    assert len(job["asset_refs"] if "asset_refs" in job else job["input_assets"]) == 2
    only = ask(part=[1, 3], choices={"way": 1}).json()["items"][0]
    assert only["model_ids"][0].startswith("say-edit")
    with dbm.SessionLocal() as db:
        assert db.query(TakeModel).filter_by(shot_id=shot).count() == 0  # 还没接回去，不算新一版
        done = db.get(JobModel, job["id"])
        done.outputs = [video]
        assert [db.get(AssetModel, a).mime for a in done.input_assets] == ["image/png"] * 2
        joined = part.on_job_done(db, done)[0]
        db.commit()
        assert joined.kind == "media.proxy" and joined.input_assets == [video, video]
        assert (joined.params["mode"], joined.params["seconds"], joined.params["slower"]) == ("splice", 4.0, round(4 / 6, 5))
        assert db.query(TakeModel).filter_by(shot_id=shot).one().job_id == joined.id


def test_film_is_not_deliverable_until_checked(client: TestClient, tmp_path: Path):
    """成片能不能交付：没查完、有毛病都不算；说错词的要重新配；用户看过点头才能发。"""
    from adapters.media_engine import find_ffmpeg_binary
    from narralume_controller import quality
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel

    pid = client.post("/api/v1/projects", json={"title": "交付", "prompt": "x"}).json()["id"]
    client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "一", "prompt": "雾"}})
    raw = tmp_path / "film.mp4"
    subprocess.run([str(find_ffmpeg_binary("ffmpeg")), "-v", "error", "-f", "lavfi", "-i", "testsrc=d=3:s=320x180:r=24", "-f", "lavfi", "-i", "sine=d=3", "-shortest", str(raw)], check=True)
    film = _upload(client, raw)["id"]
    heard = tmp_path / "said.json"
    heard.write_text(json.dumps({"segments": [{"start": 0, "end": 1, "text": "今天天气真好"}]}, ensure_ascii=False), encoding="utf-8")

    def state() -> dict:
        return client.get(f"/api/v1/projects/{pid}/activity").json()["delivery"]

    assert state() is None  # 还没有成片
    fine = [{"id": "black", "name": "画面黑掉", "ok": True, "detail": ""}]
    with SessionLocal() as db:
        db.get(AssetModel, film).project_id = pid
        shot = db.query(ShotModel).filter_by(project_id=pid).one()
        shot.sound_cues = [{"at": 0, "seconds": 1, "text": "上船喽"}]
        job = JobModel(project_id=pid, kind="video.generate", idempotency_key=uuid.uuid4().hex, params={}, input_assets=[], outputs=[film], state="succeeded")
        db.add(job)
        db.flush()
        take = TakeModel(shot_id=shot.id, job_id=job.id, output_asset_ids=[film])
        db.add(take)
        db.flush()
        shot.selected_take_id = take.id
        project = db.get(ProjectModel, pid)
        project.settings = {**project.settings, "film": {"asset_id": film}}
        db.commit()
        assert state()["state"] == "unchecked" and len(state()["reasons"]) == 2
        take.scores = fine
        project.settings = {**project.settings, "film": {"asset_id": film, "check": fine}}
        db.commit()
        assert state()["state"] == "ok"
        check = quality._check(db, take, pid, quality.SAID)
        db.commit()
        check.outputs, check.state = [_upload(client, heard)["id"]], "succeeded"
        quality.after(db, check)
        db.commit()
        assert quality.passed(take) and quality.unspoken(take)
    assert state()["state"] == "wrong" and "台词没有配上" in state()["reasons"][0]
    refused = client.post("/api/v1/publish", json={"asset_id": film, "project_id": pid, "posts": [{"account_id": "x", "title": "x"}]})
    assert refused.status_code == 409 and refused.json()["detail"]["code"] == "not_ready"
    assert client.post(f"/api/v1/projects/{pid}/film/seen").json()["state"] == "seen"


def test_chief_director_sends_work_back(client: TestClient, monkeypatch):
    """总导演：不放行就点名退回，后面的跟着重写；退回有上限；用户自己改过的只提意见不动；没看成不耽误往下走。"""
    import asyncio

    from adapters.ai_director import Director, DirectorError
    from narralume_controller import production
    from narralume_controller.models import ProjectModel, WorkflowRunModel

    pid = client.post("/api/v1/projects", json={"title": "把关", "prompt": "灯塔看守人等一条船", "settings": {"production_type": "drama"}}).json()["id"]
    with production.dbm.SessionLocal() as db:
        steps = [{"step_id": s, "title": s, "state": "RUNNING", "chief": True} for s in ("script", "export")]
        db.add(run := WorkflowRunModel(workflow_id="auto-produce", project_id=pid, version="1", state="RUNNING", inputs={}, budget={}, steps=steps, logs=[], orchestrator_meta={}))
        db.commit()
        rid, cwd = run.id, production.director_dir(db.get(ProjectModel, pid))
    d = production.director(pid)
    (cwd / "production.json").write_text(json.dumps({"id": next(t["id"] for t in d.production_types() if t["pipeline"] == "shuohao")}), encoding="utf-8")
    (cwd / "style.json").write_text(json.dumps({"id": d.styles()[0]["id"]}), encoding="utf-8")
    order = [n for n in d.stages(cwd) if n in ("story", "outline", "characters", "art", "script")]

    def write() -> None:
        for n in order:
            (cwd / d.stages(cwd)[n]["output"]).write_text(f"{n} 的成果", encoding="utf-8")

    asked = []
    answer = {"pass": False, "say": "主角要什么说不清", "back_to": "outline", "change": "第一集就让他说出要等的船名，灯塔的描写保留"}
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: asked.append(prompt) or json.dumps(answer, ensure_ascii=False))
    monkeypatch.setattr(production.activity, "heartbeat", lambda *_: None)
    check = lambda wrote, step="script": asyncio.run(production.chief_check(rid, step, wrote))  # noqa: E731

    def said() -> list[dict]:
        with production.dbm.SessionLocal() as db:
            return db.get(WorkflowRunModel, rid).steps[0].get("chief_said", [])

    write()
    assert check([]) == [] and not asked, "都是用户自己写的，不看也不退"
    assert check(["script"]) == [] and said()[-1]["back_to"] == "" and (cwd / "outline.json").is_file(), "大纲不是这一轮 AI 写的，只提意见"
    assert "灯塔看守人等一条船" in asked[0] and "剧本写完了" in asked[0] and "script 的成果" in asked[0]
    assert check(order) == order[order.index("outline") :] and not (cwd / "outline.json").is_file() and (cwd / d.stages(cwd)["story"]["output"]).is_file()
    assert "第一集就让他说出要等的船名" in d.prompt("outline", cwd) and "outline 的成果" in d.prompt("outline", cwd)
    write()
    assert check(order) == [] and len(said()) == 3 and "主角要什么说不清" in asked[-1], "退过一次就不再退，把话说给用户"

    def down(*_, **__):
        raise DirectorError("额度用完了")

    monkeypatch.setattr(Director, "_ask", down)
    assert check(order) == [] and said()[-1]["pass"] is None and "额度用完了" in said()[-1]["say"]


def test_ai_has_the_last_word():
    """工具量到黑场、定格，AI 看过说是故意的就算过；AI 说不行，工具全过也算没过；没看过才按设置里的尺度。"""
    from narralume_controller import quality
    from narralume_controller.models import TakeModel

    black = {"id": "black", "name": "画面黑掉", "ok": False, "detail": "第 0.0 秒起，1.0 秒"}
    said = lambda ok, soft=False: {"id": "director", "name": "AI 审片", "ok": ok, "soft": soft, "detail": ""}  # noqa: E731
    assert quality.passed(TakeModel(scores=[black])) is False
    assert quality.passed(TakeModel(scores=[black, said(True, True)])) is True
    assert quality.passed(TakeModel(scores=[{**black, "ok": True}, said(False)])) is False
    assert quality.passed(TakeModel(scores=None)) is None


def test_old_word_does_not_cover_a_new_film(client: TestClient):
    """总导演的话只管它看过的那条成片；听不到的留给用户；清剪辑台旧画面时，别处还在用的文件不动。"""
    from narralume_controller import edited, production, quality
    from narralume_controller.models import AssetModel, ProjectModel, WorkflowRunModel

    pid = client.post("/api/v1/projects", json={"title": "交付"}).json()["id"]
    with production.dbm.SessionLocal() as db:
        project = db.get(ProjectModel, pid)
        look = [{"id": "black", "name": "画面黑掉", "ok": False, "detail": ""}, {"id": "mute", "name": "整条片子没有声音", "ok": False, "detail": "", "ask_user": True}]
        project.settings = {**project.settings, "film": {"asset_id": "new", "check": look}}
        said = {"pass": True, "say": "可以", "film": "old"}
        db.add(run := WorkflowRunModel(workflow_id="auto-produce", project_id=pid, version="1", state="SUCCEEDED", inputs={}, budget={}, steps=[{"step_id": "export", "chief_said": [said]}], logs=[], orchestrator_meta={}))
        db.commit()
        assert quality.delivery(db, project)["reasons"] == ["画面黑掉", "整条片子没有声音"]
        run.steps = [{"step_id": "export", "chief_said": [{**said, "film": "new"}]}]
        db.commit()
        now = quality.delivery(db, project)
        assert (now["state"], now["reasons"]) == ("wrong", ["整条片子没有声音"])
        project.settings = {**project.settings, "film": {**project.settings["film"], "seen": True}}
        assert quality.delivery(db, project)["state"] == "seen"

        path, size, sha = production.vault().store_bytes(b"drawn once")
        _, _, alone = production.vault().store_bytes(b"drawn twice")
        kept = [AssetModel(project_id=p, sha256=s, size=size, mime="video/mp4", source={"origin": o}, original_name="整片.mp4") for p, s, o in ((pid, sha, edited.ORIGIN), (pid, alone, edited.ORIGIN), ("library", sha, "upload"))]
        db.add_all(kept)
        db.commit()
        edited._clear(db, pid)
        assert path.is_file() and not production.vault().object_path(alone).exists()


def test_rough_words_become_a_real_description(client: TestClient, monkeypatch):
    """随手写的一句，带着专业方法和前后镜头去问 AI；没登录就如实说。"""
    from adapters.ai_director import Director, DirectorError

    asked = []
    monkeypatch.setattr(Director, "_ask", lambda self, prompt, *_, **__: asked.append(prompt) or json.dumps({"text": "低机位，<Picture 1> 的男人推门而入", "why": "补了机位和光"}, ensure_ascii=False))
    url = "/api/v1/toolbox/better"
    assert client.post(url, json={"kind": "video", "text": "他进门"}).json()["why"] == "补了机位和光"
    assert "电影感" in asked[0] and "他进门" in asked[0]
    client.post(url, json={"kind": "edit", "text": "换成夜里", "want": "冷一点"})
    assert "冷一点" in asked[1] and asked[1] != asked[0]
    pid = client.post("/api/v1/projects", json={"title": "描述", "prompt": "灯塔"}).json()["id"]
    for words in ("船靠岸", "他进门", "灯亮了"):
        client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": words, "prompt": words}})
    shots = client.get(f"/api/v1/projects/{pid}/shots").json()["items"]
    client.post(url, json={"kind": "video", "text": "他进门", "shot_id": shots[1]["id"]})
    assert "船靠岸" in asked[2] and "灯亮了" in asked[2]
    ways = client.get("/api/v1/toolbox/stages/better_video").json()
    assert any(s["name"] == "电影感单镜头" for s in ways["builtin"]["skills"]), "给用户看的是方法的名字，不是文件名"

    def down(*_, **__):
        raise DirectorError("还没有登录")

    monkeypatch.setattr(Director, "_ask", down)
    assert client.post(url, json={"kind": "image", "text": "猫"}).status_code == 503


def test_wall_finds_things_among_many(client: TestClient, monkeypatch):
    """素材墙：一页一页翻不重不漏；几个条件一起找；同一个素材进两个集合；AI 只建议标签，人点了才贴。"""
    from datetime import datetime, timedelta, timezone

    from adapters.ai_director import Director
    from narralume_controller import db
    from narralume_controller.models import AssetModel, JobModel, ProjectModel, ShotModel, TakeModel

    now = datetime.now(timezone.utc)
    with db.SessionLocal() as s:
        s.add(ProjectModel(id="many", title="一万个"))
        s.flush()
        s.add_all(AssetModel(id=f"many-{i:05d}", project_id="many", sha256=f"{i:064d}", mime="image/png" if i % 2 else "video/mp4", original_name=f"成片素材{i}.png", source={"origin": "local_upload" if i % 5 else "touchup", "tags": ["夜景"] if i % 100 == 0 else []}, created_at=now - timedelta(days=i % 40)) for i in range(10000))
        s.add_all([AssetModel(id="many-small", project_id="many", sha256="s", mime="video/mp4", original_name="预览小片"), AssetModel(id="many-long", project_id="many", sha256="l", mime="video/mp4", original_name="原片", proxy_ids=["many-small"])])
        s.add(JobModel(id="many-job", project_id="many", kind="video.generate", idempotency_key="many"))
        s.add(ShotModel(id="many-shot", project_id="many", title="进门", camera={"references": ["沈知微"]}))
        s.flush()
        s.add(TakeModel(id="many-take", shot_id="many-shot", job_id="many-job", output_asset_ids=["many-00007"]))
        s.commit()
    look = lambda **q: client.get("/api/v1/library", params={"project_id": "many", **q}).json()  # noqa: E731
    seen, cursor, began = [], "", time.monotonic()
    first = look(limit=500)
    assert time.monotonic() - began < 2, "一万个素材，第一页要在两秒内出来"
    while cursor is not None:
        page = look(limit=500, cursor=cursor)
        seen += [a["id"] for a in page["items"]]
        cursor = page["next_cursor"]
    assert len(seen) == len(set(seen)) == 10001 and "many-small" not in seen
    assert first["counts"] == {"video": 5001, "image": 5000} and "夜景" in first["tags"]
    assert len(look(tag="夜景", limit=500)["items"]) == 100
    both = look(kind="video", origin="touched", tag="夜景", days=10, query="成片 素材", limit=500)["items"]
    assert both and all(a["mime"] == "video/mp4" and a["tags"] == ["夜景"] and a["source"]["origin"] == "touchup" for a in both)
    assert first["people"] == ["沈知微"]
    assert [a["id"] for a in look(who="沈知微")["items"]] == ["many-00007"]

    url = "/api/v1/library/collections"
    a, b = (client.post(url, json={"title": x}).json()["id"] for x in ("开场备选", "夜戏"))
    for c in (a, a, b):
        client.post(f"{url}/{c}/items", json={"asset_ids": ["many-00001", "many-00002"]})
    client.post(f"{url}/{b}/items/remove", json={"asset_ids": ["many-00002"]})
    assert {c["title"]: c["count"] for c in client.get(url).json()["items"]} == {"开场备选": 2, "夜戏": 1}
    client.put(f"{url}/{b}", json={"title": "雨夜"})
    client.delete(f"{url}/{a}")
    assert [c["title"] for c in client.get(url).json()["items"]] == ["雨夜"] and look(query="成片素材2.png")["items"], "拆掉集合，素材还在"
    assert [x["id"] for x in look(collection_id=b)["items"]] == ["many-00001"]

    monkeypatch.setattr("narralume_controller.routers.shelf.asset_thumbnail", lambda *_: SimpleNamespace(path="x.jpg"))
    monkeypatch.setattr(Director, "_ask", lambda *_, **__: json.dumps({"pictures": [{"number": 1, "tags": ["空镜", "夜景"], "unsure": ["江南"]}, {"number": 9, "tags": ["不存在的"], "unsure": []}]}, ensure_ascii=False))
    said = client.post("/api/v1/library/suggest", json={"asset_ids": ["many-00001"]}).json()["items"]
    assert said == [{"asset_id": "many-00001", "name": "成片素材1.png", "tags": ["空镜", "夜景"], "unsure": ["江南"]}]
    assert look(query="成片素材1.png")["items"][0]["tags"] == [], "没点头就不贴"


def test_mix_chapters_and_length(client: TestClient, tmp_path: Path, monkeypatch):
    """混剪整批素材只开一件任务；分章只认自己的镜头；一批镜头一起出片；总长算上转场和声音，亲手剪过的不再乱改。"""
    from adapters.timeline_exchange import timeline_length
    from narralume_controller.db import SessionLocal
    from narralume_controller.models import ProjectModel
    from narralume_controller.routers import chapters, touchup

    made = []
    for name, source, more in (("甲.mp4", "small_film", []), ("乙.png", "small_picture", ["-frames:v", "1"])):
        subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", NAMES[source], *more, str(tmp_path / name)], check=True)
        made.append(_upload(client, tmp_path / name)["id"])
    jobs = client.post("/api/v1/touchup", json={"id": "mix", "asset_ids": made, "text": "雾散了。"}).json()["items"]
    assert len(jobs) == 1 and jobs[0]["input_assets"] == made and jobs[0]["params"]["script"] == "雾散了。"
    asked = []
    monkeypatch.setattr(touchup, "ask_ai", lambda name, context, *a, **k: asked.append((name, context)) or {"script": "写好的"})
    assert client.post("/api/v1/touchup/script", json={"asset_ids": made}).json() == {"script": "写好的"}
    assert asked[0][0] == "mix_script" and [m["name"] for m in asked[0][1]["materials"]] == ["甲.mp4", "乙.png"]

    pid = client.post("/api/v1/projects", json={"title": "长片", "settings": {"duration_seconds": 10}}).json()["id"]
    url = f"/api/v1/projects/{pid}"
    for title in ("一", "二", "三"):
        project = client.post(f"{url}/commands", json={"command": "add_shot", "payload": {"title": title, "prompt": title}}).json()["project"]
    first, second, third = (s["id"] for s in project["shots"])
    monkeypatch.setattr(chapters, "ask_ai", lambda *a, **k: {"chapters": [{"name": "开头", "first": 1}, {"name": "后来", "first": 3}]})
    assert [c["shot_id"] for c in client.post(f"{url}/chapters", json={}).json()["chapters"]] == [first, third]
    assert client.put(f"{url}/chapters", json={"chapters": [{"name": "缺头", "shot_id": second}]}).status_code == 422
    assert client.put(f"{url}/chapters", json={"chapters": [{"name": "倒着", "shot_id": first}, {"name": "二", "shot_id": third}, {"name": "三", "shot_id": second}]}).status_code == 422
    assert client.get(url).json()["settings"]["chapters"][1]["name"] == "后来"
    monkeypatch.setattr(chapters, "ask_ai", lambda *a, **k: {"chapters": [{"name": "没有的", "first": 9}]})
    assert client.post(f"{url}/chapters", json={}).status_code == 502
    assert len(client.post(f"{url}/takes", json={"shot_ids": [first, third, first]}).json()["items"]) == 2, "同一个镜头只交一次"
    client.post(f"{url}/commands", json={"command": "update_shot", "payload": {"shot_id": second, "locked": True}})
    assert client.post(f"{url}/takes", json={"shot_ids": [first, second]}).json()["detail"]["code"] == "locked"
    empty = client.post("/api/v1/projects", json={"title": "空的"}).json()["id"]
    assert client.put(f"/api/v1/projects/{empty}/chapters", json={"chapters": [{"name": "一", "shot_id": first}]}).json()["detail"]["code"] == "no_shots"

    length = client.get(f"{url}/continuity").json()["length"]
    assert length["timeline"] == sum(s["duration_frames"] for s in project["shots"]) and not length["edited"]

    def clip(start: int, frames: int) -> dict:
        return {"timeline_start_frame": start, "timeline_duration_frames": frames}

    tracks = [{"kind": "video", "clips": [clip(0, 48), clip(36, 48)]}, {"kind": "audio", "clips": [clip(0, 90)]}, {"kind": "subtitle", "clips": [clip(0, 200)]}]
    assert timeline_length({"fps": {"num": 24, "den": 1}, "tracks": tracks}) == 90
    assert timeline_length({"fps": {"num": 24, "den": 1}, "tracks": tracks[:1]}) == 84, "重叠的转场只算一次"
    with SessionLocal() as db:
        kept = db.get(ProjectModel, pid)
        kept.timeline_data = {**kept.timeline_data, "edited": True}
        db.commit()
    assert client.post(f"{url}/fit", json={}).json()["detail"]["code"] == "edited"
    assert client.get("/api/v1/platform/options").json()["subtitle"]["safe"] > 0


def test_checkpoint1_f01_to_f07_hardening(client: TestClient, tmp_path: Path):
    """F01–F07 集成回归：孤儿批次、资格过期/冒用、交活校验与重放、硬缺失不可覆盖、共享文件/上传保护、发布 SHA/幂等、远端租约与 Range/CSRF。"""
    from fastapi.testclient import TestClient as Remote
    from sqlalchemy import select
    from narralume_controller import db as dbm
    from narralume_controller import edited, production, quality
    from narralume_controller.models import (
        AssetModel,
        JobModel,
        PairingTokenModel,
        ProductionPlanModel,
        ProductionRunModel,
        ProjectModel,
        PublishAccountModel,
        QualificationModel,
        TakeModel,
        UploadSessionModel,
        WorkflowRunModel,
    )
    from narralume_controller.routers.v3_viral_factory import _batch

    # F01: orphan flow IDs report INCOMPLETE with accurate missing count
    with dbm.SessionLocal() as db:
        db.add(ProjectModel(id="p-f01", title="F01 批次"))
        plan = ProductionPlanModel(workflow_draft_id="wfd-f01", project_id="p-f01", variants=[{"variant_id": "v1"}, {"variant_id": "v2"}])
        db.add(plan)
        db.flush()
        flow = WorkflowRunModel(workflow_id="auto-produce", project_id="p-f01", state="SUCCEEDED", steps=[{"step_id": "s1", "title": "s1", "state": "SUCCEEDED"}])
        db.add(flow)
        db.flush()
        prun = ProductionRunModel(plan_id=plan.id, project_id="p-f01", state="RUNNING", job_ids=[flow.id, "missing-orphan-id"])
        db.add(prun)
        db.commit()
        batch_info = _batch(db, prun)
        assert batch_info["wanted"] == 2 and batch_info["missing"] == 1 and batch_info["state"] == "INCOMPLETE"

    # F07: CSRF cross-site rejection + empty/reused pairing nonce + expired token
    assert client.post("/api/v1/projects", json={"title": "csrf"}, headers={"Sec-Fetch-Site": "cross-site"}).json()["detail"]["code"] == "csrf_blocked"
    assert client.post("/api/v1/projects", json={"title": "csrf2"}, headers={"Origin": "https://evil.example"}).json()["detail"]["code"] == "csrf_blocked"
    code = client.get("/api/v1/pairing/code").json()["pairing_code"]
    assert client.post("/api/v1/pairing/redeem", json={"pairing_code": code, "worker_public_id": "w-f02", "nonce": "  "}).status_code == 422
    tok_resp = client.post("/api/v1/pairing/redeem", json={"pairing_code": code, "worker_public_id": "w-f02", "nonce": "n-f02-1"})
    assert tok_resp.status_code == 200
    assert client.post("/api/v1/pairing/redeem", json={"pairing_code": code, "worker_public_id": "w-f02", "nonce": "n-f02-1"}).json()["detail"]["code"] == "nonce_reused"
    headers = {"Authorization": f"Bearer {tok_resp.json()['worker_token']}"}

    # F02: qualification requires registered worker + matching uuid/pool + non-empty evidence + respects expiry
    assert client.post("/api/v3/cluster/qualifications", json={"device_uuid": "UUID-F02", "pool": "video", "task_type": "video.generate", "model_lock": "default", "evidence_hash": "e" * 64}, headers=headers).json()["detail"]["code"] == "worker_not_registered"
    client.post("/api/v1/workers/register", json={"worker_id": "w-f02", "hardware": {"pool": "video", "gpu_uuid": "UUID-F02", "gpu_name": "RTX 5080", "vram_bytes": 16 << 30}}, headers=headers)
    assert client.post("/api/v3/cluster/qualifications", json={"device_uuid": "UUID-FAKE", "pool": "video", "task_type": "video.generate", "model_lock": "default", "evidence_hash": "e" * 64}, headers=headers).json()["detail"]["code"] == "worker_identity_mismatch"
    assert client.post("/api/v3/cluster/qualifications", json={"device_uuid": "UUID-F02", "pool": "video", "task_type": "video.generate", "model_lock": "default", "evidence_hash": "  "}, headers=headers).status_code == 422
    qid = client.post("/api/v3/cluster/qualifications", json={"device_uuid": "UUID-F02", "pool": "video", "task_type": "video.generate", "model_lock": "default", "evidence_hash": "e" * 64}, headers=headers).json()["qualification_id"]
    with dbm.SessionLocal() as db:
        qrow = db.get(QualificationModel, qid)
        qrow.expiry = datetime.now(timezone.utc) - timedelta(days=1)
        db.commit()
    pid = client.post("/api/v1/projects", json={"title": "硬核验收"}).json()["id"]
    j_exp = client.post("/api/v1/jobs", json={"project_id": pid, "capability": "video.generate"}).json()
    assert client.post("/api/v1/workers/w-f02/lease", json={"job_id": j_exp["id"]}, headers=headers).status_code == 403
    with dbm.SessionLocal() as db:
        db.get(QualificationModel, qid).expiry = datetime.now(timezone.utc) + timedelta(days=30)
        db.commit()

    # F02: lease -> events dedup & block direct succeeded -> commit validation & idempotent replay
    f_out = tmp_path / "f02.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=d=1:s=64x36", str(f_out)], check=True)
    asset_info = _upload(client, f_out)
    other_asset_info = _upload(client, f_out)
    with dbm.SessionLocal() as db:
        db.get(AssetModel, asset_info["id"]).project_id = pid
        db.get(AssetModel, other_asset_info["id"]).project_id = "other-project"
        db.commit()
    lease = client.post("/api/v1/workers/w-f02/lease", json={"job_id": j_exp["id"]}, headers=headers).json()
    # Second video job on same single-GPU worker blocked while first is leased
    j_second = client.post("/api/v1/jobs", json={"project_id": pid, "capability": "video.generate"}).json()
    assert client.post("/api/v1/workers/w-f02/lease", json={"job_id": j_second["id"]}, headers=headers).status_code == 403

    # Remote worker asset lease scoping + Range 400/416
    far = Remote(client.app, client=(NAMES["far_away"], 50001))
    far.headers["Authorization"] = headers["Authorization"]
    assert far.get(f"/api/v1/assets/{other_asset_info['id']}/content").json()["detail"]["code"] == "asset_not_in_lease"
    with dbm.SessionLocal() as db:
        db.get(JobModel, j_exp["id"]).input_assets = [asset_info["id"]]
        db.commit()
    assert far.get(f"/api/v1/assets/{asset_info['id']}/content", headers={"Range": "bytes=0-15"}).status_code == 206
    assert far.get(f"/api/v1/assets/{asset_info['id']}/content", headers={"Range": "bytes=999999999-"}).status_code == 416
    assert far.get(f"/api/v1/assets/{asset_info['id']}/content", headers={"Range": "bytes=abc"}).status_code == 400

    ev_base = {"attempt_id": lease["attempt_id"], "fence": lease["fence"]}
    assert client.post(f"/api/v1/workers/w-f02/jobs/{j_exp['id']}/events", json={**ev_base, "seq": 1, "state": "succeeded"}, headers=headers).json()["detail"]["code"] == "use_commit"
    assert client.post(f"/api/v1/workers/w-f02/jobs/{j_exp['id']}/events", json={**ev_base, "seq": 2, "state": "running", "progress": 0.5, "log_delta": "half"}, headers=headers).status_code == 200
    assert client.post(f"/api/v1/workers/w-f02/jobs/{j_exp['id']}/events", json={**ev_base, "seq": 1, "state": "running", "progress": 0.1}, headers=headers).json().get("duplicate") is True

    # Commit rejects empty, wrong hash, cross-project asset; accepts valid and replays idempotently
    assert client.post(f"/api/v1/workers/w-f02/jobs/{j_exp['id']}/commit", json={**ev_base, "output_asset_ids": []}, headers=headers).json()["detail"]["code"] == "missing_outputs"
    assert client.post(f"/api/v1/workers/w-f02/jobs/{j_exp['id']}/commit", json={**ev_base, "output_asset_ids": [other_asset_info["id"]]}, headers=headers).json()["detail"]["code"] == "output_project_mismatch"
    assert client.post(f"/api/v1/workers/w-f02/jobs/{j_exp['id']}/commit", json={**ev_base, "output_asset_ids": [asset_info["id"]], "output_hashes": ["0" * 64]}, headers=headers).json()["detail"]["code"] == "output_hash_mismatch"
    ok_commit = client.post(f"/api/v1/workers/w-f02/jobs/{j_exp['id']}/commit", json={**ev_base, "output_asset_ids": [asset_info["id"]], "output_hashes": [asset_info["sha256"]], "idempotency_key": "commit-f02"}, headers=headers)
    assert ok_commit.status_code == 200 and ok_commit.json()["state"] == "succeeded"
    replay = client.post(f"/api/v1/workers/w-f02/jobs/{j_exp['id']}/commit", json={**ev_base, "output_asset_ids": [asset_info["id"]], "output_hashes": [asset_info["sha256"]], "idempotency_key": "commit-f02"}, headers=headers)
    assert replay.status_code == 200 and replay.json()["id"] == ok_commit.json()["id"]

    # F03: batch takes idempotency
    s1 = client.post(f"/api/v1/projects/{pid}/commands", json={"command": "add_shot", "payload": {"title": "一", "prompt": "海"}}).json()["project"]["shots"][0]["id"]
    t1 = client.post(f"/api/v1/projects/{pid}/takes", json={"shot_ids": [s1], "idempotency_key": "bt-f03"}).json()
    t2 = client.post(f"/api/v1/projects/{pid}/takes", json={"shot_ids": [s1], "idempotency_key": "bt-f03"}).json()
    assert t1["items"][0]["take_id"] == t2["items"][0]["take_id"]

    # F04: hard failure / missing disk film cannot be overridden by AI verdict or seen
    assert quality.passed(TakeModel(scores=[{"id": "missing", "name": "缺文件", "ok": False, "hard": True}, {"id": "director", "name": "AI", "ok": True, "soft": True}])) is False
    with dbm.SessionLocal() as db:
        _, _, gone_sha = production.vault().store_bytes(b"ephemeral-film")
        gone_asset = AssetModel(project_id=pid, sha256=gone_sha, size=14, mime="video/mp4", original_name="gone.mp4")
        db.add(gone_asset)
        db.flush()
        proj = db.get(ProjectModel, pid)
        proj.settings = {**proj.settings, "film": {"asset_id": gone_asset.id, "sha256": gone_sha, "seen": True, "check": [{"id": "ok", "ok": True, "name": "ok", "detail": ""}]}}
        db.commit()
        production.vault().object_path(gone_sha).unlink()
        assert quality.delivery(db, proj)["state"] == "wrong"
    assert client.post(f"/api/v1/projects/{pid}/film/seen").json()["detail"]["code"] == "missing_film"

    # F05: edited._clear protects uncommitted upload sessions
    with dbm.SessionLocal() as db:
        up_path, up_size, up_sha = production.vault().store_bytes(b"uploading-bytes")
        db.add(AssetModel(project_id=pid, sha256=up_sha, size=up_size, mime="video/mp4", source={"origin": edited.ORIGIN}, original_name="tmp.mp4"))
        db.add(UploadSessionModel(sha256=up_sha, size=up_size, media_type="video/mp4", filename="tmp.mp4", committed=False))
        db.commit()
        edited._clear(db, pid)
        assert up_path.is_file()

    # F06: publish detects duplicate by persisted asset_sha256 even after AssetModel row is deleted, and rejects project mismatch
    with dbm.SessionLocal() as db:
        acct = PublishAccountModel(platform="douyin", name="测试号", worker_id="publisher")
        db.add(acct)
        db.flush()
        db.add(JobModel(project_id=pid, kind="publish.video", input_assets=["deleted-asset-id"], params={"mode": "post", "account": acct.id, "platform": "douyin", "title": "旧", "asset_sha256": asset_info["sha256"]}, state="succeeded", idempotency_key=f"pub-old-{uuid.uuid4()}"))
        db.add(JobModel(project_id="desk", kind="publish.video", input_assets=[], params={"mode": "login", "account": acct.id, "platform": "douyin"}, state="succeeded", idempotency_key=f"pub-login-{uuid.uuid4()}"))
        db.commit()
        acct_id = acct.id
    dup = client.post("/api/v1/publish", json={"asset_id": asset_info["id"], "project_id": pid, "posts": [{"account_id": acct_id, "title": "再发"}]})
    assert dup.status_code == 409 and dup.json()["detail"]["code"] == "already_sent"
    wrong_proj = client.post("/api/v1/publish", json={"asset_id": asset_info["id"], "project_id": client.post("/api/v1/projects", json={"title": "别的"}).json()["id"], "posts": [{"account_id": acct_id, "title": "错项目"}]})
    assert wrong_proj.json()["detail"]["code"] == "project_mismatch"

    # F07: expired pairing token rejected with 401 token_expired
    with dbm.SessionLocal() as db:
        tok = db.scalar(select(PairingTokenModel).where(PairingTokenModel.worker_public_id == "w-f02"))
        tok.created_at = datetime.now(timezone.utc) - timedelta(days=91)
        db.commit()
    assert far.get(f"/api/v1/assets/{asset_info['id']}/content").json()["detail"]["code"] == "token_expired"


def test_backup_brings_everything_back(client: TestClient, tmp_path: Path):
    """备份：没做完的位置当场拒绝；存一份、改坏、恢复，项目和素材都回来；做到一半的标成没做完。放最后，它会换掉整个库。"""
    import asyncio

    from narralume_controller import backup, production
    from narralume_controller.helpers import save_preference

    url = "/api/v1/platform/backup"
    assert client.put(url, json={"place": "随便"}).status_code == 422
    assert client.put(url, json={"place": str(production.settings.resolved_data_dir() / "里面")}).status_code == 422
    assert client.put(url, json={"place": str(tmp_path / "存这里")}).json()["items"] == []
    pid = client.post("/api/v1/projects", json={"title": "备份前", "prompt": "灯塔"}).json()["id"]
    _, _, sha = production.vault().store_bytes("一张图".encode())
    asyncio.run(backup.doing("正在备份", backup.make))
    kept = client.get(url).json()["items"]
    assert len(kept) == 1 and kept[0]["bytes"] > 0 and client.get(url).json()["error"] == ""

    client.patch(f"/api/v1/projects/{pid}", json={"title": "改坏了"})
    later = client.post("/api/v1/projects", json={"title": "备份后"}).json()["id"]
    production.vault().object_path(sha).unlink()
    backup.restore(kept[0]["id"])
    assert client.get(f"/api/v1/projects/{pid}").json()["title"] == "备份前"
    assert client.get(f"/api/v1/projects/{later}").status_code == 404
    assert production.vault().object_path(sha).read_bytes() == "一张图".encode()
    assert not backup.busy(), "做到一半的都标成没做完，不会假装还在做"

    save_preference("backup.json", {"place": str(tmp_path / "没有" / "这里")})
    assert client.get(url).json()["error"]
