import type { ProjectRecord, RealTakeItem, TimelineState, WorkflowRunState } from './types';

const API_BASE = '';

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  if (!res.ok) {
    const text = await res.text();
    throw new Error(`HTTP ${res.status}: ${text}`);
  }
  return (await res.json()) as T;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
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
  projectCommand: (
    projectId: string,
    payload: { expected_revision?: string; command: string; payload: Record<string, unknown>; idempotency_key?: string },
  ) =>
    apiFetch<{ revision: { id: string }; project: ProjectRecord }>(`/api/v1/projects/${projectId}/commands`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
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
  ) =>
    apiFetch<{ revision: { id: string }; timeline: TimelineState }>(`/api/v1/projects/${projectId}/timeline/commands`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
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
    apiFetch<{ revision: { id: string }; total_frames: number; target_frames: number; route_source: string; project: ProjectRecord }>(
      `/api/v1/projects/${projectId}/ai/generate-storyboard`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  aiOptimizePrompt: (projectId: string, prompt: string, shotId?: string) =>
    apiFetch<{ original_prompt: string; optimized_prompt: string; highlights: string[]; route_source: string }>(
      `/api/v1/projects/${projectId}/ai/optimize-prompt`,
      { method: 'POST', body: JSON.stringify({ prompt, shot_id: shotId }) },
    ),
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
  productionRunCommand: (runId: string, command: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/production/runs/${runId}/commands`, {
      method: 'POST',
      body: JSON.stringify({ command }),
    }),
  selectShotTake: (projectId: string, shotId: string, takeId: string, expectedRevision?: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/shots/${shotId}/select`, {
      method: 'POST',
      body: JSON.stringify({ take_id: takeId, expected_revision: expectedRevision }),
    }),
  createJob: (projectId: string, capability: string, params: Record<string, unknown> = {}) =>
    apiFetch<Record<string, unknown>>('/api/v1/jobs', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, capability, params }),
    }),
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
  listWorkflows: () => apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v1/workflows'),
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
  approveRun: (runId: string, stepId: string, decision: string) =>
    apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ step_id: stepId, decision }),
    }),
  listAssets: (projectId?: string) =>
    apiFetch<{ items: Array<Record<string, unknown>> }>(
      `/api/v1/assets${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
    ),
  uploadAssetFile: async (file: File, projectId?: string) => {
    const buf = await file.arrayBuffer();
    const sha256 = await sha256Hex(buf);
    const init = await apiFetch<{ upload_id: string }>('/api/v1/assets/uploads', {
      method: 'POST',
      body: JSON.stringify({
        sha256,
        size: buf.byteLength,
        media_type: file.type || 'application/octet-stream',
        filename: file.name,
      }),
    });
    const put = await fetch(`/api/v1/assets/uploads/${init.upload_id}/chunks/0`, {
      method: 'PUT',
      headers: { 'x-chunk-sha256': sha256 },
      body: buf,
    });
    if (!put.ok) throw new Error(`Upload chunk failed: ${put.status}`);
    return apiFetch<Record<string, unknown>>(`/api/v1/assets/uploads/${init.upload_id}/commit`, {
      method: 'POST',
      body: JSON.stringify({ sha256, project_id: projectId }),
    });
  },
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
  createCharacter: (payload: { project_id?: string; name: string; role: string; appearance: string; costume: string }) =>
    apiFetch<Record<string, unknown>>('/api/v1/characters', { method: 'POST', body: JSON.stringify(payload) }),
  getCluster: () => apiFetch<Record<string, unknown>>('/api/v1/cluster'),
  getClusterPools: () => apiFetch<Record<string, unknown>>('/api/v3/cluster/pools'),
  previewClusterPolicy: (change: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v3/cluster/policies/preview', {
      method: 'POST',
      body: JSON.stringify({ policy_revision: 1, change }),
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
  listTrendCandidates: () => apiFetch<Record<string, unknown>>('/api/v3/trends/candidates'),
  getTrendCohorts: () => apiFetch<Record<string, unknown>>('/api/v3/trends/cohorts'),
  collectLiveTrends: (market = 'US', limit = 10) =>
    apiFetch<{ import_id: string; collected_count: number; sources_tried: string[]; errors: Array<{ url: string; error: string }> }>('/api/v3/trends/collect', {
      method: 'POST',
      body: JSON.stringify({ market, limit }),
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
    apiFetch<{ reference_id: string; immutable_source_hash: string }>('/api/v3/references', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  analyzeReference: (refId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/references/${refId}/analyze`, { method: 'POST', body: '{}' }),
  referenceAnalysisCommand: (refId: string, command: 'split' | 'merge' | 'retime', expectedRevision: number) =>
    apiFetch<Record<string, unknown>>(`/api/v3/references/${refId}/analysis/commands`, {
      method: 'POST',
      body: JSON.stringify({ command, expected_revision: expectedRevision }),
    }),
  createRecipe: (projectId: string, analysisIds: string[]) =>
    apiFetch<{ recipe_id: string; revision: number }>('/api/v3/recipes', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, reference_analysis_ids: analysisIds }),
    }),
  adaptRecipe: (recipeId: string, payload: Record<string, unknown>) =>
    apiFetch<{
      adaptation_id: string;
      alternatives: unknown[];
      QA_state: string;
      script?: Record<string, unknown>;
      originality_similarity?: Record<string, unknown>;
      route_source?: string;
    }>(`/api/v3/recipes/${recipeId}/adapt`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  approveAdaptation: (adaptationId: string, revision = 1) =>
    apiFetch<{ approved_revision: number; workflow_draft_id: string }>(`/api/v3/adaptations/${adaptationId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ revision }),
    }),
  previewProduction: (payload: Record<string, unknown>) =>
    apiFetch<{ plan_id: string; variants: Array<Record<string, unknown>>; cost_estimate: Record<string, unknown> }>(
      '/api/v3/production/preview',
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  startProductionRun: (planId: string) =>
    apiFetch<{ run_id: string; job_ids: string[] }>('/api/v3/production/runs', {
      method: 'POST',
      body: JSON.stringify({ plan_id: planId, approval_id: `appr-${Date.now()}` }),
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
};
