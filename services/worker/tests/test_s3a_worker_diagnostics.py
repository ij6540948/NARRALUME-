"""Stage S3A Worker tests: SAM3 HF-gated missing-checkpoint diagnostic, tools.json blind-test routing, optional_writes glossary, analysis_depth CLI differentiation & loudnorm -tp."""
from __future__ import annotations

import json
import re
from pathlib import Path

import pytest
from adapters import model_trust, tool_runner

REPO_ROOT = Path(__file__).resolve().parents[3]


def test_sam3_honest_missing_checkpoint_diagnostic(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    wf_cfg = json.loads((REPO_ROOT / "config" / "generation_workflows.json").read_text(encoding="utf-8"))
    sam3_entry = next(e for e in wf_cfg["capabilities"]["video.segment"] if e["model"] == "sam3")
    models_root = tmp_path / "models"
    monkeypatch.setenv("NARRALUME_MODELS_DIR", str(models_root))

    missing = model_trust.diagnose_missing_checkpoints(sam3_entry, model_roots=[models_root])
    assert missing["ok"] is False
    assert missing["code"] == "hf_gated_checkpoint_missing"
    assert missing["hf_gated"] is True
    assert missing["silent_fallback"] is False
    expected = models_root / "checkpoints" / "sam3.1_multiplex_fp16.safetensors"
    assert missing["missing"][0]["repo_id"] == "facebookresearch/sam3"
    assert Path(missing["missing"][0]["target_path"]) == expected
    assert str(expected) in missing["message"]

    expected.parent.mkdir(parents=True, exist_ok=True)
    expected.write_bytes(b"SAM3-CHECKPOINT-BYTES")
    present = model_trust.diagnose_missing_checkpoints(sam3_entry, model_roots=[models_root])
    assert present["ok"] is True
    assert present["code"] == "ok"
    assert present["missing"] == []
    assert len(present["present"]) == 1


def test_tools_localization_optional_writes_lip_dual_inputs_and_loudnorm(tmp_path: Path):
    cat = tool_runner.load(REPO_ROOT / "config" / "tools.json")
    # Default dubbing & lip-sync remain pyvideotrans & MuseTalk
    pv = tool_runner._choose(cat, "asr.transcribe", {"mode": "dub"})
    vl = tool_runner._choose(cat, "asr.transcribe", {"mode": "dub", "dub_engine": "videolingo"})
    mt = tool_runner._choose(cat, "audio.lip", {})
    ls = tool_runner._choose(cat, "audio.lip", {"lip_engine": "latentsync"})
    assert pv["name"] == "pyvideotrans" and vl["name"] == "VideoLingo"
    assert mt["name"] == "MuseTalk" and ls["name"] == "LatentSync"

    # P0-1: Real dub params build valid CLI commands with zero ToolError & optional_writes writes glossary.json only (no literal srt_from)
    out_dir = tmp_path / "out"
    out_dir.mkdir()
    dub_vals = {
        "home": tmp_path / "eng",
        "input": "/film.mp4",
        "out": out_dir.as_posix(),
        "from": "zh-cn",
        "to": "en",
        "voice": "en-US-JennyNeural",
        "subtitles": "1",
        "glossary_json": json.dumps({"霸总": "CEO"}, ensure_ascii=False),
    }
    pv_cmd = tool_runner._command(pv, dub_vals)
    vl_cmd = tool_runner._command(vl, dub_vals)
    assert "--voice_role" in pv_cmd and "en-US-JennyNeural" in pv_cmd and "--subtitle_type" in pv_cmd
    assert "--target-lang" in vl_cmd and "en" in vl_cmd
    assert "NARRALUME_GLOSSARY_PATH" in pv.get("env", {}) and "NARRALUME_GLOSSARY_PATH" in vl.get("env", {})
    assert "writes" not in pv and "optional_writes" in pv and "optional_writes" in vl
    # Execute real tool_runner.run() with optional_writes to prove glossary.json is written and missing srt_from/srt_to are skipped (never literal)
    import sys
    import threading
    real_cat = {
        "test.optwrite": [
            {
                "name": "optwrite_probe",
                "command": [sys.executable, "-c", "import os, pathlib; p=pathlib.Path(os.environ['NARRALUME_GLOSSARY_PATH']); (p.parent/'ok.txt').write_text(p.read_text(encoding='utf-8'), encoding='utf-8')"],
                "env": {"NARRALUME_GLOSSARY_PATH": "{out}/glossary.json"},
                "optional_writes": {"{from}.srt": "srt_from", "{to}.srt": "srt_to", "glossary.json": "glossary_json"},
                "outputs": ["ok.txt"],
            }
        ]
    }
    wdir = tmp_path / "run_opt"
    wdir.mkdir()
    _, outs = tool_runner.run(real_cat, REPO_ROOT / "config", "test.optwrite", {"from": "zh-cn", "to": "en", "glossary_json": dub_vals["glossary_json"]}, [], wdir, "", lambda *_: None, threading.Event())
    assert outs and json.loads(outs[0].read_text(encoding="utf-8")) == {"霸总": "CEO"}
    assert (wdir / "out" / "glossary.json").is_file()
    assert not (wdir / "out" / "zh-cn.srt").exists() and not (wdir / "out" / "en.srt").exists()

    # P0-1: Dual-input audio.lip builds valid commands for both MuseTalk and LatentSync
    lip_vals = {"home": tmp_path / "eng", "input": "/src.mp4", "input2": "/dubbed.mp4", "out": out_dir.as_posix()}
    mt_cmd = tool_runner._command(mt, lip_vals)
    ls_cmd = tool_runner._command(ls, lip_vals)
    yaml_text = mt["writes"]["task.yaml"].format_map(lip_vals)
    assert "/src.mp4" in yaml_text and "/dubbed.mp4" in yaml_text
    assert "--inference_config" in mt_cmd and "--video_path" in ls_cmd and "--audio_path" in ls_cmd

    # A25-12 loudnorm -t and -tp optional args
    loud = tool_runner._choose(cat, "audio.mix", {"mode": "loudnorm"})
    cmd_tp = tool_runner._command(loud, {"input": "/in.wav", "out": "/out", "lufs": -14, "true_peak": -1.0})
    assert "-t" in cmd_tp and "-14" in cmd_tp and "-tp" in cmd_tp and "-1.0" in cmd_tp
    cmd_no_tp = tool_runner._command(loud, {"input": "/in.wav", "out": "/out", "lufs": -16})
    assert "-t" in cmd_no_tp and "-16" in cmd_no_tp and "-tp" not in cmd_no_tp


def test_p1_3_analysis_depth_differentiated_cli_params():
    cat = tool_runner.load(REPO_ROOT / "config" / "tools.json")
    base_vals = {"input": "/v.mp4", "out": "/out", "vendor": (REPO_ROOT / "vendor").as_posix()}

    # P0-R1 safety: media.breakdown with eyes="" MUST NEVER pass --vlm or REA_VLM_BASE_URL (would 403 /eyes endpoint),
    # while still differentiating all 3 analysis_depth tiers via native rea-video flags.
    t_noai_full = tool_runner._choose(cat, "media.breakdown", {"eyes": "", "analysis_depth": "full_deep"})
    t_noai_std = tool_runner._choose(cat, "media.breakdown", {"eyes": "", "analysis_depth": "standard"})
    t_noai_kf = tool_runner._choose(cat, "media.breakdown", {"eyes": "", "analysis_depth": "keyframe_summary"})
    cmd_noai_full = tool_runner._command(t_noai_full, base_vals)
    cmd_noai_std = tool_runner._command(t_noai_std, base_vals)
    cmd_noai_kf = tool_runner._command(t_noai_kf, base_vals)
    for t, c in ((t_noai_full, cmd_noai_full), (t_noai_std, cmd_noai_std), (t_noai_kf, cmd_noai_kf)):
        assert "--no-vlm" in c and "--vlm" not in c
        assert "REA_VLM_BASE_URL" not in (t.get("env") or {})
    assert "--no-packaging" not in cmd_noai_full and "--no-ocr" not in cmd_noai_full
    assert "--no-packaging" in cmd_noai_std and "--no-ocr" not in cmd_noai_std
    assert "--no-packaging" in cmd_noai_kf and "--no-ocr" in cmd_noai_kf

    # media.breakdown with eyes="ai" differentiates full_deep (--vlm --workers 2), standard (--vlm --workers 1), keyframe_summary (--no-vlm --no-packaging --no-ocr)
    t_ai_full = tool_runner._choose(cat, "media.breakdown", {"eyes": "ai", "analysis_depth": "full_deep"})
    t_ai_std = tool_runner._choose(cat, "media.breakdown", {"eyes": "ai", "analysis_depth": "standard"})
    t_ai_kf = tool_runner._choose(cat, "media.breakdown", {"eyes": "ai", "analysis_depth": "keyframe_summary"})
    cmd_ai_full = tool_runner._command(t_ai_full, base_vals)
    cmd_ai_std = tool_runner._command(t_ai_std, base_vals)
    cmd_ai_kf = tool_runner._command(t_ai_kf, base_vals)
    cmd_ai_default = tool_runner._command(tool_runner._choose(cat, "media.breakdown", {"eyes": "ai"}), base_vals)
    cmd_plain_default = tool_runner._command(tool_runner._choose(cat, "media.breakdown", {}), base_vals)

    assert "--vlm" in cmd_ai_full and cmd_ai_full[cmd_ai_full.index("--workers") + 1] == "2"
    assert "REA_VLM_BASE_URL" in (t_ai_full.get("env") or {})
    assert "--vlm" in cmd_ai_std and cmd_ai_std[cmd_ai_std.index("--workers") + 1] == "1"
    assert "REA_VLM_BASE_URL" in (t_ai_std.get("env") or {})
    assert "--no-vlm" in cmd_ai_kf and "--no-packaging" in cmd_ai_kf and "--no-ocr" in cmd_ai_kf
    assert "REA_VLM_BASE_URL" not in (t_ai_kf.get("env") or {})
    assert "--vlm" in cmd_ai_default and cmd_ai_default[cmd_ai_default.index("--workers") + 1] == "2"
    assert "--no-vlm" in cmd_plain_default

    # vision.breakdown also differentiates all 3 analysis depths (local VLM sidecar)
    v_full = tool_runner._command(tool_runner._choose(cat, "vision.breakdown", {"analysis_depth": "full_deep"}), base_vals)
    v_std = tool_runner._command(tool_runner._choose(cat, "vision.breakdown", {"analysis_depth": "standard"}), base_vals)
    v_kf = tool_runner._command(tool_runner._choose(cat, "vision.breakdown", {"analysis_depth": "keyframe_summary"}), base_vals)
    assert "--vlm" in v_full and v_full[v_full.index("--workers") + 1] == "2"
    assert "--vlm" in v_std and v_std[v_std.index("--workers") + 1] == "1"
    assert "--no-vlm" in v_kf and "--vlm" not in v_kf
    assert not re.search(r"\{\w+\}", " ".join(cmd_ai_full))
