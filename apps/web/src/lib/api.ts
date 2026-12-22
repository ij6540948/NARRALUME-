import type { ProjectRecord, TimelineState, WorkflowRunState } from './types';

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

export const narralumeApi = {
  getHealth: () => apiFetch<Record<string, unknown>>('/api/v1/health'),
  listProjects: (query?: string) =>
    apiFetch<{ items: ProjectRecord[]; total: number }>(
      `/api/v1/projects${query ? `?query=${encodeURIComponent(query)}` : ''}`,
    ),
  createProject: (payload: { title: string; prompt: string; active_mode?: string; idempotency_key?: string }) =>
    apiFetch<ProjectRecord>('/api/v1/projects', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  getProject: (projectId: string) => apiFetch<ProjectRecord>(`/api/v1/projects/${projectId}`),
  projectCommand: (
    projectId: string,
    payload: { expected_revision?: string; command: string; payload: Record<string, unknown>; idempotency_key?: string },
  ) =>
    apiFetch<{ revision: { id: string }; project: ProjectRecord }>(`/api/v1/projects/${projectId}/commands`, {
      method: 'POST',
      body: JSON.stringify(payload),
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
  exportProject: (projectId: string, format: string, preset: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/exports`, {
      method: 'POST',
      body: JSON.stringify({ format, preset }),
    }),
  createShotTake: (projectId: string, shotId: string, expectedRevision?: string) =>
    apiFetch<{ job: Record<string, unknown>; take_id: string }>(`/api/v1/projects/${projectId}/shots/${shotId}/takes`, {
      method: 'POST',
      body: JSON.stringify({ expected_revision: expectedRevision, capability: 'video.generate' }),
    }),
  createAgentSession: (projectId: string, mode = 'assisted') =>
    apiFetch<{ id: string; project_id: string; messages: unknown[] }>('/api/v1/agent/sessions', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, mode }),
    }),
  sendAgentMessage: (sessionId: string, text: string) =>
    apiFetch<{ message: Record<string, unknown>; plan_id: string; plan_proposals: unknown[] }>(
      `/api/v1/agent/sessions/${sessionId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({ text }),
      },
    ),
  applyAgentPlan: (planId: string, optionId: string, expectedRevision?: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/agent/plans/${planId}/apply`, {
      method: 'POST',
      body: JSON.stringify({
        expected_revision: expectedRevision,
        approval_id: `appr-${Date.now()}`,
        option_id: optionId,
      }),
    }),
  startWorkflowRun: (projectId: string) =>
    apiFetch<WorkflowRunState>('/api/v1/workflows/auto-film-v1/runs', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, version: '1.0.0' }),
    }),
  pauseRun: (runId: string) =>
    apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/pause`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  resumeRun: (runId: string) =>
    apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/resume`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  approveRun: (runId: string, stepId: string, decision: string) =>
    apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ step_id: stepId, decision }),
    }),
  listAssets: (projectId?: string) =>
    apiFetch<{ items: Array<Record<string, unknown>> }>(
      `/api/v1/assets${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
    ),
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
  listModels: () => apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v1/models'),
  getProviders: () => apiFetch<Record<string, unknown>>('/api/v3/providers'),
  listTrendCandidates: () => apiFetch<Record<string, unknown>>('/api/v3/trends/candidates'),
  getTrendCohorts: () => apiFetch<Record<string, unknown>>('/api/v3/trends/cohorts'),
  importTrends: (payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>('/api/v3/trends/imports', { method: 'POST', body: JSON.stringify(payload) }),
  commitTrendImport: (importId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/trends/imports/${importId}/commit`, {
      method: 'POST',
      body: JSON.stringify({ expected_revision: 1 }),
    }),
  createReference: (payload: Record<string, unknown>) =>
    apiFetch<{ reference_id: string; immutable_source_hash: string }>('/api/v3/references', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  analyzeReference: (refId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v3/references/${refId}/analyze`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  listJobs: (projectId?: string) =>
    apiFetch<{ items: Array<Record<string, unknown>> }>(
      `/api/v1/jobs${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
    ),
};
