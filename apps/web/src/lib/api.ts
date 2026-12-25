import {
  parseTusOptions,
  runTusUpload,
  shouldUseTusUpload,
} from './tusUpload';
import type {
  AdaptRecipePayload,
  AgentLogAuditResponse,
  AgentLogsResponse,
  AgentPlanPreviewResponse,
  AgentSandboxExecRequest,
  AgentSandboxExecResponse,
  AssetDependenciesResponse,
  AssetRecord,
  AutoSelectModelRequest,
  AutoSelectModelResponse,
  AutoTuneModelRequest,
  AutoTuneModelResponse,
  AvatarConsentRecord,
  AvatarConsentUpdateRequest,
  BackupState,
  BackupVerifyLog,
  Batch,
  BatchArtifact,
  BatchCost,
  BatchExportItemReq,
  BatchExportResponse,
  BatchReshootRequest,
  BatchReshootResponse,
  BatchShot,
  BenchmarkCreateRequest,
  BenchmarksResponse,
  BlendRecipeOptions,
  BlindTest,
  CapabilitiesResponse,
  CastCard,
  CastItem,
  CastOptions,
  ClusterPoolsResponse,
  ClusterWorker,
  Chapter,
  CognitionQuotaResponse,
  CognitionRouteRequest,
  CognitionRouteResponse,
  ColorPipelineConfig,
  ColorPipelineUpdate,
  ContinuityRecord,
  Delivery,
  DeliveryItem,
  DirectorMethodItem,
  DirectorRoleConfig,
  DirectorRolePayload,
  DirectorScript,
  DirectorTalk,
  DirectorTip,
  EgressConsentState,
  EgressConsentUpdateRequest,
  Eyes,
  FeedbackOverview,
  Floor,
  FlowBatchCreateRequest,
  FlowBatchRecord,
  FlowCard,
  FlowDraft,
  FlowInvalidateRequest,
  FlowInvalidateResponse,
  FlowQualityGateResponse,
  FlowScheduleCreateRequest,
  FlowScheduleRecord,
  FunClipRequest,
  FunClipResponse,
  Handoff,
  HighlightClip,
  HowItWasMade,
  HypitAuthorityStatus,
  HypitForkRequest,
  HypitForkResult,
  HypitMaterializeRequest,
  HypitMaterializeResult,
  HypitSvmlBundle,
  JobPreviewResponse,
  JobRecord,
  KitChoice,
  KitItem,
  KitStage,
  KitStageDetail,
  Last30daysIngestRequest,
  Last30daysIngestResponse,
  LengthPlan,
  LibraryFind,
  LibraryModel,
  LibraryPage,
  LocalizationEnginesResponse,
  LoraFound,
  LoraTrainRequest,
  LoraTrainingStatus,
  MakeAsk,
  MakeKind,
  MakePreset,
  Mentioned,
  ModelCacheOverview,
  ModelEntry,
  MotionGraphicRequest,
  MotionGraphicResponse,
  MultiCharContinuityResponse,
  OfflineBundlePlanResponse,
  OldDraft,
  OneClickProjectRequest,
  OneClickProjectResponse,
  OpenverseImportRequest,
  OpenverseImportResponse,
  OpenverseSearchResponse,
  PlatformOptions,
  PlatformStorageInfo,
  PlatformTimingsResponse,
  PlatformVersionInfo,
  Preferences,
  ProductionFeedbackImportRequest,
  ProductionFeedbackImportResponse,
  ProjectActivity,
  ProjectBundleExportResponse,
  ProjectRecord,
  ProviderProbeResponse,
  ProvidersOverview,
  PublicStudyPrepRequest,
  PublicStudyPrepResponse,
  PublishAccount,
  PublishPlatform,
  PublishPost,
  PublishRequest,
  QuantValidateRequest,
  QuantValidateResponse,
  Recipe,
  RecipeLifecycleRequest,
  RecipeLifecycleResponse,
  RecipeListParams,
  RecipeListResponse,
  RecipeParts,
  ReferenceAnalysis,
  ReferenceCompareView,
  ReferenceRevokeRequest,
  ReferenceRevokeResponse,
  ReferenceVideo,
  ReleaseVerifyResponse,
  RightsScope,
  RsshubTrendsRequest,
  RsshubTrendsResponse,
  RunOverview,
  SaveDirectorMethodRequest,
  SceneReferenceRequest,
  SceneReferenceResponse,
  ScriptStudy,
  SearchHits,
  SeriesAdaptPlanRequest,
  SeriesAdaptPlanResponse,
  SeriesControlRequest,
  SeriesControlResponse,
  SeriesLedgerCommitRequest,
  SeriesLedgerView,
  SeriesLocalizeRequest,
  SeriesLocalizeResponse,
  SeriesProduceRequest,
  SeriesProduceResponse,
  SeriesProductionStatus,
  SeriesRecord,
  SeriesRefImportRequest,
  SeriesRefImportResponse,
  SeriesReferencesResponse,
  SeriesSplitNovelRequest,
  SeriesSplitNovelResponse,
  SeriesUpdateRequest,
  ShotClip,
  ShotElementActionRequest,
  ShotElementActionResult,
  ShotItem,
  ShotState,
  ShotTake,
  SoundDeskData,
  StageExport,
  TimelineState,
  TouchupResult,
  TouchupTool,
  TrendAdvice,
  TrendCandidate,
  TrendImport,
  TrendNarrow,
  TrendRanking,
  TrendWatch,
  UnderstandAssetRequest,
  UnderstandAssetResponse,
  UploadAssetOptions,
  Variant,
  VariantDraft,
  ViralOptions,
  WebSearchConfig,
  WebSearchRequest,
  WebSearchResponse,
  WordLine,
  WorkflowDefRecord,
  WorkflowRunState,
} from './types';

const API_BASE = '';

/** 主控明确拒绝时的原因，message 可以直接给用户看。 */
export class ApiError extends Error {
  /** agree：主控拿不准，用户同意以后带上这个字段再交一次。 */
  constructor(
    public status: number,
    message: string,
    public agree = '',
    public detail?: Record<string, unknown>,
  ) {
    super(message);
  }
}

async function readError(res: Response): Promise<ApiError> {
  const body = await res.json().catch(() => undefined);
  const detail = body?.detail && typeof body.detail === 'object' ? (body.detail as Record<string, unknown>) : undefined;
  return new ApiError(res.status, body?.detail?.message ?? `主控返回错误 ${res.status}`, body?.detail?.agree, detail);
}

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
    ...init,
  });
  if (!res.ok) throw await readError(res);
  return (await res.json()) as T;
}

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

const asked = (query: Record<string, string | undefined>) => new URLSearchParams(Object.entries(query).filter(([, v]) => v) as string[][]);

export const narralumeApi = {
  activity: (projectId: string) => apiFetch<ProjectActivity>(`/api/v1/projects/${projectId}/activity`),
  floor: () => apiFetch<Floor>('/api/v1/floor'),
  setUrgency: (projectId: string, urgency: number) => apiFetch<{ urgency: number }>(`/api/v1/projects/${projectId}/urgency`, { method: 'PUT', body: JSON.stringify({ urgency }) }),
  runsAttention: () => apiFetch<{ items: RunOverview[] }>('/api/v1/runs/attention'),
  setCheckpoint: (runId: string, stepId: string, on: boolean) =>
    apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/checkpoint`, { method: 'POST', body: JSON.stringify({ step_id: stepId, on }) }),
  getHealth: () => apiFetch<Record<string, unknown>>('/api/v1/health'),
  getCapabilities: () => apiFetch<CapabilitiesResponse>('/api/v1/capabilities'),
  listProjectShots: (projectId: string) => apiFetch<{ items: ShotItem[] }>(`/api/v1/projects/${projectId}/shots`),
  exportProjectBundle: (projectId: string) => apiFetch<ProjectBundleExportResponse>(`/api/v1/projects/${projectId}/bundle`, { method: 'POST', body: '{}' }),
  importProjectBundle: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return apiFetch<ProjectRecord>('/api/v1/projects/import', { method: 'POST', body: form, headers: {} });
  },
  listProjects: (query?: string, seriesId?: string) => {
    const params = new URLSearchParams();
    if (query) params.set('query', query);
    if (seriesId) params.set('series_id', seriesId);
    const qs = params.toString();
    return apiFetch<{ items: ProjectRecord[]; total: number }>(`/api/v1/projects${qs ? `?${qs}` : ''}`);
  },
  createProject: (payload: { title: string; prompt: string; active_mode?: string; settings?: Record<string, unknown>; idempotency_key?: string }) =>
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
  exportProject: (
    projectId: string,
    payload: { format: string; preset?: string; aspect?: string; loudness?: string; fast?: boolean; at?: number; chapter_shot_id?: string; naming_template?: string },
  ) =>
    apiFetch<{ id?: string; state: string; wait_reason?: string | null; download_url?: string; download_filename?: string; delivery_filename?: string; draft?: string }>(
      `/api/v1/projects/${projectId}/exports`,
      { method: 'POST', body: JSON.stringify(payload) },
    ),
  createRender: (
    projectId: string,
    payload: { timeline_revision?: string; preset?: string; aspect?: string; loudness?: string; fast?: boolean; at?: number; chapter_shot_id?: string; idempotency_key?: string } = {},
  ) =>
    apiFetch<JobRecord>(`/api/v1/projects/${encodeURIComponent(projectId)}/renders`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listDeliveries: (projectId: string) => apiFetch<{ items: DeliveryItem[] }>(`/api/v1/projects/${projectId}/deliveries`),
  batchExport: (items: BatchExportItemReq[]) => apiFetch<BatchExportResponse>('/api/v1/exports/batch', { method: 'POST', body: JSON.stringify({ items }) }),
  pairingCode: (renew = false) =>
    apiFetch<{ pairing_code: string }>('/api/v1/pairing/code', renew ? { method: 'POST' } : undefined),
  createTakes: (projectId: string, shotIds: string[]) => apiFetch<{ items: Array<{ job: JobRecord; take_id: string }> }>(`/api/v1/projects/${projectId}/takes`, { method: 'POST', body: JSON.stringify({ shot_ids: shotIds }) }),
  createShotTake: (projectId: string, shotId: string, expectedRevision?: string, seed?: number) =>
    apiFetch<{ job: Record<string, unknown>; take_id: string }>(`/api/v1/projects/${projectId}/shots/${shotId}/takes`, {
      method: 'POST',
      body: JSON.stringify({ expected_revision: expectedRevision, capability: 'video.generate', ...(seed !== undefined ? { seed, params: { seed } } : {}) }),
    }),
  useOwnMedia: (projectId: string, shotId: string, assetId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/shots/${shotId}/media`, { method: 'POST', body: JSON.stringify({ asset_id: assetId }) }),
  listProductionTypes: () => apiFetch<{ items: Array<{ id: string; name: string; description: string }> }>('/api/v1/director/production-types'),
  listStyles: () =>
    apiFetch<{ items: Array<{ skill_id: string; display_name: string; description: string; category: string; has_preview: boolean }> }>('/api/v1/director/styles'),
  readDocument: async (file: File) => {
    const res = await fetch(`/api/v1/documents/text?filename=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    if (!res.ok) throw await readError(res);
    return (await res.json()) as { text: string };
  },
  selectShotTake: (projectId: string, shotId: string, takeId: string, expectedRevision?: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/shots/${shotId}/select`, {
      method: 'POST',
      body: JSON.stringify({ take_id: takeId, expected_revision: expectedRevision }),
    }),
  createJob: (projectId: string, capability: string, params: Record<string, unknown> = {}, assetIds: string[] = []) =>
    apiFetch<Record<string, unknown>>('/api/v1/jobs', {
      method: 'POST',
      body: JSON.stringify({ project_id: projectId, capability, params, asset_ids: assetIds }),
    }),
  listJobs: (projectId?: string) =>
    apiFetch<{ items: JobRecord[] }>(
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
  pauseJob: (jobId: string) => apiFetch<JobRecord>(`/api/v1/jobs/${jobId}/pause`, { method: 'POST' }),
  resumeJob: (jobId: string) => apiFetch<JobRecord>(`/api/v1/jobs/${jobId}/resume`, { method: 'POST' }),
  /** 接着最近的对话聊；fresh 是另开一个。 */
  openTalk: (projectId: string, fresh = false) => apiFetch<DirectorTalk>('/api/v1/agent/sessions', { method: 'POST', body: JSON.stringify({ project_id: projectId, fresh }) }),
  listTalks: (projectId: string) => apiFetch<{ items: Array<Omit<DirectorTalk, 'messages'>> }>(`/api/v1/agent/sessions?project_id=${encodeURIComponent(projectId)}`),
  getTalk: (id: string) => apiFetch<DirectorTalk>(`/api/v1/agent/sessions/${id}`),
  deleteTalk: (id: string) => apiFetch<unknown>(`/api/v1/agent/sessions/${id}`, { method: 'DELETE' }),
  askDirector: (id: string, text: string, mentions: Mentioned[], afterShotId?: string) => apiFetch<DirectorTalk>(`/api/v1/agent/sessions/${id}/messages`, { method: 'POST', body: JSON.stringify({ text, mentions, after_shot_id: afterShotId }) }),
  applyAgentPlan: (planId: string, optionId: string) => apiFetch<unknown>(`/api/v1/agent/plans/${planId}/apply`, { method: 'POST', body: JSON.stringify({ approval_id: crypto.randomUUID(), option_id: optionId }) }),
  previewAgentPlan: (planId: string, body: { expected_revision?: string; option_id?: string } = {}) =>
    apiFetch<AgentPlanPreviewResponse>(`/api/v1/agent/plans/${encodeURIComponent(planId)}/preview`, { method: 'POST', body: JSON.stringify(body) }),
  decidePlanItem: (planId: string, optionId: string, action: 'reject' | 'undo' | 'reopen') => apiFetch<unknown>(`/api/v1/agent/plans/${planId}/items/${optionId}/${action}`, { method: 'POST', body: '{}' }),
  createWorkflow: (payload: { schema: Record<string, unknown>; version?: string; idempotency_key?: string }) =>
    apiFetch<WorkflowDefRecord>('/api/v1/workflows', { method: 'POST', body: JSON.stringify(payload) }),
  startWorkflowRun: (projectId: string, inputs: Record<string, unknown>) =>
    apiFetch<WorkflowRunState>('/api/v1/workflows/film/runs', { method: 'POST', body: JSON.stringify({ project_id: projectId, inputs, idempotency_key: crypto.randomUUID() }) }),
  startCustomWorkflowRun: (workflowId: string, payload: { project_id: string; version?: string; inputs?: Record<string, unknown>; budget?: Record<string, unknown>; idempotency_key?: string }) =>
    apiFetch<WorkflowRunState>(`/api/v1/workflows/${encodeURIComponent(workflowId)}/runs`, { method: 'POST', body: JSON.stringify({ idempotency_key: crypto.randomUUID(), ...payload }) }),
  getWorkflowRun: (runId: string) => apiFetch<WorkflowRunState>(`/api/v1/runs/${encodeURIComponent(runId)}`),
  stopRun: (runId: string) => apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/stop`, { method: 'POST' }),
  directorScript: (projectId: string) => apiFetch<DirectorScript>(`/api/v1/projects/${projectId}/director/script`),
  editDirectorScript: (projectId: string, edits: Record<string, string>) =>
    apiFetch<DirectorScript>(`/api/v1/projects/${projectId}/director/script`, { method: 'PUT', body: JSON.stringify({ edits }) }),
  importDirectorFiles: (projectId: string, payload: { production_type?: string; files: Record<string, unknown> }) =>
    apiFetch<{ project: ProjectRecord }>(`/api/v1/projects/${encodeURIComponent(projectId)}/director/import`, { method: 'POST', body: JSON.stringify(payload) }),
  blind: (projectId: string, shotId: string) => apiFetch<BlindTest>(`/api/v1/projects/${projectId}/shots/${shotId}/blind`),
  startBlind: (projectId: string, shotId: string, models: string[]) => apiFetch<BlindTest>(`/api/v1/projects/${projectId}/shots/${shotId}/blind`, { method: 'POST', body: JSON.stringify({ models }) }),
  voteBlind: (projectId: string, shotId: string, vote: string) => apiFetch<{ names: Record<string, string>; score: BlindTest['score'] }>(`/api/v1/projects/${projectId}/shots/${shotId}/blind/vote`, { method: 'POST', body: JSON.stringify({ vote }) }),
  /** 这一场几个镜头连着拍。 */
  filmScene: (projectId: string, sceneId: string) => apiFetch<{ job: JobRecord }>(`/api/v1/projects/${projectId}/scenes/${encodeURIComponent(sceneId)}/film`, { method: 'POST' }),
  /** 改过人物、气质或描述以后，还是旧样子的镜头。 */
  outOfDate: (projectId: string) => apiFetch<{ items: { shot_id: string; number: number; title: string; locked: boolean; why: string[] }[] }>(`/api/v1/projects/${projectId}/out-of-date`),
  addClip: (projectId: string, shotId: string, asset_id: string, start: number, end: number) => apiFetch<{ clips: ShotClip[] }>(`/api/v1/projects/${projectId}/shots/${shotId}/clips`, { method: 'POST', body: JSON.stringify({ asset_id, start, end }) }),
  dropClip: (projectId: string, shotId: string, assetId: string) => apiFetch<{ clips: ShotClip[] }>(`/api/v1/projects/${projectId}/shots/${shotId}/clips/${assetId}`, { method: 'DELETE' }),
  /** 两段视频左右并排合成的一段。 */
  besideUrl: (left: string, right: string) => `${API_BASE}/api/v1/assets/${left}/beside/${right}`,
  continuity: (projectId: string) => apiFetch<ContinuityRecord>(`/api/v1/projects/${projectId}/continuity`),
  checkContinuity: (projectId: string, want: string) => apiFetch<ContinuityRecord>(`/api/v1/projects/${projectId}/continuity`, { method: 'POST', body: JSON.stringify({ want }) }),
  setStates: (projectId: string, shotId: string, states: ShotState[]) => apiFetch<ContinuityRecord>(`/api/v1/projects/${projectId}/shots/${shotId}/states`, { method: 'PUT', body: JSON.stringify({ states }) }),
  fitLength: (projectId: string, want: string) => apiFetch<LengthPlan>(`/api/v1/projects/${projectId}/fit`, { method: 'POST', body: JSON.stringify({ want }) }),
  splitChapters: (projectId: string) => apiFetch<{ chapters: Chapter[] }>(`/api/v1/projects/${projectId}/chapters`, { method: 'POST', body: JSON.stringify({}) }),
  keepChapters: (projectId: string, chapters: Chapter[]) => apiFetch<{ chapters: Chapter[] }>(`/api/v1/projects/${projectId}/chapters`, { method: 'PUT', body: JSON.stringify({ chapters }) }),
  /** 用户看过成片，说可以交付。 */
  filmSeen: (projectId: string) => apiFetch<Delivery>(`/api/v1/projects/${projectId}/film/seen`, { method: 'POST' }),
  /** 请 AI 看一遍做好的镜头，只提意见。 */
  aiReview: (projectId: string) => apiFetch<{ overall: string }>(`/api/v1/projects/${projectId}/review`, { method: 'POST' }),
  takeAdvice: (projectId: string, shotId: string) => apiFetch<{ prompt: string }>(`/api/v1/projects/${projectId}/shots/${shotId}/advice`, { method: 'POST' }),
  directorTip: (projectId: string, shotId?: string, request = '') =>
    apiFetch<DirectorTip>(`/api/v1/projects/${projectId}/director/tip`, { method: 'POST', body: JSON.stringify({ shot_id: shotId, request }) }),
  listTakes: (projectId: string, shotId: string) => apiFetch<{ items: ShotTake[] }>(`/api/v1/projects/${projectId}/shots/${shotId}/takes`),
  backup: () => apiFetch<BackupState>('/api/v1/platform/backup'),
  backupVerifyLog: () => apiFetch<BackupVerifyLog>('/api/v1/platform/backup/verify-log'),
  pendingConfirmJobs: () => apiFetch<{ items: JobRecord[]; count: number }>('/api/v1/platform/backup/pending-confirm'),
  chooseBackup: (place: string, hour?: number) =>
    apiFetch<BackupState>('/api/v1/platform/backup', { method: 'PUT', body: JSON.stringify({ place, ...(hour !== undefined ? { hour } : {}) }) }),
  runBackup: () => apiFetch<{ doing: string }>('/api/v1/platform/backup/run', { method: 'POST', body: '{}' }),
  restoreBackup: (id: string) => apiFetch<{ doing: string }>('/api/v1/platform/backup/restore', { method: 'POST', body: JSON.stringify({ id }) }),
  confirmBackupJob: (jobId: string, decision: string, confirmationToken: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/platform/backup/confirm-job/${encodeURIComponent(jobId)}`, {
      method: 'POST',
      body: JSON.stringify({ decision, confirmation_token: confirmationToken }),
    }),
  platformOptions: () => apiFetch<PlatformOptions>('/api/v1/platform/options'),
  useOwnSheet: (projectId: string, name: string, assetId: string) =>
    apiFetch<Record<string, unknown>>(`/api/v1/projects/${projectId}/sheets/${encodeURIComponent(name)}/media`, { method: 'POST', body: JSON.stringify({ asset_id: assetId }) }),
  latestRun: (projectId: string) => apiFetch<WorkflowRunState | null>(`/api/v1/projects/${projectId}/runs/latest`),
  pauseRun: (runId: string) => apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/pause`, { method: 'POST', body: '{}' }),
  resumeRun: (runId: string) => apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/resume`, { method: 'POST', body: '{}' }),
  approveRun: (runId: string, stepId: string, decision: string) =>
    apiFetch<WorkflowRunState>(`/api/v1/runs/${runId}/approve`, {
      method: 'POST',
      body: JSON.stringify({ step_id: stepId, decision }),
    }),
  listAssets: (projectId?: string) =>
    apiFetch<{ items: AssetRecord[] }>(
      `/api/v1/assets${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
    ),
  probeTusCapabilities: async () => {
    const res = await fetch(`${API_BASE}/api/v1/assets/tus`, { method: 'OPTIONS' });
    return parseTusOptions(res);
  },
  headTusUpload: async (uploadId: string) => {
    const res = await fetch(`${API_BASE}/api/v1/assets/tus/${encodeURIComponent(uploadId)}`, {
      method: 'HEAD',
      headers: { 'Tus-Resumable': '1.0.0' },
    });
    if (!res.ok) throw await readError(res);
    return {
      offset: Number(res.headers.get('upload-offset') ?? 0),
      length: Number(res.headers.get('upload-length') ?? 0),
      assetId: res.headers.get('x-asset-id'),
    };
  },
  patchTusChunk: async (uploadId: string, chunk: Blob | ArrayBuffer, offset: number) => {
    const res = await fetch(`${API_BASE}/api/v1/assets/tus/${encodeURIComponent(uploadId)}`, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Offset': String(offset),
        'Content-Type': 'application/offset+octet-stream',
      },
      body: chunk,
    });
    if (!res.ok) throw await readError(res);
    return {
      offset: Number(res.headers.get('upload-offset') ?? offset),
      assetId: res.headers.get('x-asset-id'),
    };
  },
  cancelTusUpload: async (uploadId: string) => {
    const res = await fetch(`${API_BASE}/api/v1/assets/tus/${encodeURIComponent(uploadId)}`, {
      method: 'DELETE',
      headers: { 'Tus-Resumable': '1.0.0' },
    });
    if (!res.ok && res.status !== 204 && res.status !== 404) throw await readError(res);
    return { upload_id: uploadId, terminated: true };
  },
  uploadAssetFile: async (file: File, projectId?: string, opts?: UploadAssetOptions): Promise<AssetRecord> => {
    const buf = await file.arrayBuffer();
    const sha256 = await sha256Hex(buf);
    const tusRoute = { endpoint: `${API_BASE}/api/v1/assets/tus`, method: 'POST' as const };
    if (shouldUseTusUpload(file, opts)) {
      try {
        const res = await runTusUpload(tusRoute.endpoint, file, sha256, projectId, opts, async (assetId) => {
          const list = await narralumeApi.listAssets(projectId);
          return list.items.find((a) => (assetId && a.id === assetId) || (a.original_name === file.name && a.size === buf.byteLength)) ?? null;
        });
        if ('aborted' in res) throw new ApiError(499, '已取消断点续传');
        return res.asset;
      } catch (err) {
        if (err instanceof ApiError && err.status === 499) throw err;
      }
    }
    opts?.onProgress?.({ bytesSent: 0, bytesTotal: buf.byteLength, percent: 0, uploadId: null, viaTus: false });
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
    if (!put.ok) throw await readError(put);
    opts?.onProgress?.({ bytesSent: buf.byteLength, bytesTotal: buf.byteLength, percent: 100, uploadId: init.upload_id, viaTus: false });
    return apiFetch<AssetRecord>(`/api/v1/assets/uploads/${init.upload_id}/commit`, {
      method: 'POST',
      body: JSON.stringify({ sha256, project_id: projectId, ...(opts?.rightsBasis ? { rights_basis: opts.rightsBasis } : {}) }),
    });
  },
  /** asset、shot：打开时正对着要改的那个。 */
  openCanvas: (projectId: string, theme: string, asset_ids: string[] = [], shot_id = '') => apiFetch<{ url: string; directory: string; stage: string; name: string }>(`/api/v1/projects/${projectId}/canvas`, { method: 'POST', body: JSON.stringify({ theme, asset_ids, shot_id }) }),
  stageExports: (projectId: string) => apiFetch<{ items: StageExport[] }>(`/api/v1/projects/${projectId}/stage/exports`, { method: 'POST' }),
  stageDone: (projectId: string, folder: string) => apiFetch<{ ok: boolean }>(`/api/v1/projects/${projectId}/stage/done`, { method: 'POST', body: JSON.stringify({ folder }) }),
  collectCanvas: (projectId: string) => apiFetch<{ added: number; changed: number }>(`/api/v1/projects/${projectId}/canvas/collect`, { method: 'POST' }),
  canvasLook: (theme: string) => apiFetch<{ theme: string }>('/api/v1/canvas/look', { method: 'PUT', body: JSON.stringify({ theme }) }),
  createAssetProxy: (assetId: string) => apiFetch<{ job: JobRecord; proxy_ids: string[] }>(`/api/v1/assets/${assetId}/proxy`, { method: 'POST', body: '{}' }),
  normalizeAsset: (assetId: string, body: { target_fps?: number; force?: boolean } = {}) =>
    apiFetch<{
      asset_id?: string;
      status?: string;
      already_cfr?: boolean;
      normalized?: boolean;
      fps?: number | null;
      target_fps?: number | null;
      job?: JobRecord | null;
      job_id?: string | null;
      normalized_asset_id?: string | null;
      message?: string;
    }>(`/api/v1/assets/${encodeURIComponent(assetId)}/normalize`, { method: 'POST', body: JSON.stringify(body) }),
  listSeries: () => apiFetch<{ items: SeriesRecord[] }>('/api/v1/series'),
  createSeries: (payload: { title: string; logline: string; genre?: string }) =>
    apiFetch<Record<string, unknown>>('/api/v1/series', { method: 'POST', body: JSON.stringify(payload) }),
  listCharacters: (projectId?: string) =>
    apiFetch<{ items: Array<Record<string, unknown>> }>(
      `/api/v1/characters${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`,
    ),
  createCharacter: (payload: { project_id?: string; name: string; role: string; appearance: string; costume: string }) =>
    apiFetch<Record<string, unknown>>('/api/v1/characters', { method: 'POST', body: JSON.stringify(payload) }),
  updateCharacter: (id: string, payload: { name: string; appearance: string; costume: string }) =>
    apiFetch<Record<string, unknown>>(`/api/v1/characters/${id}`, { method: 'PUT', body: JSON.stringify(payload) }),
  installEngine: (worker_id: string, engine: string) => apiFetch<JobRecord>(`/api/v1/workers/${worker_id}/engines/${engine}/install`, { method: 'POST' }),
  downloadModels: (worker_id: string, templates: string[] = []) => apiFetch<JobRecord>('/api/v1/models/download', { method: 'POST', body: JSON.stringify({ worker_id, templates }) }),
  listModels: () => apiFetch<{ items: ModelEntry[] }>('/api/v1/models'),
  switchModel: (id: string, on: boolean) => apiFetch<{ off: string[] }>(`/api/v1/models/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ on }) }),
  modelLibrary: (stage: string, query: string) => apiFetch<{ stages: Array<{ id: string; name: string }>; items: LibraryModel[] }>(`/api/v1/models/library?${new URLSearchParams({ stage, query })}`),
  addFromLibrary: (stage: string, template: string) => apiFetch<KitItem>(`/api/v1/toolbox/stages/${stage}/library`, { method: 'POST', body: JSON.stringify({ template }) }),
  renewKitItem: (id: string) => apiFetch<KitItem & { changed: boolean }>(`/api/v1/toolbox/items/${id}/renew`, { method: 'POST', body: '{}' }),
  removeModel: (what: { worker_id: string; model: string } | { item: string }) => apiFetch<JobRecord>('/api/v1/models/remove', { method: 'POST', body: JSON.stringify(what) }),
  getCluster: () => apiFetch<{ workers: ClusterWorker[]; active_jobs: JobRecord[] }>('/api/v1/cluster'),
  preferences: () => apiFetch<Preferences>('/api/v1/platform/preferences'),
  savePreferences: (change: { ai?: string; ai_model?: string; defaults?: Record<string, unknown> }) =>
    apiFetch<Preferences>('/api/v1/platform/preferences', { method: 'PUT', body: JSON.stringify(change) }),
  checkAi: () => apiFetch<{ answer: string }>('/api/v1/platform/ai/check', { method: 'POST' }),
  handoff: (projectId: string) => apiFetch<Handoff>(`/api/v1/projects/${projectId}/director/handoff`),
  answerHandoff: (projectId: string, stage: string, answer: string) =>
    apiFetch<Handoff>(`/api/v1/projects/${projectId}/director/handoff`, { method: 'POST', body: JSON.stringify({ stage, answer }) }),
  viralOptions: () => apiFetch<ViralOptions>('/api/v3/viral/options'),
  listTrends: (query: TrendNarrow & { sort?: string; cursor?: string; limit?: string; saved?: string }) =>
    apiFetch<{ items: TrendCandidate[]; topics: Array<{ name: string; count: number; observed_at: string }>; places: Record<string, { state: string; count: number }>; next_cursor: string | null }>(`/api/v3/trends/candidates?${asked(query)}`),
  collectTrends: (payload: { source: string; keyword?: string; window?: string; handoff?: boolean; answer?: string }) =>
    apiFetch<{ job_id: string; prompt?: string }>('/api/v3/trends/collect', { method: 'POST', body: JSON.stringify(payload) }),
  rankTrends: (query: TrendNarrow & { metric: string }) => apiFetch<TrendRanking>(`/api/v3/trends/cohorts?${asked(query)}`),
  /** 从平台后台导出的表：先读出来给人看，点头了再入库。 */
  readTrendTable: (name: string, table: string) => apiFetch<{ import_id: string }>('/api/v3/trends/imports', { method: 'POST', body: JSON.stringify({ source_id: name, table }) }),
  trendImport: (id: string) => apiFetch<TrendImport>(`/api/v3/trends/imports/${id}`),
  commitTrendImport: (id: string) => apiFetch<{ candidate_ids: string[] }>(`/api/v3/trends/imports/${id}/commit`, { method: 'POST', body: JSON.stringify({ idempotency_key: id }) }),
  listAdvice: () => apiFetch<{ items: TrendAdvice[] }>('/api/v3/trends/advice'),
  askAdvice: (query: TrendNarrow, how: { want: string; handoff?: boolean; answer?: string; seen?: string[] }) =>
    apiFetch<TrendAdvice & { prompt?: string; seen?: string[] }>(`/api/v3/trends/advice?${asked(query)}`, { method: 'POST', body: JSON.stringify(how) }),
  watchedTrends: () => apiFetch<TrendWatch>('/api/v3/trends/watch'),
  watchTrend: (item: { source: string; keyword: string; window?: string; on: boolean }) => apiFetch<TrendWatch>('/api/v3/trends/watch', { method: 'PUT', body: JSON.stringify(item) }),
  getJob: (jobId: string) => apiFetch<JobRecord>(`/api/v1/jobs/${jobId}`),
  markTrend: (id: string, action: 'save' | 'exclude') =>
    apiFetch<Record<string, unknown>>(`/api/v3/trends/candidates/${id}/disposition`, { method: 'POST', body: JSON.stringify({ action }) }),
  createTrendSnapshot: (payload: { candidate_id: string; observed_at: string; metrics: Record<string, unknown>; source_receipt: string }) =>
    apiFetch<{ snapshot_id: string; quality_flags: string[] }>('/api/v3/trends/snapshots', { method: 'POST', body: JSON.stringify(payload) }),
  listReferences: () => apiFetch<{ items: ReferenceVideo[] }>('/api/v3/references'),
  addReference: async (source: { url?: string; source_url?: string; asset_id?: string; title?: string; text?: string; summary?: string; tags?: string[] }, permission: string) => {
    const sourceUrl = source.url ?? source.source_url;
    const payload = sourceUrl ? { ...source, url: sourceUrl } : source;
    const ref = await apiFetch<{ reference_id: string }>('/api/v3/references', { method: 'POST', body: JSON.stringify({ permission, source_asset_id_or_metadata: payload }) });
    if (!source.text) {
      if (permission === 'public_reference_abstract_only' && sourceUrl && !source.asset_id) {
        await narralumeApi.publicStudyPrep(ref.reference_id, {
          title: source.title,
          summary: source.summary,
          source_url: sourceUrl,
          tags: source.tags,
        });
      } else {
        await narralumeApi.analyzeReference(ref.reference_id);
      }
    }
    return ref.reference_id;
  },
  publicStudyPrep: (referenceId: string, body: PublicStudyPrepRequest = {}) =>
    apiFetch<PublicStudyPrepResponse>(`/api/v3/references/${encodeURIComponent(referenceId)}/public-study-prep`, { method: 'POST', body: JSON.stringify(body) }),
  /** 上次选了让谁看画面，这次照旧；选订阅的那次就是同意。 */
  analyzeReference: (id: string, eyes = localStorage.getItem('narralume.eyes') ?? '') =>
    apiFetch<Record<string, unknown>>(`/api/v3/references/${id}/analyze`, { method: 'POST', body: JSON.stringify(eyes ? { engine_policy: eyes, consent_id: eyes === 'ai' ? 'frames-to-subscription' : null } : {}) }),
  /** 一段录音变成文字，在主控这台电脑上听写。 */
  voiceText: (sound: Blob) => apiFetch<{ text: string }>('/api/v1/voice/text', { method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: sound }),
  listEyes: () => apiFetch<{ items: Eyes[] }>('/api/v3/references/eyes'),
  getStudy: (id: string) => apiFetch<{ study: ScriptStudy | null; text: string | null }>(`/api/v3/references/${id}/study`),
  studyScript: (id: string, how: { handoff?: boolean; answer?: string } = {}) => apiFetch<{ study?: ScriptStudy; prompt?: string }>(`/api/v3/references/${id}/study`, { method: 'POST', body: JSON.stringify(how) }),
  stopWriting: (key: string) => apiFetch<{ stopped: boolean }>(`/api/v3/writing/${key}/stop`, { method: 'POST' }),
  judgeVariants: (id: string, alternatives: Variant[]) => apiFetch<{ alternatives: Variant[]; pick: string | null; pick_why: string }>(`/api/v3/adaptations/${id}/judge`, { method: 'POST', body: JSON.stringify({ alternatives }) }),
  improveVariant: (id: string, alternatives: Variant[], variant_id: string, request?: string) =>
    apiFetch<{ alternatives: Variant[] }>(`/api/v3/adaptations/${id}/improve`, { method: 'POST', body: JSON.stringify({ alternatives, variant_id, ...(request ? { request } : {}) }) }),
  referenceAnalysis: (id: string) => apiFetch<ReferenceAnalysis>(`/api/v3/references/${id}/analysis`),
  editAnalysis: (id: string, command: 'split' | 'merge' | 'retime' | 'describe' | 'confirm', revision: number, payload: { shot_id: string; tick?: number; look?: Record<string, string>; text?: string }) =>
    apiFetch<Record<string, unknown>>(`/api/v3/references/${id}/analysis/commands`, { method: 'POST', body: JSON.stringify({ command, expected_revision: revision, payload }) }),
  linkAssets: (projectId: string, assetIds: string[]) => apiFetch<{ linked_assets: string[] }>(`/api/v1/projects/${projectId}/assets`, { method: 'POST', body: JSON.stringify({ asset_ids: assetIds }) }),
  createRecipe: (referenceIds: string[]) => apiFetch<Recipe>('/api/v3/recipes', { method: 'POST', body: JSON.stringify({ reference_analysis_ids: referenceIds }) }),
  getRecipe: (id: string) => apiFetch<Recipe>(`/api/v3/recipes/${id}`),
  editRecipe: (id: string, revision: number, change: Partial<RecipeParts> & { learn?: { source_reference_id: string; trait: string }; restored?: boolean }) =>
    apiFetch<Recipe>(`/api/v3/recipes/${id}/commands`, { method: 'POST', body: JSON.stringify({ expected_revision: revision, ...change }) }),
  /** 几条参考各学什么、哪里打架、怎么取舍。 */
  blendRecipe: (id: string, how: BlendRecipeOptions = {}) => apiFetch<Recipe & { prompt?: string }>(`/api/v3/recipes/${id}/blend`, { method: 'POST', body: JSON.stringify(how) }),
  /** 配方或稿子以前的样子。 */
  oldDrafts: <T>(ownerId: string) => apiFetch<{ items: Array<OldDraft<T>> }>(`/api/v3/drafts/${ownerId}/history`),
  listDrafts: (referenceIds: string[]) => apiFetch<{ items: VariantDraft[] }>(`/api/v3/adaptations?references=${referenceIds.join(',')}`),
  getDraft: (id: string) => apiFetch<VariantDraft>(`/api/v3/adaptations/${id}`),
  saveVariants: (id: string, revision: number, alternatives: Variant[], more: { script?: Record<string, unknown>; restored?: boolean } = {}) =>
    apiFetch<{ revision: number }>(`/api/v3/adaptations/${id}/commands`, { method: 'POST', body: JSON.stringify({ expected_revision: revision, alternatives, ...more }) }),
  /** 和参考片逐项比，一次看几个写在配置里。 */
  checkOriginal: (id: string, alternatives: Variant[]) => apiFetch<{ alternatives: Variant[] }>(`/api/v3/adaptations/${id}/original`, { method: 'POST', body: JSON.stringify({ alternatives }) }),
  adaptPrompt: (recipeId: string, brief: AdaptRecipePayload) =>
    apiFetch<{ prompt: string }>(`/api/v3/recipes/${recipeId}/adapt`, { method: 'POST', body: JSON.stringify({ ...brief, handoff: true }) }),
  writeVariants: (recipeId: string, brief: AdaptRecipePayload) =>
    apiFetch<VariantDraft>(`/api/v3/recipes/${recipeId}/adapt`, { method: 'POST', body: JSON.stringify(brief) }),
  adaptRecipe: (recipeId: string, brief: AdaptRecipePayload) =>
    apiFetch<VariantDraft>(`/api/v3/recipes/${recipeId}/adapt`, { method: 'POST', body: JSON.stringify(brief) }),
  /** 稿子定下来，返回定稿编号。没勾的版本通过 exclusions 排除，不阻挡已勾版本开拍。 */
  settleVariants: async (adaptationId: string, revision: number, exclusions: string[] = []) =>
    (await apiFetch<{ workflow_draft_id: string }>(`/api/v3/adaptations/${adaptationId}/approve`, { method: 'POST', body: JSON.stringify({ revision, ...(exclusions.length ? { exclusions } : {}) }) })).workflow_draft_id,
  /** 开工前先列清楚要做多少。together：写成一套稿子，几个版本共用的镜头只做一次。 */
  planVariants: (draft: string, options: { variant_ids: string[]; together?: boolean; handoff?: boolean; answer?: string }) =>
    apiFetch<{ plan_id: string; revision: number; cost_estimate: BatchCost; prompt?: string }>('/api/v3/production/preview', { method: 'POST', body: JSON.stringify({ workflow_draft_id: draft, ...options }) }),
  /** revision：用户看过、同意开做的是哪一版稿子。 */
  startBatch: (planId: string, revision: number) => apiFetch<{ run_id: string }>('/api/v3/production/runs', { method: 'POST', body: JSON.stringify({ plan_id: planId, expected_revision: revision, approval_id: crypto.randomUUID() }) }),
  listFlows: () => apiFetch<{ items: FlowCard[]; templates: Array<{ id: string; name: string; hint: string }> }>('/api/v1/flows'),
  flowDoor: () => apiFetch<{ header: string; key: string }>('/api/v1/flows/door'),
  openFlow: (flowId: string) => apiFetch<{ url: string }>('/api/v1/flows/open', { method: 'POST', body: JSON.stringify({ flow_id: flowId }) }),
  writeFlow: (want: string, flowId = '') => apiFetch<FlowDraft>('/api/v1/flows', { method: 'POST', body: JSON.stringify({ want, flow_id: flowId }) }),
  saveFlow: (body: { template?: string; flow?: FlowDraft['flow']; flow_id?: string }) => apiFetch<FlowCard>('/api/v1/flows', { method: 'POST', body: JSON.stringify(body) }),
  exportPortableFlow: (body: { workflow_id?: string; workflow?: Record<string, unknown>; referenced_models?: string[]; referenced_custom_nodes?: string[] }) =>
    apiFetch<Record<string, unknown>>('/api/v1/flows/portable/export', { method: 'POST', body: JSON.stringify(body) }),
  importPortableFlow: (bundle: Record<string, unknown>, dryRun = true) =>
    apiFetch<Record<string, unknown>>(`/api/v1/flows/portable/import?dry_run=${dryRun ? 'true' : 'false'}`, { method: 'POST', body: JSON.stringify(bundle) }),
  exportPortableWorkflow: (body: { workflow_id?: string; workflow?: Record<string, unknown>; referenced_models?: string[]; referenced_custom_nodes?: string[] }) =>
    apiFetch<Record<string, unknown>>('/api/v1/workflows/portable/export', { method: 'POST', body: JSON.stringify(body) }),
  importPortableWorkflow: (bundle: Record<string, unknown>, dryRun = true) =>
    apiFetch<Record<string, unknown>>(`/api/v1/workflows/portable/import?dry_run=${dryRun ? 'true' : 'false'}`, { method: 'POST', body: JSON.stringify(bundle) }),
  checkWorkflowRegression: (body: { workflows: Array<Record<string, unknown>>; object_info: Record<string, unknown> }) =>
    apiFetch<Record<string, unknown>>('/api/v1/workflows/regression-check', { method: 'POST', body: JSON.stringify(body) }),
  triggerFlowEvent: (body: { event_id: string; timezone?: string; source?: string; payload?: Record<string, unknown> }) =>
    apiFetch<Record<string, unknown>>('/api/v1/flows/trigger-event', { method: 'POST', body: JSON.stringify(body) }),
  listBatches: () => apiFetch<{ items: Batch[] }>('/api/v3/production/runs'),
  batchCommand: (runId: string, command: 'pause' | 'resume' | 'cancel' | 'retry' | 'lock-shot' | 'unlock-shot', shotId?: string) =>
    apiFetch<Batch>(`/api/v3/production/runs/${runId}/commands`, { method: 'POST', body: JSON.stringify({ command, shot_id: shotId }) }),
  batchShots: (runId: string) => apiFetch<{ shots: BatchShot[] }>(`/api/v3/production/runs/${runId}/quality`),
  batchFilms: (runId: string) => apiFetch<{ artifacts: BatchArtifact[] }>(`/api/v3/production/runs/${runId}/artifacts`),
  /** 用户自己看过一个镜头，说行还是不行。 */
  reviewShot: (runId: string, shot: BatchShot, fine: boolean, words: string) =>
    apiFetch<{ recorded: boolean }>(`/api/v3/production/runs/${runId}/review`, {
      method: 'POST',
      body: JSON.stringify({
        approval_scope: 'shot',
        finding: { finding_id: crypto.randomUUID(), revision_id: shot.revision_id, artifact_sha256: shot.asset!.sha256, shot_id: shot.shot_id, check: '用户看片', status: fine ? 'PASS' : 'FAIL', detail: words, evidence_ids: [shot.asset!.id], reviewer_kind: 'human', engine_lock: null },
      }),
    }),
  stateRights: (
    id: string,
    permission: string,
    extra?: { rights_scope?: RightsScope[]; proof_asset_id?: string; proof_hash?: string; expires_at?: string; note?: string },
  ) => apiFetch<ReferenceVideo>(`/api/v3/references/${id}/rights`, { method: 'POST', body: JSON.stringify({ permission, ...extra }) }),
  revokeReference: (id: string, body: ReferenceRevokeRequest) =>
    apiFetch<ReferenceRevokeResponse>(`/api/v3/references/${encodeURIComponent(id)}/revoke`, { method: 'POST', body: JSON.stringify(body) }),
  updateSeries: (seriesId: string, body: SeriesUpdateRequest) =>
    apiFetch<Record<string, unknown>>(`/api/v1/series/${encodeURIComponent(seriesId)}`, { method: 'PATCH', body: JSON.stringify(body) }),
  getSeriesLedger: (seriesId: string) =>
    apiFetch<SeriesLedgerView>(`/api/v1/series/${encodeURIComponent(seriesId)}/ledger`),
  commitSeriesLedger: (seriesId: string, body: SeriesLedgerCommitRequest) =>
    apiFetch<SeriesLedgerView & { audit_event_id: string }>(`/api/v1/series/${encodeURIComponent(seriesId)}/ledger/commit`, { method: 'POST', body: JSON.stringify(body) }),
  splitSeriesNovel: (seriesId: string, body: SeriesSplitNovelRequest) =>
    apiFetch<SeriesSplitNovelResponse>(`/api/v1/series/${encodeURIComponent(seriesId)}/split-novel`, { method: 'POST', body: JSON.stringify(body) }),
  produceSeries: (seriesId: string, body: SeriesProduceRequest) =>
    apiFetch<SeriesProduceResponse>(`/api/v1/series/${encodeURIComponent(seriesId)}/produce`, { method: 'POST', body: JSON.stringify(body) }),
  getSeriesProductionStatus: (seriesId: string) =>
    apiFetch<SeriesProductionStatus>(`/api/v1/series/${encodeURIComponent(seriesId)}/production-status`),
  controlSeries: (seriesId: string, body: SeriesControlRequest) =>
    apiFetch<SeriesControlResponse>(`/api/v1/series/${encodeURIComponent(seriesId)}/control`, { method: 'POST', body: JSON.stringify(body) }),
  postFeedback: (runId: string, payload: Record<string, unknown>) =>
    apiFetch<Record<string, unknown>>(`/api/v3/production/runs/${runId}/feedback`, { method: 'POST', body: JSON.stringify(payload) }),
  sound: (projectId: string) => apiFetch<SoundDeskData>(`/api/v1/projects/${projectId}/sound`),
  soundDo: (projectId: string, what: 'voices' | 'speak' | 'foley' | 'lips' | 'hear' | 'music' | 'original', body: Record<string, unknown>) => apiFetch<unknown>(`/api/v1/projects/${projectId}/sound/${what}`, { method: 'POST', body: JSON.stringify(body) }),
  soundLine: (projectId: string, body: { shot_id: string; index: number; text: string; who?: string; how?: string; at?: number }) => apiFetch<{ lines: number }>(`/api/v1/projects/${projectId}/sound/lines`, { method: 'PUT', body: JSON.stringify(body) }),
  soundNoMusic: (projectId: string) => apiFetch<unknown>(`/api/v1/projects/${projectId}/sound/music`, { method: 'DELETE' }),
  soundIdea: (projectId: string, want: string) => apiFetch<{ text: string }>(`/api/v1/projects/${projectId}/sound/music/idea`, { method: 'POST', body: JSON.stringify({ want }) }),
  castOptions: () => apiFetch<CastOptions>('/api/v1/cast/options'),
  listCast: (kind = '') => apiFetch<{ items: CastCard[] }>(`/api/v1/cast?kind=${kind}`),
  getCast: (id: string) => apiFetch<CastItem>(`/api/v1/cast/${id}`),
  createCast: (body: Record<string, unknown>) => apiFetch<CastItem>('/api/v1/cast', { method: 'POST', body: JSON.stringify(body) }),
  editCast: (id: string, body: { name?: string; tags?: string[] }) => apiFetch<CastItem>(`/api/v1/cast/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteCast: (id: string) => apiFetch<{ deleted: string }>(`/api/v1/cast/${id}`, { method: 'DELETE' }),
  castPrompt: (id: string) => apiFetch<{ prompt: string }>(`/api/v1/cast/${id}/design`, { method: 'POST', body: JSON.stringify({ handoff: true }) }),
  castStep: (id: string, step: 'design' | 'draw' | 'pick' | 'speak', body: Record<string, unknown>) => apiFetch<CastItem>(`/api/v1/cast/${id}/${step}`, { method: 'POST', body: JSON.stringify(body) }),
  joinCast: (projectId: string, castId: string, name = '') => apiFetch<{ name: string }>(`/api/v1/projects/${projectId}/cast`, { method: 'POST', body: JSON.stringify({ cast_id: castId, name }) }),
  listStages: (projectId = '') => apiFetch<{ groups: Array<{ id: string; name: string; stages: KitStage[] }> }>(`/api/v1/toolbox?project_id=${projectId}`),
  getStage: (stage: string, projectId = '') => apiFetch<KitStageDetail>(`/api/v1/toolbox/stages/${stage}?project_id=${projectId}`),
  /** choice 为空：这部片子不再单独设置，跟着所有片子用。 */
  chooseKit: (stage: string, projectId: string, choice: KitChoice | null) =>
    apiFetch<KitStageDetail>(`/api/v1/toolbox/stages/${stage}/choice`, { method: 'PUT', body: JSON.stringify({ project_id: projectId, ...(choice ?? { follow: true }) }) }),
  newKitItem: (stage: string, body: { kind: string; name: string; body?: string; template?: string }) => apiFetch<KitItem>(`/api/v1/toolbox/stages/${stage}/items`, { method: 'POST', body: JSON.stringify(body) }),
  uploadKitItem: (stage: string, kind: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return apiFetch<KitItem>(`/api/v1/toolbox/stages/${stage}/upload?kind=${kind}`, { method: 'POST', body: form, headers: {} });
  },
  getKitItem: (id: string) => apiFetch<KitItem>(`/api/v1/toolbox/items/${id}`),
  getKitItemVersion: (id: string, version: number) =>
    apiFetch<{ body: string }>(`/api/v1/toolbox/items/${encodeURIComponent(id)}/versions/${version}`),
  editKitItem: (id: string, body: { name?: string; body?: string; note?: string; words?: string; strength?: number; slots?: Record<string, string>; inputs?: Record<string, string[]> }) => apiFetch<KitItem>(`/api/v1/toolbox/items/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  lookAtModel: (link: string) => apiFetch<LoraFound>('/api/v1/models/look', { method: 'POST', body: JSON.stringify({ link }) }),
  loraFamilies: () => apiFetch<LoraFound['families']>('/api/v1/models/families'),
  importModel: (body: { stage: string; family: string; name: string; words: string; strength: number; link: string; sha256: string; asset_id: string }) => apiFetch<{ id: string }>('/api/v1/models/import', { method: 'POST', body: JSON.stringify(body) }),
  restoreKitItem: (id: string, version: number) => apiFetch<KitItem>(`/api/v1/toolbox/items/${id}/restore`, { method: 'POST', body: JSON.stringify({ version }) }),
  recognizeKitItem: (id: string) => apiFetch<KitItem>(`/api/v1/toolbox/items/${id}/recognize`, { method: 'POST', body: '{}' }),
  downloadForKitItem: (id: string) => apiFetch<{ job_id: string }>(`/api/v1/toolbox/items/${id}/download`, { method: 'POST', body: '{}' }),
  deleteKitItem: (id: string) => apiFetch<{ deleted: string }>(`/api/v1/toolbox/items/${id}`, { method: 'DELETE' }),
  better: (req: { kind: 'video' | 'image' | 'edit'; text: string; want: string; shot_id?: string }) => apiFetch<{ text: string; why: string }>('/api/v1/toolbox/better', { method: 'POST', body: JSON.stringify(req) }),
  polishPrompt: (stage: string, body: string, want: string) => apiFetch<{ text: string; why: string }>(`/api/v1/toolbox/stages/${stage}/polish`, { method: 'POST', body: JSON.stringify({ body, want }) }),
  search: (q: string) => apiFetch<SearchHits>(`/api/v1/search?q=${encodeURIComponent(q)}`),
  makeOptions: () => apiFetch<{ kinds: MakeKind[]; looks: Array<{ id: string; name: string }> }>('/api/v1/make/options'),
  howMade: (job: string) => apiFetch<HowItWasMade>(`/api/v1/make/${job}/how`),
  makeAgain: (job: string) => apiFetch<JobRecord>(`/api/v1/make/${job}/again`, { method: 'POST', body: '{}' }),
  listPresets: () => apiFetch<{ items: MakePreset[] }>('/api/v1/make/presets'),
  keepPreset: (name: string, asked: MakeAsk) => apiFetch<MakePreset>('/api/v1/make/presets', { method: 'POST', body: JSON.stringify({ name, asked }) }),
  make: (body: Record<string, unknown>) => apiFetch<{ items: JobRecord[] }>('/api/v1/make', { method: 'POST', body: JSON.stringify(body) }),
  listMade: () => apiFetch<{ items: JobRecord[] }>('/api/v1/make'),
  listTrash: () => apiFetch<{ items: ProjectRecord[] }>('/api/v1/projects?filters=trash'),
  trashProjects: (project_ids: string[], on = true) => apiFetch<unknown>('/api/v1/projects/trash', { method: 'POST', body: JSON.stringify({ project_ids, on }) }),
  purgeProjects: (project_ids: string[]) => apiFetch<unknown>('/api/v1/projects/purge', { method: 'POST', body: JSON.stringify({ project_ids }) }),
  duplicateProject: (id: string) => apiFetch<ProjectRecord>(`/api/v1/projects/${id}/duplicate`, { method: 'POST', body: '{}' }),
  arrangeProjects: (project_ids: string[], change: { series_id?: string; cover_asset_id?: string }) => apiFetch<unknown>('/api/v1/projects/arrange', { method: 'POST', body: JSON.stringify({ project_ids, ...change }) }),
  deleteSeries: (id: string) => apiFetch<unknown>(`/api/v1/series/${id}`, { method: 'DELETE' }),
  /** 剪辑台自带的 AI 剪辑：能选的剪法、开项目、问哪里。 */
  roughOptions: () => apiFetch<{ start: string; ratio: string; listen: string; styles: Array<{ id: string; what: string }> }>('/api/v1/rough/options'),
  startRough: (body: { asset_ids: string[]; style: string; ratio: string; want: string }) => apiFetch<{ project_id: string }>('/api/v1/rough', { method: 'POST', body: JSON.stringify(body) }),
  cutConnection: (projectId: string) => apiFetch<{ provider: string; path: string; model: string; say: string | null }>(`/api/v1/rough/${projectId}/connection`),
  touchupOptions: () => apiFetch<{ groups: Array<{ name: string; items: TouchupTool[] }> }>('/api/v1/touchup/options'),
  touchUp: (body: Record<string, unknown>) => apiFetch<{ items: JobRecord[] }>('/api/v1/touchup', { method: 'POST', body: JSON.stringify(body) }),
  writeScript: (assetIds: string[], want: string) => apiFetch<{ script: string }>('/api/v1/touchup/script', { method: 'POST', body: JSON.stringify({ asset_ids: assetIds, want }) }),
  words: (assetId: string) => apiFetch<{ lines: WordLine[]; job: JobRecord | null; duration_s: number | null; ask: { count: number[]; seconds: number[] }; languages: string[] }>(`/api/v1/touchup/words?asset_id=${assetId}`),
  translate: (body: { language: string; lines: WordLine[]; want: string }) => apiFetch<{ lines: string[] }>('/api/v1/touchup/translate', { method: 'POST', body: JSON.stringify(body) }),
  subtitled: (body: { project_id: string; language: string; aspects: string[]; reframe?: boolean }) => apiFetch<{ items: JobRecord[] }>('/api/v1/touchup/subtitled', { method: 'POST', body: JSON.stringify(body) }),
  highlights: (body: { asset_id: string; count: number; seconds: number; want: string }) => apiFetch<{ clips: HighlightClip[] }>('/api/v1/touchup/highlights', { method: 'POST', body: JSON.stringify(body) }),
  publishOverview: () => apiFetch<{ platforms: PublishPlatform[]; accounts: PublishAccount[]; posts: PublishPost[] }>('/api/v1/publish'),
  addPublishAccount: (body: { platform: string; name: string }) => apiFetch<PublishAccount>('/api/v1/publish/accounts', { method: 'POST', body: JSON.stringify(body) }),
  publishLogin: (id: string) => apiFetch<PublishAccount>(`/api/v1/publish/accounts/${id}/login`, { method: 'POST' }),
  removePublishAccount: (id: string) => apiFetch<unknown>(`/api/v1/publish/accounts/${id}`, { method: 'DELETE' }),
  publishCopy: (body: { project_id: string; account_ids: string[] }) => apiFetch<{ title: string; desc: string; tags: string[] }>('/api/v1/publish/copy', { method: 'POST', body: JSON.stringify(body) }),
  publishCover: (asset_id: string, at: number) => apiFetch<{ asset_id: string }>('/api/v1/publish/cover', { method: 'POST', body: JSON.stringify({ asset_id, at }) }),
  publish: (body: PublishRequest) =>
    apiFetch<{ items: JobRecord[]; partial_errors?: string[]; idempotent_replay?: boolean }>('/api/v1/publish', { method: 'POST', body: JSON.stringify(body) }),
  updatePublishReceipt: (jobId: string, body: { platform_post_id?: string | null; locale?: string | null; subtitle_language?: string | null; receipt_note?: string }) =>
    apiFetch<JobRecord>(`/api/v1/publish/posts/${encodeURIComponent(jobId)}/receipt`, { method: 'PATCH', body: JSON.stringify(body) }),
  touchupResults: (assetId: string) => apiFetch<{ items: TouchupResult[] }>(`/api/v1/touchup/results?asset_id=${assetId}`),
  findAssets: (find: LibraryFind, cursor = '') => apiFetch<LibraryPage>(`/api/v1/library?${new URLSearchParams(Object.entries({ ...find, cursor }).flatMap(([k, v]) => (v ? [[k, String(v)]] : [])))}`),
  listCollections: () => apiFetch<{ items: Array<{ id: string; title: string; count: number }> }>('/api/v1/library/collections'),
  addCollection: (title: string) => apiFetch<{ id: string }>('/api/v1/library/collections', { method: 'POST', body: JSON.stringify({ title }) }),
  renameCollection: (id: string, title: string) => apiFetch<unknown>(`/api/v1/library/collections/${id}`, { method: 'PUT', body: JSON.stringify({ title }) }),
  dropCollection: (id: string) => apiFetch<unknown>(`/api/v1/library/collections/${id}`, { method: 'DELETE' }),
  putInCollection: (id: string, asset_ids: string[]) => apiFetch<unknown>(`/api/v1/library/collections/${id}/items`, { method: 'POST', body: JSON.stringify({ asset_ids }) }),
  takeOutOfCollection: (id: string, asset_ids: string[]) => apiFetch<unknown>(`/api/v1/library/collections/${id}/items/remove`, { method: 'POST', body: JSON.stringify({ asset_ids }) }),
  suggestTags: (asset_ids: string[]) => apiFetch<{ items: Array<{ asset_id: string; name: string; tags: string[]; unsure: string[] }> }>('/api/v1/library/suggest', { method: 'POST', body: JSON.stringify({ asset_ids }) }),
  arrangeAssets: (asset_ids: string[], change: { name?: string; add_tags?: string[]; remove_tags?: string[]; starred?: boolean; trashed?: boolean }) => apiFetch<unknown>('/api/v1/assets/arrange', { method: 'POST', body: JSON.stringify({ asset_ids, ...change }) }),
  purgeAssets: (asset_ids: string[]) => apiFetch<{ deleted: number; kept: Array<{ name: string; used_in: string }> }>('/api/v1/assets/purge', { method: 'POST', body: JSON.stringify({ asset_ids }) }),

  // Models / LoRA / Lineage / Cache (models_ops.py)
  loraTrainingOptions: () => apiFetch<Record<string, unknown>>('/api/v1/loras/training/options'),
  startLoraTraining: (body: LoraTrainRequest) => apiFetch<{ job: JobRecord; manifest_asset_id: string; manifest: Record<string, unknown> }>('/api/v1/loras/train', { method: 'POST', body: JSON.stringify(body) }),
  getLoraTraining: (jobId: string) => apiFetch<LoraTrainingStatus>(`/api/v1/loras/train/${encodeURIComponent(jobId)}`),
  cleanupLoraTraining: (jobId: string) => apiFetch<{ job_id: string; state: string; cleaned: boolean }>(`/api/v1/loras/train/${encodeURIComponent(jobId)}/cleanup`, { method: 'POST', body: '{}' }),
  assetDependencies: (assetId: string) => apiFetch<AssetDependenciesResponse>(`/api/v1/assets/${encodeURIComponent(assetId)}/dependencies`),
  projectAffectedAssets: (projectId: string) => apiFetch<Record<string, unknown>>(`/api/v1/projects/${encodeURIComponent(projectId)}/affected-assets`),
  acknowledgeAssetStale: (assetId: string) => apiFetch<{ asset_id: string; acknowledged: boolean; cleared: string[] }>(`/api/v1/assets/${encodeURIComponent(assetId)}/acknowledge-stale`, { method: 'POST', body: '{}' }),
  modelCacheOverview: () => apiFetch<ModelCacheOverview>('/api/v1/models/cache'),
  updateCacheQuota: (body: { disk_quota_gb: number; warn_ratio?: number; worker_id?: string }) => apiFetch<{ model_cache: Record<string, unknown> }>('/api/v1/models/cache/quota', { method: 'PUT', body: JSON.stringify(body) }),
  triggerCacheEviction: (body: { worker_id: string; quota_gb?: number; dry_run?: boolean }) => apiFetch<JobRecord>('/api/v1/models/cache/evict', { method: 'POST', body: JSON.stringify(body) }),

  // Ops / Storage / Diagnostics / Bundles / Plugins / Restore (ops.py)
  healthServices: () => apiFetch<Record<string, unknown>>('/api/v1/health/services'),
  platformVersion: () => apiFetch<PlatformVersionInfo>('/api/v1/platform/version'),
  platformStorage: () => apiFetch<PlatformStorageInfo>('/api/v1/platform/storage'),
  updatePlatformStorage: (body: Record<string, unknown>) => apiFetch<PlatformStorageInfo>('/api/v1/platform/storage', { method: 'PUT', body: JSON.stringify(body) }),
  storageGcDryRun: (retentionDays?: number) => apiFetch<Record<string, unknown>>(`/api/v1/platform/storage/gc/dry-run${retentionDays !== undefined ? `?retention_days=${retentionDays}` : ''}`),
  storageGcRun: (body: { batch_id?: string; retention_days?: number } = {}) => apiFetch<Record<string, unknown>>('/api/v1/platform/storage/gc/run', { method: 'POST', body: JSON.stringify(body) }),
  storageGcRestore: (batchId: string) => apiFetch<Record<string, unknown>>(`/api/v1/platform/storage/gc/restore/${encodeURIComponent(batchId)}`, { method: 'POST', body: '{}' }),
  storageReclaimCache: () => apiFetch<Record<string, unknown>>('/api/v1/platform/storage/reclaim-cache', { method: 'POST', body: '{}' }),
  platformDiagnostics: () => apiFetch<Record<string, unknown>>('/api/v1/platform/diagnostics'),
  repairDiagnostics: (dryRun = true) => apiFetch<Record<string, unknown>>('/api/v1/platform/diagnostics/repair', { method: 'POST', body: JSON.stringify({ dry_run: dryRun }) }),
  listBundles: () => apiFetch<{ bundles: Array<Record<string, unknown>> }>('/api/v1/platform/bundles'),
  snapshotBundle: (body: { label?: string; app_version?: string } = {}) => apiFetch<Record<string, unknown>>('/api/v1/platform/bundles/snapshot', { method: 'POST', body: JSON.stringify(body) }),
  rollbackBundle: (bundleId: string) => apiFetch<Record<string, unknown>>(`/api/v1/platform/bundles/${encodeURIComponent(bundleId)}/rollback`, { method: 'POST', body: '{}' }),
  listPlugins: () => apiFetch<Record<string, unknown>>('/api/v1/plugins'),
  validatePlugin: (manifest: Record<string, unknown>) => apiFetch<Record<string, unknown>>('/api/v1/plugins/validate', { method: 'POST', body: JSON.stringify({ manifest }) }),
  registerPlugin: (manifest: Record<string, unknown>) => apiFetch<Record<string, unknown>>('/api/v1/plugins/register', { method: 'POST', body: JSON.stringify({ manifest }) }),
  unregisterPlugin: (pluginId: string) => apiFetch<Record<string, unknown>>(`/api/v1/plugins/${encodeURIComponent(pluginId)}`, { method: 'DELETE' }),
  testPluginHook: (pluginId: string, body: { hook?: string; payload?: Record<string, unknown> } = {}) =>
    apiFetch<Record<string, unknown>>(`/api/v1/plugins/${encodeURIComponent(pluginId)}/test-hook`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  updateWorkerModelDirs: (workerId: string, modelDirs: string[]) => apiFetch<{ worker_id: string; model_dirs: string[]; extra_model_paths_yaml: string; redownload_required: boolean }>(`/api/v1/workers/${encodeURIComponent(workerId)}/model-dirs`, { method: 'PUT', body: JSON.stringify({ model_dirs: modelDirs }) }),
  confirmAfterRestore: (jobId: string, decision: string, confirmationToken: string) => apiFetch<Record<string, unknown>>(`/api/v1/jobs/${encodeURIComponent(jobId)}/confirm-after-restore`, { method: 'POST', body: JSON.stringify({ decision, confirmation_token: confirmationToken }) }),

  // Cluster / Providers / Cognition / Network Bench / Feedback (v3_cluster_cognition.py, v3_viral_factory.py, core_v1.py)
  clusterPools: () => apiFetch<ClusterPoolsResponse>('/api/v3/cluster/pools'),
  previewClusterPolicy: (body: { policy_revision?: number; change: Record<string, unknown>; estimated_workload?: Record<string, unknown> }) => apiFetch<Record<string, unknown>>('/api/v3/cluster/policies/preview', { method: 'POST', body: JSON.stringify(body) }),
  applyClusterPolicy: (body: { preview_id: string; operator_approval: boolean; expected_revision?: number; idempotency_key?: string }) => apiFetch<{ new_revision: number; queued_or_denied: string }>('/api/v3/cluster/policies/apply', { method: 'POST', body: JSON.stringify(body) }),
  listProviders: () => apiFetch<ProvidersOverview>('/api/v3/providers'),
  connectProvider: (body: { provider_id: string; official_flow_id?: string; consent_scope: string[]; idempotency_key?: string }) => apiFetch<{ connection_id: string; pending_or_ready: string; expires_at: string }>('/api/v3/providers/connect', { method: 'POST', body: JSON.stringify(body) }),
  switchProvider: (body: { target_provider_or_null: string | null; consent_scope?: string[]; drain_or_cancel?: string; expected_revision?: number; idempotency_key?: string }) => apiFetch<{ switch_state: string; pending_jobs: number; active_provider: string | null }>('/api/v3/providers/switch', { method: 'POST', body: JSON.stringify(body) }),
  disconnectProvider: (body: { connection_id: string; drain_or_cancel?: string }) => apiFetch<{ state: string; revocation_status: string }>('/api/v3/providers/disconnect', { method: 'POST', body: JSON.stringify(body) }),
  createCognitionTask: (body: { project_id: string; role: string; input_asset_ids?: string[]; context_version?: string; schema_id?: string; consent_id?: string | null; deadline?: string | null; prompt?: string; idempotency_key?: string }) => apiFetch<{ task_id: string; state: string; route_reason: string; handoff_id: string }>('/api/v3/cognition/tasks', { method: 'POST', body: JSON.stringify(body) }),
  getCognitionTask: (taskId: string) => apiFetch<Record<string, unknown>>(`/api/v3/cognition/tasks/${encodeURIComponent(taskId)}`),
  cognitionHandoff: (taskId: string, body: { action: 'export' | 'import'; artifact_id?: string; expected_schema?: string; payload?: Record<string, unknown>; handoff_id?: string; idempotency_key?: string; confirmation_token?: string }) => apiFetch<Record<string, unknown>>(`/api/v3/cognition/tasks/${encodeURIComponent(taskId)}/handoff`, { method: 'POST', body: JSON.stringify(body) }),
  runNetworkBench: (body: { target_host?: string; port?: number; seconds?: number; bidir?: boolean; link_nominal_gbps?: number; iperf3_json?: Record<string, unknown> } = {}) => apiFetch<Record<string, unknown>>('/api/v3/cluster/network-bench', { method: 'POST', body: JSON.stringify(body) }),
  getNetworkBench: () => apiFetch<{ items: Array<Record<string, unknown>> }>('/api/v3/cluster/network-bench'),
  importProviderOutput: (body: { provider_name: string; local_asset_ids?: string[]; source_url?: string | null; consent: boolean; confirmation_token?: string; idempotency_key?: string }) => apiFetch<{ provider: string; asset_refs: string[]; source_url: string | null }>('/api/v1/providers/import', { method: 'POST', body: JSON.stringify(body) }),
  listFeedback: (runId: string) => apiFetch<FeedbackOverview>(`/api/v3/production/runs/${encodeURIComponent(runId)}/feedback`),

  // Wave 3 Governance / Redaction / Timings / Benchmarks / Quant / Offline Bundle / Egress / Probe / Release Verify (wave3_ops.py)
  getAgentLogs: (query: { project_id?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (query.project_id) qs.set('project_id', query.project_id);
    if (query.limit) qs.set('limit', String(query.limit));
    return apiFetch<AgentLogsResponse>(`/api/v1/agent/logs${qs.toString() ? `?${qs}` : ''}`);
  },
  auditAgentLogs: (body: { project_id?: string | null; limit?: number; sample_payloads?: Array<Record<string, unknown>> } = {}) =>
    apiFetch<AgentLogAuditResponse>('/api/v1/agent/logs/audit', { method: 'POST', body: JSON.stringify(body) }),
  getPlatformTimings: (query: { project_id?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (query.project_id) qs.set('project_id', query.project_id);
    if (query.limit) qs.set('limit', String(query.limit));
    return apiFetch<PlatformTimingsResponse>(`/api/v1/platform/metrics/timings${qs.toString() ? `?${qs}` : ''}`);
  },
  listBenchmarks: (query: { media_kind?: string; dataset_version?: string; reviewer_kind?: string; quant_format?: string; limit?: number } = {}) => {
    const qs = new URLSearchParams();
    if (query.media_kind) qs.set('media_kind', query.media_kind);
    if (query.dataset_version) qs.set('dataset_version', query.dataset_version);
    if (query.reviewer_kind) qs.set('reviewer_kind', query.reviewer_kind);
    if (query.quant_format) qs.set('quant_format', query.quant_format);
    if (query.limit) qs.set('limit', String(query.limit));
    return apiFetch<BenchmarksResponse>(`/api/v1/platform/benchmarks${qs.toString() ? `?${qs}` : ''}`);
  },
  recordBenchmark: (body: BenchmarkCreateRequest) =>
    apiFetch<Record<string, unknown>>('/api/v1/platform/benchmarks', { method: 'POST', body: JSON.stringify(body) }),
  validateQuant: async (body: QuantValidateRequest): Promise<QuantValidateResponse> => {
    const res = await fetch(`${API_BASE}/api/v1/models/validate-quant`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const parsed = await res.json().catch(() => undefined);
    if (res.status === 422 && parsed?.detail && typeof parsed.detail === 'object' && 'valid' in parsed.detail) {
      return parsed.detail as QuantValidateResponse;
    }
    if (!res.ok) {
      throw new ApiError(res.status, parsed?.detail?.message ?? `主控返回错误 ${res.status}`, parsed?.detail?.agree);
    }
    return parsed as QuantValidateResponse;
  },
  planOfflineModelBundle: (body: { worker_ids?: string[]; manifest_override?: Record<string, unknown> | null } = {}) =>
    apiFetch<OfflineBundlePlanResponse>('/api/v1/models/offline-bundle/plan', { method: 'POST', body: JSON.stringify(body) }),
  getEgressConsent: (projectId: string) =>
    apiFetch<EgressConsentState>(`/api/v1/projects/${encodeURIComponent(projectId)}/egress-consent`),
  updateEgressConsent: (projectId: string, body: EgressConsentUpdateRequest) =>
    apiFetch<EgressConsentState>(`/api/v1/projects/${encodeURIComponent(projectId)}/egress-consent`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  probeProvider: (providerId: string, body: { ttl_minutes?: number; check_capabilities?: string[] } = {}) =>
    apiFetch<ProviderProbeResponse>(`/api/v3/providers/${encodeURIComponent(providerId)}/probe`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getReleaseVerify: () => apiFetch<ReleaseVerifyResponse>('/api/v1/platform/release-verify'),

  // C1-A Upstream Extensions: OpenColorIO, Hyperframes, FunClip, Openverse, RSSHub, last30days, Flow Advanced Controls
  getColorPipeline: (projectId: string) =>
    apiFetch<ColorPipelineConfig>(`/api/v1/projects/${encodeURIComponent(projectId)}/color-pipeline`),
  updateColorPipeline: (projectId: string, body: ColorPipelineUpdate) =>
    apiFetch<ColorPipelineConfig>(`/api/v1/projects/${encodeURIComponent(projectId)}/color-pipeline`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  createMotionGraphic: (projectId: string, body: MotionGraphicRequest) =>
    apiFetch<MotionGraphicResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/motion-graphics`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  runFunClip: (body: FunClipRequest) =>
    apiFetch<FunClipResponse>('/api/v1/touchup/funclip', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  searchOpenverse: (q: string, mediaType: 'image' | 'audio' = 'image', page = 1) =>
    apiFetch<OpenverseSearchResponse>(
      `/api/v1/stock/openverse/search?${new URLSearchParams({ q, media_type: mediaType, page: String(page) })}`,
    ),
  importOpenverse: (body: OpenverseImportRequest) =>
    apiFetch<OpenverseImportResponse>('/api/v1/stock/openverse/import', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  fetchRsshubTrends: (body: RsshubTrendsRequest) =>
    apiFetch<RsshubTrendsResponse>('/api/v3/trends/rsshub', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  ingestLast30days: (body: Last30daysIngestRequest) =>
    apiFetch<Last30daysIngestResponse>('/api/v3/trends/last30days/ingest', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getFlowQualityGate: (projectId: string) =>
    apiFetch<FlowQualityGateResponse>(`/api/v1/flows/projects/${encodeURIComponent(projectId)}/quality-gate`),
  createFlowBatch: (body: FlowBatchCreateRequest) =>
    apiFetch<FlowBatchRecord>('/api/v1/flows/batches', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getFlowBatch: (batchId: string) =>
    apiFetch<FlowBatchRecord>(`/api/v1/flows/batches/${encodeURIComponent(batchId)}`),
  updateFlowBatchItem: (batchId: string, itemId: string, body: { state: 'succeeded' | 'failed'; error?: string | null; output?: Record<string, unknown> | null }) =>
    apiFetch<FlowBatchRecord>(`/api/v1/flows/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  retryFlowBatchItem: (batchId: string, itemId: string) =>
    apiFetch<FlowBatchRecord>(`/api/v1/flows/batches/${encodeURIComponent(batchId)}/items/${encodeURIComponent(itemId)}/retry`, {
      method: 'POST',
      body: '{}',
    }),
  invalidateFlowNodes: (body: FlowInvalidateRequest) =>
    apiFetch<FlowInvalidateResponse>('/api/v1/flows/invalidate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listFlowSchedules: () => apiFetch<{ items: FlowScheduleRecord[] }>('/api/v1/flows/schedules'),
  createFlowSchedule: (body: FlowScheduleCreateRequest) =>
    apiFetch<FlowScheduleRecord>('/api/v1/flows/schedules', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteFlowSchedule: (id: string) =>
    apiFetch<{ deleted: boolean | string; id?: string }>(`/api/v1/flows/schedules/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  // C2-A Studio capabilities, one-click production, director roles & methods, avatar consent, multi-char continuity & AI boundaries
  getJobPreview: (jobId: string) =>
    apiFetch<JobPreviewResponse>(`/api/v1/jobs/${encodeURIComponent(jobId)}/preview`),
  oneClickProject: (body: OneClickProjectRequest) =>
    apiFetch<OneClickProjectResponse>('/api/v1/projects/one-click', { method: 'POST', body: JSON.stringify(body) }),
  listDirectorRoles: () =>
    apiFetch<{ items: DirectorRoleConfig[] }>('/api/v1/director/roles'),
  createDirectorRole: (body: DirectorRolePayload) =>
    apiFetch<DirectorRoleConfig>('/api/v1/director/roles', { method: 'POST', body: JSON.stringify(body) }),
  updateDirectorRole: (roleId: string, body: DirectorRolePayload) =>
    apiFetch<DirectorRoleConfig>(`/api/v1/director/roles/${encodeURIComponent(roleId)}`, { method: 'PUT', body: JSON.stringify(body) }),
  listDirectorMethods: () =>
    apiFetch<{ items: DirectorMethodItem[] }>('/api/v1/director/methods'),
  saveDirectorMethod: (body: SaveDirectorMethodRequest) =>
    apiFetch<DirectorMethodItem>('/api/v1/director/methods', { method: 'POST', body: JSON.stringify(body) }),
  deleteDirectorMethod: (methodId: string) =>
    apiFetch<{ deleted: boolean | string; id?: string }>(`/api/v1/director/methods/${encodeURIComponent(methodId)}`, { method: 'DELETE' }),
  batchReshootShots: (projectId: string, body: BatchReshootRequest) =>
    apiFetch<BatchReshootResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/shots/batch-reshoot`, { method: 'POST', body: JSON.stringify(body) }),
  getAvatarConsent: (castId: string) =>
    apiFetch<AvatarConsentRecord>(`/api/v1/cast/${encodeURIComponent(castId)}/avatar-consent`),
  updateAvatarConsent: (castId: string, body: AvatarConsentUpdateRequest) =>
    apiFetch<AvatarConsentRecord>(`/api/v1/cast/${encodeURIComponent(castId)}/avatar-consent`, { method: 'PUT', body: JSON.stringify(body) }),
  checkMultiCharContinuity: (projectId: string) =>
    apiFetch<MultiCharContinuityResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/continuity/multi-char-check`, { method: 'POST', body: '{}' }),
  understandAsset: (body: UnderstandAssetRequest) =>
    apiFetch<UnderstandAssetResponse>('/api/v1/agent/understand', { method: 'POST', body: JSON.stringify(body) }),
  autoSelectModel: (body: AutoSelectModelRequest) =>
    apiFetch<AutoSelectModelResponse>('/api/v1/models/auto-select', { method: 'POST', body: JSON.stringify(body) }),
  autoTuneModel: (body: AutoTuneModelRequest) =>
    apiFetch<AutoTuneModelResponse>('/api/v1/models/auto-tune', { method: 'POST', body: JSON.stringify(body) }),
  getWebSearchConfig: () =>
    apiFetch<WebSearchConfig>('/api/v1/agent/web-search/config'),
  updateWebSearchConfig: (body: Partial<WebSearchConfig>) =>
    apiFetch<WebSearchConfig>('/api/v1/agent/web-search/config', { method: 'PUT', body: JSON.stringify(body) }),
  runWebSearch: (body: WebSearchRequest) =>
    apiFetch<WebSearchResponse>('/api/v1/agent/web-search', { method: 'POST', body: JSON.stringify(body) }),
  addSceneReference: (projectId: string, body: SceneReferenceRequest) =>
    apiFetch<SceneReferenceResponse>(`/api/v1/projects/${encodeURIComponent(projectId)}/scene-references`, { method: 'POST', body: JSON.stringify(body) }),
  execAgentSandbox: (body: AgentSandboxExecRequest) =>
    apiFetch<AgentSandboxExecResponse>('/api/v1/agent/sandbox/exec', { method: 'POST', body: JSON.stringify(body) }),
  getCognitionQuota: (projectId: string) =>
    apiFetch<CognitionQuotaResponse>(`/api/v3/cognition/sessions/${encodeURIComponent(projectId)}/quota`),
  routeCognitionSession: (projectId: string, body: CognitionRouteRequest) =>
    apiFetch<CognitionRouteResponse>(`/api/v3/cognition/sessions/${encodeURIComponent(projectId)}/route`, { method: 'POST', body: JSON.stringify(body) }),

  // V4 Stage S2A: Hypit Non-Destructive Authority & Side-by-Side Reference Compare
  getHypitAuthority: (projectId: string) =>
    apiFetch<HypitAuthorityStatus>(`/api/v1/projects/${encodeURIComponent(projectId)}/hypit-authority`),
  materializeHypit: (projectId: string, body: HypitMaterializeRequest = {}) =>
    apiFetch<HypitMaterializeResult>(`/api/v1/projects/${encodeURIComponent(projectId)}/hypit/materialize`, { method: 'POST', body: JSON.stringify(body) }),
  forkHypitOpenreel: (projectId: string, body: HypitForkRequest = {}) =>
    apiFetch<HypitForkResult>(`/api/v1/projects/${encodeURIComponent(projectId)}/hypit/fork-openreel`, { method: 'POST', body: JSON.stringify(body) }),
  getHypitSvml: (projectId: string) =>
    apiFetch<HypitSvmlBundle>(`/api/v1/projects/${encodeURIComponent(projectId)}/hypit/svml`),
  getReferenceCompare: (projectId: string) =>
    apiFetch<ReferenceCompareView>(`/api/v1/projects/${encodeURIComponent(projectId)}/reference-compare`),
  setShotElementAction: (projectId: string, shotId: string, body: ShotElementActionRequest) =>
    apiFetch<ShotElementActionResult>(`/api/v1/projects/${encodeURIComponent(projectId)}/shots/${encodeURIComponent(shotId)}/element-action`, { method: 'PATCH', body: JSON.stringify(body) }),

  // V4 Stage S3A: Full-Series Reference Import, Overseas Localization, Batch Feedback Import & Golden Recipe Library
  importSeriesReferences: (body: SeriesRefImportRequest) =>
    apiFetch<SeriesRefImportResponse>('/api/v3/references/series-import', { method: 'POST', body: JSON.stringify(body) }),
  getSeriesReferences: (seriesId: string) =>
    apiFetch<SeriesReferencesResponse>(`/api/v3/references/series/${encodeURIComponent(seriesId)}`),
  createSeriesAdaptPlan: (seriesId: string, body: SeriesAdaptPlanRequest = {}) =>
    apiFetch<SeriesAdaptPlanResponse>(`/api/v3/references/series/${encodeURIComponent(seriesId)}/adapt-plan`, { method: 'POST', body: JSON.stringify(body) }),
  listLocalizationEngines: () =>
    apiFetch<LocalizationEnginesResponse>('/api/v1/localization/engines'),
  localizeSeries: (seriesId: string, body: SeriesLocalizeRequest) =>
    apiFetch<SeriesLocalizeResponse>(`/api/v1/series/${encodeURIComponent(seriesId)}/localize`, { method: 'POST', body: JSON.stringify(body) }),
  importProductionFeedback: (body: ProductionFeedbackImportRequest) =>
    apiFetch<ProductionFeedbackImportResponse>('/api/v3/production/feedback/import', { method: 'POST', body: JSON.stringify(body) }),
  listRecipes: (params: RecipeListParams = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.status) qs.set('status', params.status);
    if (params.market) qs.set('market', params.market);
    if (params.limit != null) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs}` : '';
    return apiFetch<RecipeListResponse>(`/api/v3/recipes${suffix}`);
  },
  recipeLifecycle: (recipeId: string, body: RecipeLifecycleRequest) =>
    apiFetch<RecipeLifecycleResponse>(`/api/v3/recipes/${encodeURIComponent(recipeId)}/lifecycle`, { method: 'POST', body: JSON.stringify(body) }),
};
