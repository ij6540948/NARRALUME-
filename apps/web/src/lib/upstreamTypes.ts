import type { AssetRecord, JobRecord } from './types';

export interface TusCapabilities { available: boolean; version: string; extensions: string[]; max_size: number | null; }
export interface UploadProgressInfo { bytesSent: number; bytesTotal: number; percent: number; uploadId: string | null; viaTus: boolean; }
export interface TusUploadControl { uploadId: string | null; abort: (terminate?: boolean) => Promise<void>; }
export interface UploadAssetOptions { resumable?: boolean; chunkSize?: number; rightsBasis?: 'owned' | 'licensed' | 'authorized_analysis_only' | 'unverified_local'; onProgress?: (info: UploadProgressInfo) => void; onTusStart?: (ctrl: TusUploadControl) => void; }

export type ColorSpaceId = 'Rec.709' | 'ACEScg' | 'sRGB' | 'Rec.2020';
export type DisplaySpaceId = 'Rec.709' | 'sRGB' | 'Rec.2020';
export interface ColorSpaceOption { id: ColorSpaceId; ocio_name?: string; ocio_display?: string; label: string; }

export interface ColorPipelineConfig {
  project_id?: string;
  working_space: ColorSpaceId;
  input_space: ColorSpaceId;
  display_space: DisplaySpaceId;
  view_transform: string;
  lut_path: string;
  lut_intensity: number;
  ocio_config_path: string;
  engine?: string;
  ocio_version?: string;
  ocio_config_source?: string;
  ocio_config_valid?: boolean;
  lut_valid?: boolean;
  sample_midgray_check?: number[];
  ffmpeg_filters?: string[];
  supported_spaces?: ColorSpaceOption[];
}

export interface ColorPipelineUpdate {
  working_space: ColorSpaceId;
  input_space: ColorSpaceId;
  display_space: DisplaySpaceId;
  view_transform: string;
  lut_path: string;
  lut_intensity: number;
  ocio_config_path?: string;
}

export type MotionGraphicKind = 'title_card' | 'lower_third' | 'data_chart';
export interface MotionGraphicDataPoint { label: string; value: number; }
export interface MotionGraphicRequest {
  kind: MotionGraphicKind;
  title: string;
  subtitle?: string;
  data_points?: MotionGraphicDataPoint[];
  duration_s: number;
  aspect?: string;
  insert_at_frame?: number | null;
}
export interface MotionGraphicResponse {
  asset_id: string;
  delivery_filename: string;
  preview_url: string;
  engine: string;
  render_backend?: string;
  composition_path?: string;
  inserted_clip?: Record<string, unknown> | null;
}

export interface FunClipRequest {
  asset_id: string;
  project_id?: string | null;
  mode: 'text' | 'speaker';
  target_text?: string | null;
  speaker_id?: string | null;
  use_funasr: boolean;
}
export interface FunClipResponse { job: JobRecord; engine: string; asr_engine: string; }

export interface OpenverseItem {
  id: string;
  media_type: 'image' | 'audio';
  title: string;
  url: string;
  thumbnail: string;
  creator: string;
  creator_url: string;
  license: string;
  license_version: string;
  license_url: string;
  attribution: string;
  source: string;
  foreign_landing_url: string;
  width?: number | null;
  height?: number | null;
  duration?: number | null;
}
export interface OpenverseSearchResponse {
  engine: string;
  media_type: 'image' | 'audio';
  query: string;
  page: number;
  page_count: number;
  result_count: number;
  items: OpenverseItem[];
}
export interface OpenverseImportRequest {
  openverse_id: string;
  media_type: 'image' | 'audio';
  url: string;
  title?: string;
  creator?: string;
  creator_url?: string;
  license: string;
  license_version?: string;
  license_url?: string;
  attribution?: string;
  source_name?: string;
  foreign_landing_url?: string;
  project_id?: string | null;
}
export interface OpenverseImportResponse { engine: string; asset_id: string; asset: AssetRecord; }

export interface RsshubTrendsRequest { route: string; platform?: string; market?: string; category?: string; limit?: number; base_url?: string | null; }
export interface RsshubTrendsResponse { engine: string; import_id: string; feed_url: string; feed_title: string; count: number; candidate_ids: string[]; }

export interface Last30daysIngestRequest {
  keyword: string;
  market?: string;
  report?: Record<string, unknown>;
  items?: Array<Record<string, unknown>>;
  generate_advice?: boolean;
  advice_want?: string;
}
export interface Last30daysIngestResponse {
  engine: string;
  import_id: string;
  keyword: string;
  count: number;
  candidate_ids: string[];
  places: Record<string, { state: string; count: number }>;
  advice?: Record<string, unknown> | null;
}

export interface FlowQualityGateShot {
  shot_id: string;
  order: number;
  title: string;
  take_id: string | null;
  approved: boolean;
  passed: boolean | null;
  technical_checks?: Array<Record<string, unknown>>;
  vmaf?: Record<string, unknown> | null;
  ai_verdict?: Record<string, unknown> | null;
  reasons: string[];
}
export interface FlowQualityGateResponse {
  project_id: string;
  passed: boolean;
  failed_shot_ids: string[];
  unchecked_shot_ids: string[];
  recommended_action: 'proceed' | 'retry';
  film_delivery?: Record<string, unknown> | null;
  shots: FlowQualityGateShot[];
}

export interface FlowBatchCreateRequest {
  project_id: string;
  workflow_id: string;
  items: Array<Record<string, unknown>>;
  max_concurrency: number;
  idempotency_key?: string;
}
export interface FlowBatchItemState {
  item_id: string;
  index: number;
  payload?: Record<string, unknown>;
  state: 'queued' | 'running' | 'succeeded' | 'failed' | string;
  attempts: number;
  error: string | null;
  output?: Record<string, unknown> | null;
  updated_at?: string;
}
export interface FlowBatchRecord {
  batch_id: string;
  project_id: string;
  workflow_id: string;
  max_concurrency: number;
  active_count: number;
  state: string;
  progress: { queued: number; running: number; succeeded: number; failed: number; total: number; completed: number; percent: number };
  items: FlowBatchItemState[];
  created_at?: string | null;
  updated_at?: string | null;
}

export interface FlowInvalidateRequest { project_id: string; changed_node_ids: string[]; reason?: string; apply_stale_markers?: boolean; }
export interface FlowInvalidatedAsset { asset_id: string; original_name: string; mime: string; sha256: string; stale?: boolean; hash_unchanged?: boolean; reusable?: boolean; }
export interface FlowInvalidateResponse {
  project_id: string;
  engine: string;
  changed_node_ids: string[];
  invalidated_node_ids: string[];
  affected_asset_ids: string[];
  affected_assets: FlowInvalidatedAsset[];
  reusable_asset_ids: string[];
  reusable_assets: FlowInvalidatedAsset[];
}

export type ScheduleOverlapPolicy = 'skip' | 'queue' | 'cancel_previous';
export interface FlowScheduleCreateRequest {
  project_id?: string;
  workflow_id: string;
  name?: string;
  cron: string;
  timezone: string;
  overlap_policy: ScheduleOverlapPolicy;
  enabled?: boolean;
  inputs?: Record<string, unknown>;
}
export interface FlowScheduleRecord {
  id: string;
  schedule_id: string;
  project_id: string;
  workflow_id: string;
  name: string;
  cron: string;
  timezone: string;
  overlap_policy: ScheduleOverlapPolicy | string;
  temporal_overlap_policy?: string;
  enabled: boolean;
  next_run_at?: string | null;
  last_run_at?: string | null;
  created_at?: string | null;
}
