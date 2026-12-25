export type ThemeMode = 'dark' | 'light';
export type CreationMode = 'guided' | 'assisted' | 'manual' | 'auto';

export interface ShotItem {
  id: string;
  project_id: string;
  scene_id: string;
  order: number;
  title: string;
  duration_frames: number;
  prompt: string;
  negative_prompt?: string | null;
  ref_asset_ids: string[];
  character_states: Array<Record<string, unknown>>;
  camera: Record<string, unknown>;
  selected_take_id?: string | null;
  asset_id?: string | null;
  locked: boolean;
  sound_cues: Array<Record<string, unknown>>;
  preview_url?: string | null;
  status: string;
}

export interface ClipTransform {
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  opacity?: number;
}

export interface TimelineClip {
  id: string;
  shot_id?: string;
  asset_id: string;
  label: string;
  text?: string;
  timeline_start_frame: number;
  timeline_duration_frames: number;
  source_pts: number;
  source_time_base?: { num: number; den: number };
  speed?: { num: number; den: number; reverse?: boolean };
  transform?: ClipTransform;
  pip?: { x?: number; y?: number; width?: number; height?: number; opacity?: number };
  gain?: number;
  fade_in_s?: number;
  fade_out_s?: number;
  loop?: boolean;
  effects: string[];
  transitions: string[];
  keyframes: Array<Record<string, unknown>>;
  preview_url?: string | null;
}

export interface TimelineTrack {
  id: string;
  name: string;
  kind: 'video' | 'audio' | 'subtitle' | 'graphic';
  order: number;
  locked: boolean;
  muted: boolean;
  clips: TimelineClip[];
}

export interface ColorConfig {
  ocio_profile: string;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  lut_id?: string | null;
  lut_name?: string | null;
  lut_path?: string | null;
  lut_preset?: string | null;
  working_space?: string;
  output_space?: string;
  transfer_function?: string;
}

export interface AudioMixConfig {
  loudness_lufs?: number;
  sidechain_ducking?: boolean;
  dialogue_eq?: boolean;
}

export interface TimelineState {
  id: string;
  revision_id: string;
  fps: { num: number; den: number };
  audio_sample_rate: number;
  color_config: ColorConfig;
  audio_config?: AudioMixConfig;
  markers: Array<{ frame: number; label: string }>;
  tracks: TimelineTrack[];
  render_hash?: string;
}

export interface ProjectRecord {
  id: string;
  series_id?: string | null;
  episode_number: number;
  title: string;
  prompt: string;
  status: string;
  active_mode: CreationMode;
  guided_step: number;
  current_revision: string;
  settings: {
    aspect?: string;
    width?: number;
    height?: number;
    duration_seconds?: number;
    confirm_storyboard_before_generate?: boolean;
    generation_resolution_mode?: string;
    post_upscale_pipeline?: boolean;
    [k: string]: unknown;
  };
  script_data?: {
    logline?: string;
    outline?: Array<{ scene_id: string; title: string; summary: string; location?: string; dialogues?: Array<{ speaker: string; line: string; emotion?: string; est_seconds?: number }> }>;
    scenes?: Array<{ scene_id: string; title: string; summary: string; location?: string; dialogues?: Array<{ speaker: string; line: string; emotion?: string; est_seconds?: number }> }>;
    route_source?: string;
    skill_refs?: string[];
  };
  timeline_data?: TimelineState;
  cover_url?: string | null;
  shots?: ShotItem[];
  created_at?: string;
  updated_at?: string;
}

export interface DirectorProposal {
  option_id: string;
  title: string;
  camera_plan: string;
  description: string;
  duration_frames: number;
  continuity_locks: string[];
  source: string;
  preview_url?: string;
  operations?: Array<Record<string, unknown>>;
}

export interface DirectorMessage {
  role: 'user' | 'director';
  text: string;
  plan_id?: string;
  intent?: string;
  proposals?: DirectorProposal[];
  critic_warnings?: string[];
  route_source?: string;
  skill_refs?: string[];
  ts?: string;
}

export interface RealTakeItem {
  id: string;
  shot_id: string;
  job_id: string;
  label: string;
  job_state: string;
  progress?: number | null;
  wait_reason?: string | null;
  output_asset_ids: string[];
  preview_url?: string | null;
  mime?: string | null;
  actual_seed?: number;
  model_lock_ids?: string[];
  selected: boolean;
  created_at: string;
}

export interface WorkflowStep {
  step_id: string;
  title: string;
  subtitle: string;
  state: string;
}

export interface WorkflowRunState {
  id: string;
  workflow_id: string;
  project_id: string;
  state: string;
  steps: WorkflowStep[];
  logs: Array<{ ts?: string; level?: string; message: string }>;
  outputs?: {
    dispatched_job_ids?: string[];
    reused_shots?: number;
    master_asset_id?: string | null;
    download_url?: string | null;
    qc_findings?: Array<{ check: string; status: string; detail: string; engine_lock?: string }>;
    [k: string]: unknown;
  };
  orchestrator?: Record<string, unknown>;
}
