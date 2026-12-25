"""R1-A remediation tests: P0 upstream fixes & mature OSS replacements (zero self-written engines)."""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import networkx as nx
import pluggy
import pysubs2
import pytest
import yaml
from adapters.mlt_project import MltProject
from fastapi import FastAPI
from fastapi.testclient import TestClient
from huggingface_hub.errors import GatedRepoError
from narralume_controller import config, lineage, loras, plugins
from narralume_controller import db as dbm
from narralume_controller.helpers import load_config
from narralume_controller.models import AssetModel, Base, JobModel
from narralume_controller.routers import core_v1
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

REPO_ROOT = Path(__file__).resolve().parents[3]
WORKER_PYTHON = REPO_ROOT / "services" / "worker" / ".venv" / "Scripts" / "python.exe"
NAMES = load_config("tests.json")["names"]


def _mem_session():
    eng = create_engine("sqlite:///:memory:", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(eng)
    return sessionmaker(bind=eng, autoflush=False, autocommit=False, expire_on_commit=False)


def _run_worker_python(code: str, env: dict[str, str] | None = None) -> dict[str, Any]:
    assert WORKER_PYTHON.is_file(), f"Worker venv python missing: {WORKER_PYTHON}"
    proc = subprocess.run(
        [str(WORKER_PYTHON), "-X", "utf8", "-c", code],
        cwd=str(REPO_ROOT),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=False,
        timeout=60,
    )
    assert proc.returncode == 0, f"Worker script failed:\nSTDOUT:\n{proc.stdout}\nSTDERR:\n{proc.stderr}"
    return json.loads(proc.stdout.strip().splitlines()[-1])


def test_r1a_1_ai_toolkit_absolute_paths_dataset_staging_captions_and_safetensors_recovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    """Verify build_train_config emits {out} paths & resume config, and tool_runner stages dataset + captions + collects .safetensors."""
    monkeypatch.setattr(loras.settings, "data_dir", str(tmp_path / "ctrl_data"))
    Session = _mem_session()
    with Session() as db:
        prev_cp = AssetModel(
            id="cp-prev-1",
            project_id="p-train",
            sha256="c" * 64,
            size=64,
            mime="application/octet-stream",
            original_name="linshuang_step000500.safetensors",
        )
        prev_job = JobModel(
            id="job-prev-1",
            project_id="p-train",
            kind="lora.train",
            state="failed",
            outputs=["cp-prev-1"],
            idempotency_key="prev-key-1",
            events=[{"state": "failed", "metrics": {"checkpoints": [{"step": 500, "filename": "linshuang_step000500.safetensors", "sha256": "c" * 64, "asset_id": "cp-prev-1"}]}}],
        )
        samples = [
            AssetModel(id=f"img-{i}", project_id="p-train", sha256=f"{i + 1:064x}", size=32, mime="image/png", original_name=f"sample_{i}.png")
            for i in range(3)
        ]
        db.add_all([prev_cp, prev_job, *samples])
        db.commit()

        yaml_text, manifest, _ = loras.build_train_config(
            db,
            name="linshuang_v2",
            family=NAMES["h3"],
            trigger_word="linshuang_tok",
            assets=samples,
            consent={"owner_confirmed": True, "rights_basis": "self_created"},
            project_id="p-train",
            resume_from_job_id="job-prev-1",
        )

    parsed_tpl = yaml.safe_load(yaml_text)
    proc_cfg = parsed_tpl["config"]["process"][0]
    assert proc_cfg["training_folder"] == "{out}/output"
    assert proc_cfg["datasets"][0]["folder_path"] == "{out}/dataset"
    assert proc_cfg["train"]["resume_from_checkpoint"] == "{out}/output/linshuang_v2/linshuang_step000500.safetensors"
    assert manifest["trigger_word"] == "linshuang_tok"
    assert manifest["sample_captions"] == {f"sample_{i}.png": "linshuang_tok" for i in range(3)}
    assert manifest["resume_checkpoint"]["filename"] == "linshuang_step000500.safetensors"

    # Execute real tool_runner.run inside worker venv with a stub ai-toolkit run.py
    payload_file = tmp_path / "payload.json"
    payload_file.write_text(
        json.dumps({"train_yaml": yaml_text, "manifest": manifest, "work_root": str(tmp_path)}),
        encoding="utf-8",
    )
    worker_code = f"""
import json, os, sys, threading
from pathlib import Path
import numpy as np
import yaml
from safetensors.numpy import save_file
from adapters import tool_runner
from adapters.gpu_discovery import config_path

data = json.loads(Path({str(payload_file)!r}).read_text(encoding="utf-8"))
work_root = Path(data["work_root"])
engines_dir = work_root / "engines"
os.environ["NARRALUME_ENGINES_DIR"] = str(engines_dir)

# Prepare fake installed ai-toolkit home with real executable run.py
catalog = tool_runner.load(config_path("tools.json"))
ai_spec = catalog["lora.train"][0]
assert ai_spec["stage_inputs_dir"] == "{{out}}/dataset"
assert ai_spec["expand_writes"] is True

ai_home = engines_dir / "ai-toolkit"
ai_home.mkdir(parents=True, exist_ok=True)
(ai_home / "installed.json").write_text(json.dumps({{"revision": ai_spec["source"]["revision"]}}), encoding="utf-8")
(ai_home / "run.py").write_text(
    "import sys, yaml\\n"
    "from pathlib import Path\\n"
    "import numpy as np\\n"
    "from safetensors.numpy import save_file\\n"
    "cfg = yaml.safe_load(Path(sys.argv[1]).read_text(encoding='utf-8'))\\n"
    "proc = cfg['config']['process'][0]\\n"
    "ds = Path(proc['datasets'][0]['folder_path'])\\n"
    "tf = Path(proc['training_folder'])\\n"
    "assert ds.is_absolute() and tf.is_absolute(), (ds, tf)\\n"
    "imgs = sorted(ds.glob('*.png'))\\n"
    "txts = sorted(ds.glob('*.txt'))\\n"
    "assert len(imgs) == 3 and len(txts) == 3, (imgs, txts)\\n"
    "assert all(t.read_text(encoding='utf-8').strip() == 'linshuang_tok' for t in txts)\\n"
    "out_dir = tf / cfg['config']['name']\\n"
    "out_dir.mkdir(parents=True, exist_ok=True)\\n"
    "save_file({{'w': np.array([1.0], dtype=np.float32)}}, str(out_dir / 'linshuang_final.safetensors'))\\n"
    "Path(sys.argv[3]).write_text('training complete', encoding='utf-8')\\n",
    encoding="utf-8",
)
ai_spec["python"] = sys.executable

inputs = []
for i in range(3):
    img = work_root / f"img-{{i}}.png"
    img.write_bytes(b"\\x89PNG\\r\\n\\x1a\\n" + bytes([i]) * 16)
    inputs.append(img)

job_work = work_root / "job_work"
job_work.mkdir()
params = {{
    "train_yaml": data["train_yaml"],
    "manifest_json": json.dumps(data["manifest"], ensure_ascii=False),
    "manifest": data["manifest"],
    "models_path": str(work_root / "models"),
}}
tool_name, outputs = tool_runner.run(
    catalog, config_path("tools.json").parent, "lora.train", params, inputs, job_work, os.environ["PATH"], lambda *_: None, threading.Event()
)
expanded = yaml.safe_load((job_work / "out" / "train.yaml").read_text(encoding="utf-8"))["config"]["process"][0]
print(json.dumps({{
    "tool": tool_name,
    "outputs": [p.name for p in outputs],
    "training_folder": expanded["training_folder"],
    "folder_path": expanded["datasets"][0]["folder_path"],
    "resume_from": expanded["train"]["resume_from_checkpoint"],
    "staged_txts": sorted(p.name for p in (job_work / "out" / "dataset").glob("*.txt")),
}}))
"""
    res = _run_worker_python(worker_code)
    assert res["tool"] == "ai-toolkit"
    assert "linshuang_final.safetensors" in res["outputs"]
    assert "{out}" not in res["training_folder"] and res["training_folder"].endswith("/out/output")
    assert "{out}" not in res["folder_path"] and res["folder_path"].endswith("/out/dataset")
    assert "{out}" not in res["resume_from"] and res["resume_from"].endswith("/linshuang_step000500.safetensors")
    assert res["staged_txts"] == ["img-0.txt", "img-1.txt", "img-2.txt"]


def test_r1a_2_starlette_native_file_response_range_206_and_416(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Verify core_v1.get_asset_content delegates RFC 7233 Range/206/416 directly to Starlette FileResponse."""
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "data"))
    Session = _mem_session()
    app = FastAPI()
    app.include_router(core_v1.router)

    def _override_db():
        with Session() as db:
            yield db

    app.dependency_overrides[dbm.get_db] = _override_db

    payload = bytes(range(64))
    vault = core_v1._vault()
    _, size, sha = vault.store_bytes(payload)
    with Session() as db:
        db.add(AssetModel(id="asset-rng-1", project_id="p1", sha256=sha, size=size, mime="application/octet-stream", original_name="clip.bin"))
        db.commit()

    client = TestClient(app)
    r_full = client.get("/api/v1/assets/asset-rng-1/content")
    assert r_full.status_code == 200
    assert r_full.content == payload
    assert r_full.headers.get("accept-ranges") == "bytes"
    assert r_full.headers.get("x-asset-sha256") == sha

    r_part = client.get("/api/v1/assets/asset-rng-1/content", headers={"Range": "bytes=0-15"})
    assert r_part.status_code == 206
    assert r_part.content == payload[:16]
    assert r_part.headers.get("content-range") == f"bytes 0-15/{len(payload)}"
    assert r_part.headers.get("x-asset-sha256") == sha

    r_oob = client.get("/api/v1/assets/asset-rng-1/content", headers={"Range": "bytes=999-1024"})
    assert r_oob.status_code == 416


def test_r1a_3_mlt_project_srt_via_pysubs2_with_budoux_wrapping():
    """Verify MltProject._srt builds standard SRT via pysubs2 and preserves BudouX Chinese wrapping."""
    long_zh = "清晨渡口的白雾缓缓散开船夫解开系在木桩上的缆绳准备启航前往对岸茶馆"
    cfg = load_config("render.json")
    cfg["presets"]["h264_standard"] = {**cfg["presets"]["h264_standard"], "width": 1080, "height": 1920}
    cfg |= {k: v for k, v in load_config("sound.json").items() if k.startswith("duck_")}
    tl = {
        "id": "tl-pysubs2",
        "fps": {"num": 24, "den": 1},
        "tracks": [
            {"id": "V1", "kind": "video", "order": 1, "muted": False, "clips": [{"id": "c1", "asset_id": "a1", "label": "镜1", "timeline_start_frame": 0, "timeline_duration_frames": 96}]},
            {"id": "T1", "kind": "subtitle", "order": 2, "muted": False, "clips": [{"id": "s1", "asset_id": None, "text": long_zh, "timeline_start_frame": 12, "timeline_duration_frames": 72}]},
        ],
    }
    built = MltProject(tl, cfg, "h264_standard", {"a1": "video/mp4"}).build()
    parsed = pysubs2.SSAFile.from_string(built["srt"], format_="srt")
    assert len(parsed) == 1
    assert parsed[0].start == 500 and parsed[0].end == 3500
    lines = parsed[0].plaintext.splitlines()
    assert len(lines) >= 2 and "".join(lines) == long_zh


def test_r1a_4_lineage_networkx_multi_hop_and_cycle_safe_stale():
    """Verify lineage.py uses NetworkX DiGraph for multi-hop descendants/ancestors and handles cycles safely."""
    assert hasattr(lineage, "nx") and lineage.nx is nx
    assert not hasattr(lineage, "_bfs_downstream")

    Session = _mem_session()
    with Session() as db:
        for aid in ("a-root", "a-mid-1", "a-mid-2", "a-leaf"):
            db.add(AssetModel(id=aid, project_id="p-nx", sha256=aid.ljust(64, "0"), size=10, mime="video/mp4", original_name=f"{aid}.mp4"))
        db.flush()
        lineage.record_edges(db, ["a-root"], ["a-mid-1", "a-mid-2"], "derived_from", "p-nx")
        lineage.record_edges(db, ["a-mid-1", "a-mid-2"], ["a-leaf"], "composed_from", "p-nx")
        # Introduce a cycle back to root to verify NetworkX traversal never loops infinitely
        lineage.record_edges(db, ["a-leaf"], ["a-root"], "feedback_loop", "p-nx")
        affected = lineage.mark_downstream_stale(db, "a-root", None, "上游更新", "p-nx")
        deps_root = lineage.get_dependencies(db, "a-root")
        deps_leaf = lineage.get_dependencies(db, "a-leaf")
        db.commit()

    assert set(affected) == {"a-mid-1", "a-mid-2", "a-leaf"}
    assert set(deps_root["all_downstream_ids"]) == {"a-mid-1", "a-mid-2", "a-leaf"}
    assert "a-root" in deps_leaf["all_upstream_ids"] and "a-mid-1" in deps_leaf["all_upstream_ids"]


def test_r1a_5_plugins_pluggy_manager_lifecycle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Verify plugins.py uses pluggy.PluginManager for register, query, and non-destructive unregister."""
    monkeypatch.setattr(config.settings, "data_dir", str(tmp_path / "plug_data"))
    manifest = {
        "id": "lut-pack-alpha",
        "name": "LUT Pack Alpha",
        "version": "1.2.0",
        "api_version_range": ">=1.0.0,<2.0.0",
        "entrypoint": "lut_pack:register",
        "sha256": "f" * 64,
        "permissions": {"network": "none", "filesystem": "sandbox_only", "capabilities": ["color.grade"]},
        "resources": {"max_memory_mb": 256, "max_cpu_cores": 1, "requires_gpu": False, "timeout_seconds": 30},
    }
    entry = plugins.register_plugin(manifest)
    assert entry["status"] == "active"

    pm = plugins.get_plugin_manager()
    assert isinstance(pm, pluggy.PluginManager)
    assert pm.has_plugin("lut-pack-alpha")
    assert [p["id"] for p in plugins.list_plugins()["plugins"]] == ["lut-pack-alpha"]

    removed = plugins.unregister_plugin("lut-pack-alpha")
    assert removed["uninstalled"] == "lut-pack-alpha"
    assert removed["preserved_metadata"]["legacy_project_metadata"]["fallback_label"] == "LUT Pack Alpha"
    assert not plugins.get_plugin_manager().has_plugin("lut-pack-alpha")
    assert "lut-pack-alpha" in plugins.list_plugins()["uninstalled_metadata"]


def test_r1a_6_loras_huggingface_uses_hf_api_and_respects_offline_and_private(monkeypatch: pytest.MonkeyPatch):
    """Verify loras._hugging_face delegates to huggingface_hub.HfApi().model_info without manual API URLs."""
    fake_sibling = SimpleNamespace(
        rfilename="weights/hero.safetensors",
        size=1024,
        lfs=SimpleNamespace(sha256="a" * 64, size=1024),
    )
    fake_info = SimpleNamespace(
        sha="deadbeef" * 5,
        card_data={"base_model": NAMES["wan"], "instance_prompt": "hero_style"},
        siblings=[fake_sibling],
    )
    called_args: list[tuple[str, bool]] = []

    class FakeHfApi:
        def model_info(self, repo_id: str, *, files_metadata: bool = False, **_kw):
            called_args.append((repo_id, files_metadata))
            return fake_info

    monkeypatch.setattr(loras, "HfApi", FakeHfApi)
    monkeypatch.setattr(loras, "is_offline_mode", lambda: False)
    res = loras.look_up("https://huggingface.co/demo-org/hero-lora")
    assert called_args == [("demo-org/hero-lora", True)]
    assert res["name"] == "hero-lora" and res["words"] == "hero_style"
    assert res["files"][0]["filename"] == "hero.safetensors" and res["files"][0]["sha256"] == "a" * 64

    class GatedHfApi:
        def model_info(self, *_a, **_kw):
            resp = httpx.Response(403, request=httpx.Request("GET", "https://huggingface.co/api/models/demo-org/private-lora"))
            raise GatedRepoError("gated", response=resp)

    monkeypatch.setattr(loras, "HfApi", GatedHfApi)
    with pytest.raises(Exception) as exc:
        loras.look_up("https://huggingface.co/demo-org/private-lora")
    assert getattr(exc.value, "detail", {}).get("code") == "private"

    monkeypatch.setattr(loras, "is_offline_mode", lambda: True)
    with pytest.raises(Exception) as off_exc:
        loras.look_up("https://huggingface.co/demo-org/hero-lora")
    assert getattr(off_exc.value, "status_code", None) == 503


def test_r1a_7_wangp_local_lora_cache_eviction_yaml_xml_and_blob_leak_fix(tmp_path: Path):
    """Verify worker fixes inside worker venv: WanGP local LoRAs, WanGP LRU eviction, PyYAML extra_model_paths, ET XML scrub, and diskcache blob pruning."""
    worker_code = f"""
import hashlib, json, os, time
from pathlib import Path
from types import SimpleNamespace
import numpy as np
import yaml
from safetensors.numpy import save_file
from adapters import comfy_cli_bridge as comfy, model_cache, model_trust, tool_runner
from adapters.gpu_discovery import config_path
from adapters.wangp.bridge import WanGP, _takes, settings_for
from narralume_worker import worker_entry

tmp = Path({str(tmp_path)!r})
names = json.loads(config_path("tests.json").read_text(encoding="utf-8"))["names"]
catalog = comfy.load_catalog(config_path("generation_workflows.json"))
wp_entry = comfy.choose(catalog, "video.generate", names["h3_wangp"], {{"image": [Path("a.png")]}})

# 1. WanGP local + uploaded/self-trained LoRA support
local_lora = tmp / "self_trained.safetensors"
save_file({{"w": np.array([1.0], dtype=np.float32)}}, str(local_lora))
local_sha = hashlib.sha256(local_lora.read_bytes()).hexdigest()

assert _takes({{"url": "https://example.com/a.safetensors"}}) is True
assert _takes({{"local_path": str(local_lora)}}) is True
assert _takes({{"asset_id": "asset-lora-1", "filename": "uploaded.safetensors"}}) is True
assert _takes({{"url": "https://example.com/evil.ckpt"}}) is False

wp = WanGP("wangp", catalog["engines"]["wangp"])
def fake_bring(asset_id: str, dest: Path):
    save_file({{"w": np.array([2.0], dtype=np.float32)}}, str(dest))

staged = wp._stage_loras(
    {{"loras": [{{"local_path": str(local_lora), "sha256": local_sha, "strength": 0.7}}, {{"asset_id": "a-up", "filename": "uploaded.safetensors", "strength": 0.9}}]}},
    tmp / "wp_work",
    fake_bring,
    lambda *_: None,
)
built = settings_for(wp_entry, {{"prompt": "海岸", **staged}}, {{"image": [Path("a.png")]}})
assert len(built["activated_loras"]) == 2
assert built["loras_multipliers"] == "0.7 0.9"

# 2. model_cache.evict_to_quota covers WanGP cache dir and respects protected_models
wp_cache = tmp / "wangp_ckpts"
wp_cache.mkdir()
cold = wp_cache / "cold_old.safetensors"
hot = wp_cache / "protected_live.safetensors"
cold.write_bytes(b"x" * 4096)
hot.write_bytes(b"y" * 4096)
os.utime(cold, (1000, 1000))
os.utime(hot, (time.time(), time.time()))
orig_hf, orig_comfy = model_cache.scan_hf_cache, model_cache.scan_comfy_models
model_cache.scan_hf_cache = lambda *_: {{"total_bytes": 0, "repos": []}}
model_cache.scan_comfy_models = lambda *_: {{"total_bytes": 0, "items": []}}
try:
    ev = model_cache.evict_to_quota(
        comfy_url="http://127.0.0.1:8188",
        quota_gb=5000 / (1024**3),
        protected_models={{"protected_live.safetensors"}},
        dry_run=False,
        wangp_dirs=[wp_cache],
    )
finally:
    model_cache.scan_hf_cache, model_cache.scan_comfy_models = orig_hf, orig_comfy

assert not cold.exists() and hot.exists()
assert any(item["source"] == "wangp" and item["name"] == "cold_old.safetensors" for item in ev["evicted"])

# 3. model_trust.sync_extra_model_paths via yaml.safe_dump (including space in dir name)
spaced_dir = tmp / "My Models Folder"
spaced_dir.mkdir()
yaml_out = model_trust.sync_extra_model_paths([spaced_dir], tmp / "extra_model_paths.yaml")
parsed_yaml = yaml.safe_load(yaml_out.read_text(encoding="utf-8"))
assert parsed_yaml["narralume_models"]["base_path"] == spaced_dir.resolve().as_posix()
assert parsed_yaml["narralume_models"]["loras"] == "loras"

# 4. worker_entry._scrub_service_xml_pairing_code via ElementTree (handles arbitrary attribute order)
svc_xml = tmp / "svc.xml"
svc_xml.write_text('<service><env value="SECRET-999" name="NARRALUME_PAIRING_CODE" /><env name="OTHER" value="KEEP" /></service>', encoding="utf-8")
assert worker_entry._scrub_service_xml_pairing_code(svc_xml) is True
xml_after = svc_xml.read_text(encoding="utf-8")
assert "SECRET-999" not in xml_after and "PAIRED_IN_KEYRING" in xml_after and "KEEP" in xml_after

# 5. worker_entry._download_inputs prunes blobs evicted from diskcache
os.environ["NARRALUME_ENGINES_DIR"] = str(tmp / "worker_eng")
agent = worker_entry.NarralumeWorkerAgent("http://127.0.0.1:1", "w-r1a", "code")
payload_a, payload_b = b"A" * 256, b"B" * 256
sha_a, sha_b = hashlib.sha256(payload_a).hexdigest(), hashlib.sha256(payload_b).hexdigest()
def fake_get(ref: str):
    raw = payload_a if "asset-a" in ref else payload_b
    return SimpleNamespace(raise_for_status=lambda: None, content=raw, headers={{"content-type": "application/octet-stream", "x-asset-sha256": hashlib.sha256(raw).hexdigest()}})
agent.http.get = fake_get
w1, w2 = tmp / "dl1", tmp / "dl2"
w1.mkdir(); w2.mkdir()
agent._download_inputs(["/api/v1/assets/asset-a/content"], w1)
blob_a = agent._input_cache_dir / "blobs" / sha_a[:2] / sha_a
assert blob_a.is_file()
agent._input_cache.delete("/api/v1/assets/asset-a/content")
agent._download_inputs(["/api/v1/assets/asset-b/content"], w2)
blob_b = agent._input_cache_dir / "blobs" / sha_b[:2] / sha_b
assert not blob_a.exists() and blob_b.is_file()

# 6. tools.json rea-video local vendor resolution + lang flags + whisperx hf_token/compute_type
tools_cat = tool_runner.load(config_path("tools.json"))
rea_tool = tool_runner._choose(tools_cat, "media.breakdown", {{}})
rea_cmd = tool_runner._command(
    rea_tool,
    {{"input": "a.mp4", "out": "o", "vendor": (config_path("tools.json").parent.parent / "vendor").as_posix(), "ocr_lang": "en", "asr_lang": "auto", "lang": "en"}},
    os.environ["PATH"],
)
assert any(p.endswith("/vendor/rea-video[asr,ocr]") for p in rea_cmd), rea_cmd
assert "--ocr-lang" in rea_cmd and "--asr-lang" in rea_cmd and "--lang" in rea_cmd

diarize_tool = tool_runner._choose(tools_cat, "asr.diarize", {{}})
diarize_cmd = tool_runner._command(diarize_tool, {{"input": "a.wav", "out": "o", "hf_token": "hf_demo", "compute_type": "int8"}}, os.environ["PATH"])
assert "--hf_token" in diarize_cmd and "hf_demo" in diarize_cmd and "--compute_type" in diarize_cmd and "int8" in diarize_cmd

print(json.dumps({{"ok": True, "activated_loras": len(built["activated_loras"]), "evicted_count": len(ev["evicted"])}}))
"""
    res = _run_worker_python(worker_code)
    assert res["ok"] is True and res["activated_loras"] == 2 and res["evicted_count"] == 1


def test_r1a_8_config_is_lan_or_local_ipaddress_and_specs_integrity():
    """Verify config._is_lan_or_local uses stdlib ipaddress (IPv4/IPv6/link-local) and specs/tools.json P0 fixes."""
    for local_or_lan in ("127.0.0.1", "localhost", "::1", "[::1]", "10.0.0.5", "172.16.4.2", NAMES["far_away"], "169.254.10.20", "fc00::1", "fe80::1", "studio.local"):
        assert config._is_lan_or_local(local_or_lan) is True, local_or_lan
    for public in ("8.8.8.8", "1.1.1.1", "2606:4700::1111", "huggingface.co", "api.github.com"):
        assert config._is_lan_or_local(public) is False, public

    tools_raw = (REPO_ROOT / "config" / "tools.json").read_text(encoding="utf-8")
    assert "@9512756" not in tools_raw
    tools_doc = json.loads(tools_raw)["capabilities"]
    reframe = next(t for t in tools_doc["media.proxy"] if t.get("when", {}).get("mode") == "reframe")
    assert "ffmpeg" in (reframe.get("own") or [])
    vbench = tools_doc["quality.score"][0]
    assert "dino_vitbase16_pretrain.pth" in vbench["parts"]["dino"]["url"].format(**vbench["parts"]["dino"])
    assert "sha256" not in vbench["parts"]["dino"]

    worker_spec = (REPO_ROOT / "packaging" / "narralume-worker.spec").read_text(encoding="utf-8")
    ctrl_spec = (REPO_ROOT / "packaging" / "narralume-controller.spec").read_text(encoding="utf-8")
    assert "openmontage" in worker_spec and '"tools"' in worker_spec and '"lib"' in worker_spec
    assert '"tools"' in ctrl_spec and '"networkx"' in ctrl_spec and '"pluggy"' in ctrl_spec
