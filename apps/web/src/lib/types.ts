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
  locked: boolean;
  sound_cues: Array<Record<string, unknown>>;
  preview_url?: string | null;
  preview_mime?: string | null;
  status: string;
}

/** 镜头照着拍的一段视频：截好的那段、原片、从第几秒到第几秒。 */
export interface ShotClip {
  asset: string;
  source: string;
  name: string;
  from: number;
  to: number;
}

/** 镜头开始时谁是什么样子；mine 是用户亲手定的。 */
export interface ShotState {
  who: string;
  kind: string;
  now: string;
  since: number;
  why: string;
  mine?: boolean;
}

/** 长片的一章：名字，从哪个镜头开始。 */
export interface Chapter {
  name: string;
  shot_id: string;
}

export interface ContinuityRecord {
  /** 定好多少格、时间线实际多少格（转场和声音都算进去）、实际成片格数与容差状态、是不是亲手剪过。 */
  length: {
    target: number;
    timeline: number;
    delta_frames?: number;
    frame_diff?: number;
    actual_film_frames?: number | null;
    film_delta_frames?: number | null;
    within_tolerance?: boolean;
    edited: boolean;
  };
  asked: boolean;
  kinds: string[];
  locks: Array<{ name: string; phrase: string; shot_ids: string[] }>;
  conflicts: Array<{ shot_id: string; number: number; what: string; prompt: string; locked: boolean }>;
  shots: Array<{ id: string; number: number; title: string; states: ShotState[] }>;
}

/** 重新分好的长短，只给看；用户点了才改。 */
export interface LengthPlan {
  say: string;
  target: number;
  simulated_timeline?: number;
  shots: Array<{ id: string; number: number; title: string; was: number; frames: number; why: string }>;
}

/** Versioned, non-overwriting delivery record returned by GET /projects/{id}/deliveries. */
export interface DeliveryItem {
  id: string;
  job_id: string | null;
  kind: string;
  state: string;
  preset: string | null;
  aspect: string | null;
  output_kind: string;
  chapter_shot_id: string | null;
  chapter_name: string | null;
  revision: string | null;
  filename: string;
  asset_id: string | null;
  download_url: string | null;
  wait_reason: string | null;
  created_at: string | null;
}

export interface BatchExportItemReq {
  project_id: string;
  preset?: string;
  aspects?: string[];
  loudness?: string;
  fast?: boolean;
  chapter_shot_id?: string;
}

export interface BatchExportResultItem {
  project_id: string;
  project_title: string;
  aspect: string | null;
  preset: string | null;
  delivery_filename: string | null;
  state: string;
  error: string | null;
  job: JobRecord | null;
}

export interface BatchExportResponse {
  batch_id: string;
  items: BatchExportResultItem[];
}

export interface TimelineClip {
  id: string;
  shot_id?: string;
  asset_id: string | null;
  label: string;
  text?: string;
  timeline_start_frame: number;
  timeline_duration_frames: number;
  source_pts: number;
  source_time_base?: { num: number; den: number };
  speed?: { num: number; den: number; reverse?: boolean };
  /** 位置按画面宽高的比例，缩放 1 为原大，旋转为度。 */
  transform?: { x: number; y: number; scale: number; rotation: number; /** 裁满整个画面 */ fill?: boolean; /** 四边各裁掉多少（0 到 1） */ crop?: Record<'left' | 'right' | 'top' | 'bottom', number> };
  volume_db?: number;
  /** 有人说话时自动让路，音乐用。 */
  duck?: boolean;
  /** 声音淡入、淡出的帧数。 */
  fade_in?: number;
  fade_out?: number;
  effects: string[];
  transitions: string[];
  keyframes: Array<Record<string, unknown>>;
  preview_url?: string | null;
}

export interface TimelineTrack {
  role?: 'dialogue' | 'music';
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
}

export interface TimelineState {
  id: string;
  revision_id: string;
  fps: { num: number; den: number };
  audio_sample_rate: number;
  color_config: ColorConfig;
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
    auto_redo?: number;
    /** 自动成片时请外接 AI 看画面，不满意的改了重拍。 */
    auto_review?: boolean;
    chief_rounds?: number;
    auto_music?: boolean;
    /** 不用画面自带的说话声，全部重新配音再对口型。 */
    auto_dub?: boolean;
    film?: { asset_id: string; seconds?: number; check?: QualityCheck[] };
    /** 从素材库点“剪成片子”开的项目：选了哪种剪法、要剪辑台做什么。 */
    cut?: { style: string; say: string };
    chapters?: Chapter[];
    [k: string]: unknown;
  };
  script_data?: {
    logline?: string;
    outline?: Array<{ scene_id: string; title: string; summary: string }>;
    sheets?: Record<string, { kind: 'character' | 'scene' | 'prop'; prompt: string; asset_id?: string | null }>;
  };
  timeline_data?: TimelineState;
  cover_url?: string | null;
  shots?: ShotItem[];
  created_at?: string;
  updated_at?: string;
}

/** 导演想做的一处改动，或给的一个新镜头方案。 */
export interface PlanItem {
  option_id: string;
  do: 'add' | 'change' | 'move' | 'delete' | 'lock' | 'unlock' | 'make' | 'rename';
  state: 'pending' | 'applied' | 'rejected';
  pick: boolean;
  why: string;
  title?: string;
  description?: string;
  prompt?: string;
  references?: string[];
  seconds?: number;
  duration_frames?: number;
  number?: number;
  shot_id?: string;
  shot_title?: string;
  after_number?: number;
  was?: { title?: string; description?: string; prompt?: string; references?: string[]; seconds?: number };
  error?: string | null;
}
/** 话里用 @ 点名的东西。 */
export interface Mentioned {
  kind: 'shot' | 'sheet' | 'cast' | 'asset';
  id: string;
  name: string;
  picture?: string | null;
  asset?: string | null;
}
export interface DirectorMessage {
  role: 'user' | 'director';
  text: string;
  mentions?: Mentioned[];
  plan_id?: string;
  proposals?: PlanItem[];
  changes?: PlanItem[];
  ts?: string;
}
export interface DirectorTalk {
  id: string;
  title: string;
  created_at: string;
  messages: DirectorMessage[];
}

export interface WorkflowStep {
  step_id: string;
  title: string;
  subtitle: string;
  state: string;
  ai?: boolean;
  needs_approval?: boolean;
  /** 总导演在这一关说过的话；back_to 有字就是退回给谁重写，pass 为空是没看成。 */
  chief_said?: Array<{ pass: boolean | null; say: string; back_to: string; change: string; at: string }>;
}

export interface WorkflowRunState {
  id: string;
  workflow_id: string;
  project_id: string;
  state: string;
  steps: WorkflowStep[];
  logs: Array<{ ts?: string; level?: string; message: string }>;
  outputs?: string[];
  inputs?: Record<string, unknown>;
  orchestrator?: Record<string, unknown>;
}

export interface JobRecord {
  id: string;
  project_id: string;
  kind: string;
  state: string;
  wait_reason?: string | null;
  progress?: number | null;
  params: { shot_id?: string; sheet?: string; [k: string]: unknown };
  worker_id?: string | null;
  outputs?: string[] | null;
  created_at?: string;
}

export interface ScriptScene {
  id: string;
  title: string;
  blocks: Array<{ key: string; kind: 'line' | 'action'; speaker?: string; text: string }>;
}

export interface DirectorScript {
  production?: string;
  style?: string;
  scenes: ScriptScene[];
}

export interface DirectorTip {
  shot_id: string;
  advice: string;
  change: Partial<ShotItem>;
}

/** 出片后自动检查的一项。value 是打分，detail 是毛病在哪。 */
export interface QualityCheck {
  id: string;
  name: string;
  ok: boolean;
  detail: string;
  value?: number;
}
export interface ShotTake {
  id: string;
  job_id: string;
  asset_id: string | null;
  preview_url: string | null;
  mime: string | null;
  own_media: boolean;
  made_with: string;
  selected: boolean;
  passed: boolean | null;
  checks: QualityCheck[];
  created_at: string;
}

/** 盲比：两版并排，不说是哪个模型拍的。 */
export interface BlindTest {
  sides: Array<{ side: 'left' | 'right'; state: string; asset_id: string | null; preview_url: string | null }>;
  models: Array<{ id: string; name: string }>;
  score: Array<{ model: string; name: string; won: number; same: number; seen: number }>;
  favourite: string | null;
}

/** 备份：存到哪、有哪几份、现在在做什么。 */
export interface BackupState {
  place: string;
  hour: number;
  keep?: Record<string, number>;
  doing: string;
  error: string;
  items: Array<{ id: string; at: string; bytes: number | null; added: number | null }>;
}

export interface TemplateOption {
  id: string;
  name: string;
  description: string;
  why?: string;
  recommended?: boolean;
  production_type: string;
  default_aspect: string;
  default_duration_seconds: number;
  prompt_placeholder?: string;
  starter_outline?: Array<{ scene_id?: string; title: string; summary: string }>;
}

export interface SettingHint {
  why: string;
  recommended?: boolean;
}

export interface PlatformOptions {
  aspects: Array<{ id: string; width: number; height: number; why?: string; recommended?: boolean }>;
  render_presets: Array<{ id: string; name: string; description: string; kind: 'film' | 'sound' | 'picture'; ext: string; faster: boolean; why?: string; recommended?: boolean }>;
  loudness_targets: Array<{ id: string; name: string; why?: string; recommended?: boolean }>;
  fps_options?: Array<{ num: number; den: number; label: string; why?: string; recommended?: boolean }>;
  /** 各页面隔多久看一次新进度，毫秒。 */
  refresh_ms: { batch_shots: number; batch_films: number };
  /** 镜头生成时能选的清晰度。 */
  shot_sizes: Array<{ id: string; name: string; why?: string; recommended?: boolean }>;
  /** 单个镜头没自己选、照全片时显示的那一项。 */
  shot_size_unset: { id: string; name: string };
  /** 一个镜头最多挂几张参考图；没有上限是 null。 */
  most_pictures: number | null;
  /** 两段视频并排合成一段后的宽高比。 */
  beside_shape: [number, number];
  /** 照着片段拍：一段最短最长几秒，一个镜头最多几段。 */
  clip_rule: { least: number; most: number; max: number };
  subtitle: SubtitleLook;
  defaults: Record<string, unknown>;
  templates?: TemplateOption[];
  recent_setup?: Record<string, unknown> | null;
  default_shortcuts?: Record<string, string>;
  delivery?: { naming_template: string; version_prefix: string; version_digits: number };
  setting_hints?: Record<string, SettingHint>;
}

export interface SubtitleLook {
  family: string;
  size: string;
  fgcolour: string;
  olcolour: string;
  outline: string;
  valign: string;
  /** 字幕离四边至少留画面的几分之几。 */
  safe: number;
}

export interface AssetStaleInfo {
  stale?: boolean;
  reason?: string;
  at?: string;
  upstream_asset_id?: string;
  [k: string]: unknown;
}

export interface AssetRecord {
  id: string;
  project_id?: string | null;
  mime: string;
  original_name: string;
  proxy_ids?: string[];
  proxy_url?: string | null;
  stale?: boolean | AssetStaleInfo | null;
  stale_reason?: string;
  tags: string[];
  starred: boolean;
  size: number;
  media_info: { duration_s?: number | null; video?: { width: number; height: number; fps: string } | null; audio?: { sample_rate: number; channels: number } | null };
  source?: Record<string, unknown> | string | null;
  created_at: string;
}

/** 素材墙一起用的查找条件。 */
export interface LibraryFind {
  kind?: string;
  origin?: string;
  tag?: string;
  collection_id?: string;
  project_id?: string;
  who?: string;
  query?: string;
  days?: number;
  starred?: boolean;
  trashed?: boolean;
}
export interface LibraryPage {
  items: AssetRecord[];
  next_cursor: string | null;
  counts: Record<string, number>;
  tags: string[];
  people: string[];
  origins: Array<{ id: string; name: string }>;
  any: boolean;
}

export interface ViralGenreOption {
  id: string;
  name: string;
  hint?: string;
  description?: string;
  [k: string]: unknown;
}

export interface ViralOptionChip {
  id: string;
  name: string;
  hint?: string;
}

export interface ViralOptions {
  sources: Array<{ id: string; name: string; hint: string; needs_keyword: boolean; asks_ai: boolean; windows: Array<{ id: string; name: string }>; region: string }>;
  /** 各平台取没取到，翻成平常话。 */
  place_states: Record<string, string>;
  periods: Array<{ days: number; name: string }>;
  view_steps: number[];
  clip_lengths: Array<{ id: string; name: string; from?: number; to?: number }>;
  few_samples: number;
  show_most: number;
  /** 各平台的数字叫什么；排行能比哪几样。 */
  metric_names: Record<string, string>;
  rank_by: string[];
  /** 导入的表没写题材时归到这一类。 */
  imported: { id: string; name: string };
  import_columns: string[];
  markets: Array<{ id: string; name: string; language: string }>;
  modes: Array<{ id: string; name: string; hint: string; needs?: number; badge?: string; depth_tier?: string; requires_authorized_remake?: boolean }>;
  adaptation_genres?: Array<ViralGenreOption | string>;
  keep_lock_options?: Array<ViralOptionChip | string>;
  reinvent_target_options?: Array<ViralOptionChip | string>;
  multi_ref_role_options?: Array<ViralOptionChip | string>;
  keep_locks?: Array<ViralOptionChip | string>;
  reinvent_targets?: Array<ViralOptionChip | string>;
  multi_ref_roles?: Array<ViralOptionChip | string>;
  originality_gate?: { blocked_verdicts?: string[]; blocked_item_levels?: string[]; authorized_permissions?: string[]; min_structural_distance?: number };
  /** 保留动作和镜头，只换一样东西；说明有权用才给换。 */
  swaps: Array<{ id: string; name: string; tool: string; text: string }>;
  rights: Array<{ id: string; name: string }>;
  vary: Array<{ id: string; name: string }>;
  max_variants: number;
  domestic_platforms: string[];
  originality: string[];
  /** 做同款一开始替用户选好的，和能点选的时长。 */
  start: { aspect: string; seconds: number; quantity: number; lengths: number[] };
}

export interface TrendCandidate {
  id: string;
  platform: string;
  title: string;
  category: string;
  disposition: string;
  metrics: Record<string, number | null | undefined>;
  provenance: { source_receipt: string; author?: string | null; seconds?: number | null; thumbnail?: string | null; where?: string | null; text?: string | null; story?: string | null };
  snapshots: Array<{ observed_at: string; metrics: Record<string, number | null | undefined> }>;
  /** 下面几栏来源没说就是空的。 */
  market: string;
  language: string;
  subtitle_language: string;
  creator_region: string;
  audience_region: string;
  published_at: string | null;
  observed_at: string;
}

/** 列表、排行、选题建议共用的筛选。 */
export type TrendNarrow = Partial<Record<'platform' | 'market' | 'language' | 'cohort' | 'scope' | 'date_range' | 'min_views' | 'min_seconds' | 'max_seconds', string>>;

/** 导入的表：能用的和不能用的，等人确认。 */
export interface TrendImport {
  import_id: string;
  status: string;
  accepted_rows: Array<{ platform: string; title?: string; source_receipt: string; metrics: Record<string, number> }>;
  rejected_rows: Array<{ row_index: number; title?: string | null; reason: string }>;
}

export interface TrendRanking {
  ranked_groups: Array<{ platform: string; market: string; category: string; sample_count: number; top_items: Array<{ candidate_id: string; title: string; metric_value: number; percentile: number | null; source_receipt: string }> }>;
  denominator: number;
  valid_sample_count: number;
  missing_metric_count: number;
  data_as_of: string | null;
}

export interface TrendAdvice {
  id: string;
  want: string;
  summary: string;
  groups: Array<{ name: string; members: number[]; why: string }>;
  ideas: Array<{ title: string; pitch: string; for_whom: string; facts: Array<{ n: number; says: string }>; guess: string; doubt: string; different: string }>;
  compare: string;
  gaps: string[];
  /** 当时引用的那几条数据，按编号放。 */
  cited: Record<string, { id: string; title: string; platform: string; url: string; numbers: Record<string, number>; seen_at: string }>;
  covers: { count: number; platforms: string[]; newest: string; oldest: string; without_views: number };
  created_at: string;
}

export interface TrendWatch {
  hour: number;
  items: Array<{ source: string; keyword: string; window: string; market: string }>;
}

export interface ReferenceVideo {
  id: string;
  title: string;
  url: string | null;
  asset_id: string | null;
  mime: string | null;
  permission: string;
  ready: boolean;
  /** 贴进来的剧本或小说，没有画面。 */
  text: boolean;
  /** 剧本深拆过了。 */
  studied: boolean;
  summary: string | null;
  cover: string | null;
  job: { id: string; kind: string; state: string; progress: number | null; detail: string | null } | null;
  created_at: string;
}

export interface ReferenceAnalysis {
  revision: number;
  timebase: string;
  shots: Array<{ shot_id: string; start_tick: number; end_tick: number; keyframe_asset_ids: string[] }>;
  evidence: Array<{ start_tick: number; end_tick: number; text: string; confidence: number | null; method: string }>;
  /** 拆解工具自己没把握、也还没人核对过的。 */
  to_check: Array<{ start_tick: number; end_tick: number; text: string; why: string }>;
  summary: string;
  assets: Record<string, string>;
  /** 看图模型对每个镜头的说明；没看过图就是空的。 */
  looks: Record<string, Record<string, string>>;
}

/** 让谁来看懂画面。 */
export interface Eyes {
  id: 'ai' | 'local';
  name: string;
  what: string;
  ready: boolean;
  why: string;
}

export type ViralBoneSkinItem = string | { name?: string; detail?: string; rule?: string; how?: string; reason?: string; what?: string; [k: string]: unknown };

export interface ViralDna {
  hook_3s?: string | { type?: string; trigger?: string; visual_action?: string; curiosity_gap?: string; visual?: string; audio?: string; line?: string; mechanism?: string; pattern?: string; summary?: string; why_it_stops_scroll?: string; [k: string]: unknown } | null;
  narrative_engine?: string | { core_premise?: string; conflict_loop?: string; escalation_axis?: string; payoff_mechanism?: string; core_goal?: string; desire?: string; pain_point?: string; resonance?: string; payoff?: string; compensation?: string; conflict_core?: string; stakes?: string; summary?: string; [k: string]: unknown } | null;
  character_topology?: string | Array<{ role_slot?: string; who?: string; name?: string; role?: string; desire?: string; leverage_over?: string; weakness?: string; power_shift?: string; [k: string]: unknown }> | { protagonist?: string; antagonist?: string; power_dynamic?: string; relationship_web?: string | string[]; nodes?: Array<{ who?: string; name?: string; role?: string; drive?: string; want?: string; flaw?: string; leverage?: string; [k: string]: unknown }>; summary?: string; [k: string]: unknown } | null;
  rhythm_metrics?: { hook_seconds?: number | null; first_turn_at?: number | null; climax_at?: number | null; beat_density?: string | null; pacing_pattern?: string | null; avg_shot_seconds?: number | null; avg_cut_seconds?: number | null; closeup_ratio?: number | null; dialogue_density?: number | string | null; cuts_per_minute?: number | null; shot_count?: number | null; hook_duration_s?: number | null; pacing_label?: string; [k: string]: unknown } | null;
  reusable_modules?: Array<{ module_name?: string; mechanism?: string; portable_to_genres?: string[]; failure_condition?: string; [k: string]: unknown }>;
  bone_vs_skin?: { abstract_bones?: ViralBoneSkinItem[]; proprietary_skin?: ViralBoneSkinItem[]; bone?: ViralBoneSkinItem[]; skin?: ViralBoneSkinItem[]; keep_bones?: ViralBoneSkinItem[]; drop_skins?: ViralBoneSkinItem[]; [k: string]: unknown } | null;
}

export interface BlueprintCharacterRebuild {
  name?: string; role?: string; motivation?: string; desire?: string; flaw?: string; false_belief?: string;
  opponent?: string; opponent_leverage?: string; leverage?: string; relationship_web?: string; why_not_rename?: string; [k: string]: unknown;
}

export interface BlueprintBeatComparison {
  at?: string | number; beat?: string; role?: string; kept_bone?: string; source_bone?: string; keep?: string;
  new_meat?: string; new_plot?: string; reinvent?: string; twist?: string; [k: string]: unknown;
}

export interface AdaptationBlueprint {
  target_genre?: string;
  world_and_stakes?: string;
  world_rebuild?: string | { new_world?: string; era_or_setting?: string; stakes?: string; story_core?: string; core_difference?: string; why_not_reskin?: string; target_genre?: string; summary?: string; [k: string]: unknown };
  story_core?: string; new_world?: string; new_stakes?: string; why_different?: string;
  characters_rebuilt?: Array<BlueprintCharacterRebuild | string>;
  characters_rebuild?: BlueprintCharacterRebuild[];
  relationship_topology?: Array<Record<string, unknown> | string>;
  protagonist?: BlueprintCharacterRebuild | string;
  antagonist?: BlueprintCharacterRebuild | string;
  relationship_web?: string | string[];
  hook_and_reversals?: string | Record<string, unknown>;
  hook_3s?: string | { visual?: string; audio?: string; line?: string; summary?: string; [k: string]: unknown };
  beat_mapping?: Array<BlueprintBeatComparison | string>;
  keep_vs_reinvent_diff?: Array<BlueprintBeatComparison | string>;
  dialogue_and_visual_voice?: string | Record<string, unknown>;
  beat_map?: BlueprintBeatComparison[];
  beats_comparison?: BlueprintBeatComparison[];
  keep_locks?: string[]; reinvent_targets?: string[]; anti_reskin_summary?: string;
  [k: string]: unknown;
}

export interface OriginalityFinding {
  item: string; dimension?: string; level: string;
  status?: 'pass' | 'warn' | 'block' | 'green' | 'yellow' | 'red' | string;
  risk?: 'low' | 'medium' | 'high' | string;
  theirs: string; mine: string; why: string; fix: string;
}

export interface OriginalityReport {
  seen: boolean;
  originality_verdict?: 'pass' | 'needs_rewrite' | 'blocked_shallow_reskin' | 'fail' | string;
  skin_swap_detected?: boolean;
  skin_swap_evidence?: string;
  structural_distance_score?: number | null;
  verdict?: 'pass' | 'green' | 'warn' | 'yellow' | 'block' | 'red' | 'shallow_reskin' | string;
  status?: string; blocked?: boolean; shallow_reskin?: boolean;
  score?: number | null; similarity_score?: number | null; summary?: string;
  rewrite_directives?: string[];
  findings: OriginalityFinding[];
  checks?: OriginalityFinding[];
  [k: string]: unknown;
}

export interface PublicStudyPrepRequest {
  title?: string; summary?: string; source_url?: string; tags?: string[]; text?: string; notes?: string; metrics?: Record<string, unknown>;
}

export interface PublicStudyPrepResponse {
  reference_id: string; status?: string; source_kind?: string; video_md_chars?: number; ready?: boolean; [k: string]: unknown;
}

export interface SeriesAdaptPlanRequest {
  target_genre?: string; new_world_premise?: string; request?: string; mode?: string; keep_locks?: string[]; reinvent_targets?: string[];
  episode_count?: number; target_market?: string; language?: string; handoff?: boolean; answer?: string;
}

export interface SeriesAdaptPlanResponse {
  series_id: string; plan_id?: string; target_genre?: string; target_market?: string; mode?: string;
  skills_loaded?: string[];
  series_dna?: { core_hook_formula?: string; escalation_pattern?: string; pacing_profile?: string; abstract_bones?: string[]; forbidden_skin?: string[]; [k: string]: unknown };
  adapted_series_bible?: {
    world_premise?: string; series_engine?: string | Record<string, unknown>;
    core_characters?: Array<string | Record<string, unknown>>;
    relationship_web?: Array<string | Record<string, unknown>>;
    originality_guardrails?: string[];
    episode_cards?: Array<{ episode_number: number; title?: string; goal?: string; hook?: string; conflict?: string; turn?: string; climax?: string; ending_hook?: string; handoff_state?: string; [k: string]: unknown }>;
    [k: string]: unknown;
  };
  new_world?: string | Record<string, unknown>; world_premise?: string; world_rules?: string; logline?: string; summary?: string; story_core?: string;
  core_cast?: Array<{ name: string; role?: string; motivation?: string; flaw?: string; arc?: string; relationship?: string; [k: string]: unknown }>;
  characters?: Array<{ name: string; role?: string; motivation?: string; flaw?: string; arc?: string; relationship?: string; [k: string]: unknown }>;
  episodes?: Array<{ episode_number: number; title?: string; hook?: string; core_conflict?: string; cliffhanger?: string; kept_bone?: string; new_meat?: string; summary?: string; [k: string]: unknown }>;
  episode_plans?: Array<{ episode_number: number; title?: string; hook?: string; core_conflict?: string; cliffhanger?: string; kept_bone?: string; new_meat?: string; summary?: string; [k: string]: unknown }>;
  anti_reskin_rules?: string[]; originality_constraints?: string[]; prompt?: string; created_at?: string;
  [k: string]: unknown;
}

export interface AdaptRecipePayload extends Record<string, unknown> {
  target_genre?: string; keep_locks?: string[]; reinvent_targets?: string[];
  multi_ref_roles?: Record<string, string> | Array<{ reference_id: string; role: string }>;
}

export interface BlendRecipeOptions {
  handoff?: boolean; answer?: string; target_genre?: string; keep_locks?: string[]; reinvent_targets?: string[];
  multi_ref_roles?: Record<string, string> | Array<{ reference_id: string; role: string }>;
}

export interface Variant {
  variant_id: string;
  title: string;
  change: string;
  idea: string;
  blueprint?: AdaptationBlueprint | null;
  target_genre?: string;
  judge?: { total: number; scores: Array<{ item: string; score: number; why: string }>; best: string; weakest: string; fix: string; close: string };
  /** 照意见改过：改了什么，改之前是什么样。 */
  changed?: string;
  before?: { title: string; change: string; idea: string; blueprint?: AdaptationBlueprint | null };
  /** 锁住以后，谁来改都不动它。 */
  locked?: boolean;
  /** 原创检查：fix 有字就是要换的地方；seen 是用户看过、点过头。 */
  original?: OriginalityReport;
}

/** 一份改编稿。关掉再打开，从这里接着改。 */
export interface VariantDraft {
  adaptation_id: string;
  recipe_id: string;
  revision: number;
  summary: string;
  alternatives: Variant[];
  pick: string | null;
  pick_why: string;
  created_at: string;
}

export interface RecipeParts {
  /** 能学的手法，每条都标着来自哪条参考。 */
  traits: Array<{ source_reference_id: string; trait: string; [more: string]: unknown }>;
  /** 不能搬的内容。 */
  originality_constraints: string[];
  /** 几条参考打架的地方和取舍。 */
  conflicts: string[];
}

export interface Recipe extends RecipeParts {
  recipe_id: string;
  revision: number;
  references: Array<{ id: string; title: string }>;
}

/** 改之前留下的一份。 */
export interface OldDraft<T> {
  id: string;
  note: string;
  content: T;
  created_at: string;
}

/** 剧本深拆。位置的单位：片子用秒，文字用全文的百分比。 */
export interface ScriptStudy extends ViralDna {
  unit: 'second' | 'percent';
  one_line: string;
  genre: string;
  want: string;
  beats: Array<{ from: number; to: number; role: string; what: string; why: string; feeling: number }>;
  promises: Array<{ what: string; at: number; paid: number | null }>;
  people: Array<{ who: string; role: string; want: string; blocked: string }>;
  lines: Array<{ at: number; way: string }>;
  reasons: Array<{ why: string; proof: string; from: number; to: number; sure: '高' | '中' | '低' }>;
  weak: string[];
  keep: Array<{ name: string; how: string; fits: string; fails: string; swap: string }>;
  avoid: string[];
  unsure: string[];
  viral_dna?: ViralDna | null;
}

export interface FlowCard {
  id: string;
  name: string;
  on: boolean;
  updated_at: string;
}

/** AI 写好、还没存的流程，和它相对原来改了什么。 */
export interface FlowDraft {
  say: string;
  flow: { name: string; nodes: unknown[]; connections: Record<string, unknown> };
  changes: Array<{ do: string; step: string }>;
}

/** 一批版本开工前算出来的活。 */
export interface BatchCost {
  variant_count: number;
  requests: number;
  shared: number;
  video_seconds: number;
  video_seconds_without_sharing: number;
  kinds: Record<string, number>;
  limits: { video_seconds: number; requests: number };
  over: boolean;
}

export interface Batch {
  run_id: string;
  state: string;
  /** 一共要做几个；missing 是少开了几个。 */
  wanted: number;
  missing: number;
  created_at: string;
  items: Array<{ flow_id: string; project_id: string; title: string; variant_id: string | null; state: string; step: string | null; done_steps: number; steps: number; outputs: string[] } & RunGlance>;
  feedback: Array<{ feedback_id: string; variant_id: string; metrics: Record<string, number | null>; exposure_hours: number }>;
}

export interface Preferences {
  ai: Array<{ id: string; name: string; installed: boolean; login_help: string; model: string; active: boolean }>;
  defaults: Record<string, unknown>;
}

export interface AmdAdmissionStatus {
  admitted: boolean;
  status: 'disabled_by_default' | 'awaiting_probe' | 'enabled' | 'not_applicable' | string;
  reason: string;
  amd_tier: string | null;
  opt_in_enabled: boolean;
  probe_passed: boolean;
  light_tasks_only: boolean;
}

export interface ClusterWorker {
  id: string;
  pool: string;
  gpu_name: string;
  vram_bytes: number;
  health: 'online' | 'offline';
  role: string;
  ram_bytes: number;
  disk_free_bytes: number;
  driver?: string;
  version?: string;
  compat_status?: string;
  incompatible_reason?: string;
  throttle_reason?: string;
  amd_status?: AmdAdmissionStatus | null;
  models: Array<{ id: string; templates: string[]; name: string; stages: string[]; missing: Array<MissingFile & { error?: string }>; files: number }>;
  engines: Array<EngineInfo & { installed: boolean; problem: string }>;
}
/** 一个本地视频引擎：叫什么、管哪些情况。 */
export interface EngineInfo {
  id: string;
  name: string;
  upstream: string;
  good_for: string[];
}

export interface Handoff {
  stage: string | null;
  title?: string;
  prompt?: string;
  problems?: string;
}

/** AI 正在写的内容，边写边来。 */
export interface LiveWriting {
  title: string;
  since: string;
  count: number;
  lines: string[];
}
/** 制作现场里的一件活：一个镜头、一张设定图或一次合成。 */
export interface LiveItem {
  job_id: string;
  job_kind: string;
  shot_id: string | null;
  sheet: string | null;
  number: number | null;
  state: string;
  progress: number | null;
  doing: string;
  machine: { id: string; name: string } | null;
  started_at: string | null;
  ended_at: string | null;
  outputs: string[];
  reason: string | null;
}
/** 要用户拿主意的事。 */
export interface Attention {
  kind: 'approve' | 'item' | 'machine' | 'stopped' | 'check';
  take_id?: string;
  step_id?: string;
  title?: string;
  job_id?: string;
  job_kind?: string;
  shot_id?: string | null;
  sheet?: string | null;
  number?: number | null;
  reason?: string | null;
  /** AI 写好的改法。 */
  advice?: string | null;
}
export interface Delivery {
  asset_id: string;
  state: 'ok' | 'seen' | 'checking' | 'wrong' | 'unchecked';
  reasons: string[];
  /** AI 审片对整条片子的看法。 */
  said: string;
}
export interface ProjectActivity {
  writing: LiveWriting | null;
  items: LiveItem[];
  attention: Attention[];
  /** 成片能不能交付，差在哪。还没有成片就是空的。 */
  delivery: Delivery | null;
  seconds_left: number | null;
  history: Array<{ ts: string; step_id: string | null; state: string | null }>;
}
/** 一眼能看懂的制作状态。 */
export interface RunGlance {
  cover: string | null;
  percent: number;
  shots_ready: number;
  shots: number;
  saying: string;
  attention: Attention[];
}
export interface RunOverview extends RunGlance {
  project_id: string;
  title: string;
  mode: string;
  state: string;
  step: string;
  outputs: string[];
  in_batch: boolean;
  updated_at: string;
}

export type CastKind = 'character' | 'scene' | 'prop';
/** 造型室里的一个角色、场景或道具。 */
export interface CastCard {
  id: string;
  kind: CastKind;
  name: string;
  tags: string[];
  cover: string | null;
  ready: boolean;
  designed: boolean;
  voice_id: string | null;
  updated_at: string;
}
export interface CastView {
  view: string;
  label: string;
  ratio: string;
  anchor: boolean;
  auto: boolean;
  stale: string[];
  current: string | null;
  all: string[];
}
export interface CastItem extends CastCard {
  request: { description: string; photo_ids: string[]; look: string };
  facts: Array<{ label: string; text: string; guessed: boolean }>;
  views: CastView[];
  voice: { say?: string; current?: string | null; all?: string[] };
  jobs: JobRecord[];
}
/** 声音页：谁在说话、每句对白、每个镜头的音效、整片的配乐。 */
export interface SoundLine {
  index: number;
  text: string;
  who?: string;
  how?: string;
  at: number;
  seconds: number;
  say?: { asset_id: string; seconds: number };
  /** 念完比留给它的时间多出几秒。 */
  over: number;
  job: JobRecord | null;
}
export type OwnSound = 'keep' | 'low' | 'off';
export interface SoundShot {
  id: string;
  number: number;
  title: string;
  seconds: number;
  preview_url: string | null;
  film: boolean;
  own_sound: OwnSound;
  foley: { asset_id: string; seconds: number } | null;
  foley_job: JobRecord | null;
  lips: boolean;
  lips_job: JobRecord | null;
  /** 检查出嘴型没跟上声音，差多少。 */
  lips_off: string;
  hear_job: JobRecord | null;
  /** 至少有一句配过音。 */
  voiced: boolean;
  lines: SoundLine[];
}
export interface SoundPerson {
  name: string;
  say?: string;
  asset_id?: string | null;
  consent?: { kind: string; at: string } | null;
  job: JobRecord | null;
}
export interface SoundDeskData {
  people: SoundPerson[];
  shots: SoundShot[];
  music: { asset_id: string; seconds: number; tags: string } | null;
  music_job: JobRecord | null;
  tunes: Array<{ asset_id: string; tags: string }>;
  consent: Array<{ id: string; name: string }>;
  languages: Array<{ id: string; name: string }>;
  ready: Record<'speech' | 'foley' | 'music' | 'lips' | 'hear', boolean>;
}

export interface CastOptions {
  kinds: Array<{ id: CastKind; name: string; hint: string }>;
  looks: Array<{ id: string; name: string }>;
  default_look: string;
  candidates: number;
  voice_line: string;
}

export type KitKind = 'model' | 'prompt' | 'skill' | 'workflow' | 'lora';
/** 链接里看到的画风或人物模型，还没导入。 */
export interface LoraFound {
  name: string;
  base: string;
  words: string;
  family: string;
  page: string;
  files: Array<{ filename: string; sha256: string; size: number }>;
  families: Array<{ id: string; name: string }>;
}
export interface MissingFile {
  filename?: string;
  folder?: string;
  url?: string | null;
}
/** 某个环节里自己存的一份提示词、技能或工作流。 */
export interface KitCard {
  id: string;
  kind: Exclude<KitKind, 'model'>;
  name: string;
  updated_at: string;
  versions: number;
  current: number;
  recognized?: boolean;
  missing?: MissingFile[];
  /** 从官方模型库加进来的。 */
  official?: boolean;
  /** 显卡电脑上已经有几个它的文件。 */
  files?: number;
}
/** 平台登记过的一个模型。 */
export interface ModelEntry {
  id: string;
  family: string;
  on: boolean;
  tasks: string[];
}
/** 官方模型库里的一份。 */
export interface LibraryModel {
  template: string;
  title: string;
  about: string;
  size: number;
  picture: string;
  added: string;
}
export interface KitItem extends KitCard {
  history: Array<{ version: number; at: string; note: string }>;
  body?: string;
  slots?: Array<{ address: string; name: string; type: string; current_value: unknown; node_type: string }>;
  fill?: { slots: Record<string, string>; inputs: Record<string, string[]> } | null;
  fields?: Record<string, string>;
  media?: Record<string, string>;
  checking?: { state: string; detail: string } | null;
  lora?: { filename: string; page: string; family: string; words: string; strength: number };
}
export interface KitChoice {
  model: string;
  prompt: string;
  workflow: string;
  skills: string[];
  loras: string[];
  only_mine: boolean;
  engine: string;
}
export interface KitStage {
  id: string;
  name: string;
  writing: boolean;
  kinds: KitKind[];
  models: Array<{ id: string; name: string; engines?: string[] }>;
  engines: EngineInfo[];
  items: KitCard[];
  choice: KitChoice;
  own: boolean;
}
export interface KitStageDetail extends KitStage {
  builtin: { prompt: string; skills: Array<{ name: string; body: string }>; workflows: Array<{ template: string; model: string }> };
}

export interface SearchToolHit {
  id: string;
  name: string;
  description: string;
  route: string;
  kind: string;
}

export interface SearchHits {
  projects: Array<{ id: string; title: string; mode: CreationMode; cover_url: string | null }>;
  shots: Array<{ id: string; title: string; project_id: string; project: string; preview_url: string | null }>;
  assets: Array<{ id: string; name: string; mime: string }>;
  cast: Array<{ id: string; name: string; kind: CastKind; kind_name: string }>;
  tools?: SearchToolHit[];
}
/** 工作台里直接能做的一种东西。 */
export interface MakeKind {
  id: string;
  name: string;
  /** 没给素材就做不了时说的话。 */
  needs?: string;
  capability: string;
  with_files?: string;
  accept?: string;
  max_files?: number;
  hint: string;
  sizes?: Record<string, number>;
  seconds?: number[];
  /** 多图连片每一段的长短：几档名字，length 是默认哪档。 */
  lengths?: Record<string, number>;
  length?: string;
  negative?: boolean;
  say?: string;
  lyrics?: string;
  /** 固定用这个模型，不给换。 */
  model?: string;
  max_count: number;
  /** 最少给几张；ordered 是图有先后。 */
  min_files?: number;
  ordered?: boolean;
  looks?: boolean;
  supports_mask_preserve?: boolean;
  preserve_unmasked_pixels_default?: boolean;
  edge_feather_px_default?: number;
  edge_feather_px_range?: [number, number];
}
/** 工作台里填的一整套，存下来能原样填回去。 */
export interface MakeAsk {
  kind: string;
  text: string;
  negative: string;
  say: string;
  lyrics: string;
  ratio: string;
  size: string;
  seconds: number | null;
  length: string;
  asset_ids: string[];
  look: string;
  preserve_unmasked_pixels?: boolean;
  edge_feather_px?: number;
  choice: Record<string, unknown> | null;
}
export interface MakePreset {
  id: string;
  name: string;
  asked: MakeAsk;
}
/** 一份东西是怎么做出来的。 */
export interface HowItWasMade {
  id: string;
  rows: Array<{ name: string; value: string }>;
  asset_ids: string[];
  asked: MakeAsk | null;
  outputs: string[];
}
export interface SeriesRecord {
  id: string;
  title: string;
  logline: string;
}

/** 对素材直接做的一种处理。 */
export interface TouchupTool {
  id: string;
  name: string;
  what: string;
  takes: string[];
  /** write：能请 AI 照选中的素材写。 */
  text?: { hint: string; optional?: boolean; write?: boolean };
  more?: { hint: string; required?: boolean };
  with?: { kind: string; name: string };
  choices?: Array<{ id: string; name: string; items: Array<{ name: string }> }>;
  lengths?: number[];
  /** 只做其中一段，最短最长几秒。 */
  part?: { least: number; most: number };
  ratio?: boolean;
  words?: 'drop' | 'pick' | 'translate';
  model_name?: string | null;
  ready: boolean;
}
export interface TouchupResult extends JobRecord {
  name: string;
  made: Array<{ id: string; name: string; mime: string; text: string | null }>;
}
/** 正在给哪些素材挑处理办法；从镜头上来的带着镜头。 */
export interface Touching {
  title: string;
  assets: Array<{ id: string; mime: string }>;
  projectId?: string;
  shotId?: string;
  /** 直接打开哪一项，先替用户写好的话。 */
  tool?: string;
  text?: string;
  /** 优先直达的精修工具或分组名称。 */
  focusTool?: string;
  focusGroup?: string;
}

/** 一批里的一个镜头：在用的那一版、查出来的毛病、用户看过怎么说。 */
export interface BatchShot {
  project_id: string;
  shot_id: string;
  number: number;
  title: string;
  locked: boolean;
  revision_id: string | null;
  asset: { id: string; sha256: string; mime: string } | null;
  checks: Array<{ id: string; name: string; ok: boolean; soft?: boolean; detail: string }>;
  /** AI 审片自己的结论；没看过就是空的。 */
  ai: { ok: boolean; soft: boolean; detail: string } | null;
  said: { status: string; detail: string } | null;
}

export interface BatchArtifact {
  project_id: string;
  asset_id: string;
  quality: { state: string; reasons: string[] } | null;
}

/** 预演台导出的一包小样，一镜一段。 */
export interface StageExport {
  folder: string;
  shots: Array<{ number: number; asset_id: string; seconds: number }>;
}

/** 听出来的一句话。 */
export interface WordLine {
  start: number;
  end: number;
  text: string;
  words?: Array<{ text: string; start: number; end: number }>;
}
/** AI 从长片里挑出来的一段。 */
export interface HighlightClip {
  first: number;
  last: number;
  start: number;
  end: number;
  title: string;
  why: string;
}

/** 能发布的平台。title 是标题最多几个字。 */
export interface PublishPlatform {
  id: string;
  name: string;
  login: 'headless' | 'headed';
  app?: string;
  title: number | null;
  cover: boolean;
  schedule: boolean;
}
export interface PublishAccount {
  id: string;
  platform: string;
  name: string;
  state: 'new' | 'waiting' | 'ready' | 'expired';
  code: string | null;
  doing: string | null;
}
export interface PublishPost extends JobRecord {
  asset_id: string;
  platform: string;
  account_name: string;
  title: string;
  schedule: string | null;
}
/** 正要发布的那条片子。 */
export interface Publishing {
  title: string;
  assetId: string;
  projectId?: string;
  runId?: string;
  variantId?: string;
}

export interface PublishPostRequest {
  account_id: string;
  title: string;
  desc?: string;
  tags?: string[];
  run_id?: string;
  variant_id?: string;
  locale?: string;
  subtitle_language?: string;
  platform_post_id?: string | null;
}

export interface PublishRequest {
  asset_id: string;
  project_id?: string;
  cover_id?: string;
  schedule?: string | null;
  posts: PublishPostRequest[];
  again?: boolean;
  seen?: boolean;
  run_id?: string;
  variant_id?: string;
  idempotency_key?: string;
}

interface FloorJob {
  job_id: string;
  kind: string;
  progress: number | null;
  seconds: number | null;
  detail: string;
}
/** 制作现场：几部片子各做到哪，几台电脑各在做什么。 */
export interface Floor {
  films: Array<{ id: string | null; title: string; urgency: number; doing: Array<FloorJob & { worker_id: string }>; waiting: Array<{ kind: string; model: string; count: number; able: number }> }>;
  machines: Array<{
    id: string;
    name: string;
    pool: string;
    role: string;
    online: boolean;
    vitals: { cpu?: number; ram?: number; disk_free?: number; vram?: number; gpu?: number; heat?: number; heat_limit?: number; watts?: number };
    doing: Array<FloorJob & { film: string }>;
    guarding: string[];
    done: number;
    busy: number;
  }>;
}

export interface CapabilityEntry {
  id: string;
  engine_id: string;
  engine_lock: string;
  schema_version: string;
  allowed_pools: string[];
  offline: boolean;
  ready?: boolean;
  ready_reason?: string;
  qualified_workers?: number;
}

export interface CapabilitiesResponse {
  items: CapabilityEntry[];
  total: number;
  [k: string]: unknown;
}

export interface ProjectBundleExportResponse {
  bundle_id?: string;
  download_url: string;
  filename?: string;
  delivery_filename?: string;
  manifest?: Record<string, unknown>;
}

export interface LoraTrainRequest {
  name: string;
  family: string;
  trigger_word: string;
  asset_ids: string[];
  consent: { owner_confirmed: boolean; rights_basis: string; note?: string };
  character_id?: string;
  cast_id?: string;
  project_id?: string;
  steps?: number | null;
  learning_rate?: number | null;
  rank?: number | null;
  strength?: number;
  existing_lora_item_id?: string;
  resume_from_job_id?: string;
}

export interface LoraTrainingStatus {
  job: JobRecord;
  manifest: Record<string, unknown> | null;
  manifest_asset_id: string | null;
  checkpoints: Array<Record<string, unknown>>;
  base_model_hash: string;
  lora_item_id: string | null;
  resumable: boolean;
  cleaned: boolean;
}

export interface ModelCacheOverview {
  policy: Record<string, unknown>;
  workers: Array<{
    worker_id: string;
    pool: string;
    online: boolean;
    used_bytes: number;
    quota_gb: number;
    remaining_bytes: number | null;
    over_quota: boolean;
    warn: boolean;
    sources: Record<string, unknown>;
    stats: { vram_hits: number; vram_misses: number; disk_hits: number; disk_misses: number };
  }>;
  evictions: Array<{ id: number; at: string; payload: Record<string, unknown> }>;
}

export interface PlatformVersionInfo {
  app_version: string;
  schema_version: string;
  alembic_revision: string | null;
  head_revision: string | null;
  offline_mode: boolean;
  bundles: Array<Record<string, unknown>>;
}

export interface PlatformStorageInfo {
  config: Record<string, unknown>;
  vault: Record<string, unknown>;
  quota: { ok: boolean; [k: string]: unknown };
}

export interface ClusterPoolsResponse {
  version: string | null;
  pools: Array<{
    pool_id: string;
    devices_spec: unknown[];
    device_role: string | null;
    capabilities: string[];
    denied: string[];
    online_devices: Array<{ worker_id: string; device_uuid: string; gpu_name: string; vram_bytes: number; health: string; amd_status?: AmdAdmissionStatus | null }>;
    qualification: Array<{ id: string; device_uuid: string; task_type: string; model_lock: string }>;
    resource_budget: Record<string, unknown>;
    hold_reason: string | null;
  }>;
}

export interface ProvidersOverview {
  active_provider_or_null: { connection_id: string; provider_id: string; official_flow_id: string; consent_scope: string[]; state: string; revision: number } | null;
  clients: Preferences['ai'];
  eligibility: string;
  capabilities: string[];
  quota_observed: unknown;
  quota_pool_status?: Array<Record<string, unknown>>;
  role_bindings?: Record<string, { provider?: string; account_slot?: string; stickiness?: string }>;
  max_concurrency_per_provider?: number;
  allow_paid_api_fallback?: boolean;
  modes: string[];
}

export type RightsScope = 'analyze' | 'play' | 'remake' | 'voice_clone' | 'pixel_reuse' | 'commercial_publish';

export interface ReferenceRevokeRequest {
  scope: 'stop_future_only' | 'invalidate_derived';
  reason?: string;
}

export interface ReferenceRevokeResponse {
  reference_id: string;
  scope: 'stop_future_only' | 'invalidate_derived';
  revoked_at: string;
  permission: string;
  rights_scope: RightsScope[];
  cancelled_job_ids: string[];
  invalidated_asset_ids: string[];
  preserved_abstract_original_works: boolean;
  audit_event_id: string;
}

export interface SeriesUpdateRequest {
  title?: string;
  logline?: string;
  genre?: string;
  world_rules?: string;
  glossary?: Record<string, unknown>;
  style_lock?: Record<string, unknown>;
  themes?: string[];
  static_bible?: Record<string, unknown>;
  replace_glossary?: boolean;
  replace_style_lock?: boolean;
}

export interface SeriesLedgerView {
  series_id: string;
  title: string;
  ledger_revision: number;
  static_bible: Record<string, unknown>;
  confirmed_state: Record<string, unknown>;
  draft_updates: Array<Record<string, unknown>>;
  novel_index?: Record<string, unknown> | null;
}

export interface SeriesLedgerCommitRequest {
  expected_ledger_revision: number;
  episode_number: number;
  foreshadowing?: Array<Record<string, unknown>>;
  character_states?: Record<string, unknown>;
  prop_ownership?: Record<string, unknown>;
  truth_vs_reader?: Array<Record<string, unknown>>;
  episode_ending?: unknown;
  episode_endings?: Record<string, unknown>;
  author?: string;
}

export interface SeriesSplitNovelRequest {
  novel_text: string;
  unit_override?: string;
  ignore_preamble?: boolean;
  max_episodes?: number;
  create_projects?: boolean;
  aspect?: string;
  duration_seconds?: number;
}

export interface SeriesSplitNovelResponse {
  series_id: string;
  engine: string;
  chapter_unit: string | null;
  chapter_count: number;
  problems: string[];
  warnings: string[];
  episodes: Array<Record<string, unknown>>;
  projects: Array<{ project_id: string; episode_number: number; title: string }>;
}

export interface SeriesProduceRequest {
  episode_numbers?: number[];
  project_ids?: string[];
  pilot_gate_after?: number;
  policy_preset?: string;
  mode?: string;
  budget_cap?: Record<string, unknown> | number;
  video_queue_watermark?: number;
  aux_backlog_limit?: number;
  max_active_episodes?: number;
  max_history_events?: number;
  queue_series_ids?: string[];
  reference_ids?: string[];
  recipe_id?: string;
  scope?: string;
  source?: string;
  strategy?: string;
  policy?: Record<string, unknown>;
  force_rewrite?: boolean;
}

export interface SeriesProduceResponse {
  series_id: string;
  workflow_id: string;
  batch_id: string;
  generation: number;
  episode_count: number;
  episode_project_ids: string[];
  queued_series_ids: string[];
  policy: Record<string, unknown>;
  state: string;
}

export interface SeriesProductionStatus {
  series_id: string;
  title: string;
  ledger_revision: number;
  production_run: Record<string, unknown> | null;
  production_policy: Record<string, unknown>;
  episodes: Array<{
    project_id: string;
    episode_number: number;
    title: string;
    run_id: string | null;
    run_state: string;
    shots_total: number;
    shots_ready: number;
    shots_locked: number;
    active_jobs: number;
    waiting_jobs: number;
    film_asset_id: string | null;
  }>;
  active_devices: Array<{ worker_id: string; gpu_name: string; pool: string; active_job_ids: string[] }>;
  waiting_reasons: string[];
  supply_readiness: Record<string, unknown>;
  needs_human_takeover: boolean;
  takeover_reasons: string[];
}

export interface SeriesControlRequest {
  action: 'pause' | 'resume' | 'stop' | 'update_policy' | 'approve_gate' | 'reconcile_change';
  policy_patch?: Record<string, unknown>;
  gate_id?: string;
  target_episode_numbers?: number[];
  estimated_additional_cost?: number;
  confirm_token?: string;
  reason?: string;
}

export interface SeriesControlResponse {
  series_id: string;
  action: string;
  workflow_id?: string | null;
  signaled?: boolean;
  state?: string | null;
  production_policy?: Record<string, unknown>;
  tier?: 'T1_AUTO_EXECUTED' | 'T2_HUMAN_CONFIRM_REQUIRED' | 'T2_CONFIRMED_EXECUTED' | string;
  executed?: boolean;
  requires_confirmation?: boolean;
  locked_shot_ids?: string[];
  budget_exceeded?: boolean;
  budget_detail?: Record<string, unknown>;
  affected_episode_ids?: string[];
  audit_event_id?: string | number;
  message?: string;
}

export interface HypitAuthorityStatus {
  project_id: string;
  authority: 'hypit' | 'openreel' | 'derived_openreel' | 'standard' | string;
  editing_authority?: 'hypit' | 'openreel' | 'derived_openreel' | 'standard' | string;
  mode?: string;
  is_hypit_native?: boolean;
  is_derived?: boolean;
  read_only_materialized?: boolean;
  source_project_id?: string | null;
  derived_project_ids?: string[];
  plan_id?: string | null;
  variant_id?: string | null;
  shared_shot_count?: number;
  shared_shots?: Array<string | { shot_id: string; title?: string }>;
  total_shot_count?: number;
  has_native_motion?: boolean;
  has_native_captions?: boolean;
  native_effects?: string[];
  effects_summary?: { motion?: boolean; captions?: boolean; count?: number; [k: string]: unknown };
  svml_available?: boolean;
  can_fork_openreel?: boolean;
  warning?: string | null;
  message?: string | null;
  [k: string]: unknown;
}

export interface HypitMaterializeRequest {
  plan_id?: string;
  variant_id?: string;
  read_only?: boolean;
}

export interface HypitMaterializeResult {
  project_id: string;
  materialized?: boolean;
  read_only?: boolean;
  shots_count?: number;
  shared_shot_count?: number;
  shot_ids?: string[];
  plan_id?: string | null;
  variant_id?: string | null;
  message?: string;
  [k: string]: unknown;
}

export interface HypitForkRequest {
  title?: string;
  shot_ids?: string[];
}

export interface HypitForkResult {
  source_project_id?: string;
  derived_project_id: string;
  project_id?: string;
  title?: string;
  authority?: string;
  copy_on_write?: boolean;
  copied_shots?: number;
  preserved_source?: boolean;
  message?: string;
  [k: string]: unknown;
}

export interface HypitSvmlBundle {
  project_id: string;
  authority?: string;
  plan_id?: string | null;
  variant_id?: string | null;
  title?: string;
  svml?: string | Record<string, unknown>;
  content?: string;
  script?: string;
  source?: string;
  files?: Record<string, string>;
  shots?: Array<Record<string, unknown>>;
  read_only?: boolean;
  [k: string]: unknown;
}

export interface ReferenceCompareShot {
  shot_id: string;
  order: number;
  title: string;
  locked: boolean;
  element_action?: 'keep' | 'swap' | 'lock' | string;
  status?: string;
  duration_frames?: number;
  preview_url?: string | null;
  reference_start_s?: number | null;
  reference_end_s?: number | null;
  note?: string | null;
  [k: string]: unknown;
}

export interface ReferenceCompareView {
  project_id: string;
  project_title?: string;
  reference_id?: string | null;
  reference_title?: string | null;
  reference_asset_id?: string | null;
  reference_video_url?: string | null;
  generated_asset_id?: string | null;
  generated_video_url?: string | null;
  permission?: string;
  rights_scope?: RightsScope[];
  can_display_original_pixels: boolean;
  rights_notice?: string | null;
  revoked?: boolean;
  shots: ReferenceCompareShot[];
  [k: string]: unknown;
}

export interface ShotElementActionRequest {
  action: 'keep' | 'swap' | 'lock';
  force_unlock?: boolean;
}

export interface ShotElementActionResult {
  shot_id: string;
  locked: boolean;
  element_action: 'keep' | 'swap' | 'lock' | string;
  [k: string]: unknown;
}

export interface FeedbackOverview {
  run_id: string;
  observations: Array<Record<string, unknown>>;
  variant_comparison: import('./governanceTypes').VariantComparisonGroup[];
  min_samples_required: number;
  promotion_eligible: boolean;
  reason: string;
  unknown_fields_policy: string;
}

export * from './governanceTypes';
export * from './upstreamTypes';
export * from './studioExtTypes';
export * from './s3ViralTypes';
