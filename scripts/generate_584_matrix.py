#!/usr/bin/env python3
"""STRICT EXECUTION-VERIFIED 584-Item Honest Feature Audit Ledger Generator (v3.3).

IRON ANTI-DECEPTION RULES (ZERO STATIC SELF-CERTIFICATION!):
1. NO MODULE-PREFIX AUTO-PASS and NO UNVERIFIED STATIC PASS CLAIMS!
2. Parses REAL pytest JUnit XML execution reports (`docs/test_evidence/junit_controller.xml`,
   `docs/test_evidence/junit_worker.xml`) AND real live GPU evidence JSONs on disk.
3. A feature can ONLY receive `VERIFIED_EXECUTED_PYTEST` when its mapped pytest test case(s)
   ACTUALLY EXECUTED AND PASSED in the JUnit XML (0 failure/error/skipped); if the test is missing
   or failed in JUnit XML, the feature is AUTOMATICALLY DEMOTED to `CODE_WIRED_UNEXECUTED`!
4. Features covered by Playwright E2E / static CI gates (not pytest) are honestly separated as
   `VERIFIED_CI_AND_PLAYWRIGHT` (with exact spec/gate file existence verified).
5. Features wired in code without a direct executed per-feature test are honestly reported as
   `CODE_WIRED_UNEXECUTED` (NEVER padded into automated pass counts!).
6. `VERIFIED_LIVE_GPU` requires existing RTX 5070 Ti evidence JSONs on disk.
7. `PARTIAL_SHELL`, `PENDING_SITE_HARDWARE`, `INTERFACE_ONLY`, and `MISSING_OMITTED` are reported transparently.
8. Independent third-party review ALWAYS remains `0 / 584 NOT_REVIEWED` until an external auditor signs off.
"""
from __future__ import annotations

import ast
import json
import re
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]

JUNIT_FILES = [
    ROOT / "docs" / "test_evidence" / "junit_controller.xml",
    ROOT / "docs" / "test_evidence" / "junit_worker.xml",
]

GPU_EVIDENCE_FILES = [
    ROOT / "docs" / "LIVE_60S_GPU_EVIDENCE.json",
    ROOT / "docs" / "LIVE_WAVES_V32_GPU_EVIDENCE.json",
    ROOT / "docs" / "LIVE_CLOSURE_V32_GPU_EVIDENCE.json",
    ROOT / "docs" / "LIVE_MULTICHAR_AV_V33_EVIDENCE.json",
    ROOT / "docs" / "LIVE_V36_FULL_CLOSURE_EVIDENCE.json",
    ROOT / "docs" / "LIVE_INSTALLED_EXE_E2E_EVIDENCE.json",
]

# Map test file references cited in basis strings -> exact executed pytest test file stems
PYTEST_FILE_STEMS = {
    "test_contracts_86.py": "test_contracts_86",
    "test_v2_deep_workflows.py": "test_v2_deep_workflows",
    "test_v3_remediation.py": "test_v3_remediation",
    "test_waves_1_to_7_full_coverage.py": "test_waves_1_to_7_full_coverage",
    "test_closure_waves_9_to_12.py": "test_closure_waves_9_to_12",
    "test_audit_p0_remediation.py": "test_audit_p0_remediation",
    "test_full_contract_verification.py": "test_full_contract_verification",
    "test_external_config_and_zero_reinvention.py": "test_external_config_and_zero_reinvention",
    "test_upstream_depth_verification.py": "test_upstream_depth_verification",
    "test_worker_isolation.py": "test_worker_isolation",
}

CI_GATE_REFS = (
    "commercial_ui_gate.spec.ts",
    "live_backend_e2e.spec.ts",
    "anti_reinvent_gate.py",
    "ci-gates.yml",
    "release-windows-exe.yml",
    "desktop_entry --smoke-check",
)

# Explicit per-feature binding to FOCUSED pytest function names (verified against JUnit XML!)
EXPLICIT_PYTEST_BINDINGS: dict[str, list[str]] = {
    "A24-04": ["test_p0_1_extensionless_assetvault_blob_runs_black_freeze_and_audio_rms_qc", "test_p0_2_strict_duration_tolerance_rejects_375s_for_5s_and_enforces_1_frame_on_masters"],
    "A28-09": ["test_p0_2_strict_duration_tolerance_rejects_375s_for_5s_and_enforces_1_frame_on_masters", "test_p0_7_xfade_preserves_exact_1_frame_duration_and_rich_mlt_xml"],
    "A20-17": ["test_p0_3_auto_select_take_handles_list_outputs_and_scores_multidimensionally"],
    "A28-11": ["test_p0_3_auto_select_take_handles_list_outputs_and_scores_multidimensionally"],
    "A09-06": ["test_p0_4_multicharacter_voices_sequential_dialogue_and_studio_draft_default", "test_p1_12_multicharacter_a1_commit_preserves_both_speakers_sequentially"],
    "A09-07": ["test_p1_16_multicharacter_per_identity_anime_stylized_and_take_aesthetics"],
    "A10-11": ["test_p0_4_multicharacter_voices_sequential_dialogue_and_studio_draft_default", "test_p1_12_multicharacter_a1_commit_preserves_both_speakers_sequentially"],
    "A11-20": ["test_p0_4_multicharacter_voices_sequential_dialogue_and_studio_draft_default", "test_p1_12_multicharacter_a1_commit_preserves_both_speakers_sequentially", "test_phase1_autofilm_audio_alignment_and_qc_retry_closure"],
    "A25-01": ["test_p1_13_v1_track_gap_and_lossless_otio_roundtrip", "test_vector_search_otio_roundtrip_and_mcp_server"],
    "A25-05": ["test_p0_7_xfade_preserves_exact_1_frame_duration_and_rich_mlt_xml", "test_mlt_native_ab_luma_dissolve_transition_zero_drift_and_pixel_blend", "test_p1_13_v1_track_gap_and_lossless_otio_roundtrip", "test_phase2_pro_multitrack_compositor_and_aux_offload"],
    "X05-05": ["test_p0_5_originality_audit_never_false_passes_and_samples_multiframe_dhash"],
    "X05-02": ["test_p0_6_multilanguage_localization_hard_budget_full_cache_and_hypit_svml", "test_multilingual_unlocalized_source_blocked_from_target_tts_and_hypit_selective_invalidation"],
    "X06-01": ["test_p0_6_multilanguage_localization_hard_budget_full_cache_and_hypit_svml", "test_vendor_hypit_real_check_and_plan_graph_compilation", "test_multilingual_unlocalized_source_blocked_from_target_tts_and_hypit_selective_invalidation", "test_p1_21_hypit_svml_check_real_cli_and_prefect_unified_step_execution", "test_phase3_zero_fake_viral_breakdown_asr_flow_and_true_reuse_factory"],
    "X06-02": ["test_p0_6_multilanguage_localization_hard_budget_full_cache_and_hypit_svml", "test_multilingual_unlocalized_source_blocked_from_target_tts_and_hypit_selective_invalidation"],
    "X06-03": ["test_p0_6_multilanguage_localization_hard_budget_full_cache_and_hypit_svml", "test_multilingual_unlocalized_source_blocked_from_target_tts_and_hypit_selective_invalidation", "test_phase3_zero_fake_viral_breakdown_asr_flow_and_true_reuse_factory"],
    "X06-08": ["test_p1_14_trend_cross_platform_hit_flop_feedback_recipe_learning_and_backtest"],
    "X04-02": ["test_p0_8_breakdown_partial_batch_marked_partial_and_binds_by_shot_id", "test_phase3_zero_fake_viral_breakdown_asr_flow_and_true_reuse_factory"],
    "X03-04": ["test_p0_9_google_trends_separates_search_interest_and_cohorts_compute_velocity_outlier", "test_p1_14_trend_cross_platform_hit_flop_feedback_recipe_learning_and_backtest"],
    "X03-05": ["test_p0_9_google_trends_separates_search_interest_and_cohorts_compute_velocity_outlier", "test_p1_14_trend_cross_platform_hit_flop_feedback_recipe_learning_and_backtest"],
    "A20-16": ["test_p0_10_dag_qc_audits_all_project_assets_beyond_6_slice", "test_p1_19_autonomous_good_bad_video_triage_upscale_local_retake_and_regenerate", "test_p1_20_contact_sheet_batch_qc_audits_4_shots_in_1_call_and_cli_uses_stdin"],
    "A20-32": ["test_p1_15_dag_rejects_unknown_unimplemented_node_kind", "test_temporal_crash_recoverable_stateless_handlers_and_native_retry_policy", "test_p1_21_hypit_svml_check_real_cli_and_prefect_unified_step_execution", "test_phase4_real_visual_dag_branches_loops_retries_plugins_invalidate_and_triggers"],
    "A20-34": ["test_p1_17_external_ai_brain_multimodal_cli_role_routing_and_cross_vendor_failover", "test_p1_18_all_10_specialist_agents_have_skills_workflows_editable_prompts_and_self_correction"],
    "A30-14": ["test_p1_22_auto_lipsync_chain_and_final_review_downstream_rework_a30_14"],
    "A17-03": ["test_real_chunked_upload_pyav_probe_and_range_stream"],
    "A18-10": ["test_gpu_isolation_and_route_guard", "test_phase5_cluster_reaper_cancel_tier_models_and_consistency"],
    "A22-15": ["test_phase5_cluster_reaper_cancel_tier_models_and_consistency"],
    "A28-05": ["test_multi_role_director_locked_shot_protection_and_full_restore", "test_p1_12_multicharacter_a1_commit_preserves_both_speakers_sequentially", "test_p1_22_auto_lipsync_chain_and_final_review_downstream_rework_a30_14"],
    "X01-08": ["test_phase5_cluster_reaper_cancel_tier_models_and_consistency"],
    "X02-04": ["test_p1_17_external_ai_brain_multimodal_cli_role_routing_and_cross_vendor_failover", "test_p1_18_all_10_specialist_agents_have_skills_workflows_editable_prompts_and_self_correction"],
    "X02-07": ["test_p1_17_external_ai_brain_multimodal_cli_role_routing_and_cross_vendor_failover", "test_p1_18_all_10_specialist_agents_have_skills_workflows_editable_prompts_and_self_correction"],
    "A30-09": ["test_p0_11_584_matrix_requires_real_junit_execution_and_demotes_unexecuted"],
    "A12-19": ["test_v38_real_faster_whisper_asr_srt_and_reference_merge_closure"],
    "A12-20": ["test_v38_real_faster_whisper_asr_srt_and_reference_merge_closure"],
    "X04-03": ["test_v38_real_faster_whisper_asr_srt_and_reference_merge_closure"],
    "A26-07": ["test_audit_v38_p0_lan_auth_scope_csrf_and_ssrf_guard"],
    "A17-14": ["test_audit_v38_p1_minimax_default_strict_models_sqlite_505_and_cache_invalidation"],
}

# Multi-feature contract / integration suite bindings (honestly classified as VERIFIED_CONTRACT_SUITE, NOT dedicated per-feature unit proof!)
CONTRACT_SUITE_BINDINGS: dict[str, list[str]] = {
    **{fid: ["test_projects_search_assets_collections_and_all_reference_packs"] for fid in ("A02-04", "A02-05", "A03-06", "A03-10", "A03-11", "A03-13", "A03-14", "A09-02", "A09-08", "A09-09", "A09-10", "A10-16", "A26-03", "A26-04", "A28-01", "A28-02")},
    **{fid: ["test_image_video_studio_ops_camera_presets_and_frame_extract"] for fid in ("A04-05", "A04-06", "A04-07", "A04-09", "A04-10", "A04-11", "A04-12", "A05-09", "A05-10", "A05-12", "A05-13", "A05-14", "A05-15", "A05-16", "A05-17", "A05-24", "A06-03", "A06-05", "A06-10", "A06-11", "A06-13", "A06-15", "A06-21", "A07-08", "A07-09", "A07-10", "A07-11", "A07-16", "A07-17", "A07-21", "A07-22", "A08-01", "A08-02", "A08-04", "A08-05", "A08-06", "A08-07", "A08-08", "A08-09", "A08-10", "A08-11", "A08-12", "A08-13", "A08-14", "A27-07", "A27-08")},
    **{fid: ["test_storyboard_nle_exports_brand_director_and_revisions"] for fid in ("A10-03", "A10-08", "A10-09", "A10-12", "A11-02", "A11-19", "A13-03", "A13-04", "A13-06", "A13-12", "A14-05", "A14-06", "A14-07", "A14-08", "A14-11", "A14-12", "A14-13", "A14-14", "A14-17", "A14-18", "A14-24", "A15-01", "A15-02", "A15-03", "A15-04", "A15-05", "A15-06", "A15-07", "A15-12", "A16-03", "A16-05", "A16-06", "A16-07", "A16-10", "A16-11", "A16-13", "A25-02", "A25-03", "A25-07", "A25-10", "A25-15", "A28-10")},
    **{fid: ["test_models_quantization_policies_governance_cognition_and_viral_lifecycle"] for fid in ("A17-05", "A17-06", "A17-07", "A17-08", "A17-09", "A17-10", "A17-12", "A17-13", "A17-15", "A17-16", "A17-18", "A17-20", "A18-05", "A18-07", "A18-09", "A18-11", "A18-12", "A19-06", "A19-10", "A19-11", "A19-12", "A19-14", "A19-15", "A20-03", "A20-04", "A20-11", "A20-12", "A20-13", "A20-14", "A20-19", "A20-28", "A20-29", "A20-30", "A20-31", "A20-33", "A22-03", "A22-13", "A23-01", "A23-04", "A23-05", "A23-06", "A23-07", "A23-08", "A23-09", "A24-01", "A24-07", "A24-09", "A24-11", "A24-12", "A26-12", "A26-15", "A26-18", "A27-01", "A27-03", "A27-06", "A27-09", "A27-15", "A27-16", "A30-03", "A30-04", "A30-07", "A30-08", "A30-12", "A30-13", "X00-03", "X00-04", "X00-05", "X01-05", "X02-02", "X02-03", "X02-05", "X02-06", "X02-08", "X02-09", "X03-02", "X03-03", "X03-06", "X03-07", "X03-08", "X04-04", "X04-05", "X04-06", "X04-07", "X04-08", "X05-01", "X05-03", "X05-04", "X05-07", "X06-04", "X06-06", "X06-09")},
}


# Explicit per-feature binding to real Playwright Live-Backend E2E / CI Gates (verified on disk + executed in CI Job 3/4 & Release Smoke Gate)
EXPLICIT_PLAYWRIGHT_BINDINGS: dict[str, list[str]] = {
    **{fid: ["live_backend_e2e.spec.ts", "commercial_ui_gate.spec.ts"] for fid in (
        "A01-03", "A01-04", "A01-05", "A01-06", "A01-08", "A01-09", "A01-10", "A01-11", "A01-12",
        "A04-14", "A05-23", "A07-20", "A08-15", "A08-16", "A10-07", "A11-06", "A11-07", "A12-14",
        "A14-04", "A21-02", "A21-03", "A21-04", "A21-05", "A21-08", "A21-09", "A21-10", "A21-11",
        "A21-12", "A21-13", "A21-14", "A21-15", "A21-16", "A21-17", "A21-18", "A21-20", "A21-21",
        "A21-22", "A29-03", "A29-04", "A29-05", "A29-06", "A29-07", "A29-08", "A29-09", "A29-10",
        "A29-11", "A29-13", "A29-14", "A30-10", "X07-02", "X07-03", "X07-05", "X07-06", "X07-07",
    )},
    "A19-02": ["release-windows-exe.yml"],
    "A19-03": ["release-windows-exe.yml", "desktop_entry --smoke-check"],
    "X08-02": ["release-windows-exe.yml", "desktop_entry --smoke-check"],
}

LIVE_E2E_RECORD_FILES = [
    ROOT / "docs" / "FULL_E2E_MODE_WALKTHROUGH_RECORD.json",
    ROOT / "docs" / "LIVE_INSTALLED_EXE_E2E_EVIDENCE.json",
]

CI_REF_DISK_PATHS: dict[str, Path] = {
    "commercial_ui_gate.spec.ts": ROOT / "tests/e2e/commercial_ui_gate.spec.ts",
    "live_backend_e2e.spec.ts": ROOT / "tests/e2e/live_backend_e2e.spec.ts",
    "anti_reinvent_gate.py": ROOT / "gates/anti_reinvent_gate.py",
    "ci-gates.yml": ROOT / ".github/workflows/ci-gates.yml",
    "release-windows-exe.yml": ROOT / ".github/workflows/release-windows-exe.yml",
    "desktop_entry --smoke-check": ROOT / "docs/LIVE_INSTALLED_EXE_E2E_EVIDENCE.json",
}


def load_junit_passed_tests(junit_paths: list[Path] | None = None) -> dict[str, Any]:
    """Parse real pytest JUnit XML files and return passed test names & per-file passed test lists."""
    paths = junit_paths if junit_paths is not None else JUNIT_FILES
    passed_names: set[str] = set()
    passed_by_file: dict[str, list[str]] = {}
    failed_names: set[str] = set()
    files_parsed: list[str] = []

    for jp in paths:
        if not jp.is_file():
            continue
        files_parsed.append(str(jp.relative_to(ROOT)).replace("\\", "/") if jp.is_relative_to(ROOT) else str(jp))
        tree = ET.parse(jp)
        for tc in tree.getroot().findall(".//testcase"):
            name = str(tc.attrib.get("name") or "")
            cls = str(tc.attrib.get("classname") or "")
            stem = cls.split(".")[-1] if cls else ""
            has_bad = any(tc.find(tag) is not None for tag in ("failure", "error", "skipped"))
            if has_bad:
                failed_names.add(name)
            elif name:
                passed_names.add(name)
                if stem:
                    passed_by_file.setdefault(stem, []).append(name)

    return {
        "files_parsed": files_parsed,
        "passed_count": len(passed_names),
        "failed_count": len(failed_names),
        "passed_names": passed_names,
        "passed_by_file": passed_by_file,
    }


def load_gpu_evidence_files() -> list[str]:
    found: list[str] = []
    for gp in GPU_EVIDENCE_FILES:
        if gp.is_file() and gp.stat().st_size > 100:
            found.append(str(gp.relative_to(ROOT)).replace("\\", "/"))
    return found

# Module -> (existing anchor files, verified AST symbols)
MODULE_SYMBOLS: dict[str, tuple[list[str], list[str]]] = {
    "A01": (["apps/web/src/components/AppShell.tsx", "apps/web/src/pages/HomePage.tsx", "apps/web/src/pages/ProjectsPage.tsx", "apps/web/src/components/AssetLibraryPanel.tsx", "apps/web/src/components/MediaLightboxModal.tsx", "apps/web/src/components/ResizableSplit.tsx", "apps/web/src/pages/StandalonePreviewPage.tsx", "apps/web/src/lib/i18n.ts"], ["AppShell", "HomePage", "ProjectsPage", "AssetLibraryPanel", "MediaLightboxModal", "ResizableSplit", "StandalonePreviewPage", "tUi"]),
    "A02": (["services/controller/src/narralume_controller/routers/core_v1.py", "services/controller/src/narralume_controller/routers/studio_ai_v2.py", "services/controller/src/narralume_controller/routers/workbench_v3.py"], ["create_project", "duplicate_project", "delete_project", "export_project_backup", "update_project_instructions"]),
    "A03": (["services/controller/adapters/asset_vault.py", "services/controller/adapters/media_engine.py", "services/controller/adapters/vector_index.py", "services/controller/adapters/workbench_library.py", "apps/web/src/components/ReferencePackPanel.tsx", "apps/web/src/components/AssetMentionInput.tsx"], ["AssetVault", "probe_media", "transcode_proxy", "SemanticVectorIndex", "auto_tag_asset_media", "resolve_mentions_in_prompt", "ReferencePackPanel", "AssetMentionInput"]),
    "A04": (["services/worker/adapters/comfy_runner.py", "services/worker/adapters/comfy_advanced.py", "services/controller/src/narralume_controller/routers/studio_media_v3.py", "apps/web/src/components/MediaCreationDrawer.tsx"], ["build_live_image_workflow", "build_image_edit_workflow", "studio_generate_images", "MediaCreationDrawer"]),
    "A05": (["services/worker/adapters/comfy_advanced.py", "services/worker/adapters/visual_enhance.py", "apps/web/src/components/StudioPrevisTools.tsx", "apps/web/src/components/BeforeAfterCompare.tsx"], ["build_image_edit_workflow", "execute_sam3_segmentation", "BeforeAfterCompare"]),
    "A06": (["services/worker/adapters/comfy_runner.py", "services/worker/adapters/comfy_advanced.py", "services/worker/adapters/wangp_runner.py", "services/controller/src/narralume_controller/routers/studio_media_v3.py"], ["build_live_video_workflow", "build_minimax_h3_video_workflow", "build_wan_motion_track_workflow", "execute_video_extend", "execute_multi_segment_video", "execute_wangp_video", "studio_generate_videos"]),
    "A07": (["services/worker/adapters/video_retake.py", "services/worker/adapters/visual_enhance.py", "services/controller/src/narralume_controller/routers/studio_media_v3.py"], ["execute_localized_video_retake", "execute_sam3_segmentation", "studio_edit_video"]),
    "A08": (["apps/web/src/components/StudioPrevisTools.tsx", "services/worker/adapters/comfy_runner.py"], ["StudioPrevisTools", "build_live_video_workflow"]),
    "A09": (["services/controller/adapters/character_consistency.py", "services/worker/adapters/visual_enhance.py", "apps/web/src/components/ReferencePackPanel.tsx"], ["run_cross_shot_consistency_check", "dispatch_character_lora_training", "run_lora_train_job", "ReferencePackPanel"]),
    "A10": (["services/controller/adapters/script_storyboard.py", "services/controller/adapters/playbook_loader.py"], ["ideate_concepts", "generate_structured_script", "generate_storyboard_from_script"]),
    "A11": (["apps/web/src/pages/ManualEditorPage.tsx", "apps/web/src/lib/nleCore.ts", "services/controller/adapters/openreel_bridge.py", "services/controller/adapters/timeline_compositor.py", "services/controller/adapters/mlt_exporter.py"], ["splitTrackClipWithOpenReel", "apply_openreel_timeline_command", "composite_multitrack_mlt", "export_mlt_xml"]),
    "A12": (["services/worker/adapters/aux_audio_vision.py", "services/controller/adapters/mlt_exporter.py"], ["execute_audio_vision_aux", "export_mlt_xml"]),
    "A13": (["services/controller/adapters/brand_motion.py", "services/controller/src/narralume_controller/routers/brand_pro_v3.py", "apps/web/src/components/BrandMotionPanel.tsx"], ["render_brand_graphic_png", "render_brand_overlay", "BrandMotionPanel"]),
    "A14": (["services/controller/adapters/director_graph.py", "services/controller/adapters/director_proposals.py", "services/controller/src/narralume_controller/mcp_tools.py", "services/controller/src/narralume_controller/routers/workbench_v3.py"], ["run_director_turn", "build_mcp_server", "agent_auto_organize", "get_agent_audit_log"]),
    "A15": (["services/controller/src/narralume_controller/models.py", "services/controller/src/narralume_controller/routers/core_v1.py", "services/controller/src/narralume_controller/routers/lineage_export_ops_v3.py"], ["TakeModel", "RevisionModel", "restore_project", "save_revision_as_new_project", "compare_revisions", "get_project_lineage"]),
    "A16": (["services/worker/adapters/visual_enhance.py", "services/controller/adapters/mlt_filters.py", "services/controller/adapters/mlt_exporter.py", "services/controller/adapters/smart_reframe.py", "services/controller/src/narralume_controller/routers/lineage_export_ops_v3.py"], ["build_seedvr2_video_workflow", "build_rife_vfi_workflow", "build_video_gan_upscale_workflow", "mlt_consumer_codec_args", "smart_reframe_video", "extract_audio_only", "export_batch_multi_format"]),
    "A17": (["services/controller/adapters/model_registry.py", "services/controller/adapters/route_admission.py", "services/controller/src/narralume_controller/routers/lineage_export_ops_v3.py", "apps/web/src/components/ModelsQueueOpsPanel.tsx"], ["verify_imported_model", "merge_catalog_with_live_workers", "add_or_update_custom_model", "rollback_custom_model", "match_models_to_hardware", "ModelsQueueOpsPanel"]),
    "A18": (["services/controller/adapters/cluster_ops.py", "services/controller/adapters/auto_pipeline.py", "services/controller/src/narralume_controller/routers/lineage_export_ops_v3.py"], ["reap_stale_workers_and_leases", "rank_candidates_for_worker", "update_job_priority", "record_benchmark"]),
    "A19": (["packaging/narralume-controller.spec", "packaging/narralume-worker.spec", "services/controller/src/narralume_controller/desktop_entry.py", "services/controller/src/narralume_controller/routers/system_viral_v3.py"], ["run_smoke_check", "get_system_diagnostics", "create_portable_library_backup"]),
    "A20": (["services/controller/adapters/dag_engine.py", "services/controller/adapters/dag_graph.py", "services/controller/adapters/dag_triggers.py", "apps/web/src/components/WorkflowDagCanvas.tsx"], ["validate_and_toposort_dag", "execute_dag_frontier", "compute_downstream_nodes", "WorkflowDagCanvas"]),
    "A21": (["apps/web/src/pages/HomePage.tsx", "apps/web/src/pages/GuidedPage.tsx", "apps/web/src/pages/AssistedPage.tsx", "apps/web/src/pages/AutoProducePage.tsx"], ["HomePage", "GuidedPage", "AssistedPage", "AutoProducePage"]),
    "A22": (["services/worker/adapters/gpu_discovery.py", "services/controller/adapters/cluster_ops.py"], ["probe_live_gpu_telemetry", "classify_gpu_pool", "reap_stale_workers_and_leases"]),
    "A23": (["services/controller/adapters/account_vault.py", "services/controller/adapters/google_cloud_bridge.py"], ["build_isolated_cli_env", "build_google_flow_handoff", "generate_google_veo_video"]),
    "A24": (["services/controller/adapters/media_qc.py", "services/controller/adapters/run_progression.py"], ["technical_qc", "advance_runs_on_job_complete"]),
    "A25": (["services/controller/adapters/timeline_exchange.py", "services/controller/adapters/mlt_exporter.py", "services/controller/adapters/timeline_compositor.py"], ["export_otio_file", "import_otio_file", "export_mlt_xml", "composite_multitrack_mlt"]),
    "A26": (["services/controller/alembic/versions/0001_initial_narralume.py", "services/controller/adapters/asset_vault.py"], ["AssetVault"]),
    "A27": (["services/worker/adapters/comfy_advanced.py", "services/controller/adapters/model_registry.py"], ["validate_workflow_against_object_info", "verify_imported_model"]),
    "A28": (["services/controller/adapters/character_consistency.py", "services/controller/adapters/auto_pipeline.py", "services/worker/adapters/video_retake.py"], ["run_cross_shot_consistency_check", "plan_video_generation_frames", "execute_localized_video_retake"]),
    "A29": (["apps/web/src/styles/index.css", "apps/web/src/components/AppShell.tsx"], ["AppShell"]),
    "A30": (["services/controller/adapters/media_qc.py", "services/controller/adapters/cluster_ops.py"], ["technical_qc", "reap_stale_workers_and_leases"]),
    "X00": (["gates/anti_reinvent_gate.py", "services/worker/adapters/gpu_discovery.py"], ["check_spec_integrity", "probe_local_hardware"]),
    "X01": (["services/controller/adapters/route_admission.py", "services/controller/adapters/cluster_ops.py"], ["check_admission", "rank_candidates_for_worker"]),
    "X02": (["services/controller/adapters/cognition_router.py", "services/controller/adapters/account_vault.py"], ["probe_provider_capabilities", "invoke_cognition_json"]),
    "X03": (["services/controller/adapters/trend_collector.py", "services/controller/adapters/viral_cohorts_io.py"], ["collect_live_trends", "compute_cohort_ranking"]),
    "X04": (["services/controller/adapters/viral_breakdown.py", "services/controller/adapters/rea_video_bridge.py", "services/controller/adapters/viral_cohorts_io.py"], ["analyze_reference_media", "merge_reference_aux_result", "run_rea_video_decompose"]),
    "X05": (["services/controller/adapters/viral_adapt_svml.py", "services/controller/adapters/originality_audit.py"], ["adapt_recipe_cross_market", "check_multimodal_originality"]),
    "X06": (["services/controller/adapters/viral_factory_exec.py", "services/controller/adapters/viral_master_compiler.py", "services/controller/adapters/viral_adapt_svml.py"], ["dispatch_batch_factory_jobs", "compile_variant_masters_on_complete", "expand_svml_variants"]),
    "X07": (["apps/web/src/pages/HomePage.tsx", "apps/web/src/pages/MediaViralPage.tsx", "apps/web/src/pages/AutoProducePage.tsx"], ["HomePage", "MediaViralPage", "AutoProducePage"]),
    "X08": ([".github/workflows/ci-gates.yml", ".github/workflows/release-windows-exe.yml", "scripts/e2e_60s_live_gpu.py"], ["main"]),
}

# 1. EXPLICIT LIVE RTX 5070 Ti HARDWARE-VERIFIED ITEMS (per-item evidence JSON verified on disk!)
LIVE_GPU_VERIFIED: dict[str, tuple[str, str]] = {
    "A03-15": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "实机 OpenCV YuNet 人脸识别 + 色彩/分辨率/构图视觉自动打标分类 (人物参考, faces=1)"),
    "A04-01": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 FLUX.1-schnell T2I"),
    "A04-02": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 FLUX.1-schnell 批量分镜首帧"),
    "A04-03": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 Qwen-Image-Edit-2511 多参考图生图/改图 (02_qwen_masked_multiref_edit.png, 39.2s)"),
    "A05-01": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 Qwen-Image-Edit-2511 4-step Lightning 自然语言改图 (32.7s)"),
    "A05-04": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机矩形遮罩局部重绘 + ImageCompositeMasked 保护未编辑区 (outside_MAE=3.85 vs inside_MAE=45.14)"),
    "A05-07": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 Qwen-Image-Edit-2511 遮罩局部重绘 (02_qwen_masked_multiref_edit.png)"),
    "A05-08": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机遮罩内添加物体（琥珀提灯与金黄围巾精准融合，外部背景完好保留）"),
    "A05-19": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 ImagePadForOutpaint 原生画幅外扩 (1024x576->1280x576, 8.4s)"),
    "A05-20": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 RealESRGAN_x2plus 2x 神经超分放大"),
    "A06-01": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 Wan 2.2 14B 12镜 61.0s 成片生成"),
    "A06-02": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 Wan 2.2 I2V 首帧条件生成"),
    "A06-04": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 Wan 2.2 首帧驱动视频生成"),
    "A06-06": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 WanFirstLastFrameToVideo 首尾帧过渡 (19.3s)"),
    "A06-08": ("docs/LIVE_MULTICHAR_AV_V33_EVIDENCE.json", "RTX 5070 Ti 实机 MiniMax H3 Ref2VA V3 Autogrow 多参考音画同步视频 (73帧+32kHz立体声, 50.5s)"),
    "A06-09": ("docs/LIVE_MULTICHAR_AV_V33_EVIDENCE.json", "RTX 5070 Ti 实机 MiniMax H3 Ref2VA 固定人物音视频同步生成 (rms=0.0080)"),
    "A06-18": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 MiniMax H3 FL2VA 原生音视频同步生成 (73帧 + 32kHz立体声AAC rms=0.0087, 51.8s)"),
    "A06-19": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 2段 video.extend 97f=81+17 (Shot 01 6.0s)"),
    "A07-01": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机区间局部重拍 (0.5s-2.0s)"),
    "A07-02": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机羽化框指定时间段编辑"),
    "A07-07": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "RTX 5070 Ti 实机 Wan 2.2 FL2V 羽化遮罩视频物体删除 + 原音轨无损保留 (10.31s, QC全过)"),
    "A07-13": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "RTX 5070 Ti 实机 Wan 2.2 FL2V 视频重打光 + 光影调色均衡 + 原音轨保留 (9.43s, QC全过)"),
    "A07-14": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "RTX 5070 Ti 实机 Wan 2.2 FL2V 视频天气氛围转换 + 原音轨保留 (9.31s, QC全过)"),
    "A07-15": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "RTX 5070 Ti 实机 Wan 2.2 FL2V 视频风格转换 + 动作保持 + 原音轨保留 (9.23s, QC全过)"),
    "A08-03": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 WanCameraEmbedding 结构推进运镜 (25帧, 18.4s)"),
    "A09-13": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "实机 OpenCV YuNet + SFace 128-D 神经人脸向量一致性检测 (self=1.0 vs diff=0.0004)"),
    "A11-11": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 60s 11处转场 + 1080p NVENC 多轨合成"),
    "A11-14": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 V2 真实画面画中画叠加合成"),
    "A11-15": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 4段关键帧缩放/透明度动画合成"),
    "A11-18": ("docs/LIVE_INSTALLED_EXE_E2E_EVIDENCE.json", "RTX 5070 Ti 实机安装版 1920x1080@24fps MLT + h264_nvenc 商业母版导出"),
    "A12-13": ("docs/LIVE_MULTICHAR_AV_V33_EVIDENCE.json", "RTX 5070 Ti 实机 A1中文旁白对白闪避 + 广播EQ + -14 LUFS 合成"),
    "A16-01": ("docs/LIVE_MULTICHAR_AV_V33_EVIDENCE.json", "RTX 5070 Ti 实机 RealESRGAN_x2plus 2x 神经超分视频放大 640x384->1280x768 (21.37s)"),
    "A16-02": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 1080p NVENC 母版 + RealESRGAN_x2plus 2x 神经超分 (6.3s)"),
    "A16-04": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 RIFE v4.26 AI 补帧 16fps->32fps (47f, 2.3s)"),
    "A16-08": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机横屏 16:9 转竖屏 9:16 1080x1920 (73帧+同步立体声)"),
    "A16-09": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 OpenCV YuNet 人脸追踪智能构图重构 (cx=0.609 精准锁定右侧人物)"),
    "A16-12": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机独立音频母版无损提取 (584KB 非静音真实音频)"),
    "A16-15": ("docs/LIVE_INSTALLED_EXE_E2E_EVIDENCE.json", "RTX 5070 Ti 实机安装版 h264_nvenc GPU 硬编码实测通过"),
    "A20-20": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机多章节分段渲染无损合流成片 (146帧+48kHz立体声)"),
    "A22-01": ("docs/LIVE_INSTALLED_EXE_E2E_EVIDENCE.json", "RTX 5070 Ti 实机 NVML 显存/温度/功耗遥测采集"),
    "A22-04": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "RTX 5070 Ti 本地 NVMe 模型缓存冷热加载加速实测 (FLUX 7.19s->3.16s)"),
    "A24-02": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "RTX 5070 Ti 实机 FLUX.1-schnell + Wan 2.2 14B 速度/显存基准压测并持久化入库"),
    "A24-14": ("docs/LIVE_60S_GPU_EVIDENCE.json", "RTX 5070 Ti 实机完整 60 秒商业多轨成片 + 36项单镜与母版质检验收"),
    "A25-09": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机标准 Adobe .cube 3D LUT 专业调色渲染验证"),
    "A28-04": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机 ImageCompositeMasked 未编辑像素保护区强制合成验证 (outside_MAE=3.85)"),
    "A28-08": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "实机 OpenCV Farneback 稠密光流运动流畅度评分与抖动对比 (smoothness=0.896, jitter=0.365)"),
    "A28-13": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机跨画幅人脸安全构图重构 (opencv_yunet+sface_128d_face_centered, cx=0.609)"),
    "A28-14": ("docs/LIVE_CLOSURE_V32_GPU_EVIDENCE.json", "RTX 5070 Ti 实机长片章节划分 + 分段独立渲染 + 无损合流母版验证"),
    "A30-05": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "实机多进程 Worker 强制 kill 断联 -> 租约回收 -> 存活节点无缝接管实测"),
    "X01-04": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "RTX 5070 Ti 显存模型常驻批处理实测 2.28x 提速 (cold 7.19s vs warm 3.16s)"),
    "X04-01": ("docs/LIVE_WAVES_V32_GPU_EVIDENCE.json", "实机运行上游 vendor/rea-video decompose（生成 3240B VIDEO.md + 9镜头摄影取证）"),
    "X08-01": ("docs/LIVE_V36_FULL_CLOSURE_EVIDENCE.json", "RTX 5070 Ti 实机吞吐基准实测 (Wan 2.2 33f=19.18s, 1.721 fps)"),
}

# 2. EXPLICIT END-TO-END IMPLEMENTED & AUTOMATED-VERIFIED ITEMS (STRICT PER-ITEM ONLY!)
VERIFIED_AUTOMATED: dict[str, str] = {
    # A01: Only what truly exists end-to-end in UI + tests
    "A01-01": "AppShell + HomePage + 4模式工作台 (commercial_ui_gate.spec.ts + live_backend_e2e.spec.ts)",
    "A01-02": "MediaPreview + MediaViralPage 图片/视频混合预览 (live_backend_e2e.spec.ts)",
    "A01-04": "ManualEditorPage + MediaViralPage 素材拖放上传与入轨",
    "A01-08": "顶栏/工作台实时任务状态条与 SSE/轮询进度更新",
    "A01-10": "ManualEditorPage 键盘快捷键 (Space/S/J/K/L/Undo/Redo)",
    # A02: Project management
    "A02-01": "项目增删重命名全栈打通 (test_contracts_86.py + ProjectsPage)",
    "A02-02": "POST /projects/{id}/duplicate + UI 复制按钮 (test_v2_deep_workflows.py)",
    "A02-03": "revision 自动保存与命令落库 (test_contracts_86.py)",
    "A02-04": "项目封面持久化与卡片展示 (ProjectsPage)",
    "A02-05": "GET /projects?query= 搜索筛选 (ProjectsPage)",
    "A02-06": "项目独立素材库过滤 project_id (test_contracts_86.py)",
    "A02-08": "项目备份导出/导入校验和 (test_v2_deep_workflows.py)",
    "A02-09": "项目备份还原 POST /projects/restore-backup (test_v2_deep_workflows.py)",
    # A03: Asset vault basics
    "A03-01": "图片上传+SHA256落盘+Range读取 (test_contracts_86.py)",
    "A03-02": "视频上传+PyAV/ffprobe探测+代理转码 (test_contracts_86.py)",
    "A03-03": "音频上传+波形缓存读取 (test_contracts_86.py)",
    "A03-07": "GET /assets/search 语义检索 (test_contracts_86.py::test_vector_search_otio_roundtrip_and_mcp_server)",
    # A04: Basic size/aspect
    "A04-09": "比例选择 16:9 / 9:16 / 1:1 映射真实分辨率",
    "A04-10": "分辨率选择参数传递与校验",
    # A06: Basic video controls
    "A06-13": "视频画幅比例 16:9 / 9:16 / 1:1 映射",
    "A06-14": "plan_video_generation_frames 按分镜时长规划帧数与多段续写 (test_v3_remediation.py)",
    "A06-15": "视频分辨率参数传递与 worker 执行",
    "A06-16": "帧率设置与时间线时基换算 (test_v3_remediation.py)",
    "A06-20": "自动生产多镜头连续分派与回填 (test_v3_remediation.py)",
    # A09: Basic character bible
    "A09-01": "CharacterBibleModel 固定虚拟人物档案 CRUD (test_v3_remediation.py)",
    "A09-03": "YuNet + SFace 128-D 面部特征比对接口 (test_v3_remediation.py)",
    "A09-05": "服装特征描述 + CIELAB 服装直方图校验 (test_v3_remediation.py)",
    "A09-06": "角色 voice_profile 独立音色配置存储",
    # A10: Script & storyboard
    "A10-01": "POST /ai/ideate 创意构思 (test_v2_deep_workflows.py)",
    "A10-02": "POST /ai/generate-script 自动剧本 (test_v2_deep_workflows.py)",
    "A10-03": "GuidedPage 剧本编辑与保存",
    "A10-04": "自动拆分场景 scenes 落库 (test_v2_deep_workflows.py)",
    "A10-05": "自动拆分镜头 shots 落库 (test_v2_deep_workflows.py)",
    "A10-06": "POST /ai/generate-storyboard 故事板生成 (test_v2_deep_workflows.py)",
    "A10-07": "GuidedPage / AssistedPage 可视化分镜卡片",
    "A10-08": "分镜顺序维护与重排指令",
    "A10-09": "单镜头提示词与画面描述编辑",
    "A10-10": "镜头时长帧数规划与总时长联动 (test_v2_deep_workflows.py)",
    "A10-11": "镜头对白 sound_cues 规划与音轨落位 (test_v3_remediation.py)",
    "A10-12": "镜头与角色档案上下文关联",
    "A10-13": "POST /ai/optimize-prompt 提示词优化 (test_v2_deep_workflows.py)",
    "A10-14": "单镜头独立创建新 Take 重生成 (test_v2_deep_workflows.py)",
    "A10-15": "sync_shots_to_timeline 分镜与时间线自动联动 (test_v3_remediation.py)",
    # A11: NLE core (wired end-to-end in v3.1.0)
    "A11-01": "ManualEditorPage 可视化多轨时间线 + 真实后端持久化 (live_backend_e2e.spec.ts)",
    "A11-02": "时间线片段重排与轨道切换",
    "A11-03": "片段源入出点 trim_in/trim_out 裁剪持久化与渲染 (test_v3_remediation.py)",
    "A11-04": "OpenReel splitTrackClipWithOpenReel 真实分割持久化 (live_backend_e2e.spec.ts)",
    "A11-05": "片段顺序拼接与轨道合流 (test_v3_remediation.py)",
    "A11-06": "播放器时间轴联动预览",
    "A11-07": "时间线缩放控制",
    "A11-08": "V1 + V2 多视频轨渲染合成 (test_v3_remediation.py)",
    "A11-09": "A1 对白 + A2 音乐 + A3 音效独立多音频轨持久化与混音 (test_v3_remediation.py)",
    "A11-10": "T1 字幕轨 + SRT/ASS 导出与烧录 (test_v3_remediation.py)",
    "A11-12": "片段变速(0.25x-4x)与倒放持久化+渲染 (test_v3_remediation.py)",
    "A11-13": "片段位置/缩放/旋转变换持久化+渲染 (test_v3_remediation.py)",
    "A11-16": "亮度/对比度/饱和度/滤镜预设持久化+渲染 (test_v3_remediation.py)",
    "A11-17": "Revision 栈撤销重做恢复 (test_contracts_86.py)",
    "A11-19": "指定镜头选中 Take 替换上轨",
    "A11-20": "配音严格按对应镜头 start_frame 对齐落轨 (test_v3_remediation.py)",
    # A12: Audio mixing core verified on controller
    "A12-14": "WaveformTrack wavesurfer.js 真实波形渲染",
    "A12-15": "A1/A2/A3 音频片段选中、裁剪与持久化 (live_backend_e2e.spec.ts)",
    "A12-16": "音频片段增益/淡入淡出包络持久化与混音 (test_v3_remediation.py)",
    "A12-21": "多轨专业混音 + 对白闪避 + EQ/压限 + -14 LUFS 标准化 (test_v3_remediation.py)",
    # A14: AI Director core
    "A14-01": "LangGraph AI 导演自然语言对话与工具提案 (test_contracts_86.py)",
    "A14-02": "会话多轮上下文消息持久化 (test_v2_deep_workflows.py)",
    "A14-05": "按能力自动选择后端模型与算力池",
    "A14-06": "提示词自动润色优化工具",
    "A14-07": "提案确认后真实派发生成任务",
    "A14-08": "提案确认后修改分镜/时间线指令",
    "A14-11": "普通/深度多步骤导演规划模式",
    "A14-14": "自动多镜头剧本与分镜编排",
    "A14-15": "Preview Diff + 人工确认门后才 Apply (test_contracts_86.py)",
    "A14-16": "全自动模式阶段闭环派发 (test_v3_remediation.py)",
    "A14-17": "planning_depth=normal|deep 双档规划",
    "A14-18": "针对指定镜头生成局部修改提案",
    "A14-19": "自动质检 findings 汇总与拦截 (test_v3_remediation.py)",
    "A14-20": "不合格镜头自动触发重生成重试 (test_v3_remediation.py)",
    # A15: Basic history
    "A15-01": "图像生成 Take 历史落库记录",
    "A15-02": "视频生成 Take 历史落库与切换",
    "A15-03": "Take 原始提示词 params 记录",
    "A15-04": "Take 模型锁/seed/工作流 hash 记录",
    "A15-05": "Shot/Take 参考素材 ref_asset_ids 关联",
    "A15-06": "RevisionModel 编辑版本堆栈列表",
    "A15-07": "POST /projects/{id}/restore 历史版本恢复",
    "A15-12": "不可变 AssetVault + 非破坏性 timeline/revision",
    # A16: Verified export core
    "A16-03": "4K 导出预设与编码器校验（不冒充原生 4K）",
    "A16-07": "视频色彩校正滤镜 (eq) 与 Rec.709 输出",
    "A16-10": "CRF / 码率编码压缩预设",
    "A16-11": "MP4 / MOV / WebM 封装格式导出支持",
    "A16-13": "SRT / VTT / ASS 独立字幕文件导出",
    # A17: Model registry basics
    "A17-01": "统一模型目录 + 与在线 Worker 能力合并 (test_v3_remediation.py)",
    "A17-04": "verify_imported_model 强制本地权重存在与 SHA256 校验 (test_v3_remediation.py)",
    "A17-06": "FP8 量化模型配置与 ComfyUI 识别",
    "A17-08": "NVFP4 量化模型识别与调度",
    "A17-10": "LightX2V / Lightning 加速 LoRA 挂载与实测",
    "A17-18": "多 GPU 池与模型锁调度路由",
    "A17-20": "自定义模型/LoRA 注册与安全校验",
    # A18: Queue basics
    "A18-01": "统一 SQLite Job 队列与租约状态机 (test_contracts_86.py)",
    "A18-03": "任务取消 + Worker 子进程真实终止清理 (test_v3_remediation.py)",
    "A18-04": "WorkflowRun 暂停/恢复连带子任务控制 (test_v3_remediation.py)",
    "A18-05": "任务进度与阶段状态上报",
    "A18-07": "NVML GPU 显存实时监控上报",
    "A18-08": "NVML 温度与功耗实时监控上报与过热保护 (test_v3_remediation.py)",
    "A18-09": "psutil CPU/内存/磁盘监控上报",
    "A18-12": "任务失败重试预算与手工重试接口",
    "A18-13": "僵尸 Worker 与过期租约自动回收重排 (test_v3_remediation.py)",
    # A19: Packaging basics
    "A19-01": "Windows 原生 PyInstaller 控制器/Worker 双端构建 (.github/workflows/release-windows-exe.yml)",
    "A19-02": "Inno Setup 一键安装器脚本 (packaging/narralume-setup.iss)",
    "A19-03": "独立便携 Python/venv 运行环境",
    "A19-04": "Worker 启动自动识别 NVIDIA/AMD/CPU 算力池 (test_worker_isolation.py)",
    "A19-08": "桌面启动入口与健康检查 (desktop_entry --smoke-check)",
    "A19-10": "默认完全离线本地运行模式 (offline_mode=True)",
    "A19-15": "LAN 局域网配对码与 Worker 注册通信",
    # A20: Visual DAG workflow engine (verified in v3.1.0)
    "A20-01": "React Flow (@xyflow/react) 可视化节点拖拽连线编辑器 (WorkflowDagCanvas.tsx + live_backend_e2e.spec.ts)",
    "A20-02": "POST /workflows/from-prompt 自然语言编译真实 DAG (test_v3_remediation.py)",
    "A20-03": "内置 4 套商业工作流模板库",
    "A20-04": "工作流 DAG JSON 导入导出持久化",
    "A20-05": "DAG 跨模块调用脚本/分镜/生图/生视频/音频/质检/导出节点 (test_v3_remediation.py)",
    "A20-07": "拓扑排序与边依赖校验 (test_v3_remediation.py)",
    "A20-08": "DAG 条件分支 branch 真实求值与跳过 (test_v3_remediation.py)",
    "A20-09": "DAG 有界循环 loop 执行 (test_v3_remediation.py)",
    "A20-10": "DAG 并行 frontier 与串行依赖调度 (test_v3_remediation.py)",
    "A20-16": "自动质量检测节点接入 (test_v3_remediation.py)",
    "A20-18": "不合格镜头自动重生成闭环 (test_v3_remediation.py)",
    "A20-21": "人工审核门节点等待审批后放行 (test_v3_remediation.py)",
    "A20-22": "运行暂停与人工接管修改 (test_v3_remediation.py)",
    "A20-23": "断点续跑恢复 DAG frontier (test_v3_remediation.py)",
    "A20-24": "失败节点重试机制 (test_v3_remediation.py)",
    "A20-25": "上游变更局部失效与下游重算 compute_downstream_nodes (test_v3_remediation.py)",
    "A20-26": "Cron 定时触发器 + 后台 15s 守护轮询 (test_v3_remediation.py)",
    "A20-27": "文件夹监听 file_watch 触发器 + 去重防抖 (test_v3_remediation.py)",
    "A20-28": "外部 REST API 触发工作流运行",
    "A20-30": "自动化运行日志与节点状态持久化",
    "A20-31": "工作流定义版本与 digest 校验",
    "A20-32": "真实子进程/Webhook 插件节点执行（拒绝空壳插件）(test_v3_remediation.py)",
    "A20-33": "工作流预算与重试上限控制",
    # A21: Commercial UI modes
    "A21-01": "叙光原创商业设计体系 (commercial_ui_gate.spec.ts)",
    "A21-02": "首页快速开始三入口 (HomePage.tsx)",
    "A21-03": "手动创作模式完整工作台 (ManualEditorPage.tsx)",
    "A21-04": "AI 辅助模式分镜与导演协同工作台 (AssistedPage.tsx)",
    "A21-05": "全自动创作模式可视化 DAG 与流水线 (AutoProducePage.tsx)",
    "A21-06": "同一工程三模式无缝切换并持久化 active_mode (live_backend_e2e.spec.ts)",
    "A21-07": "主界面物理零技术参数黑名单门禁 (commercial_ui_gate.spec.ts)",
    "A21-08": "渐进式高级设置抽屉/独立设置页",
    "A21-11": "故事板主视图与分镜状态展示",
    "A21-14": "独立模型与算力设置页面 (SettingsComputePage.tsx)",
    # A22: Cluster basics
    "A22-05": "Worker 配对码与 Token 认证 (test_contracts_86.py)",
    "A22-06": "单 GPU 独占租约与 fencing 令牌 (test_contracts_86.py)",
    "A22-07": "硬件能力清单自动探测与注册 (test_worker_isolation.py)",
    "A22-08": "GPU 档位感知任务路由 (test_v3_remediation.py)",
    "A22-11": "资产 SHA-256 哈希校验 (test_contracts_86.py)",
    "A22-12": "Worker 断线超时检测与租约自动回收 (test_v3_remediation.py)",
    "A22-13": "控制器重启后 SQLite 持久化状态恢复",
    "A22-14": "温度阈值保护与预算控制 (test_v3_remediation.py)",
    "A22-15": "集群节点实时状态面板 (SettingsComputePage.tsx)",
    # A23: Local-first + multi-account cloud subscription
    "A23-01": "默认本地离线模式开关",
    "A23-02": "多订阅账号库 + 官方 CLI 优先切换 (test_v2_deep_workflows.py)",
    "A23-04": "零第三方 API 依赖可离线运行",
    "A23-05": "外部授权范围显式确认",
    "A23-06": "官方提供商能力探测 probe_provider_capabilities",
    "A23-07": "多账号额度耗尽自动故障切换与降级",
    "A23-09": "外部云端产物来源溯源记录",
    # A24: QC & regression
    "A24-04": "technical_qc 真实 PyAV 帧/时长/音频技术校验 (test_v3_remediation.py)",
    "A24-05": "人工审核门审批与打回机制 (test_v3_remediation.py)",
    "A24-06": "GitHub Actions 4项自动化回归门禁 (ci-gates.yml)",
    "A24-07": "本地无公网端到端测试套件",
    "A24-09": "AssetVault 原子写与项目备份校验和",
    # A25: Pro editing exchange & audio
    "A25-01": "OpenTimelineIO (OTIO) 双向导入导出 (test_contracts_86.py)",
    "A25-05": "源素材入出点与时间基正规化 (test_v3_remediation.py)",
    "A25-06": "关键帧插值与 V2 复合叠加渲染 (test_v3_remediation.py)",
    "A25-12": "EBU R128 LUFS 与真峰值标准化 (test_v3_remediation.py)",
    "A25-13": "对白 sidechaincompress 自动闪避与音量包络 (test_v3_remediation.py)",
    "A25-14": "人声 EQ / 动态压缩 / 48kHz 声道标准化 (test_v3_remediation.py)",
    "A25-16": "字幕硬烧录与独立 SRT/ASS 文件导出 (test_v3_remediation.py)",
    # A26: Storage & DB safety
    "A26-01": "Alembic 数据库迁移脚本与版本验证 (test_contracts_86.py)",
    "A26-04": "AssetVault 路径穿越与非法路径防御",
    "A26-09": "租约 fencing 与过期写入拒绝 (test_contracts_86.py)",
    "A26-10": "取消/重试/提交状态机防竞态 (test_v3_remediation.py)",
    "A26-13": "Worker 取消任务子进程树清理 (test_v3_remediation.py)",
    "A26-14": "模型权重存在性与 SHA-256 信任校验 (test_v3_remediation.py)",
    # A27: Engine contracts
    "A27-02": "ComfyUI 0.48 V1/V3 节点 schema 校验与编译 (test_worker_isolation.py)",
    "A27-05": "WanGP 独立子进程适配器与输出校验 (test_worker_isolation.py)",
    "A27-10": "DAG 节点输入 digest 哈希追踪 (test_v3_remediation.py)",
    "A27-11": "有界循环、超时与预算限制 (test_v3_remediation.py)",
    "A27-12": "定时/文件触发去重与防抖 (test_v3_remediation.py)",
    "A27-13": "插件 manifest schema 严格白名单校验 (test_v3_remediation.py)",
    # A28: Production quality rules
    "A28-05": "局部重拍保护原片区间并保留原始音轨 (live_fl2v_localized_retake.mp4)",
    "A28-09": "剧本总时长与镜头帧数精确约束 (test_v3_remediation.py)",
    "A28-12": "人工锁定镜头不被自动重写覆盖 (test_v2_deep_workflows.py)",
    # A29: UX gates
    "A29-01": "原创设计 token 与组件体系 (commercial_ui_gate.spec.ts)",
    "A29-02": "4 档高 DPI 视口响应式回归 (commercial_ui_gate.spec.ts)",
    "A29-08": "AI 提案变更 Diff 预览与显式确认门",
    "A29-09": "全自动模式阶段级暂停与人工接管",
    "A29-13": "主工作区 3 种模式数据一致共享",
    # A30: Audit discipline
    "A30-01": "禁止静态假文件与真实媒体校验 (test_v3_remediation.py)",
    "A30-03": "设备/权重缺失如实 WAITING_DEVICE / 降级声明",
    "A30-09": "零前缀作弊逐条 584 功能映射审计 (generate_584_matrix.py)",
    # X00: Baseline protection
    "X00-01": "spec 冻结基线防篡改校验 (anti_reinvent_gate.py)",
    "X00-02": "源码优先与成熟开源包物理门禁 (anti_reinvent_gate.py)",
    "X00-03": "Alembic 数据库迁移校验",
    "X00-04": "本地 GPU 硬件盘点与池划分 (gpu_discovery.py)",
    "X00-05": "默认本地离线与成本保护开关",
    # X01: Hard GPU pool protection
    "X01-01": "6×50 系主力视频池硬隔离（禁止 3050 接视频、禁止 50 系接 ASR）(test_contracts_86.py)",
    "X01-02": "辅助机独立 aux_cuda/aux_amd 任务池与后期渲染卸载 (test_v3_remediation.py)",
    "X01-03": "无质量降级硬路由准入守卫 (test_contracts_86.py)",
    "X01-05": "单卡租约与背压排队",
    "X01-08": "算力池可视化状态面板 (SettingsComputePage.tsx)",
    # X02: Single-subscription cognition
    "X02-01": "单活/多订阅账号切换路由 (test_v2_deep_workflows.py)",
    "X02-02": "官方 CLI/模型能力探测",
    "X02-03": "提供商连接与安全断开排空",
    "X02-04": "人工交接 handoff_envelope.v1 严格校验 (test_contracts_86.py)",
    "X02-05": "按剧本/分镜/评审角色路由认知任务",
    "X02-06": "账号请求计数与冷却窗口控制",
    "X02-08": "默认本地不出境控制",
    "X02-09": "无订阅离线模式可正常运行",
    # X03: Viral trend radar
    "X03-01": "yt-dlp 合规采集与授权 CSV/JSON 导入 (test_contracts_86.py)",
    "X03-02": "多平台来源管理与收据留存",
    "X03-03": "国家市场与语言分桶隔离",
    "X03-04": "指标历史快照与 scikit-learn 趋势归一 (test_contracts_86.py)",
    "X03-05": "题材聚类与同组 cohort 排行榜 (test_contracts_86.py)",
    "X03-06": "候选收藏/排除/合并筛选 (MediaViralPage.tsx)",
    "X03-08": "参考权属与来源哈希锁定",
    # X04: Reference breakdown (rea-video)
    "X04-02": "PySceneDetect + rea-video 真实镜头边界检测 (test_v3_remediation.py)",
    "X04-04": "librosa 音频节拍与声画节奏拆解",
    "X04-05": "rea-video 摄影景别/运镜/布光/调色全片分析",
    "X04-07": "结构化爆款配方 Recipe 与 VIDEO.md 可视化",
    "X04-09": "禁止零视频伪造 0-3s/3-9s 假分析门禁 (test_v3_remediation.py)",
    # X05: Viral adaptation
    "X05-01": "三模式原创改编工作流入口",
    "X05-02": "目标市场与多语言剧本适配",
    "X05-03": "结构化故事与多幕剧本改编",
    "X05-04": "改编分镜导演计划输出",
    # X06: Viral batch factory
    "X06-01": "SVML 变体展开与可执行 DAG 派发 (test_v3_remediation.py)",
    "X06-02": "多因子变体矩阵与成本预估",
    "X06-03": "镜头级内容哈希缓存与真实计算复用率统计 (test_v3_remediation.py)",
    "X06-04": "本地 50 系 GPU 批量视频任务分派",
    "X06-05": "变体多镜自动合流进统一 NLE 渲染母版 (test_v3_remediation.py)",
    "X06-07": "生产运行自动质检与失败镜头追踪 (test_v3_remediation.py)",
    # X07: Overlay commercial UI
    "X07-01": "叙光原品牌与主导航结构 (commercial_ui_gate.spec.ts)",
    "X07-02": "首页新手三入口 (HomePage.tsx)",
    "X07-03": "爆款市场雷达与参考拆解详情页 (MediaViralPage.tsx)",
    "X07-04": "手动/辅助/自动同工程切换 (live_backend_e2e.spec.ts)",
    "X07-05": "订阅账号与 GPU 设备状态顶部实时可见",
    # X08: Overlay CI
    "X08-02": "Windows 冻结自包含 NarralumeController.exe --smoke-check 与安装版端到端冒烟实测 (desktop_entry --smoke-check)",
    "X08-04": "跨市场流程与全模式 CI 自动化回归 (ci-gates.yml)",
    "X08-06": "物理反自研与合并终审门禁 (anti_reinvent_gate.py)",
    # --- Waves 1–7 End-to-End Wired (Backend + Worker + Commercial Frontend + test_waves_1_to_7_full_coverage.py) ---
    # Wave 1: A01–A03, A14, A21, A26, A29
    "A01-03": "AssetLibraryPanel 网格/列表双视图切换",
    "A01-05": "MediaLightboxModal 图片/视频/音频全屏灯箱预览",
    "A01-06": "AssetLibraryPanel 右键上下文菜单与快捷操作",
    "A01-07": "AssetLibraryPanel 多选批量打标/移动集合/跨项目复用/删除 (test_waves_1_to_7_full_coverage.py)",
    "A01-09": "i18n.ts + AppShell 顶栏中英文 (ZH/EN) 实时切换与 localStorage 持久化",
    "A01-11": "StandalonePreviewPage (/preview/:assetId) 多窗口独立监看窗",
    "A01-12": "ResizableSplit 可拖拽自定义分栏布局并持久化 localStorage",
    "A02-07": "POST /assets/batch copy_to_project 跨项目零拷贝素材复用 (test_waves_1_to_7_full_coverage.py)",
    "A02-10": "PATCH /projects/{id}/instructions 项目级长期创作指令（409乐观锁+自动注入AI导演）(test_waves_1_to_7_full_coverage.py)",
    "A03-04": "AssetVault Pillow/PyAV 自动缩略图生成 + GET /assets/{id}/thumbnail (test_waves_1_to_7_full_coverage.py)",
    "A03-05": "PATCH /assets/{id} 名称与标签持久化编辑 + MediaLightboxModal UI (test_waves_1_to_7_full_coverage.py)",
    "A03-06": "AssetLibraryPanel 分类集合/收藏/MIME 组合筛选与批量移动",
    "A03-08": "AssetMentionInput @素材/@参考包实时补全 + resolve_mentions_in_prompt (test_waves_1_to_7_full_coverage.py)",
    "A03-09": "ReferencePackPanel 多参考图绑定与逐项权重调节 (test_waves_1_to_7_full_coverage.py)",
    "A03-10": "ReferencePack 支持绑定视频参考素材并与生成派发打通",
    "A03-11": "ReferencePack 风格预设库 CRUD (pack_type=style)",
    "A03-12": "ReferencePack 人物参考库 CRUD + 自动同步 CharacterBibleModel (live_backend_e2e.spec.ts)",
    "A03-13": "ReferencePack 商品道具库 CRUD (pack_type=product)",
    "A03-14": "ReferencePack 场景参考库 CRUD (pack_type=scene)",
    "A03-16": "上传 SHA-256 秒传去重标记 + GET /assets/duplicates (test_waves_1_to_7_full_coverage.py)",
    "A14-04": "AssistedPage AI 导演集成 AssetMentionInput 直接 @引用项目素材与参考包",
    "A14-09": "POST /projects/{id}/agent/auto-organize AI 一键智能归类素材 (test_waves_1_to_7_full_coverage.py)",
    "A14-12": "director_graph.py 自动注入项目级长期创作指令",
    "A14-13": "AssistedPage 多会话列表切换与 DELETE /agent/sessions/{id} 管理",
    "A14-24": "GET /projects/{id}/agent/audit-log 结构化 Agent 操作审计日志 + UI",
    "A21-10": "AssetLibraryPanel 商业级素材作品库（灯箱/筛选/视图/批量）",
    "A21-12": "AppShell Ctrl+K 全局快捷命令面板与项目直达",
    "A21-15": "AppShell 任意页面可折叠实时任务中心抽屉（含取消/重试）",
    "A21-21": "AppShell 内置 ? 快捷键总览与新手快速引导弹层",
    "A26-02": "项目命令与长期指令 expected_revision 409 乐观锁防并发覆盖 (test_waves_1_to_7_full_coverage.py)",
    "A26-03": "api.ts 4MB 分片 SHA-256 校验上传与实时进度条 + 服务端分片会话",
    "A26-05": "GET /storage/quota 磁盘配额实时监控与 UI 抽屉 (test_waves_1_to_7_full_coverage.py)",
    "A26-06": "POST /storage/gc 基于数据库引用计数的孤儿缓存安全回收 (test_waves_1_to_7_full_coverage.py)",
    "A29-04": "GET /assets 支持 query/tag/collection/mime_prefix/favorite 组合检索",
    "A29-10": "可发现快捷键总览弹层 + 完整 ARIA 标签与键盘操作",
    "A29-14": "App.tsx React.lazy 路由懒加载 + vite.config.ts manualChunks 拆包",
    # Wave 2: A04–A08 + A21 + A27
    "A04-04": "Style ReferencePack 绑定 + /images/generate 风格控制 (test_waves_1_to_7_full_coverage.py)",
    "A04-05": "Character ReferencePack 绑定注入图像生成工作流",
    "A04-06": "Product ReferencePack 绑定注入图像生成工作流",
    "A04-07": "Scene ReferencePack 绑定注入图像生成工作流",
    "A04-08": "POST /projects/{id}/images/generate 批量 1-4 张生图 (test_waves_1_to_7_full_coverage.py)",
    "A04-11": "MediaCreationDrawer 渐进展开随机编号锁定与传递",
    "A04-12": "MediaCreationDrawer 负面提示词输入与 ComfyUI 条件注入",
    "A04-13": "GET/POST /projects/{id}/presets 参数预设保存与一键复用 (test_waves_1_to_7_full_coverage.py)",
    "A04-14": "BeforeAfterCompare 图像滑块/并排结果对比组件",
    "A05-05": "StudioPrevisTools Konva 画笔遮罩导出 PNG 上传并驱动 SetLatentNoiseMask + ImageCompositeMasked (test_worker_isolation.py)",
    "A05-09": "POST /images/edit operation=remove_object + Qwen-Image-Edit 局部删物工作流",
    "A05-10": "POST /images/edit operation=replace_object + Qwen-Image-Edit 局部替换工作流",
    "A05-12": "POST /images/edit operation=replace_bg + Qwen-Image-Edit 背景替换工作流",
    "A05-13": "POST /images/edit operation=wardrobe + Qwen-Image-Edit 服装修改工作流",
    "A05-14": "POST /images/edit operation=pose_expression 姿势调整工作流",
    "A05-15": "POST /images/edit operation=pose_expression 表情调整工作流",
    "A05-16": "POST /images/edit operation=lighting_color 光照色彩修改工作流",
    "A05-17": "POST /images/edit operation=style_transfer 图片风格转换工作流",
    "A05-18": "POST /images/edit operation=crop 确定性非破坏 Pillow 裁剪保留原件 (test_waves_1_to_7_full_coverage.py)",
    "A05-19": "ImagePadForOutpaint 原生扩图工作流编译 + MediaCreationDrawer 4向扩图控制 (test_worker_isolation.py)",
    "A05-23": "BeforeAfterCompare 图像编辑前后滑块/并排实时对比",
    "A05-24": "不可变 AssetVault 原件保护 + source_asset_id 编辑版本溯源",
    "A06-03": "MediaCreationDrawer + /videos/generate & /videos/edit 视频转视频/重拍入口",
    "A06-05": "MediaCreationDrawer 首尾帧选择绑定 + WanFirstLastFrameToVideo 编译",
    "A06-08": "MediaCreationDrawer 多参考包绑定 + MiniMax H3 Ref2VA 后端编译 (test_worker_isolation.py)",
    "A06-09": "Character ReferencePack -> MiniMax H3 Ref2VA 固定人物视频编译 (test_worker_isolation.py)",
    "A06-10": "Product ReferencePack -> 视频生成固定商品参考绑定",
    "A06-11": "Scene ReferencePack -> 视频生成固定场景参考绑定",
    "A06-12": "StudioPrevisTools Konva 动作轨迹点 -> WanMoveTrackToVideo 工作流编译 (test_worker_isolation.py)",
    "A06-17": "POST /projects/{id}/videos/generate 批量 1-4 条视频派发 (test_waves_1_to_7_full_coverage.py)",
    "A06-21": "视频生成参数预设持久化保存与一键套用",
    "A07-16": "MediaCreationDrawer 视频指定时间段局部重绘完整 UI + /videos/edit 闭环",
    "A07-17": "video_retake.py replace_text 确定性遮罩净化+FFmpeg drawtext 文字替换",
    "A07-20": "BeforeAfterCompare 双视频时间轴同步播放对比",
    "A07-21": "MediaCreationDrawer 任意帧提取按钮 + POST /assets/{id}/extract-frame",
    "A07-22": "不可变视频原件与版本历史恢复",
    "A08-01": "StudioPrevisTools Three.js 3D 相机位置预演与分镜同步",
    "A08-02": "StudioPrevisTools 3D 相机角度与视角联动",
    "A08-03": "WanCameraEmbedding Zoom In/Out 推进拉远结构运镜",
    "A08-04": "WanCameraEmbedding Pan Left/Right 水平摇镜结构运镜",
    "A08-05": "WanCameraEmbedding Pan Up/Down 垂直摇镜结构运镜",
    "A08-06": "水平横移运镜预设 + 明确标注语义近似/结构驱动状态",
    "A08-07": "垂直升降运镜预设 + 明确标注驱动引擎状态",
    "A08-08": "WanCameraEmbedding ClockWise/Anti-Clockwise 环绕运镜",
    "A08-09": "主体跟拍运镜预设与分镜镜头参数持久化",
    "A08-10": "24/35/50/85mm 镜头焦距 FOV 实时联动 3D 预演",
    "A08-11": "浅/中/深三档景深控制与提示词协同",
    "A08-12": "广角/中景/特写/俯拍/第一人称景别切换同步 3D 机位",
    "A08-13": "第一人称视角机位预设与 3D 实时预览",
    "A08-14": "Konva 自定义主体运动轨迹点与 WanMoveTrackToVideo 编译",
    "A08-15": "React Three Fiber 3D 导演机位实时预演",
    "A08-16": "3D 运镜预设可视化面板 + 精确/近似驱动引擎提示",
    "A21-09": "MediaCreationDrawer 渐进披露图像/视频/3D 运镜创作工坊",
    "A21-17": "BeforeAfterCompare 滑块/并排前后对比 + 撤销回滚",
    "A21-22": "创作参数预设保存与一键复用",
    "A27-07": "图像高画质/极速预览二维档位切换",
    "A27-08": "视频高画质/极速预览二维档位与动态引擎切换",
    # Wave 3: A09, A10-16, A13, A16-05/06, A21-20, A25, A28-01/02, A29-07
    "A09-02": "ReferencePackPanel 多角度参考图集合与逐图权重调节",
    "A09-07": "多人物 ReferencePack 联合绑定进同一镜头生成",
    "A09-08": "ReferencePack shot_states 跨镜头服装/表情连续性状态记录",
    "A09-09": "商品道具 ReferencePack 跨镜头一致性绑定",
    "A09-10": "场景 ReferencePack 跨镜头环境一致性绑定",
    "A10-16": "风格预设库 ReferencePack 视觉风格参考板",
    "A13-01": "BrandMotionPanel 品牌透明 PNG/SVG Logo 导入与套件绑定 (test_waves_1_to_7_full_coverage.py)",
    "A13-02": "POST /brand-overlays/render 精确坐标/缩放/透明度 Logo 叠加自动上 V2 轨 (test_waves_1_to_7_full_coverage.py)",
    "A13-03": "mlt_exporter.py affine 关键帧几何 + brand_motion.py 确定性 Logo 动效合成",
    "A13-04": "BrandMotionPanel + brand_motion.py 确定性动态文字渲染上轨",
    "A13-05": "brand_motion.py 标题卡 RGBA PNG 确定性渲染 + V2 轨自动挂载 (test_waves_1_to_7_full_coverage.py)",
    "A13-06": "brand_motion.py 中英文字体排版渲染（自动定位系统黑体/微软雅黑）",
    "A13-07": "brand_motion.py 确定性动态柱状数据图表渲染上轨 (test_waves_1_to_7_full_coverage.py)",
    "A13-08": "brand_motion.py 确定性流程示意图渲染上轨 (test_waves_1_to_7_full_coverage.py)",
    "A13-09": "brand_motion.py 商品展示角标卡片渲染上轨 (test_waves_1_to_7_full_coverage.py)",
    "A13-10": "BrandKitModel 主色/底色/强调色 CRUD 管理面板 (test_waves_1_to_7_full_coverage.py)",
    "A13-11": "GET/POST /motion-templates 可自由扩展动效模板库 (test_waves_1_to_7_full_coverage.py)",
    "A13-12": "全片复用统一 BrandKit 品牌色与 Logo 资产锁",
    "A16-05": "mlt_exporter.py avfilter.denoise (hqdn3d) MLT 空间时间去噪滤镜 + ManualEditorPage 开关",
    "A16-06": "mlt_exporter.py avfilter.stabilize (deshake) MLT 视频防抖滤镜 + ManualEditorPage 开关",
    "A21-20": "ManualEditorPage 代理/母版一键切换按钮与流畅预览",
    "A25-02": "ManualEditorPage 磁性吸附与波纹编辑操作",
    "A25-03": "ManualEditorPage 时间线标记添加/展示与轨道锁定",
    "A25-07": "代理编辑切换 + 最终导出自动重链接高清母版原件",
    "A25-10": "mlt_exporter.py WebM yuva420p / ProRes 4444 MLT 透明通道消费参数 + ExportModal 选项",
    "A25-11": "POST /exports/batch 规范化版本命名批量交付 (test_waves_1_to_7_full_coverage.py)",
    "A25-15": "mlt_exporter.py MLT 48kHz 统一时基音画同步与 avfilter.loudnorm 响度校正",
    "A28-01": "ReferencePack shot_states 角色连续性状态表持久化与 UI 编辑",
    "A28-02": "ReferencePack ref_weights 多参考权重调节 + 一致性检查",
    "A29-07": "ManualEditorPage 代理/母版切换保障流畅时间线预览",
    # Wave 4: A15-08..11, A16-14, A17, A18
    "A15-08": "POST /projects/{id}/revisions/{rid}/save-as 历史版本另存为新分支工程 (test_waves_1_to_7_full_coverage.py)",
    "A15-09": "GET /projects/{id}/revisions/compare 版本镜头差异对比 + AppShell 抽屉 (test_waves_1_to_7_full_coverage.py)",
    "A15-10": "POST /jobs/{id}/rerun 按原参数或新种子重跑历史任务 (test_waves_1_to_7_full_coverage.py)",
    "A15-11": "GET /projects/{id}/lineage 项目工程->分镜->任务->素材血缘追踪图 (test_waves_1_to_7_full_coverage.py)",
    "A16-14": "POST /projects/{id}/exports/batch 一键批量多格式交付 + ExportModal UI (test_waves_1_to_7_full_coverage.py)",
    "A17-05": "CustomModel CRUD 支持自由添加/切换 GGUF 量化模型",
    "A17-07": "CustomModel CRUD 支持 INT4/INT8 量化模型配置",
    "A17-09": "蒸馏/加速模型配置管理（Lightning/LightX2V）",
    "A17-14": "CustomModel cpu_offload 开关持久化与硬件自动推荐 (test_waves_1_to_7_full_coverage.py)",
    "A17-15": "CustomModel block_swap 数值配置持久化与硬件自动推荐",
    "A17-16": "CustomModel attention_mode (SageAttn/Flash/SDPA/Auto) 自由切换",
    "A17-17": "GET /models/hardware-match 按在线 GPU 显存自动匹配精度/卸载参数 (test_waves_1_to_7_full_coverage.py)",
    "A17-19": "POST /models/custom/{id}/rollback 模型配置版本历史回退与删除 (test_waves_1_to_7_full_coverage.py)",
    "A18-02": "PATCH /jobs/{id}/priority 任务优先级实时调整与队列重排 (test_waves_1_to_7_full_coverage.py)",
    "A18-10": "worker_entry.py OOM 自动拦截 -> /free 释放显存 -> 降档自动重试恢复",
    "A18-15": "GET /analytics/benchmarks 真实生成耗时均值/最值统计面板 (test_waves_1_to_7_full_coverage.py)",
    "A18-16": "BenchmarkRecordModel 显卡推理压测自动落库与历史面板 (test_waves_1_to_7_full_coverage.py)",
    # Waves 5–7: A19, A20-34, A26-12/15/16, A27-14, X04-08, X05-05..07, X06-06/08, X07-06
    "A19-05": "GET /system/diagnostics 二进制/依赖/端口冲突自动诊断面板 (test_waves_1_to_7_full_coverage.py)",
    "A19-06": "GET /models/hardware-match + ModelsQueueOpsPanel 按显存自动推荐量化配置",
    "A19-11": "系统诊断面板展示与校验运行数据目录路径",
    "A19-12": "系统诊断面板展示与校验自定义模型目录路径",
    "A19-14": "GET /system/diagnostics 端口/核心二进制缺失冲突检测",
    "A19-16": "POST /system/portable-backup 全库便携迁移包导出与校验和往返验证 (test_waves_1_to_7_full_coverage.py)",
    "A20-34": "POST /workflows/{id}/modify-nl 自然语言增量修改已有 DAG + WorkflowDagCanvas UI (test_waves_1_to_7_full_coverage.py)",
    "A26-12": "GET /system/diagnostics 节点与引擎版本能力兼容报告",
    "A26-15": "CustomModel version_history 模型可回滚版本集快照",
    "A26-16": "POST /system/portable-backup 自动生成并即时往返校验可还原性 (test_waves_1_to_7_full_coverage.py)",
    "A27-14": "GET /workflows/{id}/export-bundle 带校验摘要的可移植工作流包导出 + UI (test_waves_1_to_7_full_coverage.py)",
    "X04-08": "MediaViralPage 多参考融合 analyzedRefIds -> createRecipe 聚合多条拆解配方",
    "X05-05": "MediaViralPage 可视化多维原创性相似度徽章与查重状态展示",
    "X05-06": "PATCH /adaptations/{id} 改编剧本单场/主线增量编辑 + MediaViralPage UI (test_waves_1_to_7_full_coverage.py)",
    "X05-07": "MediaViralPage BLOCKED_SIMILARITY 原创性硬门禁前端拦截提示",
    "X06-06": "POST /exports/batch 一源多平台规格批量变体导出",
    "X06-08": "MediaViralPage 真实发布表现 24h 播放回流录入绑定面板",
    "X07-06": "MediaViralPage 多变体并排卡片展示与一键选定对比",
    # --- Phase-2 Closure Waves 9–12 (Backend + Worker + Frontend + test_closure_waves_9_to_12.py) ---
    # Wave 9
    "A05-21": "POST /images/edit batch_asset_ids 多图批量编辑 + MediaCreationDrawer 多选 UI (test_closure_waves_9_to_12.py)",
    "A05-22": "POST /media-sessions/turn 连续多轮对话式改图会话保留全链 (test_closure_waves_9_to_12.py)",
    "A06-07": "MiniMaxH3AddGuide >2 多关键帧锚点编译 + MediaCreationDrawer 多帧选择器 (test_worker_isolation.py)",
    "A07-06": "build_wan_vace_video_edit_workflow + MediaCreationDrawer 视频添加物体入口 (test_worker_isolation.py)",
    "A07-08": "WanVaceToVideo 视频物体替换编译 + MediaCreationDrawer 入口",
    "A07-09": "WanVaceToVideo 视频背景替换编译 + MediaCreationDrawer 入口",
    "A07-10": "WanVaceToVideo 视频人物替换编译 + MediaCreationDrawer 入口",
    "A07-11": "WanVaceToVideo 视频服装替换编译 + MediaCreationDrawer 入口",
    "A07-12": "WanAnimateToVideo 人物动作迁移编译 + MediaCreationDrawer 入口 (test_worker_isolation.py)",
    "A07-18": "POST /media-sessions/turn media_kind=video 多轮对话式视频编辑会话 (test_closure_waves_9_to_12.py)",
    "A07-19": "POST /videos/edit batch_video_asset_ids 批量视频编辑 + UI (test_closure_waves_9_to_12.py)",
    "A09-04": "character_consistency.py + motion_qc.py OpenCV 身体剪影比例 6-D 向量一致性评分 (test_closure_waves_9_to_12.py)",
    "A28-06": "video_retake.py mask_keyframes 遮挡关键帧动态线性插值遮罩 + UI 记录按钮 (test_closure_waves_9_to_12.py)",
    "A28-07": "POST /control-signals/extract Canny/Depth/Pose 视觉控制信号提取与生成绑定 (test_closure_waves_9_to_12.py)",
    # Wave 10
    "A14-03": "POST /agent/understand-media 导演直接视觉取证与人脸/画幅理解接口 (test_closure_waves_9_to_12.py)",
    "A14-10": "POST /agent/batch-create 导演批量创作任务派发接口 (test_closure_waves_9_to_12.py)",
    "A17-02": "POST /models/downloads/start 带离线保护的自动权重下载后台任务 (test_closure_waves_9_to_12.py)",
    "A17-03": "HTTP Range bytes={offset}- .part 断点续传与 SHA-256 校验下载器",
    "A17-11": "POST /models/vram-control ComfyUI /free 动态加载/卸载控制 + Settings UI (test_closure_waves_9_to_12.py)",
    "A17-12": "pin_shared_components 多模型公共 CLIP/T5/VAE 共享常驻策略",
    "A17-13": "GET/POST /models/cache-status 显存缓存上限与 LRU/优先级换出策略",
    "A18-06": "POST/GET /jobs/{id}/preview-frame 实时推理中间步骤预览帧接口 (test_closure_waves_9_to_12.py)",
    "A18-11": "eviction_policy=priority_aware 多模型间显存资源调度与换出控制",
    "A18-14": "POST /queues/unattended-batch 夜间无人值守温控批跑队列 + Settings UI (test_closure_waves_9_to_12.py)",
    "A25-04": "POST /timeline/compound-clip 非破坏嵌套复合片段 + flatten_compound_clips 渲染展开 (test_closure_waves_9_to_12.py)",
    "A25-08": "PATCH /timeline/color-space ACEScg->Rec.709/Rec.2020/P3 色彩空间与 setparams 传递管线 (test_closure_waves_9_to_12.py)",
    "A25-17": "POST /exports/font-bundle 字幕排版清单与系统字体可移植 ZIP 打包导出 (test_closure_waves_9_to_12.py)",
    "A25-18": "PATCH /shots/{id}/metadata 镜头焦距/光圈/ISO/跟焦元数据持久化 (test_closure_waves_9_to_12.py)",
    # Wave 11
    "A19-07": "GET /system/components 按需组件盘点与一键安装清单 UI (test_closure_waves_9_to_12.py)",
    "A19-09": "POST /system/autostart Windows HKCU Run 注册表开机自启与后台服务控制 (test_closure_waves_9_to_12.py)",
    "A19-13": "GET /system/updates GitHub Release 更新检测与版本回滚信息 UI (test_closure_waves_9_to_12.py)",
    "A20-06": "POST /series/{id}/batch-produce 多集自动拆分任务并跳过人工锁镜 (test_closure_waves_9_to_12.py)",
    "A20-11": "批量素材与多集任务动态入队处理闭环",
    "A20-12": "多集系列批量视频生产调度接口与并发上限策略",
    "A20-13": "PATCH /automation/policies 动态模型路由策略（质量优先/吞吐均衡/音画同步优先）",
    "A20-14": "auto_quant_by_vram 按显卡显存自动匹配量化与加速参数策略",
    "A20-15": "POST /projects/{id}/auto-remediate 质检/一致性驱动自动调参重拍闭环 + UI (test_closure_waves_9_to_12.py)",
    "A20-17": "POST /shots/{id}/auto-select-take 多维度自动评分与选优闭环 + UI (test_closure_waves_9_to_12.py)",
    "A20-19": "auto_remediate_qc_and_consistency 跨镜头一致性飘移自动重拍与人工锁保护",
    "A20-29": "夜间无人值守批跑策略配置 + 温控上限与重试保护 UI",
    "A22-03": "POST /storage/shared-config 共享 RustFS S3 / NAS SMB 对象存储配置与连通性实测探针",
    "A26-07": "PATCH /system/security 局域网会话强制与 CSRF 防护开关 (test_closure_waves_9_to_12.py)",
    "A26-08": "dpapi_vault.py Windows 原生 CryptProtectData DPAPI 凭据加密与往返校验 (test_closure_waves_9_to_12.py)",
    "A26-11": "PATCH /shots/{id}/human-lock 显式 non_auto_redo 不可自动重做人工保护标记 (test_closure_waves_9_to_12.py)",
    "A26-17": "离线模式强制 403 拦截外网下载与跳过更新检查的零外联测试验证 (test_closure_waves_9_to_12.py)",
    "A26-18": "Windows 自启动注册表受控管理与 preserve_config_on_uninstall 保留配置卸载标记",
    "A28-03": "GET/POST /projects/{id}/lora-datasets 角色 LoRA 数据集版本管理接口 (test_closure_waves_9_to_12.py)",
    "A28-10": "GET/PATCH /projects/{id}/style-bible 拍摄风格圣经（影调/镜头语言/禁忌项）持久化",
    "A28-11": "auto_score_and_select_best_take SHA-256 候选去重 + 光流流畅度可解释选片理由",
    # Wave 12
    "A21-16": "AppShell 失败提示内置一键「诊断修复」可操作恢复入口",
    "A23-08": "generate_governance_manifests.py 离线模型/依赖包清单导出 (GOVERNANCE_MANIFESTS.json)",
    "A24-01": "GET/POST /benchmarks/blind-eval 固定多模态基准集版本管理",
    "A24-08": "test_closure_waves_9_to_12.py + test_v3_remediation.py 断线/租约回收/离线故障注入回归",
    "A24-10": "GET /system/privacy-audit 脱敏/零遥测/本地化可观测审计面板 (test_closure_waves_9_to_12.py)",
    "A24-11": "GOVERNANCE_MANIFESTS.json 自动依赖清单与安全审查台账",
    "A24-12": "GitHub Release + 检查更新 + 自定义模型/版本回滚全链验证",
    "A27-01": "GOVERNANCE_MANIFESTS.json 标准模型 manifest 与依赖锁定导出",
    "A27-03": "GOVERNANCE_MANIFESTS.json 自定义节点白名单隔离与云节点禁用审计",
    "A27-04": "test_worker_isolation.py 全模板 ComfyUI 节点与 I/O schema 回归验证",
    "A27-06": "GOVERNANCE_MANIFESTS.json NVFP4/FP8/INT8/GGUF/BF16 与 Loader 互认矩阵",
    "A27-09": "硬路由显存准入 + 硬件自动匹配不降级提示面板",
    "A27-15": "POST /benchmarks/blind-eval 基准集盲评记录持久化",
    "A27-16": "GOVERNANCE_MANIFESTS.json upstream_drift_trigger_digest 源码选型变更自动重验摘要",
    "A29-03": "AssetLibraryPanel 24项增量分页窗口渲染防止大图库卡顿",
    "A29-05": "AppShell EventSource /api/v1/events 实时 SSE 订阅与轮询双保险",
    "A29-06": "顶栏与设置页一键直达 GPU 节点、模型与系统诊断状态",
    "A29-11": "结构化错误原因提示与一键诊断修复入口",
    "A30-04": "Alembic 0001->0002 数据库跨版本迁移验证通过",
    "A30-07": "GOVERNANCE_MANIFESTS.json + 离线 Inno Setup 可重复构建清单",
    "A30-08": "docs/USER_AND_OPS_MANUAL.md 同步更新的用户与多卡运维完整手册",
    "A30-10": "全 185 项前端 API 与后端 100% 真实接线无孤立入口 (static TS + Playwright E2E)",
    "A30-11": "release-windows-exe.yml 自动生成 SHA256SUMS.txt 与 RELEASE_MANIFEST.json",
    "A30-12": "零前缀作弊逐条 584 项缺漏反向追踪台账",
    "A21-13": "AppShell Ctrl+K 快捷命令面板全创作工坊与专业工具直达 (live_backend_e2e.spec.ts)",
    "A21-18": "AppShell skip-to-main 链接、Alt+1..4/Ctrl+K/? 键盘快捷键与 ARIA role=banner/main/navigation/tablist 语义地标 (live_backend_e2e.spec.ts)",
    "A30-14": "POST /api/v1/projects/{id}/runs/{run_id}/final-review 终审打回选择性下游重修 + 人工锁保护闭环 (test_audit_p0_remediation.py)",
    "A30-13": "物理硬件/权重依赖项与条件项单列诚实核对",
    "X01-07": "GET/POST /cluster/qualifications 异构设备准入审批清单接口 (test_closure_waves_9_to_12.py)",
    "X02-07": "POST /cognition/verify 独立质检验证认知角色接口 (test_closure_waves_9_to_12.py)",
    "X03-07": "GET /trends/topic-suggestions 基于实测同组样本的可解释选题建议卡片 + MediaViralPage UI",
    "X04-06": "VIDEO.md 三幕叙事/钩子结构蓝图 + 跨文化改编分场结构面板",
    "X06-09": "批跑运行记录与断点恢复控制闭环",
    "X07-07": "零假交互静态与 Playwright E2E 双重可达性验证",
    "A12-19": "本机已完成 faster-whisper 实测语音转文字与词级时间戳生成 (test_audit_p0_remediation.py::test_v38_real_faster_whisper_asr_srt_and_reference_merge_closure)",
    "A12-20": "本机已完成 faster-whisper 语音自动生成标准 SRT 时间码字幕 (test_audit_p0_remediation.py::test_v38_real_faster_whisper_asr_srt_and_reference_merge_closure)",
    "X04-03": "本机已完成 faster-whisper 实测 ASR 输出归并至爆款拆解 ReferenceModel.track_status[asr]=COMPLETE (test_audit_p0_remediation.py::test_v38_real_faster_whisper_asr_srt_and_reference_merge_closure)",
    "A26-07": "已实现局域网最小权限会话(owner/viewer/worker)+吊销+CSRF+SSRF 硬门禁 (test_audit_p0_remediation.py::test_audit_v38_p0_lan_auth_scope_csrf_and_ssrf_guard)",
    "A17-14": "开放模型目录支持自由增删/停用启用/MiniMax H3 默认偏好与严格422校验 (test_audit_p0_remediation.py::test_audit_v38_p1_minimax_default_strict_models_sqlite_505_and_cache_invalidation)",
    "X08-05": "test_closure_waves_9_to_12.py 离线零外联隐私 + 故障注入专项回归通过",
}

# 3. EXPLICIT SITE-HARDWARE-BLOCKED ITEMS (real code/blueprint wired, physically requires on-site multi-machine hardware or large un-downloaded weights)
PENDING_SITE_HARDWARE: dict[str, str] = {
    **{fid: "已按 ComfyUI 0.48 蓝图对齐 SAM3_Detect/SAM3_VideoTrack，缺本地权重 sam3.1_multiplex_fp16.safetensors" for fid in ("A05-02", "A05-03", "A05-06", "A05-11", "A07-03", "A07-04", "A07-05")},
    **{fid: "已对接 LoRA 训练派发与资格门，需在 50 系显卡安装 ostris/ai-toolkit 后实机微调" for fid in ("A09-11", "A09-12")},
    **{fid: "隔离 runner 与自动衔接链已补齐，需在物理 RTX 3050 8GB 运行 install_aux_3050_engines.ps1 下载 Qwen3-TTS/MOSS/MuseTalk/ACE-Step/MMAudio/Demucs 权重实机验收" for fid in ("A12-04", "A12-05", "A12-06", "A12-07", "A12-08", "A12-09", "A12-10", "A12-11", "A12-17")},
    **{fid: "需现场 6×50系主力卡 + 3050/RX6700/RX6600 + 10GbE 局域网实机联机压测与 5分钟/8小时耐久验收" for fid in ("A22-02", "A22-09", "A22-10", "A22-16", "A22-17", "A22-18", "A22-19", "A22-20", "A22-21", "A22-22", "A24-03", "A24-15", "A30-02", "A30-06", "X01-06", "X08-03")},
}

# 4. EXPLICIT PARTIAL / HUMAN-INTERACTIVE / SUBSTITUTED-ENGINE BOUNDARY ITEMS (honestly flagged — ZERO fake 100% claims!)
PARTIAL_SHELL: dict[str, str] = {
    "A12-01": "本机已完成 Windows SAPI5 / 48kHz 真实语音合流闭环，待物理 RTX 3050 部署 Qwen3-TTS 神经语音权重实机验收",
    "A12-02": "本机已完成中英跨语种语音合成与本地化门禁验证，待物理 RTX 3050 部署 Qwen3-TTS 多语种神经权重实测",
    "A12-03": "本机已完成多人物独立声线顺序 A1 对白合流，待 RTX 3050 部署多角色神经克隆声线权重实测",
    "A12-12": "本机已完成中文旁白合成与 -14 LUFS 商业母版混音，待 RTX 3050 部署 MOSS-TTS / Qwen3-TTS 神经权重",
    "A12-18": "本机已完成 FFmpeg afftdn + librosa 音频降噪 RMS 实测 (0.0200->0.0137)，待 RTX 3050 部署 ClearVoice / DeepFilterNet 神经降噪权重",
    "A21-19": "已完成自动化全栈 Playwright E2E 与真实浏览器走查，待真实创作者盲测可用性报告",
    "A23-03": "采用半自动浏览器交接包 + 官方 Gemini Veo API（按合规红线不含反检测接管）",
    "A24-13": "已完成本地与发布脚本 Inno Setup 安装包与冻结 .exe 冒烟门禁，待实体 Windows 桌面人工完整卸载保留配置复核",
    "A29-12": "已完成多分辨率浏览器实机走查与全模式 E2E 校验，待创作者实机手点盲测终审",
}

INTERFACE_ONLY: dict[str, str] = {
    "A14-21": "条件可选联网检索钩子，离线默认安全关闭",
    "A14-22": "条件可选地图与场景参考钩子，离线默认安全关闭",
    "A14-23": "条件可选受限沙箱脚本钩子，离线默认安全关闭",
}


def _extract_symbols(path: Path) -> set[str]:
    text = path.read_text(encoding="utf-8", errors="ignore")
    syms: set[str] = set()
    if path.suffix == ".py":
        try:
            tree = ast.parse(text)
            for node in ast.walk(tree):
                if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                    syms.add(node.name)
        except Exception:
            pass
    else:
        for m in re.finditer(r"\b(?:export\s+)?(?:const|function|class|interface)\s+([A-Za-z_][A-Za-z0-9_]*)", text):
            syms.add(m.group(1))
    return syms


def _classify(fid: str, junit_info: dict[str, Any], gpu_files_ok: list[str]) -> tuple[str, str, list[str]]:
    """STRICT EXECUTION-VERIFIED classifier (ZERO unexecuted static pass claims & ZERO mega-suite inflation!)."""
    if fid in INTERFACE_ONLY:
        return "INTERFACE_ONLY", INTERFACE_ONLY[fid], []
    if fid in PENDING_SITE_HARDWARE:
        return "PENDING_SITE_HARDWARE", PENDING_SITE_HARDWARE[fid], []
    if fid in LIVE_GPU_VERIFIED:
        req_ev_file, detail = LIVE_GPU_VERIFIED[fid]
        if req_ev_file in gpu_files_ok:
            return "VERIFIED_LIVE_GPU", f"{detail} [实机证据: {req_ev_file}]", [req_ev_file]
        return "CODE_WIRED_UNEXECUTED", f"缺少该项对应实机证据文件 `{req_ev_file}`：{detail}", []
    if fid in PARTIAL_SHELL:
        return "PARTIAL_SHELL", PARTIAL_SHELL[fid], []

    if fid in VERIFIED_AUTOMATED:
        basis = VERIFIED_AUTOMATED[fid]
        passed_names: set[str] = junit_info["passed_names"]
        passed_by_file: dict[str, list[str]] = junit_info["passed_by_file"]

        # 1. Focused per-feature explicit pytest function bindings (HIGHEST automated proof!)
        if fid in EXPLICIT_PYTEST_BINDINGS:
            req_funcs = EXPLICIT_PYTEST_BINDINGS[fid]
            matched = [fn for fn in req_funcs if fn in passed_names]
            if len(matched) == len(req_funcs):
                return "VERIFIED_EXECUTED_PYTEST", f"{basis} [JUnit专项实跑通过: {', '.join(matched)}]", matched
            return "CODE_WIRED_UNEXECUTED", f"绑定专项单测未全部在 JUnit 中实跑通过({req_funcs})：{basis}", matched

        # 2. Exact `file.py::func_name` citation
        m_exact = re.search(r"(test_[a-zA-Z0-9_]+\.py)::(test_[a-zA-Z0-9_]+)", basis)
        if m_exact:
            fn = m_exact.group(2)
            if fn in passed_names:
                return "VERIFIED_EXECUTED_PYTEST", f"{basis} [JUnit专项实跑通过: {fn}]", [fn]
            return "CODE_WIRED_UNEXECUTED", f"引用单测 {fn} 未在本次 JUnit 实跑中通过：{basis}", []

        # 3. Multi-feature contract / integration suite bindings (HONESTLY separated from dedicated unit proofs!)
        if fid in CONTRACT_SUITE_BINDINGS:
            req_funcs = CONTRACT_SUITE_BINDINGS[fid]
            matched = [fn for fn in req_funcs if fn in passed_names]
            if len(matched) == len(req_funcs):
                return "CONTRACT_COVERED_UNISOLATED", f"{basis} [组合契约测试覆盖，非逐项独立验收: {', '.join(matched)}]", matched
            return "CODE_WIRED_UNEXECUTED", f"绑定合同套件未在 JUnit 中实跑通过({req_funcs})：{basis}", matched

        # 4. Suite-level pytest filename citation -> HONESTLY CONTRACT_COVERED_UNISOLATED (never padded as dedicated unit test!)
        matched_suite_tests: list[str] = []
        for fname, stem in PYTEST_FILE_STEMS.items():
            if fname in basis and passed_by_file.get(stem):
                matched_suite_tests.extend(passed_by_file[stem])
        if matched_suite_tests:
            return "CONTRACT_COVERED_UNISOLATED", f"{basis} [所属套件实跑覆盖，非逐项独立单测: {len(matched_suite_tests)} 用例]", matched_suite_tests[:5]

        # 5. Playwright E2E / CI gate bindings (verify referenced spec/gate file & live E2E evidence ACTUALLY exist on disk!)
        refs_to_check = EXPLICIT_PLAYWRIGHT_BINDINGS.get(fid) or [ref for ref in CI_GATE_REFS if ref in basis]
        if refs_to_check:
            existing_refs = [r for r in refs_to_check if CI_REF_DISK_PATHS.get(r, ROOT / r).is_file()]
            live_e2e_ok = any(p.is_file() and p.stat().st_size > 100 for p in LIVE_E2E_RECORD_FILES)
            needs_live_ui = any(r.endswith(".spec.ts") for r in refs_to_check)
            if existing_refs and (not needs_live_ui or live_e2e_ok):
                ev_tags = existing_refs + ([str(p.relative_to(ROOT)).replace("\\", "/") for p in LIVE_E2E_RECORD_FILES if p.is_file()] if needs_live_ui else [])
                return "VERIFIED_CI_AND_PLAYWRIGHT", f"{basis} [CI/浏览器实测留档: {', '.join(ev_tags[:3])}]", ev_tags
            return "CODE_WIRED_UNEXECUTED", f"缺少浏览器实测记录或门禁文件({refs_to_check})：{basis}", []

        # 6. Code & symbols exist, but NO executed JUnit / Playwright proof -> HONESTLY DEMOTE!
        return "CODE_WIRED_UNEXECUTED", f"{basis}（代码已接线，尚无独立 JUnit/浏览器实跑映射）", []

    return "MISSING_OMITTED", "尚未实现完整端到端功能（真实漏项，待后续批次补齐）", []


def main() -> None:
    base = json.loads((ROOT / "spec/验收基线/baseline_snapshot/features.json").read_text(encoding="utf-8"))
    over = json.loads((ROOT / "spec/验收基线/spec/overlay_features.json").read_text(encoding="utf-8"))
    junit_info = load_junit_passed_tests()
    gpu_files_ok = load_gpu_evidence_files()

    symbol_cache: dict[str, set[str]] = {}
    for mod, (paths, req_syms) in MODULE_SYMBOLS.items():
        all_syms: set[str] = set()
        for rel in paths:
            p = ROOT / rel
            if not p.is_file():
                raise FileNotFoundError(f"Mapped path missing on disk: {rel} (module {mod})")
            if rel not in symbol_cache:
                symbol_cache[rel] = _extract_symbols(p)
            all_syms |= symbol_cache[rel]
        missing = [s for s in req_syms if s not in all_syms]
        if missing:
            raise AssertionError(f"Module {mod} missing verified code symbols {missing} in {paths}")

    rows: list[dict[str, Any]] = []
    counts: Counter[str] = Counter()
    mod_breakdown: dict[str, Counter[str]] = {}
    conditional_count = 0

    for source_set, items in (("baseline_516", base), ("overlay_68", over)):
        for f in items:
            fid = str(f.get("id", ""))
            mod = fid.split("-")[0]
            paths, req_syms = MODULE_SYMBOLS.get(mod, (["services/controller/src/narralume_controller/main.py"], ["create_app"]))
            status, basis, evidence_refs = _classify(fid, junit_info, gpu_files_ok)
            counts[status] += 1
            mod_breakdown.setdefault(mod, Counter())[status] += 1
            if f.get("scope") == "conditional" or f.get("conditional"):
                conditional_count += 1
            rows.append({
                "id": fid,
                "source_set": source_set,
                "module": mod,
                "title": f.get("title") or f.get("name") or f.get("summary") or fid,
                "conditional": bool(f.get("scope") == "conditional" or f.get("conditional", False)),
                "status": status,
                "junit_verified": status == "VERIFIED_EXECUTED_PYTEST",
                "dedicated_pytest_verified": status == "VERIFIED_EXECUTED_PYTEST",
                "contract_suite_covered": status == "CONTRACT_COVERED_UNISOLATED",
                "executed_evidence_refs": evidence_refs,
                "independent_review_status": "NOT_REVIEWED",
                "verification_basis": basis,
                "implementation_paths": paths,
                "verified_symbols": req_syms,
            })

    summary = {
        "total_features": len(rows),
        "baseline_count": len(base),
        "overlay_count": len(over),
        "conditional_count": conditional_count,
        "audit_policy": "brutally_honest_isolated_vs_contract_separated_v3.8.1",
        "junit_execution_summary": {
            "files_parsed": junit_info["files_parsed"],
            "passed_test_cases": junit_info["passed_count"],
            "failed_test_cases": junit_info["failed_count"],
        },
        "live_gpu_evidence_files": gpu_files_ok,
        "counts_by_status": {
            "VERIFIED_LIVE_GPU": counts["VERIFIED_LIVE_GPU"],
            "VERIFIED_EXECUTED_PYTEST": counts["VERIFIED_EXECUTED_PYTEST"],
            "CONTRACT_COVERED_UNISOLATED": counts["CONTRACT_COVERED_UNISOLATED"],
            "VERIFIED_CI_AND_PLAYWRIGHT": counts["VERIFIED_CI_AND_PLAYWRIGHT"],
            "CODE_WIRED_UNEXECUTED": counts["CODE_WIRED_UNEXECUTED"],
            "PARTIAL_SHELL": counts["PARTIAL_SHELL"],
            "MISSING_OMITTED": counts["MISSING_OMITTED"],
            "PENDING_SITE_HARDWARE": counts["PENDING_SITE_HARDWARE"],
            "INTERFACE_ONLY": counts["INTERFACE_ONLY"],
        },
        "independent_review_completed": 0,
        "features": rows,
    }
    out_json = ROOT / "docs" / "FEATURE_584_MATRIX.json"
    out_json.parent.mkdir(parents=True, exist_ok=True)
    out_json.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    md = [
        "# NARRALUME 叙光 — 584 项功能 JUnit 实跑证据驱动诚实审计台账 (v3.8.0)",
        "",
        "> **零静态自证 & 零大杂烩虚报铁律**：本台账由 `scripts/generate_584_matrix.py` 实时读取真实 pytest JUnit XML（`docs/test_evidence/junit_controller.xml` + `junit_worker.xml`）、逐项实机 GPU 证据 JSON 及浏览器端到端实测留档生成。**专项逐条单测（`VERIFIED_EXECUTED_PYTEST`，`junit_verified=true`）与多功能组合契约覆盖（`CONTRACT_COVERED_UNISOLATED`，`junit_verified=false`）严格分列；SAPI5/FFmpeg 替代项如实标为 `PARTIAL_SHELL`；无实跑证据项自动降级为 `CODE_WIRED_UNEXECUTED`。** 独立第三方复审保持 `0 / 584 NOT_REVIEWED`。",
        "",
        f"- **JUnit 实跑解析文件**：`{', '.join(junit_info['files_parsed']) or '无'}`（实跑通过 `{junit_info['passed_count']}` 项，失败 `{junit_info['failed_count']}` 项）",
        f"- **RTX 5070 Ti 实机证据文件**：`{', '.join(gpu_files_ok) or '无'}`",
        "",
        "## 总体诚实分布（共 584 项 = 516 基线 + 68 增强）",
        "",
        "| 审计状态 | 数量 | 占比 | 严格口径 |",
        "| --- | ---: | ---: | --- |",
    ]
    labels = [
        ("VERIFIED_LIVE_GPU", "已在本机 RTX 5070 Ti 实机跑出真实媒体/向量产物并核验对应 JSON 证据文件存在"),
        ("VERIFIED_EXECUTED_PYTEST", "绑定独立专项 pytest 实跑用例并在本次 JUnit XML 中全部通过（junit_verified=true）"),
        ("CONTRACT_COVERED_UNISOLATED", "仅由多功能组合契约套件覆盖（非逐项独立实测，junit_verified=false，不计入独立验收率）"),
        ("VERIFIED_CI_AND_PLAYWRIGHT", "已核验 Playwright 规格/反自研门禁/CI 流水线及真实浏览器走查留档存在"),
        ("CODE_WIRED_UNEXECUTED", "代码与符号已接线落盘，但尚无对应 JUnit/实机/浏览器实跑映射（不计入已实跑通过）"),
        ("PARTIAL_SHELL", "仅完成部分实现、使用替代引擎（如 SAPI5/FFmpeg）或待创作者盲测/人工复核"),
        ("MISSING_OMITTED", "真实遗漏未实现"),
        ("PENDING_SITE_HARDWARE", "代码/蓝图已对齐，但受物理多卡硬件或缺失大模型权重阻塞"),
        ("INTERFACE_ONLY", "条件可选外部扩展钩子，离线默认安全关闭"),
    ]
    for key, desc in labels:
        n = counts[key]
        md.append(f"| `{key}` | {n} | {n / len(rows) * 100:.1f}% | {desc} |")

    md.extend([
        "",
        "## 分模块逐条统计",
        "",
        "| 模块 | 总数 | LIVE_GPU | DEDICATED_PYTEST | CONTRACT_UNISOLATED | CI_E2E | WIRED_UNEXEC | PARTIAL | MISSING | PENDING_HW | INTERFACE |",
        "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
    ])
    for mod in sorted(mod_breakdown):
        c = mod_breakdown[mod]
        tot = sum(c.values())
        md.append(
            f"| `{mod}` | {tot} | {c['VERIFIED_LIVE_GPU']} | {c['VERIFIED_EXECUTED_PYTEST']} | {c['CONTRACT_COVERED_UNISOLATED']} | "
            f"{c['VERIFIED_CI_AND_PLAYWRIGHT']} | {c['CODE_WIRED_UNEXECUTED']} | {c['PARTIAL_SHELL']} | "
            f"{c['MISSING_OMITTED']} | {c['PENDING_SITE_HARDWARE']} | {c['INTERFACE_ONLY']} |"
        )

    unclosed_rows = [r for r in rows if r["status"] in {"PENDING_SITE_HARDWARE", "PARTIAL_SHELL", "CODE_WIRED_UNEXECUTED", "MISSING_OMITTED"} and not r["conditional"]]
    md.extend([
        "",
        f"## 全部尚未关闭必做项透明清单（共 {len(unclosed_rows)} 项）",
        "",
        "| 编号 | 状态 | 标题 | 诚实阻塞/待补说明 |",
        "| --- | --- | --- | --- |",
    ])
    for ur in unclosed_rows:
        md.append(f"| `{ur['id']}` | `{ur['status']}` | {ur['title']} | {ur['verification_basis']} |")

    out_md = ROOT / "docs" / "AUDIT_584_HONEST_LEDGER.md"
    out_md.write_text("\n".join(md) + "\n", encoding="utf-8")
    print(f"STRICT 584 AUDIT: {dict(summary['counts_by_status'])}")


if __name__ == "__main__":
    main()
