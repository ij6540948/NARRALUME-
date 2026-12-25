import type { JobRecord, ProjectRecord, WorkflowRunState } from './types';

/** Sanitize backend text before display so zero forbidden technical jargon leaks to UI. */
export function sanitizeVisibleText(raw: string | null | undefined): string {
  if (!raw) return '';
  return String(raw)
    .replace(/\bCFG\b/gi, '引导强度')
    .replace(/\bSampler\b/gi, '采样策略')
    .replace(/\bDenoise\b/gi, '重绘幅度')
    .replace(/LoRA/gi, '专属人物风格')
    .replace(/ComfyUI/gi, '本地视觉引擎')
    .replace(/WanGP/gi, '第二视频引擎')
    .replace(/\bJSON\b/gi, '结构化配置')
    .replace(/\bCSV\b/gi, '表格文件')
    .replace(/localhost/gi, '本机服务')
    .replace(/sageattn/gi, '快速注意力加速')
    .replace(/NVFP4/gi, '新一代四位高压缩')
    .replace(/GGUF/gi, '轻量化通用压缩')
    .replace(/\bTemporal\b/gi, '编排调度服务')
    .replace(/\bSVML\b/gi, '原生脚本')
    .replace(/\bWorkflow\b/gi, '生产流程')
    .replace(/\bHTTP\s*409\b/gi, '状态冲突')
    .replace(/\bPostgreSQL\b/gi, '主数据库')
    .replace(/\bSQLite\b/gi, '本地数据库')
    .replace(/\bOpenReel\b/gi, '独立时间线')
    .replace(/\bHypit\b/gi, '原生脚本引擎')
    .replace(/\baux_amd\b/gi, '可选辅助池（AMD）');
}

const POOL_LABELS: Record<string, string> = {
  video: '主力出片显卡池',
  aux_cuda: '辅助显卡池',
  aux_amd: '可选辅助池（AMD）',
  cpu: '辅助剪辑与处理池',
};

/** Translate compute pool codes into creator-friendly Chinese labels. */
export function translatePoolName(pool?: string | null): string {
  if (!pool) return '通用算力节点';
  const trimmed = String(pool).trim();
  return POOL_LABELS[trimmed] ?? sanitizeVisibleText(trimmed);
}

const WAIT_REASON_LABELS: Record<string, string> = {
  WAITING_AI_QUOTA: '额度冷却中',
  WAITING_DISK_QUOTA: '磁盘空间警戒',
  WAITING_DEVICE: '等待算力',
  WAITING_BUDGET_CAP: '已达预算上限',
  WAITING_SUPPLY_VIDEO_QUEUE: '同时排拍镜头已达上限，自动排队中',
  WAITING_AUX_BACKLOG: '辅助处理排队较多，正在按序消化',
  WAITING_CONCURRENCY_CAP: '已达并行集数上限',
  WAITING_APPROVAL: '等待人工确认',
  'WAITING_GATE:pilot': '试拍样片待你确认',
  PAUSED_BY_OPERATOR: '已暂停（人工操作）',
};

const SERIES_STATE_LABELS: Record<string, string> = {
  IDLE: '待启动',
  QUEUED: '排队中',
  RUNNING: '整剧连拍中',
  PAUSED: '已暂停',
  PAUSED_BY_OPERATOR: '已暂停（人工操作）',
  WAITING_APPROVAL: '等待人工确认',
  WAITING_AI_QUOTA: '额度冷却中',
  'WAITING_GATE:pilot': '试拍样片待你确认',
  SUCCEEDED: '已完成',
  FAILED: '执行受阻',
  CANCELED: '已停止',
  CANCELLED: '已停止',
};

/** Translate backend backpressure or wait codes into creator-friendly Chinese copy. */
export function translateWaitReason(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = String(raw).trim();
  if (WAIT_REASON_LABELS[trimmed]) return WAIT_REASON_LABELS[trimmed];
  if (trimmed.startsWith('WAITING_GATE:')) return '试拍样片待你确认';
  for (const [code, label] of Object.entries(WAIT_REASON_LABELS)) {
    if (trimmed.includes(code)) {
      return sanitizeVisibleText(trimmed.replace(code, label));
    }
  }
  return sanitizeVisibleText(trimmed);
}

/** Translate series or episode run states into plain Chinese studio labels. */
export function translateSeriesRunState(raw: string | null | undefined): string {
  if (!raw) return '待启动';
  const trimmed = String(raw).trim();
  if (SERIES_STATE_LABELS[trimmed]) return SERIES_STATE_LABELS[trimmed];
  if (trimmed.startsWith('WAITING_GATE:')) return '试拍样片待你确认';
  return translateWaitReason(trimmed);
}

export interface JobPreviewResponse {
  job_id: string; state: string; progress?: number | null; has_preview?: boolean;
  preview_url?: string | null; frame_index?: number | null; note?: string | null;
}

export interface OneClickProjectRequest {
  idea: string; title?: string; asset_ids?: string[]; goal?: string;
  production_type?: string; style_skill?: string; duration_seconds?: number;
  aspect?: string; budget_cap?: number | null; confirm_storyboard_before_generate?: boolean;
  scope?: string; source?: string; strategy?: string; recipe_id?: string; reference_ids?: string[];
}
export type OneClickPayload = OneClickProjectRequest;
export interface OneClickProjectResponse {
  project: ProjectRecord; run: WorkflowRunState;
  linked_assets: string[]; setup: Record<string, unknown>;
}

export interface DirectorRoleConfig {
  id: string; name: string; prompt_template: string; skill_ref: string;
  workflow_ref: string; model_slot: string; input_docs: string[];
  output_schema: string; enabled: boolean; builtin?: boolean;
}
export interface DirectorRolePayload {
  id?: string; name?: string; prompt_template?: string; skill_ref?: string;
  workflow_ref?: string; model_slot?: string; input_docs?: string[];
  output_schema?: string; enabled?: boolean;
}

export interface DirectorMethodItem {
  id: string; name: string; genre: string; description: string; pacing: string;
  camera_language: string; story_structure: string; prompt_guidelines: string;
  builtin?: boolean; created_at?: string | null;
}
export interface SaveDirectorMethodRequest {
  id?: string; name: string; genre?: string; description?: string; pacing?: string;
  camera_language?: string; story_structure?: string; prompt_guidelines?: string;
}

export interface BatchReshootRequest { shot_ids: string[]; keep_continuity?: boolean; note?: string; }
export interface BatchReshootResponse {
  project_id: string;
  created_jobs: Array<JobRecord & { shot_id?: string; take_id?: string }>;
  skipped_locked_ids: string[]; continuity_preserved: boolean;
}

export type AvatarSubjectType = 'self' | 'licensed_talent';
export interface AvatarConsentRecord {
  cast_id?: string; authorized: boolean; subject_type: AvatarSubjectType;
  consent_proof_asset_id?: string | null; sample_asset_ids: string[];
  reviewed_by_human: boolean; notes: string; updated_at?: string | null;
}
export type AvatarConsentUpdateRequest = Omit<AvatarConsentRecord, 'cast_id' | 'updated_at'>;

export interface BodyConsistencyItem {
  character: string; has_body_description: boolean; angle_count: number;
  angles: string[]; ref_asset_ids: string[]; ok: boolean; issues: string[];
}
export interface MultiCharShotCheck {
  shot_id: string; order: number; title: string; characters: string[];
  identity_ok: boolean; dialogue_attribution_ok: boolean;
  blocking_recorded: boolean; framing_recorded: boolean; issues: string[];
}
export interface MultiCharContinuityResponse {
  project_id: string; shots_checked: number; multi_char_shots: MultiCharShotCheck[];
  body_checks: BodyConsistencyItem[];
  issues: Array<{ kind: string; character?: string; shot_id?: string; order?: number; message: string }>;
  uncertain_items: Array<{ scope: string; name?: string; shot_id?: string; order?: number; reason: string }>;
}

export interface UnderstandAssetRequest { asset_id: string; project_id?: string | null; question?: string; }
export interface UnderstandFrameRef { frame_index: number; timestamp_s: number; source: string; asset_ref: string; }
export interface UnderstandAssetResponse {
  asset_id: string; project_id?: string | null; question?: string; media_kind: string;
  summary: string; timestamps: number[]; frames: UnderstandFrameRef[];
  thumbnail_url?: string; uncertainties: string[]; fabricated?: boolean;
}

export interface SceneReferenceRequest {
  title: string; asset_id?: string | null; source_license: string;
  location_name?: string; coordinates?: { lat: number; lng: number } | null; notes?: string;
}
export interface SceneReferenceEntry extends SceneReferenceRequest {
  id: string; geo_required?: boolean; created_at?: string;
}
export interface SceneReferenceResponse {
  project_id: string; reference: SceneReferenceEntry; scene_references: SceneReferenceEntry[];
}

export interface AutoSelectModelRequest {
  capability: string; project_id?: string | null; min_quality_score?: number | null;
  max_vram_gb?: number | null; prefer_speed?: boolean;
}
export interface AutoSelectCandidate {
  model: string; backend: string; template?: string; quant_format: string; loader?: string;
  min_vram_gb: number; benchmark_backed: boolean; reviewer_kind?: string | null; score: number;
  score_breakdown: { quality_score: number; speed_score: number; preference_bonus: number; quality_weight: number; speed_weight: number };
}
export interface AutoSelectModelResponse {
  capability: string; selected: AutoSelectCandidate | null; alternatives: AutoSelectCandidate[];
  rejected: Array<{ model: string; backend: string; quant_format: string; code: string; reasons: string[] }>;
  online_workers_considered: number; effective_vram_gb?: number | null; benchmark_count: number; prefer_speed: boolean;
}

export interface AutoTuneModelRequest {
  project_id?: string | null; capability: string; current_params: Record<string, unknown>;
  goal: 'speed' | 'quality' | 'vram_fit'; reason?: string;
}
export interface AutoTuneModelResponse {
  blocked?: boolean; original_params?: Record<string, unknown>; tuned_params?: Record<string, unknown>;
  changes: Array<{ param: string; before: unknown; after: unknown; why: string }>;
  quality_floor_enforced: boolean; quality_floor: Record<string, number>;
  decision_authority?: string; tools_report_facts_only?: boolean; audit_event_id?: number;
}

export interface WebSearchConfig {
  enabled: boolean; provider_url?: string; max_results?: number; timeout_s?: number; offline_mode?: boolean;
}
export interface WebSearchRequest { query: string; max_results?: number; project_id?: string | null; }
export interface WebSearchResultItem { title: string; url: string; snippet?: string; source?: string; fetched_at?: string; }
export interface WebSearchResponse {
  query: string; provider_url: string; fetched_at: string; count: number; results: WebSearchResultItem[];
}

export interface AgentSandboxExecRequest {
  command: string; args?: string[]; confirmed?: boolean; confirmation_token?: string; project_id?: string | null;
}
export interface AgentSandboxExecResponse {
  command: string; ok: boolean; exit_code: number; stdout: string; stderr: string;
  sandbox_isolated: boolean; timeout_s: number; confirmed: boolean; audit_event_id?: number;
}

export interface CognitionQuotaResponse {
  project_id: string; context_summary_version: number; incremental_summary_entries: number;
  active_provider: string | null; calls_used: number; calls_budget: number;
  tokens_used: number; tokens_budget: number; remaining_calls: number; remaining_tokens: number;
  status: 'ok' | 'rate_limited_429' | 'quota_exhausted' | 'timeout' | 'canceled' | string;
  auto_switch_paid: boolean; last_event?: Record<string, unknown> | null;
}
export interface CognitionRouteRequest {
  role: string; task_kind?: string; estimated_tokens?: number; summary_delta?: string;
  simulated_status?: 'ok' | 'rate_limited_429' | 'quota_exhausted' | 'timeout' | 'canceled' | null;
}
export interface CognitionRouteResponse {
  project_id: string; role: string; task_kind: string; route: string; target_pool: string;
  uses_video_pool: boolean; auto_switch_paid: boolean; status: string; reason: string;
  quota: CognitionQuotaResponse;
}
