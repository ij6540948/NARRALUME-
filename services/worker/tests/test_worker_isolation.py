"""Unit tests for NARRALUME Worker hardware auto-detection & RTX 50xx vs RTX 3050 isolation."""
from __future__ import annotations

from adapters.engine_bridge import build_blackwell_comfyui_workflow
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


def test_blackwell_workflow_uses_kjnodes_sage_attention():
    wf = build_blackwell_comfyui_workflow("A girl walking toward a lighthouse at dusk")
    assert wf["2"]["class_type"] == "PathchSageAttentionKJ"
    assert wf["2"]["inputs"]["sage_attention"] == "sageattn_qk_int8_pv_fp16_cuda"


def test_probe_local_hardware_returns_valid_profile():
    hw = probe_local_hardware()
    assert hw["pool"] in {"video", "aux_cuda", "cpu"}
    assert hw["ram_bytes"] > 0


def test_temporal_worker_adapter_exports():
    from adapters.temporal_worker import NarralumeProductionWorkflow, execute_isolated_job

    assert NarralumeProductionWorkflow is not None
    assert callable(execute_isolated_job)

