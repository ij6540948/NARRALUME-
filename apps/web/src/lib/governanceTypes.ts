import type { AssetStaleInfo, PlanItem } from './types';

export interface BackupVerifyLog {
  verified_at: string | null;
  verify_seconds: number | null;
  assets_checked?: number;
  ok: boolean;
  missing?: string[];
  corrupted?: string[];
  snapshot_id?: string | null;
  [k: string]: unknown;
}

export interface VariantComparisonGroup {
  condition: { platform: string; language: string; exposure_bucket_hours: number };
  variants: Array<{ variant_id: string; sample_count: number; avg_views: number | null; relative_index?: number }>;
  sample_count: number;
  min_samples_required: number;
  promotion_eligible: boolean;
  reason: string;
}

export interface AssetSummary {
  id: string;
  project_id?: string | null;
  original_name: string;
  mime: string;
  sha256: string;
  stale?: AssetStaleInfo | null;
  created_at?: string | null;
}

export interface AssetDependencyEdge {
  edge_id: number;
  relation: string;
  project_id?: string | null;
  asset: AssetSummary | null;
}

export interface AssetDependenciesResponse {
  asset: AssetSummary | null;
  stale: AssetStaleInfo | null;
  upstreams: AssetDependencyEdge[];
  downstreams: AssetDependencyEdge[];
  all_downstream_ids: string[];
  all_upstream_ids: string[];
}

export interface AgentLogEntry {
  id: number;
  event_type: string;
  project_id: string | null;
  payload: Record<string, unknown>;
  created_at: string | null;
}

export interface AgentLogsResponse {
  items: AgentLogEntry[];
  count: number;
  redacted: boolean;
}

export interface AgentLogAuditResponse {
  ok: boolean;
  checked_events?: number;
  scanned_count?: number;
  leaks?: Array<{ path?: string; rule?: string; sample?: string }>;
  [k: string]: unknown;
}

export interface StageTimingStat {
  count: number;
  avg_ms: number;
  p50_ms: number;
  p95_ms: number;
  max_ms: number;
}

export interface PlatformTimingsResponse {
  sample_jobs: number;
  jobs_with_timings: number;
  overall: Record<string, StageTimingStat>;
  by_capability: Record<string, Record<string, StageTimingStat>>;
}

export interface BenchmarkCreateRequest {
  media_kind: 'image' | 'video';
  preset_tier: 'max_quality' | 'balanced';
  model_ref: string;
  dataset_version: string;
  seed: number;
  gpu_name: string;
  quant_format: string;
  peak_vram_mb: number;
  ram_mb?: number | null;
  total_s: number;
  output_duration_s?: number | null;
  steps?: number | null;
  quality_score: number;
  failed_attempts: number;
  reviewer_kind: 'vlm' | 'human';
  reviewer_id?: string;
  candidate_category?: 'reference' | 'gguf' | 'fp8' | 'int4_int8' | 'distillation' | 'accel_lora';
  reference_model_ref?: string;
  blind_pair_id?: string;
  dimensions?: Record<string, number>;
  project_id?: string | null;
  locked_rerun?: boolean;
  notes?: string;
}

export interface BenchmarkRecord extends BenchmarkCreateRequest {
  id: number;
  recorded_at: string | null;
  sec_per_output_s?: number | null;
}

export interface BenchmarksResponse {
  items: BenchmarkRecord[];
  count: number;
  by_reviewer_kind: { vlm: BenchmarkRecord[]; human: BenchmarkRecord[] };
  blind_pairs?: Array<{
    blind_pair_id: string;
    seed: number | null;
    dataset_version: string | null;
    same_seed: boolean;
    entries: BenchmarkRecord[];
  }>;
  benchmark_pack?: {
    present: boolean;
    dataset_version: string;
    license?: string;
    asset_count: number;
    coverage: string[];
    all_files_exist?: boolean;
  };
  quant_candidates?: Array<{
    id: string;
    category: string;
    requirement_id: string;
    label: string;
    quant_format: string;
    min_vram_gb: number;
  }>;
  presets_policy: Record<string, unknown>;
  winner_selection_rule: string;
}

export interface QuantValidateRequest {
  quant_format: string;
  backend: string;
  loader: string;
  gpu_arch?: string | null;
  vram_gb?: number | null;
}

export interface QuantValidateResponse {
  valid: boolean;
  code: string;
  quant_format: string;
  backend: string;
  loader: string;
  gpu_arch?: string | null;
  vram_gb?: number | null;
  reasons: string[];
  silent_downgrade: boolean;
  allowed_backends: string[];
  allowed_loaders: string[];
  min_compute_capability: string;
  min_vram_gb: number;
  safe_fallback_suggestions: Array<{
    quant_format: string;
    backend: string;
    recommended_loader: string;
    min_compute_capability: string;
    min_vram_gb: number;
    requires_explicit_approval: boolean;
  }>;
  on_shortfall_actions: string[];
}

export interface OfflineBundlePlanResponse {
  generated_at?: string;
  bundle_sha256?: string;
  total_models?: number;
  verified_hash_count?: number;
  pending_hash_count?: number;
  items?: Array<Record<string, unknown>>;
  verification_steps?: string[];
  files?: Array<Record<string, unknown>>;
  steps?: string[];
  workers?: Array<Record<string, unknown>>;
  [k: string]: unknown;
}

export interface EgressConsentUpdateRequest {
  allow_external: boolean;
  mode: 'local_only' | 'text_and_keyframes' | 'full_media';
  approved_providers: string[];
  approved_asset_ids: string[];
  reason?: string;
}

export interface EgressConsentState extends EgressConsentUpdateRequest {
  project_id: string;
  prefer_text_and_keyframes: boolean;
  token_storage: string;
  updated_at: string | null;
}

export interface ProviderProbeResponse {
  provider_id: string;
  available: boolean;
  status: string;
  reason: string;
  offline_mode: boolean;
  installed: boolean;
  connected: boolean;
  probed_at: string;
  expires_at: string;
  capabilities: Record<string, { supported: boolean; reason: string }>;
  missing_capabilities: string[];
  weak_local_impersonation: boolean;
  local_or_manual_alternatives: Array<{ mode: string; endpoint?: string; note: string }>;
}

export interface ReleaseVerifyResponse {
  ok: boolean;
  generated_at: string;
  manifest_sha256: string;
  locks: { ok: boolean; vendor_commits_count: number; runtime_binaries_count: number; source_lock_rows: number; issues: string[] };
  checklist_summary: Record<string, unknown>;
  fake_buttons_disabled_ok: boolean;
  web_fake_button_scan: Record<string, unknown>;
  routes_count: number;
  adapters_ok: boolean;
  sensitive_log_audit: AgentLogAuditResponse;
}

export interface AgentPlanPreviewResponse {
  plan_id: string;
  diff: PlanItem[];
  estimates: { renders: number; requires_human_approval: boolean };
}

export interface WorkflowDefRecord {
  id: string;
  version: string;
  digest: string;
  schema: Record<string, unknown>;
}
