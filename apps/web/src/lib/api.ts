import type { CreationMode, ProjectRecord, RealTakeItem, TimelineState, WorkflowRunState } from './types';

export type ReferenceBreakdownProfileKey = 'structure_study' | 'pure_dubbing_localize' | 'authorized_full_remake';

export interface AnalysisCoverageReport {
  l1_structural_complete: boolean;
  l2_visual_prescan_complete: boolean;
  visual_semantics_analyzed: boolean;
  vlm_analyzed_shot_ids: string[];
  unindexed_shot_ids: string[];
  coverage_level: string;
  goal_profile: string;
  target_coverage_level?: string;
  rolling_l3_window?: number;
  full_upfront_l3_supported?: boolean;
  total_shots: number;
  vlm_coverage_ratio: number;
}

export interface AutomationRecipeItem {
  id: string;
  label: string;
  tagline: string;
  default_scope: string;
  default_source: string;
  default_script_strategy: string;
  default_generation_mode: string;
  default_verification_gate: string;
  default_quality_tier: string;
  default_delivery_mode: string;
  default_breakdown_profile?: ReferenceBreakdownProfileKey;
}

export interface AutomationStrategyOption {
  id: string;
  label: string;
  [key: string]: unknown;
}

export interface AutomationStrategiesCatalog {
  schema_version?: string;
  commercial_recipes: AutomationRecipeItem[];
  production_scopes?: AutomationStrategyOption[];
  creative_sources?: AutomationStrategyOption[];
  script_strategies?: AutomationStrategyOption[];
  workflow_generation_modes?: AutomationStrategyOption[];
  verification_gates?: AutomationStrategyOption[];
  quality_tiers?: AutomationStrategyOption[];
  delivery_modes?: AutomationStrategyOption[];
  scheduling_strategies?: AutomationStrategyOption[];
  reference_breakdown_profiles?: Record<
    string,
    {
      label: string;
      coverage_level: string;
      run_rea_video_prescan?: boolean;
      analyze_all_shots_vlm?: boolean;
      key_shot_stride?: number;
      rolling_l3_lookahead_episodes?: number;
      allow_full_upfront_l3?: boolean;
      run_visual_semantics?: boolean;
      run_asr_ocr?: boolean;
    }
  >;
  dynamic_admission?: Record<string, unknown>;
}

export interface TemporalOpsStatus {
  health: {
    active_engine: string;
    configured_backend?: string;
    temporal_sdk?: string;
    endpoint?: string;
    namespace?: string;
    connected: boolean;
    external_cluster_connected?: boolean;
    allow_embedded_dev_fallback?: boolean;
    temporal_ui_url?: string;
    task_queues?: string[];
  };
  config: Record<string, unknown>;
  consistency_audit: {
    checked_at?: string;
    active_workflow_runs: number;
    missing_artifact_records: Array<{ job_id: string; asset_id: string; sha256: string }>;
    orphaned_leased_jobs: string[];
  };
  backups: Array<{ name: string; size: number }>;
  setup_script?: string;
  compose_file?: string;
}

export interface TemporalOpsActionResult {
  ok: boolean;
  action: string;
  backup_path?: string;
  size?: number;
  exit_code?: number;
  stdout?: string;
  stderr?: string;
}

export interface SeriesContinuityEntry {
  id: string;
  entity_type: string;
  entity_id: string;
  state_kind: string;
  effective_from_ep: number;
  effective_to_ep: number | null;
  effective_from_scene_id: string | null;
  effective_from_shot_id: string | null;
  effective_order_index: number | null;
  draft_state: string;
  status: string;
  locked: boolean;
  version: number;
  previous_version_id: string | null;
  source_origin: string;
  asset_version_ref: string | null;
  payload: Record<string, unknown>;
  updated_at: string | null;
}

export interface SeriesContinuityUpsertBody {
  entry_id?: string | null;
  expected_version?: number | null;
  entity_type?: string;
  entity_id: string;
  state_kind?: string;
  effective_from_ep?: number;
  effective_to_ep?: number | null;
  effective_from_scene_id?: string | null;
  effective_from_shot_id?: string | null;
  effective_order_index?: number | null;
  draft_state?: string;
  status?: string;
  locked?: boolean;
  source_origin?: string;
  asset_version_ref?: string | null;
  payload?: Record<string, unknown>;
  force_unlock?: boolean;
}

export interface SeriesImpactScopeResult {
  video_shot_ids: string[];
  audio_shot_ids: string[];
  skipped_locked_shot_ids: string[];
  affected_steps: string[];
  protected_locks: Record<string, unknown>;
}

export interface SeriesAutomationEpisodeRow {
  project_id: string;
  episode_number: number;
  title: string;
  state: string;
  run_id: string | null;
  master_asset_id: string | null;
  download_url: string | null;
  active_jobs: Array<{
    job_id: string;
    kind: string;
    state: string;
    worker_id: string | null;
    progress: number | null;
  }>;
  locked: boolean;
}

export interface SeriesAutomationStatus {
  series_id: string;
  title: string;
  queue_item_id: string | null;
  temporal_workflow_id: string | null;
  state: string;
  temporal_live_progress: Record<string, unknown> | null;
  counts: {
    total: number;
    succeeded: number;
    running: number;
    waiting: number;
    failed: number;
    draft: number;
  };
  continuity_entries_count: number;
  online_workers: Array<{
    id: string;
    pool: string;
    gpu_name: string;
    active_attempt: string | null;
  }>;
  episodes: SeriesAutomationEpisodeRow[];
  strategies_catalog_version?: string;
}

export interface StudioProductionQueueItem {
  id: string;
  target_type: 'series' | 'project' | 'viral_batch';
  target_id: string;
  title: string;
  priority: number;
  authorization_receipt: string;
  strategy: Record<string, unknown>;
  budget_cap: Record<string, unknown>;
  temporal_workflow_id: string | null;
  state: string;
  last_error: string | null;
  created_at: string | null;
}

export interface StorageHardwareRoutingResponse {
  storage: {
    db_path: string;
    db_locked_local: boolean;
    data_dir: string;
    data_disk: { total_gb: number | null; free_gb: number | null; used_pct: number | null };
    vault_dir: string;
    configured_vault_dir: string;
    is_external_vault: boolean;
    env_override?: boolean;
    env_vault_dir?: string | null;
    vault_available?: boolean;
    vault_error?: string | null;
    local_existing_objects_count?: number;
    local_migration_warning?: string | null;
    vault_disk: { total_gb: number | null; free_gb: number | null; used_pct: number | null };
    thumbs_dir: string;
    keep_thumbs_local: boolean;
    file_server_note: string;
  };
  hardware_affinity: {
    enabled: boolean;
    model_affinity_bonus: number;
    peer_yield_enabled: boolean;
    profiles: Array<{
      id: string;
      label: string;
      pool: string;
      tier_weight: number;
      preferred_tasks: string[];
      secondary_tasks: string[];
    }>;
  };
  matched_workers: Array<{
    id: string;
    gpu_name: string;
    pool: string;
    health: string;
    tier_weight: number;
    last_model_id?: string | null;
    profile_id?: string | null;
    profile_label: string;
  }>;
}

const API_BASE = '';

export function formatApiError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? '操作失败');
  const jsonStart = raw.indexOf('{');
  if (jsonStart >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(jsonStart)) as Record<string, unknown>;
      const detail = parsed.detail;
      if (typeof detail === 'string' && detail.trim()) return detail.trim();
      if (detail && typeof detail === 'object') {
        const dObj = detail as Record<string, unknown>;
        if (typeof dObj.message === 'string' && dObj.message.trim()) return dObj.message.trim();
        if (Array.isArray(detail) && detail.length > 0) {
          const first = detail[0] as Record<string, unknown>;
          if (typeof first?.msg === 'string') return `参数格式有误：${first.msg}`;
        }
      }
      if (typeof parsed.message === 'string' && parsed.message.trim()) return parsed.message.trim();
    } catch {
      // fall through to clean string
    }
  }
  if (/^HTTP 409\b/i.test(raw)) return '工程版本刚刚已更新，请重试当前操作';
  if (/^HTTP 404\b/i.test(raw)) return '目标项目或素材不存在';
  if (/^HTTP 422\b/i.test(raw)) return '输入参数未满足要求，请检查必填内容';
  if (/^HTTP 500\b/i.test(raw)) return '主控服务处理异常，请查看诊断信息后重试';
  return raw.replace(/^Error:\s*/i, '');
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      'X-Narralume-Csrf': '1',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    if (res.status === 401 && text.includes('lan_auth_required') && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('narralume:lan-auth-required'));
    }
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

/** Pure-JS SHA-256 fallback for LAN HTTP contexts (e.g. iPad/Phone accessing http://192.168.x.x:8000 where crypto.subtle is undefined). */
function sha256FallbackHex(bytes: Uint8Array): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const padLen = ((bytes.length + 9 + 63) >> 6) << 6;
  const padded = new Uint8Array(padLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padLen - 4, bitLen >>> 0, false);
  const W = new Uint32Array(64);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i += 1) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const s0 = ((W[i - 15] >>> 7) | (W[i - 15] << 25)) ^ ((W[i - 15] >>> 18) | (W[i - 15] << 14)) ^ (W[i - 15] >>> 3);
      const s1 = ((W[i - 2] >>> 17) | (W[i - 2] << 15)) ^ ((W[i - 2] >>> 19) | (W[i - 2] << 13)) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0;
      d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H).map((v) => v.toString(16).padStart(8, '0')).join('');
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const digest = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256FallbackHex(new Uint8Array(buffer));
}

async function postTimelineCommand(
  projectId: string,
  payload: { expected_revision?: string; command: string; payload: Record<string, unknown> },
) {
  try {
    return await apiFetch<{ revision: { id: string }; timeline: TimelineState }>(`/api/v1/projects/${projectId}/timeline/commands`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  } catch (err) {
    if (payload.expected_revision && String(err).includes('HTTP 409')) {
      const latest = await apiFetch<ProjectRecord>(`/api/v1/projects/${projectId}`);
      return await apiFetch<{ revision: { id: string }; timeline: TimelineState }>(`/api/v1/projects/${projectId}/timeline/commands`, {
        method: 'POST',
        body: JSON.stringify({ ...payload, expected_revision: latest.current_revision }),
      });
    }
    throw err;
  }
}

export const narralumeApi = {
  getHealth: () => apiFetch<Record<string, unknown>>('/api/v1/health'),
  listProjects: (query?: string) =>
    apiFetch<{ items: ProjectRecord[]; total: number }>(
      `/api/v1/projects${query ? `?query=${encodeURIComponent(query)}` : ''}`,
    ),
  createProject: (payload: { title: string; prompt: string; active_mode?: string; idempotency_key?: string }) =>
    apiFetch<ProjectRecord>('/api/v1/projects', { method: 'POST', body: JSON.stringify(payload) }),
  getProject: (projectId: string) => apiFetch<ProjectRecord>(`/api/v1/projects/${projectId}`),
  projectCommand: async (
    projectId: string,
    payload: { expected_revision?: string; command: string; payload: Record<string, unknown>; idempotency_key?: string },
  ) => {
    try {
      return await apiFetch<{ revision: { id: string }; project: ProjectRecord }>(`/api/v1/projects/${projectId}/commands`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    } catch (err) {
      if (payload.expected_revision && String(err).includes('HTTP 409')) {
        const latest = await apiFetch<ProjectRecord>(`/api/v1/projects/${projectId}`);
        return await apiFetch<{ revision: { id: string }; project: ProjectRecord }>(`/api/v1/projects/${projectId}/commands`, {
          method: 'POST',
          body: JSON.stringify({ ...payload, expected_revision: latest.current_revision }),
        });
      }
      throw err;
    }
  },
  listRevisions: (projectId: string) =>
    apiFetch<{ items: Array<{ id: string; parent_id: string | null; command: string; digest: string; created_at: string }> }>(
      `/api/v1/projects/${projectId}/revisions`,
    ),
  restoreProject: (projectId: string, targetRevision: string, expectedRevision?: string) =>
    apiFetch<{ id: string; command: string }>(`/api/v1/projects/${projectId}/restore`, {
      method: 'POST',
      body: JSON.stringify({ target_revision: targetRevision, expected_revision: expectedRevision }),
    }),
  invalidateRun: (runId: string, changedInputs: string[]) =>
    apiFetch<{ run_id: string; affected_nodes: string[] }>(`/api/v1/runs/${runId}/invalidate`, {
      method: 'POST',
      body: JSON.stringify({ changed_inputs: changedInputs }),
    }),
  getTimeline: (projectId: string) => apiFetch<TimelineState>(`/api/v1/projects/${projectId}/timeline`),
  timelineCommand: (
    projectId: string,
    payload: { expected_revision?: string; command: string; payload: Record<string, unknown> },
  ) => postTimelineCommand(projectId, payload),
  applyTimelineCommand: (
    projectId: string,
    command: string,
    payload: Record<string, unknown> = {},
    expectedRevision?: string,
  ) => postTimelineCommand(projectId, { expected_revision: expectedRevision, command, payload }),
  renderProject: (projectId: string, preset = '1080p_h264') =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/renders`, {
      method: 'POST',
      body: JSON.stringify({ preset }),
    }),
  exportProject: (
    projectId: string,
    format: string,
    preset: string,
    extra?: { color_space?: string; loudness_lufs?: number; burn_subtitles?: boolean; execution_mode?: 'auto' | 'local' | 'worker' },
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/exports`, {
      method: 'POST',
      body: JSON.stringify({ format, preset, ...(extra ?? {}) }),
    }),
  pairingRedeem: (pairingCode: string, workerPublicId: string, nonce: string) =>
    apiFetch<{ worker_token: string; controller_fingerprint: string }>('/api/v1/pairing/redeem', {
      method: 'POST',
      body: JSON.stringify({ pairing_code: pairingCode, worker_public_id: workerPublicId, nonce }),
    }),
  createShotTake: (
    projectId: string,
    shotId: string,
    expectedRevision?: string,
    capability = 'video.generate',
    params: Record<string, unknown> = {},
  ) =>
    apiFetch<{ job: Record<string, unknown>; take_id: string }>(`/api/v1/projects/${projectId}/shots/${shotId}/takes`, {
      method: 'POST',
      body: JSON.stringify({ expected_revision: expectedRevision, capability, params }),
    }),
  listShotTakes: (projectId: string, shotId: string) =>
    apiFetch<{ shot_id: string; selected_take_id?: string | null; items: RealTakeItem[] }>(
      `/api/v1/projects/${projectId}/shots/${shotId}/takes`,
    ),
  generateAllShots: (
    projectId: string,
    payload: { capability?: string; engine?: string; takes_per_shot?: number; skip_generated?: boolean } = {},
  ) =>
    apiFetch<{ project_id: string; queued_count: number; skipped_count: number; jobs: Array<Record<string, unknown>> }>(
      `/api/v1/projects/${projectId}/shots/generate-all`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  aiIdeate: (projectId: string, payload: { prompt?: string; genre?: string; market?: string } = {}) =>
    apiFetch<{ concepts: Array<Record<string, string>>; route_source: string; skill_refs: string[] }>(
      `/api/v1/projects/${projectId}/ai/ideate`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  aiGenerateScript: (projectId: string, payload: Record<string, unknown> = {}) =>
    apiFetch<{ revision: { id: string }; script: Record<string, unknown> }>(
      `/api/v1/projects/${projectId}/ai/generate-script`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  aiGenerateStoryboard: (projectId: string, payload: Record<string, unknown> = {}) =>
    apiFetch<{
      revision: { id: string };
      total_frames: number;
      target_frames: number;
      gpu_pacing?: { gpu_name?: string; vram_gb?: number; max_single_pass_seconds?: number; preferred_shot_seconds?: number; shot_count?: number; summary?: string };
      route_source: string;
      project: ProjectRecord;
    }>(
      `/api/v1/projects/${projectId}/ai/generate-storyboard`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  aiOptimizePrompt: (projectId: string, prompt: string, shotId?: string, targetEngine?: string) =>
    apiFetch<{
      original_prompt: string;
      optimized_prompt: string;
      negative_prompt?: string;
      highlights: string[];
      mode?: string;
      agent_role?: string;
      route_source: string;
    }>(
      `/api/v1/projects/${projectId}/ai/optimize-prompt`,
      {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          shot_id: shotId,
          ...(targetEngine ? { target_engine: targetEngine } : {}),
        }),
      },
    ),
  optimizePrompt: (
    projectId: string,
    payload: string | { prompt: string; shot_id?: string; target_engine?: string },
    shotId?: string,
    targetEngine?: string,
  ) => {
    const body =
      typeof payload === 'string'
        ? { prompt: payload, ...(shotId ? { shot_id: shotId } : {}), ...(targetEngine ? { target_engine: targetEngine } : {}) }
        : payload;
    return apiFetch<{
      original_prompt: string;
      optimized_prompt: string;
      negative_prompt?: string;
      highlights: string[];
      mode?: string;
      agent_role?: string;
      route_source: string;
    }>(`/api/v1/projects/${projectId}/ai/optimize-prompt`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },
  importTimelineOtio: (projectId: string, otioContent: string) =>
    apiFetch<{ revision: { id: string }; timeline: TimelineState; engine: string }>(
      `/api/v1/projects/${projectId}/timeline/import-otio`,
      { method: 'POST', body: JSON.stringify({ otio_content: otioContent }) },
    ),
  exportProjectBackup: (projectId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/backup`),
  restoreProjectBackup: (bundle: Record<string, unknown>) =>
    apiFetch<ProjectRecord>('/api/v1/projects/restore-backup', {
      method: 'POST',
      body: JSON.stringify(bundle),
    }),
  duplicateProject: (projectId: string) =>
    apiFetch<ProjectRecord>(`/api/v1/projects/${projectId}/duplicate`, { method: 'POST', body: '{}' }),
  deleteProject: (projectId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/v1/projects/${projectId}`, { method: 'DELETE' }),
  listAgentSessions: (projectId: string) =>
    apiFetch<{ items: Array<{ id: string; mode: string; message_count: number; messages: unknown[]; created_at: string }> }>(
      `/api/v1/projects/${projectId}/agent/sessions`,
    ),
  getWorkflowRun: (runId: string) => apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}`),
  listProjectRuns: (projectId: string) =>
    apiFetch<{ items: WorkflowRunState[] }>(`/api/v1/projects/${encodeURIComponent(projectId)}/runs`),
  selectShotTake: (projectId: string, shotId: string, takeId: string, expectedRevision?: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/shots/${shotId}/select`, {
      method: 'POST',
      body: JSON.stringify({ take_id: takeId, expected_revision: expectedRevision }),
    }),
  createJob: (
    projectId: string,
    capability: string,
    params: Record<string, unknown> = {},
    assetIds?: string[],
  ) => {
    const cleanAssetIds = (assetIds || []).map((id) => String(id || '').trim()).filter(Boolean);
    return apiFetch<Record<string, unknown>>('/api/v1/jobs', {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        capability,
        params,
        ...(cleanAssetIds.length > 0 ? { asset_ids: cleanAssetIds } : {}),
      }),
    });
  },
  listJobs: (projectId?: string) =>
    apiFetch<{ items: Array<Record<string, unknown>> }>(
      `/api/v1/jobs${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
    ),
  cancelJob: (jobId: string, reason = 'creator_cancelled') =>
    apiFetch<Record<string, unknown>>(`/api/v1/jobs/${jobId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  retryJob: (jobId: string, reason = 'creator_retry') =>
    apiFetch<Record<string, unknown>>(`/api/v1/jobs/${jobId}/retry`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  createAgentSession: (projectId: string, mode = 'assisted') =>
    apiFetch<{ id: string; project_id: string; messages: unknown[] }>('/api/v1/agent/sessions', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, mode }),
    }),
  sendAgentMessage: (sessionId: string, text: string, planningDepth: 'normal' | 'deep' = 'normal') =>
    apiFetch<{ message: Record<string, unknown>; plan_id: string; plan_proposals: unknown[]; critic_warnings?: string[] }>(
      `/api/v1/agent/sessions/${sessionId}/messages`,
      { method: 'POST', body: JSON.stringify({ text, planning_depth: planningDepth }) },
    ),
  previewAgentPlan: (planId: string, optionId: string, expectedRevision?: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/agent/plans/${planId}/preview`, {
      method: 'POST',
      body: JSON.stringify({ option_id: optionId, expected_revision: expectedRevision }),
    }),
  applyAgentPlan: (planId: string, optionId: string, expectedRevision?: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/agent/plans/${planId}/apply`, {
      method: 'POST',
      body: JSON.stringify({ expected_revision: expectedRevision, approval_id: `appr-${Date.now()}`, option_id: optionId }),
    }),
  rejectAgentPlan: (planId: string, reason?: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/agent/plans/${encodeURIComponent(planId)}/reject`, {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    }),
  listWorkflows: () => apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v1/workflows'),
  listDagPresetTemplates: () => apiFetch<{ items: Array<Record<string, unknown>>; total: number }>('/api/v1/workflows/templates'),
  createWorkflow: (payload: { name?: string; description?: string; schema: Record<string, unknown> }) =>
    apiFetch<Record<string, unknown>>('/api/v1/workflows', {
      method: 'POST',
      body: JSON.stringify({ schema: { ...payload.schema, name: payload.name || payload.schema.name }, version: '3.1.0' }),
    }),
  updateWorkflow: (workflowId: string, payload: { name?: string; description?: string; schema?: Record<string, unknown> }) =>
    apiFetch<Record<string, unknown>>(`/api/v1/workflows/${workflowId}`, {
      method: 'PATCH',
      body: JSON.stringify({ schema: { ...(payload.schema || {}), name: payload.name }, version: '3.1.0' }),
    }),
  compileNlWorkflow: (prompt: string, _projectId?: string) =>
    apiFetch<{ id: string; name?: string; schema: Record<string, unknown>; route_source?: string }>('/api/v1/workflows/from-prompt', {
      method: 'POST',
      body: JSON.stringify({ prompt, version: '3.1.0' }),
    }),
  startCustomWorkflowRun: (workflowId: string, projectId: string, inputs: Record<string, unknown> = {}) =>
    apiFetch<WorkflowRunState>(`/api/v1/workflows/${workflowId}/runs`, {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, version: '3.1.0', inputs }),
    }),
  listWorkflowTriggers: async (workflowId: string) => {
    const res = await apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v1/workflows/triggers');
    return { items: (res.items || []).filter((t) => !workflowId || t.workflow_id === workflowId) };
  },
  createWorkflowTrigger: (
    workflowId: string,
    payload: { project_id: string; trigger_type: 'cron' | 'file_watch'; config: Record<string, unknown>; enabled?: boolean },
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v1/workflows/${workflowId}/triggers`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pollWorkflowTriggers: () => apiFetch<{ fired_count: number; runs: Array<Record<string, unknown>> }>('/api/v1/workflows/triggers/poll', { method: 'POST', body: '{}' }),
  checkProjectConsistency: (projectId: string, threshold = 0.55, autoFix = false) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/consistency/check`, {
      method: 'POST',
      body: JSON.stringify({ threshold, auto_fix: autoFix }),
    }),
  trainCharacterLora: (characterId: string, steps = 500) =>
    apiFetch<Record<string, unknown>>(`/api/v1/characters/${characterId}/train-lora`, {
      method: 'POST',
      body: JSON.stringify({ steps }),
    }),
  startWorkflowRun: (projectId: string) =>
    apiFetch<WorkflowRunState>('/api/v1/workflows/auto-film-v1/runs', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, version: '1.0.0' }),
    }),
  pauseRun: (runId: string) => apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/pause`, { method: 'POST', body: '{}' }),
  resumeRun: (runId: string) => apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/resume`, { method: 'POST', body: '{}' }),
  cancelRun: (runId: string) => apiFetch<WorkflowRunState>(`/api/v1/runs/${encodeURIComponent(runId)}/cancel`, { method: 'POST', body: '{}' }),
  approveRun: (runId: string, stepId: string, decision: string) =>
    apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ step_id: stepId, decision }),
    }),
  listAssets: (
    projectId?: string,
    opts?: { query?: string; tag?: string; collection?: string; mime_prefix?: string; favorite?: boolean },
  ) => {
    const sp = new URLSearchParams();
    if (projectId) sp.set('project_id', projectId);
    if (opts?.query) sp.set('query', opts.query);
    if (opts?.tag) sp.set('tag', opts.tag);
    if (opts?.collection) sp.set('collection', opts.collection);
    if (opts?.mime_prefix) sp.set('mime_prefix', opts.mime_prefix);
    if (opts?.favorite !== undefined) sp.set('favorite', String(opts.favorite));
    const qs = sp.toString();
    return apiFetch<{ items: Array<Record<string, unknown>> }>(`/api/v1/assets${qs ? `?${qs}` : ''}`);
  },
  uploadAssetFile: async (file: File, projectId?: string, onProgress?: (pct: number) => void) => {
    const buf = await file.arrayBuffer();
    const sha256 = await sha256Hex(buf);
    const init = await apiFetch<{ upload_id: string; chunk_size?: number }>('/api/v1/assets/uploads', {
      method: 'POST',
      body: JSON.stringify({
        sha256,
        size: buf.byteLength,
        media_type: file.type || 'application/octet-stream',
        filename: file.name,
      }),
    });
    const chunkSize = Math.max(1024 * 1024, Number(init.chunk_size) || 4 * 1024 * 1024);
    const totalChunks = Math.max(1, Math.ceil(buf.byteLength / chunkSize));
    for (let idx = 0; idx < totalChunks; idx += 1) {
      const slice = buf.slice(idx * chunkSize, Math.min(buf.byteLength, (idx + 1) * chunkSize));
      const chunkSha = await sha256Hex(slice);
      let ok = false;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const put = await fetch(`/api/v1/assets/uploads/${init.upload_id}/chunks/${idx}`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'x-chunk-sha256': chunkSha, 'X-Narralume-Csrf': '1' },
          body: slice,
        });
        if (put.ok) {
          ok = true;
          break;
        }
      }
      if (!ok) throw new Error(`Upload chunk ${idx} failed`);
      onProgress?.(Math.round(((idx + 1) / totalChunks) * 95));
    }
    const committed = await apiFetch<Record<string, unknown>>(`/api/v1/assets/uploads/${init.upload_id}/commit`, {
      method: 'POST',
      body: JSON.stringify({ sha256, project_id: projectId }),
    });
    onProgress?.(100);
    return committed;
  },
  patchAsset: (
    assetId: string,
    payload: { original_name?: string; tags?: string[]; collection?: string; favorite?: boolean; notes?: string },
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v1/assets/${assetId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  batchAssets: (payload: {
    asset_ids: string[];
    action: 'tag' | 'move_collection' | 'favorite' | 'copy_to_project' | 'delete';
    tags?: string[];
    collection?: string;
    favorite?: boolean;
    target_project_id?: string;
  }) =>
    apiFetch<{ action: string; affected_count: number; affected_ids: string[]; created_copies: Array<Record<string, unknown>> }>(
      '/api/v1/assets/batch',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  autoTagAsset: (assetId: string) =>
    apiFetch<{ asset: Record<string, unknown>; classification: Record<string, unknown> }>(`/api/v1/assets/${assetId}/auto-tag`, {
      method: 'POST',
      body: '{}',
    }),
  listAssetDuplicates: (projectId?: string) =>
    apiFetch<{ duplicate_groups: Array<Record<string, unknown>>; total_groups: number }>(
      `/api/v1/assets/duplicates${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
    ),
  searchAssetsSemantic: (query: string, projectId?: string, opts?: { kind?: string; top_k?: number }) => {
    const sp = new URLSearchParams();
    sp.set('query', query);
    sp.set('kind', opts?.kind ?? 'asset');
    if (opts?.top_k) sp.set('top_k', String(opts.top_k));
    if (projectId) sp.set('project_id', projectId);
    return apiFetch<{
      query: string;
      results: Array<{
        id: string;
        kind?: string;
        score?: number;
        text?: string;
        engine?: string;
        asset_id?: string;
        metadata?: { asset_id?: string; project_id?: string; [key: string]: unknown };
        meta?: { asset_id?: string; project_id?: string; [key: string]: unknown };
        [key: string]: unknown;
      }>;
      backend?: Record<string, unknown>;
    }>(`/api/v1/assets/search?${sp.toString()}`);
  },
  searchAssetMentions: (projectId?: string, q = '') => {
    const sp = new URLSearchParams();
    if (projectId) sp.set('project_id', projectId);
    if (q) sp.set('q', q);
    return apiFetch<{ items: Array<Record<string, unknown>>; total: number }>(`/api/v1/assets/mentions?${sp.toString()}`);
  },
  listReferencePacks: (projectId?: string, packType?: string) => {
    const sp = new URLSearchParams();
    if (projectId) sp.set('project_id', projectId);
    if (packType) sp.set('pack_type', packType);
    const qs = sp.toString();
    return apiFetch<{ items: Array<Record<string, unknown>>; total: number }>(`/api/v1/reference-packs${qs ? `?${qs}` : ''}`);
  },
  createReferencePack: (payload: {
    project_id?: string;
    pack_type: 'character' | 'product' | 'scene' | 'style';
    name: string;
    description?: string;
    ref_asset_ids?: string[];
    ref_weights?: Record<string, number>;
    attributes?: Record<string, unknown>;
    shot_states?: Array<Record<string, unknown>>;
  }) =>
    apiFetch<Record<string, unknown>>('/api/v1/reference-packs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateReferencePack: (packId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/reference-packs/${packId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteReferencePack: (packId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/v1/reference-packs/${packId}`, { method: 'DELETE' }),
  updateProjectInstructions: (projectId: string, creativeInstructions: string, expectedRevision?: string, styleBibleNotes?: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/instructions`, {
      method: 'PATCH',
      body: JSON.stringify({
        creative_instructions: creativeInstructions,
        style_bible_notes: styleBibleNotes,
        expected_revision: expectedRevision,
      }),
    }),
  setProjectCover: (projectId: string, assetId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/cover`, {
      method: 'PATCH',
      body: JSON.stringify({ asset_id: assetId }),
    }),
  getStorageQuota: () => apiFetch<Record<string, unknown>>('/api/v1/storage/quota'),
  runStorageGc: (dryRun = true) =>
    apiFetch<Record<string, unknown>>('/api/v1/storage/gc', {
      method: 'POST',
      body: JSON.stringify({ dry_run: dryRun }),
    }),
  deleteAgentSession: (sessionId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/v1/agent/sessions/${sessionId}`, { method: 'DELETE' }),
  agentAutoOrganize: (projectId: string) =>
    apiFetch<{ organized_count: number; collections: Record<string, number> }>(`/api/v1/projects/${projectId}/agent/auto-organize`, {
      method: 'POST',
      body: '{}',
    }),
  getAgentAuditLog: (projectId: string, limit = 60) =>
    apiFetch<{ items: Array<Record<string, unknown>>; total: number }>(
      `/api/v1/projects/${projectId}/agent/audit-log?limit=${limit}`,
    ),
  studioGenerateImages: (projectId: string, payload: Record<string, unknown>) =>
    apiFetch<{ project_id: string; queued_count: number; resolved_refs: string[]; jobs: Array<Record<string, unknown>> }>(
      `/api/v1/projects/${projectId}/images/generate`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  studioEditImage: (projectId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/images/edit`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  studioGenerateVideos: (projectId: string, payload: Record<string, unknown>) =>
    apiFetch<{ project_id: string; engine: string; queued_count: number; jobs: Array<Record<string, unknown>> }>(
      `/api/v1/projects/${projectId}/videos/generate`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  studioEditVideo: (projectId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/videos/edit`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listCreationPresets: (projectId: string) =>
    apiFetch<{ items: Array<{ id: string; name: string; kind: string; config: Record<string, unknown> }>; total: number }>(
      `/api/v1/projects/${projectId}/presets`,
    ),
  saveCreationPreset: (projectId: string, payload: { name: string; kind: 'image' | 'video'; config: Record<string, unknown> }) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/presets`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  extractVideoFrame: (projectId: string, assetId: string, timestampS: number) =>
    apiFetch<{ asset_id: string; preview_url: string; timestamp_s: number }>(
      `/api/v1/projects/${projectId}/assets/${assetId}/extract-frame`,
      { method: 'POST', body: JSON.stringify({ timestamp_s: timestampS }) },
    ),
  listMediaEditSessions: (projectId: string) =>
    apiFetch<{ items: Array<Record<string, unknown>>; total: number }>(`/api/v1/projects/${projectId}/media-sessions`),
  submitMediaEditTurn: (projectId: string, payload: { shot_id?: string; [key: string]: unknown }) =>
    apiFetch<{ session: Record<string, unknown>; turn: Record<string, unknown>; dispatch: Record<string, unknown> }>(
      `/api/v1/projects/${projectId}/media-sessions/turn`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  extractControlSignal: (projectId: string, sourceAssetId: string, signalType: 'canny_edge' | 'depth_proxy' | 'pose_silhouette') =>
    apiFetch<{ asset_id: string; preview_url: string; meta: Record<string, unknown> }>(
      `/api/v1/projects/${projectId}/control-signals/extract`,
      { method: 'POST', body: JSON.stringify({ source_asset_id: sourceAssetId, signal_type: signalType }) },
    ),
  compareVideosMotion: (projectId: string, videoAssetIds: string[]) =>
    apiFetch<{ project_id: string; recommended_asset_id: string | null; candidates: Array<Record<string, unknown>> }>(
      `/api/v1/projects/${projectId}/qc/motion-compare`,
      { method: 'POST', body: JSON.stringify({ video_asset_ids: videoAssetIds }) },
    ),
  listBrandKits: (projectId: string) =>
    apiFetch<{ items: Array<Record<string, unknown>>; total: number }>(`/api/v1/projects/${projectId}/brand-kits`),
  createBrandKit: (projectId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/brand-kits`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateBrandKit: (kitId: string, body: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/brand-kits/${encodeURIComponent(kitId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  deleteBrandKit: (kitId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/v1/brand-kits/${kitId}`, { method: 'DELETE' }),
  listMotionTemplates: () =>
    apiFetch<{ items: Array<Record<string, unknown>>; total: number }>('/api/v1/motion-templates'),
  createMotionTemplate: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v1/motion-templates', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  renderBrandOverlay: (projectId: string, payload: Record<string, unknown>) =>
    apiFetch<{ asset_id: string; kind: string; preview_url: string; mounted_clip: Record<string, unknown> | null; timeline: TimelineState }>(
      `/api/v1/projects/${projectId}/brand-overlays/render`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  saveRevisionAsProject: (projectId: string, revisionId: string, title?: string) =>
    apiFetch<ProjectRecord>(
      `/api/v1/projects/${projectId}/revisions/${revisionId}/save-as${title ? `?title=${encodeURIComponent(title)}` : ''}`,
      { method: 'POST', body: '{}' },
    ),
  compareRevisions: (projectId: string, revA: string, revB: string) =>
    apiFetch<Record<string, unknown>>(
      `/api/v1/projects/${projectId}/revisions/compare?rev_a=${encodeURIComponent(revA)}&rev_b=${encodeURIComponent(revB)}`,
    ),
  rerunJob: (jobId: string, payload: { override_seed?: number; override_params?: Record<string, unknown> } = {}) =>
    apiFetch<Record<string, unknown>>(`/api/v1/jobs/${jobId}/rerun`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateJobPriority: (jobId: string, priority: number) =>
    apiFetch<{ job_id: string; priority: number; state: string }>(`/api/v1/jobs/${jobId}/priority`, {
      method: 'PATCH',
      body: JSON.stringify({ priority }),
    }),
  getProjectLineage: (projectId: string) =>
    apiFetch<{ project_id: string; nodes: Array<Record<string, unknown>>; edges: Array<Record<string, unknown>>; counts: Record<string, number> }>(
      `/api/v1/projects/${projectId}/lineage`,
    ),
  exportSmartReframe: (projectId: string, assetId: string, targetAspect = '9:16', smartTrack = true) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/exports/reframe`, {
      method: 'POST',
      body: JSON.stringify({ asset_id: assetId, target_aspect: targetAspect, smart_track: smartTrack }),
    }),
  exportAudioOnly: (
    projectId: string,
    assetId: string,
    format: 'wav' | 'mp3' = 'wav',
    extra?: { loudness_lufs?: number; mix_timeline?: boolean },
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/exports/audio-only`, {
      method: 'POST',
      body: JSON.stringify({ asset_id: assetId, format, ...(extra ?? {}) }),
    }),
  exportBatchMultiFormat: (
    projectId: string,
    versionTag = 'v1',
    extra?: {
      burn_subtitles?: boolean;
      color_space?: string;
      loudness_lufs?: number;
      delivery_prefix?: string;
      targets?: Array<Record<string, unknown>>;
    },
  ) =>
    apiFetch<{ project_id: string; version_tag: string; deliverables: Array<Record<string, unknown>> }>(
      `/api/v1/projects/${projectId}/exports/batch`,
      { method: 'POST', body: JSON.stringify({ version_tag: versionTag, ...(extra ?? {}) }) },
    ),
  listCustomModels: () => apiFetch<{ items: Array<Record<string, unknown>>; total: number }>('/api/v1/models/custom'),
  saveCustomModel: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v1/models/custom', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteCustomModel: (modelId: string) =>
    apiFetch<{ deleted: boolean }>(`/api/v1/models/custom/${encodeURIComponent(modelId)}`, { method: 'DELETE' }),
  rollbackCustomModel: (modelId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/models/custom/${encodeURIComponent(modelId)}/rollback`, {
      method: 'POST',
      body: '{}',
    }),
  matchModelsHardware: () => apiFetch<{ workers_matched: number; recommendations: Array<Record<string, unknown>> }>('/api/v1/models/hardware-match'),
  listBenchmarks: () =>
    apiFetch<{ benchmarks: Array<Record<string, unknown>>; job_duration_summary: Record<string, { count: number; avg_s: number; min_s: number; max_s: number }> }>(
      '/api/v1/analytics/benchmarks',
    ),
  getSystemDiagnostics: () => apiFetch<Record<string, unknown>>('/api/v1/system/diagnostics'),
  createPortableBackup: () =>
    apiFetch<{ backup_path: string; checksum_sha256: string; roundtrip_verified: boolean; counts: Record<string, number> }>(
      '/api/v1/system/portable-backup',
      { method: 'POST', body: '{}' },
    ),
  modifyWorkflowNl: (workflowId: string, instruction: string) =>
    apiFetch<{ id: string; version: string; digest: string; changes: string[]; schema: Record<string, unknown> }>(
      `/api/v1/workflows/${workflowId}/modify-nl`,
      { method: 'POST', body: JSON.stringify({ instruction }) },
    ),
  exportWorkflowBundle: (workflowId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/workflows/${workflowId}/export-bundle`),
  patchAdaptation: (
    adaptationId: string,
    payload: { scene_index?: number; scene_patch?: Record<string, unknown>; scenes?: Array<Record<string, unknown>>; logline?: string; cta?: string },
  ) =>
    apiFetch<{
      adaptation_id: string;
      revision: number;
      script: Record<string, unknown>;
      qa_state: string;
      originality_similarity?: Record<string, unknown>;
      anti_reskin_audit?: Record<string, unknown>;
    }>(`/api/v1/adaptations/${adaptationId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  listModelDownloads: () => apiFetch<{ items: Array<Record<string, unknown>>; total: number }>('/api/v1/models/downloads'),
  startModelDownload: (payload: { model_id: string; url: string; filename: string; expected_sha256?: string; target_subdir?: string }) =>
    apiFetch<Record<string, unknown>>('/api/v1/models/downloads/start', { method: 'POST', body: JSON.stringify(payload) }),
  pauseModelDownload: (downloadId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/models/downloads/${downloadId}/pause`, { method: 'POST', body: '{}' }),
  getModelCacheStatus: () => apiFetch<Record<string, unknown>>('/api/v1/models/cache-status'),
  controlModelVram: (payload: { action: string; comfy_url?: string; pin_shared_components?: boolean; eviction_policy?: string; max_cached_models?: number }) =>
    apiFetch<Record<string, unknown>>('/api/v1/models/vram-control', { method: 'POST', body: JSON.stringify(payload) }),
  listUnattendedBatches: () => apiFetch<{ items: Array<Record<string, unknown>>; total: number }>('/api/v1/queues/unattended-batch'),
  createUnattendedBatch: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v1/queues/unattended-batch', { method: 'POST', body: JSON.stringify(payload) }),
  directorUnderstandMedia: (projectId: string, assetId: string, question?: string) =>
    apiFetch<{ asset_id: string; summary: string; classification: Record<string, unknown> }>(
      `/api/v1/projects/${projectId}/agent/understand-media`,
      { method: 'POST', body: JSON.stringify({ asset_id: assetId, question }) },
    ),
  directorBatchCreate: (projectId: string, prompts: string[], kind = 'image.generate') =>
    apiFetch<{ project_id: string; queued_count: number; jobs: Array<Record<string, unknown>> }>(
      `/api/v1/projects/${projectId}/agent/batch-create`,
      { method: 'POST', body: JSON.stringify({ prompts, kind }) },
    ),
  createCompoundClip: (projectId: string, name: string, clipIds: string[]) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/timeline/compound-clip`, {
      method: 'POST',
      body: JSON.stringify({ name, clip_ids: clipIds }),
    }),
  listProjectLuts: (projectId: string) =>
    apiFetch<{ items: Array<Record<string, unknown>>; total: number }>(`/api/v1/projects/${encodeURIComponent(projectId)}/luts`),
  createProjectLut: (projectId: string, name: string, preset: string, cubeContent?: string) =>
    apiFetch<{ lut: Record<string, unknown>; applied: boolean }>(`/api/v1/projects/${projectId}/luts`, {
      method: 'POST',
      body: JSON.stringify({ name, preset, cube_content: cubeContent, apply_to_timeline: true }),
    }),
  updateColorSpace: (projectId: string, outputSpace: string, workingSpace = 'ACEScg', transferFunction = 'bt709') =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/timeline/color-space`, {
      method: 'PATCH',
      body: JSON.stringify({ working_space: workingSpace, output_space: outputSpace, transfer_function: transferFunction }),
    }),
  exportFontBundle: (projectId: string) =>
    apiFetch<{ asset_id: string; download_url: string; bytes: number; bundled_fonts: string[] }>(
      `/api/v1/projects/${projectId}/exports/font-bundle`,
      { method: 'POST', body: '{}' },
    ),
  patchShotMetadata: (projectId: string, shotId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/shots/${shotId}/metadata`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  getSystemAutostart: () => apiFetch<Record<string, unknown>>('/api/v1/system/autostart'),
  setSystemAutostart: (enabled: boolean, preserveConfig = true, applyRegistry = false) =>
    apiFetch<Record<string, unknown>>('/api/v1/system/autostart', {
      method: 'POST',
      body: JSON.stringify({ enabled, preserve_config_on_uninstall: preserveConfig, apply_registry: applyRegistry }),
    }),
  getSystemSecurity: () => apiFetch<Record<string, unknown>>('/api/v1/system/security'),
  updateSystemSecurity: (payload: { lan_enabled?: boolean; lan_session_required?: boolean; csrf_guard_enabled?: boolean; test_secret?: string }) =>
    apiFetch<Record<string, unknown>>('/api/v1/system/security', { method: 'PATCH', body: JSON.stringify(payload) }),
  getLanSessionMe: () =>
    apiFetch<{ authenticated: boolean; role: string; can_write: boolean }>('/api/v1/lan-sessions/me'),
  listLanSessions: () =>
    apiFetch<{ items: Array<{ id: string; label: string; role: string; device_hint: string; expires_at: string; created_at: string; revoked: boolean }>; total: number }>('/api/v1/lan-sessions'),
  createLanSession: (payload: { label?: string; role?: 'owner' | 'viewer'; ttl_hours?: number; device_hint?: string }) =>
    apiFetch<{ id: string; label: string; role: string; token: string; expires_at: string }>('/api/v1/lan-sessions', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  exchangeLanSession: (token: string) =>
    apiFetch<{
      authenticated?: boolean;
      ok?: boolean;
      session_id?: string;
      label?: string;
      role?: string;
      can_write?: boolean;
      expires_at?: string;
    }>('/api/v1/lan-sessions/exchange', {
      method: 'POST',
      body: JSON.stringify({ token }),
    }),
  revokeLanSession: (sessionId: string) =>
    apiFetch<{ revoked: boolean; id: string }>(`/api/v1/lan-sessions/${encodeURIComponent(sessionId)}`, {
      method: 'DELETE',
    }),
  logoutLanSession: () =>
    apiFetch<{ authenticated?: boolean; ok?: boolean; logged_out?: boolean }>('/api/v1/lan-sessions/logout', { method: 'POST', body: '{}' }),
  checkSystemUpdates: () => apiFetch<Record<string, unknown>>('/api/v1/system/updates'),
  listSystemComponents: () => apiFetch<{ items: Array<Record<string, unknown>>; total: number }>('/api/v1/system/components'),
  getSharedStorageConfig: () => apiFetch<Record<string, unknown>>('/api/v1/storage/shared-config'),
  updateSharedStorageConfig: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v1/storage/shared-config', { method: 'POST', body: JSON.stringify(payload) }),
  setShotHumanLock: (projectId: string, shotId: string, nonAutoRedo: boolean) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/shots/${shotId}/human-lock`, {
      method: 'PATCH',
      body: JSON.stringify({ non_auto_redo: nonAutoRedo }),
    }),
  planChapters: (projectId: string, maxChapterSeconds = 60) =>
    apiFetch<{ project_id: string; total_chapters: number; total_seconds: number; chapters: Array<Record<string, unknown>> }>(
      `/api/v1/projects/${projectId}/chapters/plan`,
      { method: 'POST', body: JSON.stringify({ max_chapter_seconds: maxChapterSeconds }) },
    ),
  renderMergeChapters: (projectId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/chapters/render-merge`, { method: 'POST', body: '{}' }),
  autoSelectBestTake: (projectId: string, shotId: string) =>
    apiFetch<{ shot_id: string; duplicates_removed: number; selected_take_id: string | null; rationale: string; rankings: Array<Record<string, unknown>> }>(
      `/api/v1/projects/${projectId}/shots/${shotId}/auto-select-take`,
      { method: 'POST', body: '{}' },
    ),
  autoRemediateProject: (projectId: string, threshold = 0.55) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/auto-remediate?threshold=${threshold}`, { method: 'POST', body: '{}' }),
  getAutomationPolicies: () => apiFetch<Record<string, unknown>>('/api/v1/automation/policies'),
  updateAutomationPolicies: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v1/automation/policies', { method: 'PATCH', body: JSON.stringify(payload) }),
  getStyleBible: (projectId: string) => apiFetch<{ project_id: string; style_bible: Record<string, unknown> }>(`/api/v1/projects/${projectId}/style-bible`),
  updateStyleBible: (projectId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/style-bible`, { method: 'PATCH', body: JSON.stringify(payload) }),
  listGpuQualifications: () => apiFetch<{ items: Array<Record<string, unknown>>; total: number }>('/api/v1/cluster/qualifications'),
  approveGpuQualification: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v1/cluster/qualifications', { method: 'POST', body: JSON.stringify(payload) }),
  verifyCognition: (projectId: string, subject: string, content: Record<string, unknown>) =>
    apiFetch<{ role: string; subject: string; verdict: string; findings: Array<Record<string, string>> }>('/api/v1/cognition/verify', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, subject, content }),
    }),
  getTopicSuggestions: (market = 'US') =>
    apiFetch<{ market: string; evidence_count: number; suggestions: Array<Record<string, unknown>>; notice?: string }>(
      `/api/v1/trends/topic-suggestions?market=${encodeURIComponent(market)}`,
    ),
  getPrivacyAudit: () => apiFetch<Record<string, unknown>>('/api/v1/system/privacy-audit'),
  createAssetProxy: (assetId: string, preset = '720p_h264') =>
    apiFetch<Record<string, unknown>>(`/api/v1/assets/${assetId}/proxy`, {
      method: 'POST',
      body: JSON.stringify({ preset }),
    }),
  listSeries: () => apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v1/series'),
  createSeries: (payload: { title: string; logline: string; genre?: string }) =>
    apiFetch<Record<string, unknown>>('/api/v1/series', { method: 'POST', body: JSON.stringify(payload) }),
  listCharacters: (projectId?: string) =>
    apiFetch<{ items: Array<Record<string, unknown>> }>(
      `/api/v1/characters${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
    ),
  createCharacter: (payload: {
    project_id?: string;
    series_id?: string;
    name: string;
    role: string;
    appearance: string;
    costume: string;
    ref_asset_ids?: string[];
  }) =>
    apiFetch<Record<string, unknown>>('/api/v1/characters', { method: 'POST', body: JSON.stringify(payload) }),
  updateCharacter: (charId: string, body: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/characters/${encodeURIComponent(charId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  getCluster: () => apiFetch<Record<string, unknown>>('/api/v1/cluster'),
  getClusterPools: () => apiFetch<Record<string, unknown>>('/api/v3/cluster/pools'),
  getClusterPolicy: () => apiFetch<Record<string, unknown>>('/api/v3/cluster/policies/current'),
  previewClusterPolicy: (change: Record<string, unknown>, policyRevision = 1) =>
    apiFetch<{
      preview_id: string;
      impact: Record<string, unknown>;
      violations: string[];
      required_approval: string;
      [key: string]: unknown;
    }>('/api/v3/cluster/policies/preview', {
      method: 'POST',
      body: JSON.stringify({ policy_revision: policyRevision, change }),
    }),
  applyClusterPolicy: (previewId: string, operatorApproval = true, expectedRevision = 1) =>
    apiFetch<{ new_revision: number; queued_or_denied: string }>('/api/v3/cluster/policies/apply', {
      method: 'POST',
      body: JSON.stringify({
        preview_id: previewId,
        operator_approval: operatorApproval,
        expected_revision: expectedRevision,
      }),
    }),
  listModels: () => apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v1/models'),
  getProviders: () => apiFetch<Record<string, unknown>>('/api/v3/providers'),
  connectProvider: (providerId: string, consentScope: string[]) =>
    apiFetch<Record<string, unknown>>('/api/v3/providers/connect', {
      method: 'POST',
      body: JSON.stringify({ provider_id: providerId, official_flow_id: 'official_cli', consent_scope: consentScope }),
    }),
  disconnectProvider: (connectionId: string) =>
    apiFetch<Record<string, unknown>>('/api/v3/providers/disconnect', {
      method: 'POST',
      body: JSON.stringify({ connection_id: connectionId, drain_or_cancel: 'drain' }),
    }),
  createCognitionTask: (projectId: string, role: string, schemaId = 'Script', prompt = '') =>
    apiFetch<Record<string, unknown>>('/api/v3/cognition/tasks', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, role, schema_id: schemaId, prompt }),
    }),
  cognitionHandoff: (
    taskId: string,
    action: 'export' | 'import',
    payload?: Record<string, unknown>,
    handoffId?: string,
    expectedSchema?: string,
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v3/cognition/tasks/${taskId}/handoff`, {
      method: 'POST',
      body: JSON.stringify({ action, payload, handoff_id: handoffId, expected_schema: expectedSchema }),
    }),
  getCognitionRoleRouting: () =>
    apiFetch<{ routing: Record<string, string>; allowed_values: string[] }>('/api/v3/cognition/role-routing'),
  patchCognitionRoleRouting: (routing: Record<string, string>) =>
    apiFetch<{ routing: Record<string, string>; updated_keys: string[] }>('/api/v3/cognition/role-routing', {
      method: 'PATCH',
      body: JSON.stringify({ routing }),
    }),
  listSpecialistAgents: () =>
    apiFetch<{ items: Array<Record<string, unknown>>; total: number; departments?: Record<string, string> }>('/api/v3/agents'),
  createSpecialistAgent: (body: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v3/agents', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteSpecialistAgent: (role: string) =>
    apiFetch<{ deleted: boolean; role: string }>(`/api/v3/agents/${encodeURIComponent(role)}`, {
      method: 'DELETE',
    }),
  patchSpecialistAgent: (role: string, body: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v3/agents/${role}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  addSpecialistAgentSkill: (role: string, name: string, content: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/agents/${role}/skills`, {
      method: 'POST',
      body: JSON.stringify({ name, content }),
    }),
  deleteSpecialistAgentSkill: (role: string, skillName: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/agents/${role}/skills/${encodeURIComponent(skillName)}`, {
      method: 'DELETE',
    }),
  resetSpecialistAgent: (role: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/agents/${role}/reset`, { method: 'POST' }),
  testRunSpecialistAgent: (role: string, samplePrompt = '请验证本岗位工作流与技能装载') =>
    apiFetch<Record<string, unknown>>(`/api/v3/agents/${role}/test-run`, {
      method: 'POST',
      body: JSON.stringify({ sample_prompt: samplePrompt }),
    }),
  workstationAssistAgent: (
    payload: {
      role: string;
      station: string;
      prompt: string;
      project_id?: string;
      series_id?: string;
      context?: Record<string, unknown>;
    },
    opts?: { signal?: AbortSignal },
  ) =>
    apiFetch<{
      ok: boolean;
      agent_role: string;
      agent_title: string;
      department?: string;
      provider_id?: string | null;
      model?: string | null;
      mode: 'live_llm' | 'local_template_fallback';
      summary: string;
      suggestions: string[];
      structured_data: Record<string, unknown>;
      handoff_hint?: string | null;
    }>('/api/v3/agents/workstation-assist', {
      method: 'POST',
      body: JSON.stringify(payload),
      ...(opts?.signal ? { signal: opts.signal } : {}),
    }),
  deleteSeries: (seriesId: string) =>
    apiFetch<{ deleted: boolean; series_id: string }>(`/api/v1/series/${encodeURIComponent(seriesId)}`, {
      method: 'DELETE',
    }),
  listTrendCandidates: (market?: string, opts?: { sort?: string; date_range?: string; platform?: string }) => {
    const sp = new URLSearchParams();
    if (market) sp.set('market', market);
    if (opts?.sort) sp.set('sort', opts.sort);
    if (opts?.date_range) sp.set('date_range', opts.date_range);
    if (opts?.platform) sp.set('platform', opts.platform);
    const qs = sp.toString();
    return apiFetch<Record<string, unknown>>(`/api/v3/trends/candidates${qs ? `?${qs}` : ''}`);
  },
  getTrendCohorts: (market?: string) =>
    apiFetch<Record<string, unknown>>(
      `/api/v3/trends/cohorts${market ? `?filters=${encodeURIComponent(JSON.stringify({ market }))}` : ''}`,
    ),
  getTrendAnalytics: (metric = 'views') =>
    apiFetch<Record<string, unknown>>(`/api/v3/trends/analytics?metric=${encodeURIComponent(metric)}`),
  getTrendBudget: () =>
    apiFetch<{ enabled: boolean; providers: string[]; monthly_budget_usd: number; spent_usd_this_month: number }>('/api/v3/trends/budget'),
  updateTrendBudget: (payload: { enabled: boolean; providers: string[]; monthly_budget_usd: number }) =>
    apiFetch<Record<string, unknown>>('/api/v3/trends/budget', { method: 'PATCH', body: JSON.stringify(payload) }),
  createTrendSnapshot: (candidateId: string, metrics: Record<string, unknown>, sourceReceipt = 'manual_creator_refresh') =>
    apiFetch<Record<string, unknown>>('/api/v3/trends/snapshots', {
      method: 'POST',
      body: JSON.stringify({ candidate_id: candidateId, observed_at: new Date().toISOString(), metrics, source_receipt: sourceReceipt }),
    }),
  getTrendCollectorOptions: () =>
    apiFetch<{
      niches: Array<{ id: string; label: string; description: string; preferred_platforms: string[]; category: string }>;
      platforms: Array<{ id: string; label: string; source_kind: string }>;
      noise_filter_defaults: { exclude_general_news_by_default: boolean; exclude_keywords_count: number; sample_excluded: string[] };
    }>('/api/v3/trends/collector-options'),
  collectLiveTrends: (
    market = 'US',
    limit = 16,
    opts?: {
      niche?: string;
      keywords?: string;
      platforms?: string[];
      include_news_search?: boolean;
      min_views?: number;
      min_duration_s?: number;
      max_duration_s?: number;
      exclude_keywords?: string[];
      exclude_noise?: boolean;
      preview_only?: boolean;
    },
  ) =>
    apiFetch<{
      import_id?: string;
      preview_only?: boolean;
      collected_count: number;
      filtered_out_count?: number;
      dropped_summary?: Record<string, number>;
      preview_rows?: Array<Record<string, unknown>>;
      sources_tried: string[];
      errors: Array<{ url: string; error: string }>;
    }>('/api/v3/trends/collect', {
      method: 'POST',
      body: JSON.stringify({ market, limit, ...(opts || {}) }),
    }),
  cleanupTrendNoise: (payload?: { market?: string; extra_exclude_keywords?: string[]; remove_google_news?: boolean }) =>
    apiFetch<{ cleaned_count: number; cleaned_ids: string[] }>('/api/v3/trends/candidates/cleanup-noise', {
      method: 'POST',
      body: JSON.stringify(payload || { remove_google_news: true }),
    }),
  importTrends: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v3/trends/imports', { method: 'POST', body: JSON.stringify(payload) }),
  commitTrendImport: (importId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/trends/imports/${importId}/commit`, {
      method: 'POST',
      body: JSON.stringify({ expected_revision: 1 }),
    }),
  setCandidateDisposition: (candidateId: string, action: 'save' | 'exclude' | 'merge') =>
    apiFetch<Record<string, unknown>>(`/api/v3/trends/candidates/${candidateId}/disposition`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  createReference: (payload: Record<string, unknown>) =>
    apiFetch<{ reference_id: string; source_asset_id?: string | null; immutable_source_hash: string; download_notice?: string | null }>('/api/v3/references', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  analyzeReference: (
    refId: string,
    requestedTracks = ['shots', 'audio', 'semantics', 'asr', 'ocr'],
    extra?: {
      goal_profile?: ReferenceBreakdownProfileKey;
      engine_policy?: string;
      force_full_shot?: boolean;
      run_visual_prescan?: boolean;
    },
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v3/references/${encodeURIComponent(refId)}/analyze`, {
      method: 'POST',
      body: JSON.stringify({ requested_tracks: requestedTracks, ...(extra ?? {}) }),
    }),
  getReferenceAnalysis: (refId: string) =>
    apiFetch<
      Record<string, unknown> & {
        reference_id?: string;
        revision?: number;
        video_md?: string;
        analysis_coverage?: AnalysisCoverageReport;
        permission?: string;
        authorization_revoked?: boolean;
      }
    >(`/api/v3/references/${encodeURIComponent(refId)}/analysis`),
  referenceAnalysisCommand: (
    refId: string,
    command: 'split' | 'merge' | 'retime' | 'annotate',
    expectedRevision: number,
    payload: Record<string, unknown> = {},
  ) =>
    apiFetch<{ revision: number; analysis: Record<string, unknown> }>(`/api/v3/references/${refId}/analysis/commands`, {
      method: 'POST',
      body: JSON.stringify({ command, expected_revision: expectedRevision, payload }),
    }),
  createRecipe: (projectId: string, analysisIds: string[]) =>
    apiFetch<{ recipe_id: string; revision: number; traits?: Array<Record<string, unknown>>; conflicts?: string[] }>('/api/v3/recipes', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, reference_analysis_ids: analysisIds }),
    }),
  getRecipe: (recipeId: string) => apiFetch<Record<string, unknown>>(`/api/v3/recipes/${recipeId}`),
  getAdaptation: (adaptationId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/adaptations/${encodeURIComponent(adaptationId)}`),
  adaptRecipe: (recipeId: string, payload: Record<string, unknown>) =>
    apiFetch<{
      adaptation_id: string;
      alternatives: unknown[];
      QA_state: string;
      script?: Record<string, unknown>;
      world_bible?: Record<string, unknown>;
      reconstruction_matrix?: Record<string, unknown>;
      characters?: Array<Record<string, unknown>>;
      anti_reskin_audit?: Record<string, unknown>;
      auto_rewritten?: boolean;
      originality_similarity?: Record<string, unknown>;
      route_source?: string;
    }>(`/api/v3/recipes/${recipeId}/adapt`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  rewriteAdaptationScene: (
    adaptationId: string,
    payload: { scene_index: number; instruction: string; preserve_beat_role?: boolean },
  ) =>
    apiFetch<{
      adaptation_id: string;
      revision: number;
      scene_index: number;
      scene: Record<string, unknown>;
      script: Record<string, unknown>;
      QA_state: string;
      originality_similarity: Record<string, unknown>;
      anti_reskin_audit?: Record<string, unknown>;
      route_source?: string;
    }>(`/api/v3/adaptations/${encodeURIComponent(adaptationId)}/rewrite-scene`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  promoteAdaptationToProject: (
    adaptationId: string,
    payload: { target_mode?: 'guided' | 'auto' | 'assisted' | 'manual'; title?: string },
  ) =>
    apiFetch<{
      project_id: string;
      title: string;
      active_mode: string;
      route: string;
      characters_created: number;
      shots_created: number;
    }>(`/api/v3/adaptations/${encodeURIComponent(adaptationId)}/promote-project`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  dispatchElementSwapRemake: (
    referenceId: string,
    payload: {
      project_id: string;
      swap_target: 'character' | 'product' | 'scene';
      target_asset_id: string;
      prompt?: string;
      portrait_brand_authorized: boolean;
      consent_holder: string;
      workflow_variant?: 'wan_animate2' | 'wan21_scail2';
    },
  ) =>
    apiFetch<{
      job_id: string;
      state: string;
      reference_id: string;
      workflow_file: string;
      consent_recorded: boolean;
    }>(`/api/v3/references/${encodeURIComponent(referenceId)}/element-swap`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  approveAdaptation: (adaptationId: string, revision = 1, overrideOriginalityWarning = false) =>
    apiFetch<{ approved_revision: number; workflow_draft_id: string }>(`/api/v3/adaptations/${adaptationId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ revision, override_originality_warning: overrideOriginalityWarning }),
    }),
  previewProduction: (payload: Record<string, unknown>) =>
    apiFetch<{ plan_id: string; variants: Array<Record<string, unknown>>; cost_estimate: Record<string, unknown>; reuse?: Record<string, unknown> }>(
      '/api/v3/production/preview',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  startProductionRun: (planId: string) =>
    apiFetch<{ run_id: string; state?: string; job_ids: string[]; measured_reuse?: Record<string, unknown> }>('/api/v3/production/runs', {
      method: 'POST',
      body: JSON.stringify({ plan_id: planId, approval_id: `appr-${Date.now()}` }),
    }),
  productionRunCommand: (runId: string, command: 'pause' | 'resume' | 'cancel' | 'retry' | 'lock-shot', shotId?: string) =>
    apiFetch<{ run_id: string; state: string; revision: number; locked_shots: string[]; affected_jobs: number }>(
      `/api/v3/production/runs/${runId}/commands`,
      { method: 'POST', body: JSON.stringify({ command, shot_id: shotId }) },
    ),
  openVariantInNle: (runId: string, variantId: string) =>
    apiFetch<{ project_id: string; variant_id: string; timeline_revision: string | number; clips_loaded: number; nle_route: string }>(
      `/api/v3/production/runs/${runId}/variants/${encodeURIComponent(variantId)}/open-in-nle`,
      { method: 'POST', body: '{}' },
    ),
  issuePairingCode: () =>
    apiFetch<{ pairing_code: string; expires_at: string; ttl_seconds: number }>('/api/v1/pairing/issue', { method: 'POST', body: '{}' }),
  submitAutoFilmFinalReview: (projectId: string, runId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/runs/${runId}/final-review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getProductionQuality: (runId: string) =>
    apiFetch<{
      technical_checks: Array<Record<string, unknown>>;
      semantic_checks: Array<Record<string, unknown>>;
      failed_shots: string[];
      artifacts: Array<Record<string, unknown>>;
      unreadable_reason?: string | null;
    }>(`/api/v3/production/runs/${runId}/quality`),
  postProductionReview: (runId: string, payload: { finding: Record<string, unknown>; approval_scope?: string; reviewer?: string }) =>
    apiFetch<Record<string, unknown>>(`/api/v3/production/runs/${runId}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  postFeedback: (runId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v3/production/runs/${runId}/feedback`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getFeedback: (runId: string) =>
    apiFetch<{ run_id: string; observations: Array<Record<string, unknown>>; unknown_fields_policy: string }>(
      `/api/v3/production/runs/${runId}/feedback`,
    ),

  // V2 Multi-Account Vault + Google Veo/Flow Cloud Studio + Colab/GCP GPU Bridge
  listAccounts: () =>
    apiFetch<{
      vendors: Record<string, { name: string; cli_binary: string; cli_env_var: string; default_model: string; default_veo_model: string }>;
      items: Array<Record<string, unknown>>;
      by_vendor: Record<string, Array<Record<string, unknown>>>;
      active_by_vendor: Record<string, Record<string, unknown> | null>;
      execution_policy: string;
    }>('/api/v2/accounts'),
  createAccount: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v2/accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateAccount: (accountId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v2/accounts/${accountId}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteAccount: (accountId: string) =>
    apiFetch<{ deleted: boolean; account_id: string; promoted_account?: Record<string, unknown> | null }>(
      `/api/v2/accounts/${accountId}`,
      { method: 'DELETE' },
    ),
  activateAccount: (accountId: string) =>
    apiFetch<{ switched: boolean; active_account: Record<string, unknown> }>(`/api/v2/accounts/${accountId}/activate`, {
      method: 'POST',
      body: '{}',
    }),
  markAccountExhausted: (accountId: string, cooldownHours = 10, autoSwitchNext = true) =>
    apiFetch<{ marked_account: Record<string, unknown>; switched_to: Record<string, unknown> | null; message: string }>(
      `/api/v2/accounts/${accountId}/mark-exhausted`,
      {
        method: 'POST',
        body: JSON.stringify({ cooldown_hours: cooldownHours, auto_switch_next: autoSwitchNext }),
      },
    ),
  resetAccountQuota: (accountId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v2/accounts/${accountId}/reset-quota`, {
      method: 'POST',
      body: '{}',
    }),
  googleVeoGenerate: (payload: {
    project_id: string;
    shot_id: string;
    prompt?: string;
    account_id?: string;
    mode?: 'veo' | 'imagen';
    aspect_ratio?: string;
    resolution?: string;
    duration_seconds?: number;
    use_api_fallback?: boolean;
    auto_failover?: boolean;
  }) =>
    apiFetch<Record<string, unknown>>('/api/v2/cloud/google/veo-generate', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  googleFlowHandoff: (projectId: string, shotId: string, aspectRatio = '16:9') =>
    apiFetch<Record<string, unknown>>('/api/v2/cloud/google/flow-handoff', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, shot_id: shotId, aspect_ratio: aspectRatio }),
    }),
  googleFlowImport: (projectId: string, shotId: string, assetId: string, accountLabel = 'Google Flow') =>
    apiFetch<{ attached: boolean; take_id: string; shot_id: string; preview_url: string }>(
      '/api/v2/cloud/google/flow-import',
      {
        method: 'POST',
        body: JSON.stringify({ project_id: projectId, shot_id: shotId, asset_id: assetId, account_label: accountLabel }),
      },
    ),
  setCloudGpuPolicy: (executionPolicy: 'local_first' | 'cloud_first' | 'hybrid') =>
    apiFetch<{ execution_policy: string }>('/api/v2/cloud/gpu-bridge/policy', {
      method: 'POST',
      body: JSON.stringify({ execution_policy: executionPolicy }),
    }),
  issueCloudGpuToken: (controllerUrl?: string, accountId?: string) =>
    apiFetch<Record<string, unknown>>('/api/v2/cloud/gpu-bridge/token', {
      method: 'POST',
      body: JSON.stringify({ controller_url: controllerUrl, account_id: accountId }),
    }),
  // Dynamic Composable Capability-Engine Registry (ZERO hardcoding across all 13+ studio slots)
  listCapabilityEngines: () =>
    apiFetch<{
      schema_version: string;
      active_defaults: Record<string, string>;
      active_pipeline_preset: string | null;
      engines_by_capability: Record<string, Array<Record<string, unknown>>>;
      pipeline_presets: Array<{ id: string; name: string; description: string; slots: Record<string, string>; builtin?: boolean }>;
      slot_meta: Record<string, { label: string; pool: string; default_mime: string }>;
    }>('/api/v1/capabilities/engines'),
  upsertCapabilityEngine: (payload: {
    capability: string;
    id: string;
    name?: string;
    pool?: string;
    runner_kind: 'builtin_runner' | 'cli_template' | 'http_api' | 'comfyui_workflow';
    builtin_adapter?: string;
    command_template?: string[];
    working_dir?: string;
    endpoint_url?: string;
    http_method?: string;
    headers_template?: Record<string, string>;
    payload_template?: Record<string, unknown>;
    response_mode?: string;
    workflow_json?: Record<string, unknown>;
    output_mime?: string;
    default_params?: Record<string, unknown>;
    enabled?: boolean;
    set_as_default?: boolean;
  }) =>
    apiFetch<Record<string, unknown>>('/api/v1/capabilities/engines', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  switchCapabilityDefault: (capability: string, engineId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/capabilities/engines/${encodeURIComponent(capability)}/default`, {
      method: 'PATCH',
      body: JSON.stringify({ engine_id: engineId }),
    }),
  deleteCapabilityEngine: (capability: string, engineId: string) =>
    apiFetch<Record<string, unknown>>(
      `/api/v1/capabilities/engines/${encodeURIComponent(capability)}/${encodeURIComponent(engineId)}`,
      { method: 'DELETE' },
    ),
  savePipelinePreset: (payload: {
    id: string;
    name?: string;
    description?: string;
    slots: Record<string, string>;
    activate_now?: boolean;
  }) =>
    apiFetch<Record<string, unknown>>('/api/v1/capabilities/presets', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  setCapabilityEngineEnabled: (capability: string, engineId: string, enabled: boolean) =>
    apiFetch<Record<string, unknown>>(
      `/api/v1/capabilities/engines/${encodeURIComponent(capability)}/${encodeURIComponent(engineId)}/enabled`,
      { method: 'PATCH', body: JSON.stringify({ enabled }) },
    ),
  applyPipelinePreset: (presetId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/capabilities/presets/${encodeURIComponent(presetId)}/apply`, {
      method: 'POST',
      body: '{}',
    }),
  resetCapabilityEngines: (capability?: string) =>
    apiFetch<Record<string, unknown>>('/api/v1/capabilities/engines/reset', {
      method: 'POST',
      body: JSON.stringify({ capability: capability || null }),
    }),
  // External Editable Studio Settings & Workflow Templates (ZERO hardcoding)
  getStudioSettings: () =>
    apiFetch<{ settings: Record<string, unknown> }>('/api/v1/studio/settings'),
  patchStudioSettings: (patch: Record<string, unknown>) =>
    apiFetch<{ settings: Record<string, unknown> }>('/api/v1/studio/settings', {
      method: 'PATCH',
      body: JSON.stringify({ patch }),
    }),
  resetStudioSettings: () =>
    apiFetch<{ settings: Record<string, unknown> }>('/api/v1/studio/settings/reset', {
      method: 'POST',
      body: '{}',
    }),
  listWorkflowTemplates: () =>
    apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v1/studio/workflow-templates'),
  getWorkflowTemplate: (templateId: string) =>
    apiFetch<{ template_id: string; content: Record<string, unknown> }>(
      `/api/v1/studio/workflow-templates/${encodeURIComponent(templateId)}`,
    ),
  saveWorkflowTemplate: (templateId: string, content: Record<string, unknown>) =>
    apiFetch<{ template_id: string; content: Record<string, unknown> }>(
      `/api/v1/studio/workflow-templates/${encodeURIComponent(templateId)}`,
      {
        method: 'PUT',
        body: JSON.stringify({ content }),
      },
    ),
  deleteWorkflowTemplate: (templateId: string) =>
    apiFetch<{ template_id: string; deleted: boolean }>(
      `/api/v1/studio/workflow-templates/${encodeURIComponent(templateId)}`,
      { method: 'DELETE' },
    ),
  resetWorkflowTemplates: () =>
    apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v1/studio/workflow-templates/reset', {
      method: 'POST',
      body: '{}',
    }),
  // Global Multi-Platform Publish Viewership & Retention Monitor (YouTube / Douyin / TikTok / Bilibili / Reels / Vimeo)
  listPublishMonitors: (market?: string, platform?: string) => {
    const sp = new URLSearchParams();
    if (market) sp.set('market', market);
    if (platform) sp.set('platform', platform);
    const qs = sp.toString();
    return apiFetch<{
      items: Array<Record<string, unknown>>;
      summary: Record<string, number>;
      yt_dlp_available: boolean;
    }>(`/api/v3/publish-monitors${qs ? `?${qs}` : ''}`);
  },
  createPublishMonitor: (payload: {
    url: string;
    platform?: string;
    market?: string;
    title?: string;
    project_id?: string;
    variant_id?: string;
    hook_label?: string;
    auto_poll?: boolean;
    poll_interval_minutes?: number;
    initial_views?: number;
    initial_likes?: number;
    retention_3s_pct?: number;
    completion_rate_pct?: number;
  }) =>
    apiFetch<Record<string, unknown>>('/api/v3/publish-monitors', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  pollPublishMonitor: (monitorId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/publish-monitors/${encodeURIComponent(monitorId)}/poll`, {
      method: 'POST',
      body: '{}',
    }),
  pollAllPublishMonitors: () =>
    apiFetch<{ polled_count: number; items: Array<Record<string, unknown>>; summary: Record<string, number> }>(
      '/api/v3/publish-monitors/poll-all',
      { method: 'POST', body: '{}' },
    ),
  recordPublishMonitorSnapshot: (
    monitorId: string,
    payload: {
      views?: number;
      likes?: number;
      comments?: number;
      shares?: number;
      retention_3s_pct?: number;
      completion_rate_pct?: number;
      note?: string;
    },
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v3/publish-monitors/${encodeURIComponent(monitorId)}/snapshot`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importPublishMonitorsCsv: (rows: Array<Record<string, unknown>>) =>
    apiFetch<{ imported_count: number; items: Array<Record<string, unknown>>; summary: Record<string, number> }>(
      '/api/v3/publish-monitors/import-csv',
      { method: 'POST', body: JSON.stringify({ rows }) },
    ),
  deletePublishMonitor: (monitorId: string) =>
    apiFetch<{ deleted: boolean; id: string }>(`/api/v3/publish-monitors/${encodeURIComponent(monitorId)}`, {
      method: 'DELETE',
    }),

  // Config-Driven 584-to-UX Capability Map & Editable Starter Recipes
  getUxCapabilityMap: () =>
    apiFetch<{
      schema_version: string;
      platform_positioning: Record<string, unknown>;
      creation_modes: Array<Record<string, unknown>>;
      standalone_quick_tasks: Array<Record<string, unknown>>;
      starter_recipes: Array<Record<string, unknown>>;
      contextual_actions: Record<string, Array<Record<string, unknown>>>;
      effect_previews: Record<string, Array<Record<string, unknown>>>;
      module_ux_presentations: Record<string, Record<string, unknown>>;
      live_availability: Record<string, { ready: boolean; label: string; detail: string }>;
      summary: { video_50xx_online: number; aux_3050_online: number; asr_local_ready: boolean; ai_brain_ready: boolean };
    }>('/api/v1/ux/capability-map'),
  cloneStarterRecipe: (recipeId: string, mode?: CreationMode) =>
    apiFetch<ProjectRecord>(`/api/v1/ux/starter-recipes/${encodeURIComponent(recipeId)}/clone`, {
      method: 'POST',
      body: JSON.stringify({ mode: mode || null }),
    }),

  // T10: Real ComfyUI WebSocket Intermediate Sampling Preview (Zero 404 console spam, multi-GPU aware)
  getProjectLivePreview: (projectId: string) =>
    apiFetch<{
      has_live_preview: boolean;
      active_job_id: string | null;
      active_job_kind: string | null;
      active_job_state: string | null;
      worker_id?: string | null;
      gpu_name?: string | null;
      shot_id: string | null;
      shot_title?: string | null;
      step: number;
      total_steps: number;
      progress: number;
      preview_url: string | null;
      updated_at: string | null;
      engine_note: string;
      concurrent_jobs_count?: number;
      active_previews?: Array<{
        has_live_preview: boolean;
        active_job_id: string;
        active_job_kind: string;
        active_job_state: string;
        worker_id: string | null;
        gpu_name: string | null;
        shot_id: string | null;
        shot_title: string | null;
        step: number;
        total_steps: number;
        progress: number;
        preview_url: string | null;
        updated_at: string | null;
      }>;
    }>(`/api/v1/projects/${encodeURIComponent(projectId)}/live-preview`),

  // Voice Dictation (Dual-engine: Browser Web Speech + Local faster-whisper / Connected Cloud AI)
  getDictationStatus: () =>
    apiFetch<{
      faster_whisper_local: boolean;
      cloud_ai_provider: string | null;
      server_asr_ready: boolean;
      browser_web_speech_supported: boolean;
      default_language: string;
      max_audio_mb: number;
    }>('/api/v1/audio/dictation-status'),
  transcribeVoice: async (
    audioBlob: Blob,
    filename = 'dictation.webm',
    language = 'zh',
  ): Promise<{ ok: boolean; status: string; text: string; engine: string | null; message?: string }> => {
    const fd = new FormData();
    fd.append('file', audioBlob, filename);
    fd.append('language', language);
    const resp = await fetch(`${API_BASE}/api/v1/audio/transcribe`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Narralume-Csrf': '1' },
      body: fd,
    });
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}`);
    }
    return resp.json();
  },

  // v3.0 M3+M4: Series Continuous Automation, Temporal Ops, Continuity Ledger, Production Queue & Multi-Episode Viral Studio
  getAutomationStrategies: () => apiFetch<AutomationStrategiesCatalog>('/api/v1/automation/strategies'),
  getTemporalOps: () => apiFetch<TemporalOpsStatus>('/api/v1/system/temporal-ops'),
  runTemporalOpsAction: (
    action:
      | 'health_check'
      | 'backup_now'
      | 'restart_stack'
      | 'backup_business_sqlite'
      | 'bootstrap_install'
      | 'restore_backup',
    backupFile?: string,
  ) =>
    apiFetch<TemporalOpsActionResult>('/api/v1/system/temporal-ops/action', {
      method: 'POST',
      body: JSON.stringify({
        action,
        ...(backupFile ? { backup_file: backupFile } : {}),
      }),
    }),
  listSeriesContinuity: (
    seriesId: string,
    params?: { episode_number?: number; scene_id?: string; shot_id?: string; include_drafts?: boolean },
  ) => {
    const sp = new URLSearchParams();
    if (params?.episode_number !== undefined) sp.set('episode_number', String(params.episode_number));
    if (params?.scene_id) sp.set('scene_id', params.scene_id);
    if (params?.shot_id) sp.set('shot_id', params.shot_id);
    if (params?.include_drafts !== undefined) sp.set('include_drafts', String(params.include_drafts));
    const qs = sp.toString();
    return apiFetch<{ series_id: string; items: SeriesContinuityEntry[] }>(
      `/api/v1/series/${encodeURIComponent(seriesId)}/continuity${qs ? `?${qs}` : ''}`,
    );
  },
  upsertSeriesContinuity: (seriesId: string, body: SeriesContinuityUpsertBody) =>
    apiFetch<{ id: string; version: number; previous_version_id: string | null; locked: boolean; status: string }>(
      `/api/v1/series/${encodeURIComponent(seriesId)}/continuity`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  previewSeriesImpactScope: (seriesId: string, body: { project_id: string; changed_inputs: string[] }) =>
    apiFetch<SeriesImpactScopeResult>(`/api/v1/series/${encodeURIComponent(seriesId)}/impact-scope`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  ingestSeriesScript: async (seriesId: string, formData: FormData): Promise<Record<string, unknown>> => {
    const res = await fetch(`${API_BASE}/api/v1/series/${encodeURIComponent(seriesId)}/ingest-script`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Narralume-Csrf': '1' },
      body: formData,
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`HTTP ${res.status}: ${text}`);
    }
    return (await res.json()) as Record<string, unknown>;
  },
  runSeriesProgressivePlan: (
    seriesId: string,
    body: {
      stage: 'concepts' | 'series_bible' | 'series_outline' | 'episode_script' | 'continuity_audit' | 'format_adapt';
      market?: string;
      source_text?: string;
      target_episodes?: number;
      user_feedback?: string;
    },
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v1/series/${encodeURIComponent(seriesId)}/progressive-plan`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  startSeriesAutomation: (
    seriesId: string,
    body: {
      episode_project_ids?: string[] | null;
      episode_from?: number | null;
      episode_to?: number | null;
      strategy?: Record<string, unknown>;
      budget_cap?: Record<string, unknown>;
      authorization_receipt?: string;
      priority?: number;
    },
  ) =>
    apiFetch<{
      queue_item_id: string;
      series_id: string;
      target_project_ids: string[];
      temporal_workflow_id: string;
      temporal_run_id: string;
      mode: string;
      endpoint: string;
      strategy: Record<string, unknown>;
      project_count: number;
    }>(`/api/v1/series/${encodeURIComponent(seriesId)}/automation/start`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getSeriesAutomationStatus: (seriesId: string) =>
    apiFetch<SeriesAutomationStatus>(`/api/v1/series/${encodeURIComponent(seriesId)}/automation/status`),
  controlSeriesAutomation: (seriesId: string, action: 'pause' | 'resume' | 'cancel' | 'approve_pilot') =>
    apiFetch<{ ok: boolean; series_id: string; temporal_workflow_id: string; signal: string }>(
      `/api/v1/series/${encodeURIComponent(seriesId)}/automation/control`,
      { method: 'POST', body: JSON.stringify({ action }) },
    ),
  listStudioProductionQueue: () =>
    apiFetch<{ items: StudioProductionQueueItem[] }>('/api/v1/studio/production-queue'),
  enqueueStudioProductionQueue: (body: {
    target_type?: 'series' | 'project' | 'viral_batch';
    target_id: string;
    title?: string;
    priority?: number;
    authorization_receipt?: string;
    strategy?: Record<string, unknown>;
    budget_cap?: Record<string, unknown>;
    launch_relay_now?: boolean;
  }) =>
    apiFetch<{ id: string; state: string; relay_started: Record<string, unknown> | null }>(
      '/api/v1/studio/production-queue',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  cancelStudioProductionQueueItem: (itemId: string) =>
    apiFetch<{ id: string; state: string }>(`/api/v1/studio/production-queue/${encodeURIComponent(itemId)}`, {
      method: 'DELETE',
    }),
  ingestViralSeriesReferences: (body: {
    project_id: string;
    permission: 'owned' | 'licensed';
    series_title?: string;
    urls?: string[];
    asset_ids?: string[];
    allow_playlist?: boolean;
    max_episodes?: number;
    goal_profile?: ReferenceBreakdownProfileKey;
    auto_analyze?: boolean;
    force_full_shot?: boolean;
  }) =>
    apiFetch<Record<string, unknown>>('/api/v3/references/series-ingest', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deepenReferenceShots: (
    refId: string,
    body: {
      shot_ids?: string[];
      goal_profile?: ReferenceBreakdownProfileKey;
      force_full_shot?: boolean;
      run_visual_prescan?: boolean;
      only_unindexed?: boolean;
    },
  ) =>
    apiFetch<Record<string, unknown>>(`/api/v3/references/${encodeURIComponent(refId)}/deepen`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  backfillReferenceForeshadow: (body: {
    project_id?: string;
    reference_ids?: string[];
    clue_keywords: string[];
    auto_deepen?: boolean;
    goal_profile?: ReferenceBreakdownProfileKey;
  }) =>
    apiFetch<Record<string, unknown>>('/api/v3/references/backfill-foreshadow', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  revokeReferenceAuthorization: (refId: string, body: { reason?: string } = {}) =>
    apiFetch<Record<string, unknown>>(`/api/v3/references/${encodeURIComponent(refId)}/revoke-authorization`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  syncRecipeAuxResults: (recipeId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/recipes/${encodeURIComponent(recipeId)}/sync-aux`, {
      method: 'POST',
      body: '{}',
    }),
  aggregateSeriesReferences: (body: {
    project_id: string;
    reference_ids?: string[];
    series_title?: string;
    goal_profile?: ReferenceBreakdownProfileKey;
  }) =>
    apiFetch<Record<string, unknown>>('/api/v3/references/series-aggregate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getStorageHardwareRouting: () =>
    apiFetch<StorageHardwareRoutingResponse>('/api/v1/system/storage-routing'),
  updateStorageHardwareRouting: (body: {
    vault_dir?: string;
    keep_thumbs_local?: boolean;
    affinity_enabled?: boolean;
    peer_yield_enabled?: boolean;
    model_affinity_bonus?: number;
  }) =>
    apiFetch<StorageHardwareRoutingResponse>('/api/v1/system/storage-routing', {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  migrateLocalVault: () =>
    apiFetch<{
      ok?: boolean;
      migrated_count?: number;
      skipped_count?: number;
      verified_count?: number;
      failed_count?: number;
      total_objects?: number;
      message?: string;
      [key: string]: unknown;
    }>('/api/v1/system/storage-routing/migrate-local-vault', {
      method: 'POST',
      body: '{}',
    }),

  // Wave 4 Reinforcement APIs (补24 Jianying, 补18 Transcript Edit, 补17 Smart Rough Cut, 补19 Long-to-Shorts, 补15 Layers, 补21 Digital Human, 补02 Previs)
  exportJianyingDraft: (projectId: string, payload: { aspect?: string } = {}) =>
    apiFetch<{
      project_id: string;
      asset_id: string;
      filename: string;
      download_url: string;
      tracks_exported: Record<string, number>;
      compatibility_report: {
        library?: string;
        library_version?: string;
        tested_jianying_versions?: string[];
        supported_items?: string[];
        unsupported_effects_list?: string[];
        [key: string]: unknown;
      };
    }>(`/api/v6/reinforce/projects/${encodeURIComponent(projectId)}/export-jianying`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  extractProjectTranscript: (projectId: string, payload: { asset_id?: string; language?: string } = {}) =>
    apiFetch<{
      project_id: string;
      asset_id?: string | null;
      engine: string;
      duration_s: number;
      segments: Array<{
        segment_id: string;
        start_s: number;
        end_s: number;
        text: string;
        is_silence?: boolean;
        confidence?: number | null;
      }>;
    }>(`/api/v6/reinforce/projects/${encodeURIComponent(projectId)}/transcript/extract`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  applyTranscriptCuts: (
    projectId: string,
    payload: {
      asset_id?: string;
      segments: Array<Record<string, unknown>>;
      deleted_segment_ids: string[];
      ripple_subtitles?: boolean;
      expected_revision?: string;
    },
  ) =>
    apiFetch<{
      project_id: string;
      revision_id: string;
      undo_revision_id?: string | null;
      kept_intervals: Array<{ start_s: number; end_s: number }>;
      timeline_data: Record<string, unknown>;
    }>(`/api/v6/reinforce/projects/${encodeURIComponent(projectId)}/transcript/apply-cuts`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getSmartRoughCutPresets: () =>
    apiFetch<{ modes: Record<string, { label: string; description: string; upstream_reference?: string }> }>(
      '/api/v6/reinforce/smart-rough-cut/presets',
    ),
  runSmartRoughCut: (
    projectId: string,
    payload: {
      mode: 'talking_head' | 'montage_mix' | 'movie_recap' | 'batch_ad';
      asset_ids: string[];
      apply_to_timeline?: boolean;
      expected_revision?: string;
    },
  ) =>
    apiFetch<{
      project_id: string;
      mode: string;
      revision_id?: string;
      clips_created: number;
      removed_silence_s: number;
      original_duration_s: number;
      rough_cut_duration_s: number;
      engine: string;
      editable: boolean;
      timeline_data: Record<string, unknown>;
    }>(`/api/v6/reinforce/projects/${encodeURIComponent(projectId)}/smart-rough-cut`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  analyzeLongToShorts: (
    projectId: string,
    payload: { asset_id: string; clip_count?: number; min_s?: number; max_s?: number; target_aspect?: string },
  ) =>
    apiFetch<{
      project_id: string;
      asset_id: string;
      engine: string;
      disclaimer: string;
      clips: Array<{
        clip_id: string;
        start_s: number;
        end_s: number;
        duration_s: number;
        title: string;
        transcript_excerpt: string;
        score: number;
        score_label: string;
        sentence_boundary_aligned: boolean;
        face_crop_box?: Record<string, unknown>;
      }>;
    }>(`/api/v6/reinforce/projects/${encodeURIComponent(projectId)}/long-to-shorts/analyze`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  createLongToShortsProjects: (
    projectId: string,
    payload: {
      asset_id: string;
      selected_clips: Array<Record<string, unknown>>;
      target_aspect?: string;
      create_child_projects?: boolean;
      render_reframed?: boolean;
    },
  ) =>
    apiFetch<{
      project_id: string;
      clips_count: number;
      created_projects: Array<{ project_id: string; title: string; route: string; reframed_asset_id?: string | null }>;
    }>(`/api/v6/reinforce/projects/${encodeURIComponent(projectId)}/long-to-shorts/create`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  decomposeImageLayers: (
    projectId: string,
    payload: { source_asset_id: string; layer_count?: number; prompt?: string; use_control?: boolean },
  ) =>
    apiFetch<{ job_id: string; state: string; workflow_file: string; layer_count: number }>(
      `/api/v6/visual/projects/${encodeURIComponent(projectId)}/decompose-layers`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  createDigitalHumanTalkingHead: (
    projectId: string,
    payload: {
      portrait_asset_id: string;
      audio_asset_id?: string;
      script_text?: string;
      speaker?: string;
      language?: string;
      portrait_voice_authorized: boolean;
      consent_holder: string;
      consent_note?: string;
    },
  ) =>
    apiFetch<{
      job_id: string;
      tts_job_id?: string | null;
      state: string;
      workflow_file: string;
      consent_recorded: boolean;
    }>(`/api/v6/visual/projects/${encodeURIComponent(projectId)}/digital-human`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getPrevisBridgeStatus: () =>
    apiFetch<{
      toonflow: { url: string; reachable: boolean; launch_hint: string; upstream_repo: string };
      blender_mcp: { endpoint: string; reachable: boolean; launch_hint: string; upstream_repo: string };
    }>('/api/v6/visual/previs/status'),
  exportPrevisScriptPacket: (projectId: string) =>
    apiFetch<{
      project_id: string;
      asset_id?: string;
      download_url?: string;
      packet: Record<string, unknown>;
    }>(`/api/v6/visual/projects/${encodeURIComponent(projectId)}/previs/export-script`, {
      method: 'POST',
      body: '{}',
    }),
  importPrevisBundleDir: (
    projectId: string,
    payload: { bundle_dir: string; shot_mapping?: Record<string, string> },
  ) =>
    apiFetch<{
      project_id: string;
      imported_count: number;
      assets: Array<Record<string, unknown>>;
      bound_shots: number;
      revision_id?: string;
    }>(`/api/v6/visual/projects/${encodeURIComponent(projectId)}/previs/import-bundle`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  uploadPrevisBundleZip: async (
    projectId: string,
    file: File,
  ): Promise<{
    project_id: string;
    imported_count: number;
    assets: Array<Record<string, unknown>>;
    bound_shots: number;
    revision_id?: string;
  }> => {
    const fd = new FormData();
    fd.append('file', file, file.name);
    const res = await fetch(`${API_BASE}/api/v6/visual/projects/${encodeURIComponent(projectId)}/previs/upload-bundle`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'X-Narralume-Csrf': '1' },
      body: fd,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(`HTTP ${res.status}: ${txt}`);
    }
    return res.json();
  },
};
