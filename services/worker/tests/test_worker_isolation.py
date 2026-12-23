"""Unit tests for NARRALUME Worker hardware auto-detection & RTX 50xx vs RTX 3050 isolation."""
from __future__ import annotations

from pathlib import Path

import pytest

from adapters.gpu_discovery import classify_gpu_pool, probe_local_hardware
from narralume_worker.worker_entry import is_task_permitted_on_hardware


def test_rtx_5080_5070ti_5060ti_classified_as_video_pool_only():
    for name in ["NVIDIA GeForce RTX 5080", "NVIDIA GeForce RTX 5070 Ti", "NVIDIA GeForce RTX 5060 Ti"]:
        prof = classify_gpu_pool(name, 16 * 1024**3)
        assert prof["pool"] == "video"
        assert prof["task_queue"] == "narralume-video-50xx"
        assert prof["acceleration"]["sage_attention_mode"] == "kjnodes_patch_sageattn_qk_int8_pv_fp16_cuda"
        assert is_task_permitted_on_hardware(prof, "video.generate") is True
        assert is_task_permitted_on_hardware(prof, "image.keyframe") is True
        assert is_task_permitted_on_hardware(prof, "enhance.video") is True
        # Strictly refuses non-visual chores
        assert is_task_permitted_on_hardware(prof, "asr.transcribe") is False
        assert is_task_permitted_on_hardware(prof, "ocr.extract") is False
        assert is_task_permitted_on_hardware(prof, "audio.tts") is False
        assert is_task_permitted_on_hardware(prof, "media.proxy") is False


def test_any_large_nvidia_card_can_make_video():
    for name, gb in [("NVIDIA GeForce RTX 4090", 24), ("NVIDIA RTX A6000", 48), ("NVIDIA GeForce RTX 6090", 32)]:
        assert classify_gpu_pool(name, gb * 1024**3)["pool"] == "video"


def test_rtx_3050_8gb_classified_as_aux_and_refuses_all_video_gen():
    prof = classify_gpu_pool("NVIDIA GeForce RTX 3050", 8 * 1024**3)
    assert prof["pool"] == "aux_cuda"
    assert prof["task_queue"] == "narralume-aux-3050"
    assert is_task_permitted_on_hardware(prof, "asr.transcribe") is True
    assert is_task_permitted_on_hardware(prof, "audio.tts") is True
    assert is_task_permitted_on_hardware(prof, "audio.music") is True
    assert is_task_permitted_on_hardware(prof, "media.proxy") is True
    # Strictly refuses ALL video generation
    assert is_task_permitted_on_hardware(prof, "video.generate") is False
    assert is_task_permitted_on_hardware(prof, "video.extend") is False
    assert is_task_permitted_on_hardware(prof, "video.retake") is False


def test_probe_local_hardware_returns_valid_profile():
    hw = probe_local_hardware()
    assert hw["pool"] in {"video", "aux_cuda", "cpu"}
    assert hw["ram_bytes"] > 0


def test_aux_engines_strictly_refuses_video_generation(tmp_path):
    from adapters.aux_engines import execute_aux_task

    with pytest.raises(PermissionError):
        execute_aux_task("video.generate", {}, [], tmp_path)



def test_catalog_picks_official_template_by_media_and_model():
    from adapters import comfy_cli_bridge as comfy
    from narralume_worker.worker_entry import _catalog_path

    catalog = comfy.load_catalog(_catalog_path())
    image = {"image": [Path("a.png")]}
    assert comfy.choose(catalog, "video.generate", "default", image)["template"] == "video_minimax_h3_i2v"
    assert comfy.choose(catalog, "video.generate", "default", {})["template"] == "video_minimax_h3_t2v"
    assert comfy.choose(catalog, "video.generate", "wan-2.2", image)["template"] == "video_wan2_2_14B_i2v"
    with pytest.raises(comfy.ComfyCliError):
        comfy.choose(catalog, "enhance.video", "default", {})
