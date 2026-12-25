/** V4 Stage S3 types: full-series reference import, overseas localization, golden recipes & batch feedback. */

export type ReferenceAnalysisDepth = 'full_deep' | 'standard' | 'keyframe_summary';

export interface SeriesRefEpisodeInput {
  episode_number: number;
  title?: string;
  url?: string;
  asset_id?: string;
  text?: string;
  note?: string;
}

export interface SeriesRefImportRequest {
  series_id: string;
  permission: string;
  proof_hash?: string;
  analysis_depth: ReferenceAnalysisDepth;
  episodes: SeriesRefEpisodeInput[];
}

export interface SeriesReferenceItem {
  reference_id?: string;
  id?: string;
  episode_number?: number;
  title?: string;
  url?: string | null;
  asset_id?: string | null;
  permission?: string;
  analysis_depth?: ReferenceAnalysisDepth | string;
  ready?: boolean;
  status?: 'done' | 'analyzing' | 'restricted' | 'pending';
  shot_count?: number;
  can_analyze?: boolean;
  analysis_job_id?: string | null;
  summary?: string | null;
  job_id?: string | null;
  created_at?: string;
  [k: string]: unknown;
}

export interface SeriesReferenceBible {
  characters?: Array<string | Record<string, unknown>>;
  scenes?: Array<string | Record<string, unknown>>;
  props?: Array<string | Record<string, unknown>>;
  style_benchmarks?: Array<string | Record<string, unknown>>;
  style?: Record<string, unknown> | string | null;
  pacing?: Record<string, unknown> | string | null;
  pacing_notes?: Array<string | Record<string, unknown>>;
  episode_count?: number;
  summary?: string | null;
  [k: string]: unknown;
}

export interface SeriesRefImportResponse {
  series_id: string;
  analysis_depth: ReferenceAnalysisDepth | string;
  imported_count: number;
  skipped_analysis_count?: number;
  skipped_analysis_reasons?: Array<{ reference_id: string; episode_number: number; reason: string }>;
  references: SeriesReferenceItem[];
  reference_bible: SeriesReferenceBible;
}

export interface SeriesReferencesResponse {
  series_id: string;
  analysis_depth: ReferenceAnalysisDepth | string;
  references: SeriesReferenceItem[];
  reference_bible: SeriesReferenceBible;
}

export interface LocalizationEngineOption {
  id: string;
  name?: string;
  label?: string;
  description?: string;
  available?: boolean;
  recommended?: boolean;
  [k: string]: unknown;
}

export interface LocalizationScenarioOption {
  id: string;
  label?: string;
  name?: string;
  description?: string;
  [k: string]: unknown;
}

export interface LocalizationEnginesResponse {
  dub_engines: Array<LocalizationEngineOption | string>;
  lip_engines: Array<LocalizationEngineOption | string>;
  scenarios: Array<LocalizationScenarioOption | string>;
}

export interface SeriesLocalizeRequest {
  target_languages: string[];
  dub_engine?: string;
  lip_engine?: string;
  use_series_glossary?: boolean;
  blind_test_pair?: boolean;
  scenario_tag?: string;
  episode_numbers?: number[];
  project_ids?: string[];
}

export interface LocalizationJobItem {
  job_id?: string;
  id?: string;
  project_id?: string;
  episode_number?: number;
  language?: string;
  target_language?: string;
  kind?: string;
  engine?: string;
  dub_engine?: string;
  lip_engine?: string;
  state?: string;
  blind_pair_id?: string | null;
  blind_slot?: string | null;
  scenario_tag?: string;
  wait_reason?: string | null;
  [k: string]: unknown;
}

export interface SeriesLocalizeResponse {
  series_id: string;
  target_languages: string[];
  dub_engine: string;
  lip_engine: string;
  glossary_terms_injected: number;
  blind_test_pair: boolean;
  scenario_tag: string;
  jobs: LocalizationJobItem[];
  skipped_episodes?: Array<{ project_id: string; episode_number: number; reason: string }>;
  lip_sync_pending_after_dub?: boolean;
}
export type LocalizeSeriesResponse = SeriesLocalizeResponse;

export interface ProductionFeedbackImportRequest {
  format: 'csv' | 'json';
  content: string;
  default_platform?: string;
  default_run_id?: string;
}

export interface ProductionFeedbackImportResponse {
  imported: number;
  matched_receipts: number;
  unmatched_rows: number | Array<Record<string, unknown> | number | string>;
  run_ids: string[];
  errors: Array<string | { row_index?: number; reason?: string; message?: string }>;
}

export type RecipeStatus = 'golden' | 'draft' | 'deprecated' | string;

export interface RecipeListParams {
  q?: string;
  status?: string;
  market?: string;
  limit?: number;
}

export interface RecipeLibraryItem {
  recipe_id: string;
  id?: string;
  title?: string;
  name?: string;
  status: RecipeStatus;
  version: number;
  market?: string;
  score?: number | null;
  avg_score?: number | null;
  runs_count?: number;
  run_count?: number;
  source_reference_id?: string | null;
  traits_count?: number;
  traits?: Array<{ source_reference_id?: string; trait?: string; [k: string]: unknown }>;
  references?: Array<{ id: string; title?: string }>;
  history_count?: number;
  updated_at?: string;
  created_at?: string;
  [k: string]: unknown;
}

export interface RecipeListResponse {
  items: RecipeLibraryItem[];
  total: number;
}

export interface RecipeLifecycleRequest {
  action: 'promote_golden' | 'deprecate' | 'rollback';
  target_version?: number;
  reason?: string;
}

export interface RecipeLifecycleResponse {
  recipe_id: string;
  status: RecipeStatus;
  version: number;
  history_count: number;
  audit_event_id: string | number;
}
