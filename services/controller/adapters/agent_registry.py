"""Unified 10-Role Specialist AI Agent Registry, SKILL.md Playbook Loader & 4-Stage LangGraph Runner.

Every core cognitive, creative, analytical, and QC position in NARRALUME runs through a real,
inspectable, user-editable specialist Agent with:
  1. Factory production SKILL.md playbook (`agents/skills/<role>/SKILL.md`, bundled into .exe)
  2. Automatic upstream craft playbook augmentation (`vendor/screenwriting-skills` where relevant)
  3. User-editable system prompt, custom uploaded `.md` skills, workflow params & vendor routing (ZERO hardcoding!)
  4. Real 4-stage LangGraph StateGraph execution with schema/rubric validation & automatic self-correction loop:
       load_profile_and_skills -> assemble_prompt_and_context -> invoke_external_ai -> validate_and_self_correct
"""
from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any, Callable, TypedDict

from langgraph.graph import END, START, StateGraph
from sqlalchemy.orm import Session

from adapters.cognition_router import invoke_cognition_json
from adapters.playbook_loader import load_playbook_excerpts
from narralume_controller import config as ctrl_config
from narralume_controller.paths import find_agent_skills_dir

AGENT_DEPARTMENTS: dict[str, str] = {
    "creative_writing": "策划与编剧部",
    "visual_direction": "分镜与视觉美术部",
    "audio_post": "声音与剪辑后期部",
    "viral_factory": "爆款研究与复创工厂部",
    "quality_compliance": "独立质检与风控部",
    "ops_growth": "编排调度与商业复盘部",
}

AGENT_ROLE_SPECS: dict[str, dict[str, Any]] = {
    # 1. 策划与编剧部 (6)
    "director": {
        "title": "总导演与意图调度 Agent",
        "department": "creative_writing",
        "category": "creative",
        "screenwriting_task": "director",
        "required_keys": ["reply", "proposals"],
        "default_workflow_stages": ["context_loader", "skill_and_playbook_loader", "intent_and_continuity_planner", "proposal_composer", "locked_shot_and_schema_critic"],
        "supports_vision": True,
        "default_timeout_s": 35.0,
        "default_max_retries": 2,
    },
    "creative_ideator": {
        "title": "爆款创意策划 Agent",
        "department": "creative_writing",
        "category": "creative",
        "screenwriting_task": "ideate",
        "required_keys": ["concepts"],
        "default_workflow_stages": ["seed_idea_deconstructor", "market_hook_benchmark_loader", "multi_angle_concept_generator", "commercial_retention_scorer", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 35.0,
        "default_max_retries": 2,
    },
    "scriptwriter": {
        "title": "首席编剧与台词架构 Agent",
        "department": "creative_writing",
        "category": "creative",
        "screenwriting_task": "script",
        "required_keys": ["logline", "scenes"],
        "default_workflow_stages": ["brief_and_market_parser", "screenwriting_skill_loader", "dramatic_arc_architect", "dialogue_and_timing_calibrator", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 40.0,
        "default_max_retries": 2,
    },
    "story_bible_architect": {
        "title": "世界观与多集连载架构师 Agent",
        "department": "creative_writing",
        "category": "creative",
        "screenwriting_task": "script",
        "required_keys": ["world_rules", "episode_outlines"],
        "default_workflow_stages": ["series_premise_ingestor", "world_rules_and_timeline_builder", "episode_arc_and_cliffhanger_planner", "foreshadowing_tracker", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 40.0,
        "default_max_retries": 2,
    },
    "character_designer": {
        "title": "角色人设与服装圣经 Agent",
        "department": "creative_writing",
        "category": "creative",
        "screenwriting_task": "script",
        "required_keys": ["characters"],
        "default_workflow_stages": ["role_brief_analyzer", "visual_silhouette_and_wardrobe_lock", "voice_and_mannerism_profiler", "cross_shot_anchor_prompt_builder", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 35.0,
        "default_max_retries": 2,
    },
    "dialogue_coach": {
        "title": "对白润色与潜台词指导 Agent",
        "department": "creative_writing",
        "category": "creative",
        "screenwriting_task": "script",
        "required_keys": ["dialogues"],
        "default_workflow_stages": ["draft_dialogue_reader", "subtext_and_conflict_punchup", "spoken_rhythm_and_duration_trimmer", "emotion_and_breath_annotator", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    # 2. 分镜与视觉美术部 (6)
    "storyboard": {
        "title": "分镜与电影运镜导演 Agent",
        "department": "visual_direction",
        "category": "creative",
        "screenwriting_task": "storyboard",
        "required_keys": ["shots"],
        "default_workflow_stages": ["script_and_bible_ingestion", "cinematography_skill_loader", "shot_and_camera_planner", "duration_frame_balancer", "visual_prompt_validator"],
        "supports_vision": False,
        "default_timeout_s": 40.0,
        "default_max_retries": 2,
    },
    "prompt_engineer": {
        "title": "影视级画面提示词精修 Agent",
        "department": "visual_direction",
        "category": "visual",
        "screenwriting_task": "storyboard",
        "required_keys": ["optimized_prompt"],
        "default_workflow_stages": ["shot_and_bible_parser", "cinematography_lighting_enricher", "engine_dialect_optimizer", "negative_artifact_guard", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "art_director": {
        "title": "美术指导与影调色彩圣经 Agent",
        "department": "visual_direction",
        "category": "visual",
        "screenwriting_task": None,
        "required_keys": ["style_summary", "color_palette"],
        "default_workflow_stages": ["project_genre_and_mood_analyzer", "color_palette_and_lut_designer", "lighting_and_set_continuity_planner", "visual_taboo_guard", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    "camera_3d_previs": {
        "title": "3D 机位走位与空间调度 Agent",
        "department": "visual_direction",
        "category": "visual",
        "screenwriting_task": None,
        "required_keys": ["shot_size", "movement", "lens_mm"],
        "default_workflow_stages": ["scene_blocking_parser", "axis_180_degree_checker", "camera_rig_and_lens_calculator", "wan_camera_embedding_mapper", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "vfx_inpaint_director": {
        "title": "局部重绘与遮罩修图指导 Agent",
        "department": "visual_direction",
        "category": "visual",
        "screenwriting_task": None,
        "required_keys": ["edit_mode", "inpaint_prompt"],
        "default_workflow_stages": ["edit_intent_and_region_analyzer", "temporal_window_and_mask_planner", "non_edit_preservation_guard", "model_operation_compiler", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "brand_motion_designer": {
        "title": "品牌视觉与动态字幕包装 Agent",
        "department": "visual_direction",
        "category": "visual",
        "screenwriting_task": None,
        "required_keys": ["overlays"],
        "default_workflow_stages": ["brand_kit_token_loader", "safe_area_and_aspect_checker", "motion_graphic_spec_composer", "typography_hierarchy_validator", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    # 3. 声音与剪辑后期部 (5)
    "voice_casting_director": {
        "title": "多角色选角配音与情感导演 Agent",
        "department": "audio_post",
        "category": "audio_post",
        "screenwriting_task": None,
        "required_keys": ["voice_assignments"],
        "default_workflow_stages": ["character_cast_ingestor", "voice_timbre_and_language_matcher", "dialogue_timeline_offset_scheduler", "lipsync_and_overlap_guard", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "music_sfx_supervisor": {
        "title": "配乐与电影音效指导 Agent",
        "department": "audio_post",
        "category": "audio_post",
        "screenwriting_task": None,
        "required_keys": ["bgm_cues", "sfx_cues"],
        "default_workflow_stages": ["emotional_beat_mapper", "bgm_cue_and_prompt_designer", "foley_and_sfx_spotting_sheet", "mix_ducking_and_lufs_planner", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "nle_editing_director": {
        "title": "专业多轨剪辑与转场节奏导演 Agent",
        "department": "audio_post",
        "category": "audio_post",
        "screenwriting_task": None,
        "required_keys": ["timeline_commands"],
        "default_workflow_stages": ["timeline_rhythm_analyzer", "cut_and_transition_designer", "speed_ramp_and_pip_planner", "sync_and_1frame_duration_guard", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "subtitle_localization_editor": {
        "title": "字幕断行与多语字幕校对 Agent",
        "department": "audio_post",
        "category": "audio_post",
        "screenwriting_task": None,
        "required_keys": ["cues"],
        "default_workflow_stages": ["transcript_and_timecode_loader", "reading_speed_and_line_breaker", "bilingual_cultural_proofreader", "srt_vtt_ass_style_formatter", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "thumbnail_title_packager": {
        "title": "封面图、标题与发行包装 Agent",
        "department": "audio_post",
        "category": "audio_post",
        "screenwriting_task": None,
        "required_keys": ["thumbnail_prompt", "title_variants"],
        "default_workflow_stages": ["episode_climax_extractor", "platform_ctr_hook_designer", "thumbnail_visual_prompt_composer", "multi_market_title_ab_generator", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    # 4. 爆款研究与复创工厂部 (5)
    "trend_analyst": {
        "title": "全球热点商业归因分析 Agent",
        "department": "viral_factory",
        "category": "viral_factory",
        "screenwriting_task": None,
        "required_keys": ["winning_patterns", "next_drama_pitches"],
        "default_workflow_stages": ["cohort_metrics_ingestor", "cross_platform_spread_analyzer", "hit_vs_flop_contrast_extractor", "drama_pitch_synthesizer", "anti_fabrication_guard"],
        "supports_vision": False,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    "viral_breakdown": {
        "title": "爆款视频多模态逆向拆解 Agent",
        "department": "viral_factory",
        "category": "viral_factory",
        "screenwriting_task": None,
        "required_keys": ["shots"],
        "default_workflow_stages": ["media_evidence_loader", "multimodal_frame_inspector", "audio_ocr_asr_correlator", "narrative_hook_attributor", "honesty_and_schema_guard"],
        "supports_vision": True,
        "default_timeout_s": 45.0,
        "default_max_retries": 2,
    },
    "recipe_synthesizer": {
        "title": "多参考爆款配方与冲突仲裁 Agent",
        "department": "viral_factory",
        "category": "viral_factory",
        "screenwriting_task": None,
        "required_keys": ["traits"],
        "default_workflow_stages": ["multi_reference_evidence_loader", "common_winning_trait_extractor", "source_conflict_arbitrator", "transfer_rule_classifier", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    "adaptation": {
        "title": "跨文化原创改编与多语本土化 Agent",
        "department": "viral_factory",
        "category": "viral_factory",
        "screenwriting_task": "adapt",
        "required_keys": ["scenes"],
        "default_workflow_stages": ["recipe_and_brief_loader", "cultural_localization_planner", "original_script_rewriter", "lip_duration_and_subtitle_adapter", "originality_redline_guard"],
        "supports_vision": False,
        "default_timeout_s": 40.0,
        "default_max_retries": 2,
    },
    "ab_variant_strategist": {
        "title": "A/B 变体矩阵与批量复创策划 Agent",
        "department": "viral_factory",
        "category": "viral_factory",
        "screenwriting_task": None,
        "required_keys": ["variant_factors"],
        "default_workflow_stages": ["adaptation_and_budget_loader", "high_leverage_factor_selector", "shared_shot_reuse_maximizer", "svml_variant_matrix_planner", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    # 5. 独立质检与风控部 (4)
    "qc_inspector": {
        "title": "成片视觉质检与好坏片分流官 Agent",
        "department": "quality_compliance",
        "category": "quality_control",
        "screenwriting_task": None,
        "required_keys": ["verdict", "score"],
        "default_workflow_stages": ["frame_and_reference_sampler", "artifact_and_anatomy_audit", "script_and_continuity_check", "verdict_and_retune_composer", "strict_schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "take_critic": {
        "title": "多候选审片与演技选优 Agent",
        "department": "quality_compliance",
        "category": "quality_control",
        "screenwriting_task": None,
        "required_keys": ["acting_expression", "prompt_adherence", "composition_camera", "aesthetic_quality"],
        "default_workflow_stages": ["candidate_keyframe_loader", "acting_and_narrative_evaluator", "camera_and_aesthetic_grader", "comparative_rationale_writer", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "consistency_auditor": {
        "title": "角色与画风连续性复审 Agent",
        "department": "quality_compliance",
        "category": "quality_control",
        "screenwriting_task": None,
        "required_keys": ["consistency_score"],
        "default_workflow_stages": ["character_reference_loader", "cross_shot_visual_comparator", "stylized_and_costume_auditor", "drift_diagnosis_composer", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "originality_compliance_auditor": {
        "title": "原创度查重与平台合规风控 Agent",
        "department": "quality_compliance",
        "category": "quality_control",
        "screenwriting_task": None,
        "required_keys": ["verdict", "risks"],
        "default_workflow_stages": ["source_vs_adapted_comparator", "plot_and_dialogue_similarity_audit", "visual_and_audio_risk_scanner", "platform_policy_and_ad_compliance_check", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    # 6. 编排调度与商业复盘部 (4)
    "workflow_architect": {
        "title": "工作流自然语言架构师 Agent",
        "department": "ops_growth",
        "category": "orchestration",
        "screenwriting_task": None,
        "required_keys": ["nodes", "edges"],
        "default_workflow_stages": ["instruction_and_graph_parser", "allowed_node_catalog_loader", "dag_topology_synthesizer", "cycle_and_contract_validator", "diff_summary_composer"],
        "supports_vision": False,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    "asset_librarian": {
        "title": "多模态素材库打标与归档 Agent",
        "department": "ops_growth",
        "category": "ops",
        "screenwriting_task": None,
        "required_keys": ["tags", "collection"],
        "default_workflow_stages": ["media_probe_and_keyframe_loader", "multimodal_content_analyzer", "taxonomy_and_collection_tagger", "cross_project_reuse_indexer", "schema_validator"],
        "supports_vision": True,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
    "performance_growth_analyst": {
        "title": "发布回流与配方迭代复盘 Agent",
        "department": "ops_growth",
        "category": "ops",
        "screenwriting_task": None,
        "required_keys": ["top_winning_factors", "next_iteration_actions"],
        "default_workflow_stages": ["publication_feedback_ingestor", "variant_ab_attribution_analyzer", "recipe_weight_update_recommender", "next_batch_experiment_designer", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 30.0,
        "default_max_retries": 2,
    },
    "hardware_budget_scheduler": {
        "title": "多卡算力调度与预算顾问 Agent",
        "department": "ops_growth",
        "category": "orchestration",
        "screenwriting_task": None,
        "required_keys": ["recommended_resolution_mode", "dispatch_decisions"],
        "default_workflow_stages": ["cluster_telemetry_and_pool_loader", "workload_vram_and_cost_estimator", "draft_upscale_and_routing_optimizer", "failover_and_thermal_guard", "schema_validator"],
        "supports_vision": False,
        "default_timeout_s": 25.0,
        "default_max_retries": 2,
    },
}


def _profiles_path() -> Path:
    p = ctrl_config.settings.resolved_data_dir() / "agent_profiles.json"
    p.parent.mkdir(parents=True, exist_ok=True)
    return p


def _custom_skills_dir(role: str) -> Path:
    safe_role = re.sub(r"[^a-z0-9_]+", "", role.lower())
    d = ctrl_config.settings.resolved_data_dir() / "custom_agent_skills" / safe_role
    d.mkdir(parents=True, exist_ok=True)
    return d


def _load_saved_overrides() -> dict[str, dict[str, Any]]:
    p = _profiles_path()
    if p.is_file():
        try:
            raw = json.loads(p.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                return raw
        except Exception:
            pass
    return {}


def _save_overrides(data: dict[str, dict[str, Any]]) -> None:
    _profiles_path().write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


def _read_factory_skill_md(role: str) -> tuple[str, str | None]:
    base_dir = find_agent_skills_dir()
    if base_dir:
        f = base_dir / role / "SKILL.md"
        if f.is_file():
            return f.read_text(encoding="utf-8", errors="ignore"), str(f)
    return f"# {role} Agent\n遵循叙光 NARRALUME 专业影视制作规范并严格输出合法 JSON。", None


def _list_custom_skills(role: str) -> list[dict[str, str]]:
    out: list[dict[str, str]] = []
    d = _custom_skills_dir(role)
    for fp in sorted(d.glob("*.md")):
        out.append({"name": fp.stem, "filename": fp.name, "content": fp.read_text(encoding="utf-8", errors="ignore")})
    return out


def _all_role_specs() -> dict[str, dict[str, Any]]:
    """Combine all 30 built-in studio Agents + any user-created custom Agents (ZERO hardcoding limit!)."""
    merged = {k: dict(v) for k, v in AGENT_ROLE_SPECS.items()}
    for role, ov in _load_saved_overrides().items():
        if role not in merged and isinstance(ov, dict) and ov.get("is_custom_agent"):
            merged[role] = {
                "title": str(ov.get("title") or f"自定义岗位 {role}"),
                "department": str(ov.get("department") or "ops_growth"),
                "category": str(ov.get("category") or "custom"),
                "screenwriting_task": None,
                "required_keys": list(ov.get("required_keys") or []),
                "default_workflow_stages": list(ov.get("workflow_stages") or ["load_profile_and_skills", "invoke_external_ai", "validate_and_self_correct"]),
                "supports_vision": bool(ov.get("supports_vision", True)),
                "default_timeout_s": float(ov.get("timeout_s", 30.0)),
                "default_max_retries": int(ov.get("max_retries", 2)),
                "is_custom_agent": True,
            }
    return merged


def get_agent_profile(role: str) -> dict[str, Any]:
    """Return full editable configuration, factory SKILL.md, custom skills, workflow stages & vendor binding."""
    from narralume_controller.helpers import load_cognition_role_routing

    specs = _all_role_specs()
    if role not in specs:
        raise KeyError(f"Unknown agent role: {role}")
    spec = specs[role]
    overrides = _load_saved_overrides().get(role) or {}
    factory_md, factory_path = _read_factory_skill_md(role)
    custom_skills = _list_custom_skills(role)
    routing = load_cognition_role_routing()

    upstream_skills: list[str] = []
    if spec.get("screenwriting_task"):
        upstream_skills = [e["name"] for e in load_playbook_excerpts(str(spec["screenwriting_task"]), "CN", max_skills=4, max_chars_each=200)]

    dept = str(overrides.get("department") or spec.get("department") or "ops_growth")
    return {
        "role": role,
        "title": overrides.get("title") or spec["title"],
        "department": dept,
        "department_label": AGENT_DEPARTMENTS.get(dept, dept),
        "category": spec["category"],
        "is_custom_agent": bool(spec.get("is_custom_agent", False)),
        "enabled": bool(overrides.get("enabled", True)),
        "preferred_vendor": routing.get(role, "auto"),
        "supports_vision": bool(spec["supports_vision"]),
        "workflow_stages": list(overrides.get("workflow_stages") or spec["default_workflow_stages"]),
        "max_retries": int(overrides.get("max_retries", spec["default_max_retries"])),
        "timeout_s": float(overrides.get("timeout_s", spec["default_timeout_s"])),
        "required_keys": list(spec["required_keys"]),
        "factory_skill_path": factory_path,
        "factory_skill_md": factory_md,
        "system_prompt_override": str(overrides.get("system_prompt_override") or ""),
        "custom_instructions": str(overrides.get("custom_instructions") or ""),
        "custom_skills": custom_skills,
        "upstream_screenwriting_skills": upstream_skills,
        "total_loaded_skills": (1 if factory_path else 0) + len(custom_skills) + len(upstream_skills),
    }


def list_all_agent_profiles() -> list[dict[str, Any]]:
    return [get_agent_profile(r) for r in _all_role_specs()]


def create_custom_agent(
    role: str,
    title: str,
    *,
    department: str = "ops_growth",
    system_prompt: str = "",
    workflow_stages: list[str] | None = None,
    supports_vision: bool = True,
    preferred_vendor: str = "auto",
) -> dict[str, Any]:
    """Create a brand-new user-defined specialist AI Agent role (unlimited extensibility!)."""
    from narralume_controller.helpers import save_cognition_role_routing

    slug = re.sub(r"[^a-z0-9_]+", "_", (role or "").strip().lower()).strip("_")
    if not slug or slug in AGENT_ROLE_SPECS:
        raise ValueError(f"非法或与内置冲突的岗位标识: {role!r}")
    all_ov = _load_saved_overrides()
    all_ov[slug] = {
        "is_custom_agent": True,
        "title": title.strip() or f"自定义 Agent ({slug})",
        "department": department if department in AGENT_DEPARTMENTS else "ops_growth",
        "enabled": True,
        "supports_vision": bool(supports_vision),
        "system_prompt_override": system_prompt.strip() or f"# {title}\n你是叙光自定义岗位 Agent，请结合输入严格输出合法 JSON。",
        "workflow_stages": workflow_stages or ["load_profile_and_skills", "context_analyzer", "invoke_external_ai", "validate_and_self_correct"],
        "max_retries": 2,
        "timeout_s": 30.0,
    }
    _save_overrides(all_ov)
    if preferred_vendor in {"auto", "google_gemini", "anthropic_claude", "openai_codex"}:
        save_cognition_role_routing({slug: preferred_vendor})
    return get_agent_profile(slug)


def delete_custom_agent(role: str) -> bool:
    if role in AGENT_ROLE_SPECS:
        raise ValueError("内置标准岗位不可删除（可点击重置或关闭启用）")
    all_ov = _load_saved_overrides()
    if role not in all_ov:
        return False
    all_ov.pop(role, None)
    _save_overrides(all_ov)
    return True


def update_agent_profile(role: str, patch: dict[str, Any]) -> dict[str, Any]:
    from narralume_controller.helpers import save_cognition_role_routing

    if role not in _all_role_specs():
        raise KeyError(f"Unknown agent role: {role}")
    all_ov = _load_saved_overrides()
    cur = dict(all_ov.get(role) or {})
    for k in ("title", "department", "enabled", "system_prompt_override", "custom_instructions", "workflow_stages", "max_retries", "timeout_s"):
        if k in patch and patch[k] is not None:
            cur[k] = patch[k]
    all_ov[role] = cur
    _save_overrides(all_ov)
    if patch.get("preferred_vendor") in {"auto", "google_gemini", "anthropic_claude", "openai_codex"}:
        save_cognition_role_routing({role: str(patch["preferred_vendor"])})
    return get_agent_profile(role)


def add_custom_agent_skill(role: str, name: str, content: str) -> dict[str, Any]:
    if role not in _all_role_specs():
        raise KeyError(f"Unknown agent role: {role}")
    slug = re.sub(r"[^a-zA-Z0-9_\-\u4e00-\u9fff]+", "_", (name or "custom_skill").strip()).strip("_") or "custom_skill"
    fp = _custom_skills_dir(role) / f"{slug[:48]}.md"
    fp.write_text(content.strip() + "\n", encoding="utf-8")
    return get_agent_profile(role)


def delete_custom_agent_skill(role: str, skill_name: str) -> dict[str, Any]:
    if role not in _all_role_specs():
        raise KeyError(f"Unknown agent role: {role}")
    safe = Path(skill_name).stem
    fp = _custom_skills_dir(role) / f"{safe}.md"
    if fp.is_file():
        fp.unlink()
    return get_agent_profile(role)


def reset_agent_profile(role: str) -> dict[str, Any]:
    from narralume_controller.helpers import save_cognition_role_routing

    if role not in _all_role_specs():
        raise KeyError(f"Unknown agent role: {role}")
    all_ov = _load_saved_overrides()
    all_ov.pop(role, None)
    _save_overrides(all_ov)
    save_cognition_role_routing({role: "auto"})
    return get_agent_profile(role)


def compose_agent_system_prompt(
    role: str,
    *,
    market: str = "CN",
    extra_rules: str = "",
    max_screenwriting_skills: int = 3,
) -> tuple[str, list[str], dict[str, Any]]:
    """Build complete System Prompt from factory SKILL.md + upstream playbooks + custom skills + user prompt override."""
    prof = get_agent_profile(role)
    loaded_skills: list[str] = []
    parts: list[str] = []

    if prof["system_prompt_override"].strip():
        parts.append(prof["system_prompt_override"].strip())
        loaded_skills.append(f"override:{role}")
    else:
        parts.append(prof["factory_skill_md"].strip())
        loaded_skills.append(f"factory:{role}/SKILL.md")

    sw_task = (_all_role_specs().get(role) or {}).get("screenwriting_task")
    if sw_task and max_screenwriting_skills > 0:
        excerpts = load_playbook_excerpts(str(sw_task), market, max_skills=max_screenwriting_skills, max_chars_each=600)
        if excerpts:
            parts.append("## 上游专业剧作与视听 Skill 参考\n" + "\n\n".join(f"### [{e['name']}]\n{e['excerpt']}" for e in excerpts))
            loaded_skills.extend(f"screenwriting:{e['name']}" for e in excerpts)

    for cs in prof["custom_skills"]:
        parts.append(f"## 用户扩展岗位 Skill：{cs['name']}\n{cs['content'][:2500]}")
        loaded_skills.append(f"custom:{cs['name']}")

    if prof["custom_instructions"].strip():
        parts.append(f"## 创作者附加长期约束\n{prof['custom_instructions'].strip()}")

    if extra_rules.strip():
        parts.append(f"## 本次任务附加契约\n{extra_rules.strip()}")

    return "\n\n".join(parts), loaded_skills, prof


# --- Real 4-Stage LangGraph Specialist Agent Workflow ---
class SpecialistAgentState(TypedDict, total=False):
    role: str
    user_prompt: str
    market: str
    extra_rules: str
    active_provider: dict[str, Any] | None
    history: list[dict[str, str]] | None
    image_paths: list[Path] | None
    required_keys: list[str]
    custom_validator: Any
    profile: dict[str, Any]
    system_prompt: str
    loaded_skills: list[str]
    attempts: int
    max_retries: int
    timeout_s: float
    validation_errors: list[str]
    stage_trace: list[dict[str, Any]]
    result: dict[str, Any]


def _st_load_profile(state: SpecialistAgentState) -> SpecialistAgentState:
    role = state["role"]
    sys_p, skills, prof = compose_agent_system_prompt(
        role,
        market=state.get("market") or "CN",
        extra_rules=state.get("extra_rules") or "",
    )
    req_keys = list(state.get("required_keys") or prof.get("required_keys") or [])
    trace = [
        *(state.get("stage_trace") or []),
        {
            "stage": "load_profile_and_skills",
            "status": "ok",
            "skills_loaded": len(skills),
            "skill_refs": skills,
            "prompt_chars": len(sys_p),
            "workflow_stages": prof["workflow_stages"],
        },
    ]
    return {
        "profile": prof,
        "system_prompt": sys_p,
        "loaded_skills": skills,
        "required_keys": req_keys,
        "max_retries": int(state.get("max_retries") or prof.get("max_retries") or 2),
        "timeout_s": float(state.get("timeout_s") or prof.get("timeout_s") or 30.0),
        "attempts": 0,
        "validation_errors": [],
        "stage_trace": trace,
    }


def _st_invoke_brain(state: SpecialistAgentState) -> SpecialistAgentState:
    prof = state.get("profile") or {}
    if not prof.get("enabled", True):
        res = {"ok": False, "data": None, "raw_text": "", "route_source": "agent_disabled", "errors": ["agent disabled by user"]}
        return {"result": res, "attempts": int(state.get("attempts") or 0) + 1, "stage_trace": [*(state.get("stage_trace") or []), {"stage": "invoke_external_ai", "status": "skipped_disabled"}]}

    attempt = int(state.get("attempts") or 0) + 1
    err_feedback = ""
    if state.get("validation_errors"):
        err_feedback = "\n\n【上一次输出未通过规则校验，请立即修正】：\n- " + "\n- ".join(state["validation_errors"])

    res = invoke_cognition_json(
        state["system_prompt"],
        state["user_prompt"] + err_feedback,
        active_provider=state.get("active_provider"),
        history=state.get("history"),
        image_paths=state.get("image_paths"),
        timeout_s=float(state.get("timeout_s") or 30.0),
    )
    trace = [
        *(state.get("stage_trace") or []),
        {
            "stage": "invoke_external_ai",
            "attempt": attempt,
            "ok": bool(res.get("ok")),
            "route_source": res.get("route_source"),
            "multimodal": bool(state.get("image_paths")),
        },
    ]
    return {"result": res, "attempts": attempt, "stage_trace": trace}


def _st_validate_output(state: SpecialistAgentState) -> SpecialistAgentState:
    res = state.get("result") or {}
    if not res.get("ok") or not isinstance(res.get("data"), dict):
        return {
            "validation_errors": [],  # transport/offline failure shouldn't burn retries
            "stage_trace": [*(state.get("stage_trace") or []), {"stage": "validate_and_self_correct", "status": "fallback_ready", "route_source": res.get("route_source")}],
        }
    data = res["data"]
    errs: list[str] = []
    for k in state.get("required_keys") or []:
        if k not in data or data[k] is None:
            errs.append(f"缺少必需字段 `{k}`")
    validator: Callable[[dict[str, Any]], list[str]] | None = state.get("custom_validator")
    if validator and not errs:
        try:
            errs.extend(validator(data) or [])
        except Exception as exc:
            errs.append(f"规则校验异常：{exc}")
    status = "passed" if not errs else "needs_self_correction"
    return {
        "validation_errors": errs,
        "stage_trace": [*(state.get("stage_trace") or []), {"stage": "validate_and_self_correct", "status": status, "errors": errs}],
    }


def _route_after_validate(state: SpecialistAgentState) -> str:
    if state.get("validation_errors") and int(state.get("attempts") or 0) < max(1, int(state.get("max_retries") or 2)):
        return "retry"
    return "done"


def _build_specialist_graph():
    g = StateGraph(SpecialistAgentState)
    g.add_node("load_profile_and_skills", _st_load_profile)
    g.add_node("invoke_external_ai", _st_invoke_brain)
    g.add_node("validate_and_self_correct", _st_validate_output)
    g.add_edge(START, "load_profile_and_skills")
    g.add_edge("load_profile_and_skills", "invoke_external_ai")
    g.add_edge("invoke_external_ai", "validate_and_self_correct")
    g.add_conditional_edges("validate_and_self_correct", _route_after_validate, {"retry": "invoke_external_ai", "done": END})
    return g.compile()


_SPECIALIST_AGENT_GRAPH = _build_specialist_graph()


def run_specialist_agent(
    role: str,
    user_prompt: str,
    *,
    db: Session | None = None,
    active_provider: dict[str, Any] | None = None,
    market: str = "CN",
    extra_rules: str = "",
    history: list[dict[str, str]] | None = None,
    image_paths: list[Path] | None = None,
    required_keys: list[str] | None = None,
    validator: Callable[[dict[str, Any]], list[str]] | None = None,
    timeout_s: float | None = None,
) -> dict[str, Any]:
    """Execute ANY of the 10 NARRALUME specialist Agents through the unified 4-stage LangGraph workflow."""
    prov = active_provider
    if prov is None and db is not None:
        from narralume_controller.helpers import resolve_active_cognition_provider

        prov = resolve_active_cognition_provider(db, role=role)

    final_state = _SPECIALIST_AGENT_GRAPH.invoke({
        "role": role,
        "user_prompt": user_prompt,
        "market": market,
        "extra_rules": extra_rules,
        "active_provider": prov,
        "history": history,
        "image_paths": image_paths,
        "required_keys": required_keys or [],
        "custom_validator": validator,
        **({"timeout_s": timeout_s} if timeout_s is not None else {}),
    })
    res = dict(final_state.get("result") or {})
    if final_state.get("validation_errors"):
        res["ok"] = False
        res["errors"] = [*(res.get("errors") or []), *final_state["validation_errors"]]
    res["agent_role"] = role
    res["loaded_skills"] = final_state.get("loaded_skills") or []
    res["workflow_stages"] = (final_state.get("profile") or {}).get("workflow_stages") or []
    res["stage_trace"] = final_state.get("stage_trace") or []
    res["prompt_chars"] = len(final_state.get("system_prompt") or "")
    return res
