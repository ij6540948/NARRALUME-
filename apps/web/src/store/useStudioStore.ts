import { create } from 'zustand';
import { formatApiError, narralumeApi } from '@/lib/api';
import { loadInitialLocale, persistLocale, type UiLocale } from '@/lib/i18n';
import {
  deleteTrackClipWithOpenReel,
  splitTrackClipWithOpenReel,
} from '@/lib/nleCore';
import type {
  AudioMixConfig,
  ColorConfig,
  CreationMode,
  DirectorMessage,
  ProjectRecord,
  ShotItem,
  ThemeMode,
  TimelineClip,
  TimelineState,
  WorkflowRunState,
} from '@/lib/types';

const THEME_KEY = 'narralume-theme-v2';
const UI_SCALE_KEY = 'narralume-ui-scale-v1';

export type UiScaleMode = 'auto' | '85' | '90' | '100' | '110' | '125';

export function resolveUiZoom(mode: UiScaleMode): number {
  if (mode !== 'auto') {
    const num = Number(mode);
    if (!Number.isNaN(num) && num >= 75 && num <= 150) return num / 100;
  }
  if (typeof window === 'undefined') return 1;
  const w = window.innerWidth;
  if (w <= 1380) return 0.9;
  if (w <= 1620) return 0.95;
  if (w <= 2100) return 1;
  if (w <= 2800) return 1.1;
  return 1.25;
}

function loadInitialUiScale(): UiScaleMode {
  if (typeof window === 'undefined') return 'auto';
  const saved = window.localStorage.getItem(UI_SCALE_KEY);
  if (saved === 'auto' || saved === '85' || saved === '90' || saved === '100' || saved === '110' || saved === '125') {
    return saved;
  }
  return 'auto';
}

export function applyUiScaleToDom(mode: UiScaleMode): void {
  if (typeof document === 'undefined') return;
  const z = resolveUiZoom(mode);
  const root = document.documentElement;
  root.style.setProperty('--ui-zoom', String(z));
  (root.style as CSSStyleDeclaration & { zoom?: string }).zoom = z === 1 ? '' : String(z);
}

export function isBackendProjectId(id?: string | null): boolean {
  return Boolean(id && id !== 'workspace-default' && id !== 'coast-light' && !id.startsWith('proj-'));
}

function loadInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'light';
  const saved = window.localStorage.getItem(THEME_KEY);
  return saved === 'dark' ? 'dark' : 'light';
}

export function applyThemeToDom(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.add('theme-switching');
  root.dataset.theme = theme;
  document.body.style.backgroundColor = theme === 'dark' ? '#0D0D0C' : '#F8F7F4';
  // Force synchronous style flush while transitions are suspended so header/icons/buttons flip in 1 clean frame
  void root.offsetHeight;
  window.requestAnimationFrame(() => {
    root.classList.remove('theme-switching');
  });
}

function createEmptyWorkspaceShell(id = 'workspace-default', title = '新建叙光项目', prompt = '', mode: CreationMode = 'guided'): ProjectRecord {
  const revId = `rev-${Date.now().toString(36)}`;
  return {
    id,
    episode_number: 1,
    title,
    prompt,
    status: 'in_progress',
    active_mode: mode,
    guided_step: 1,
    current_revision: revId,
    settings: { aspect: '16:9', width: 1920, height: 1080, duration_seconds: 60, confirm_storyboard_before_generate: true },
    cover_url: undefined,
    shots: [],
    timeline_data: {
      id: `tl-${id}`,
      revision_id: revId,
      fps: { num: 24, den: 1 },
      audio_sample_rate: 48000,
      color_config: { ocio_profile: 'ACEScg-Rec709', exposure: 0, contrast: 0, highlights: 0, shadows: 0, saturation: 0 },
      markers: [],
      tracks: [
        { id: 'V2', name: '叠加轨', kind: 'graphic', order: 0, locked: false, muted: false, clips: [] },
        { id: 'V1', name: '视频轨', kind: 'video', order: 1, locked: false, muted: false, clips: [] },
        { id: 'T1', name: '字幕轨', kind: 'subtitle', order: 2, locked: false, muted: false, clips: [] },
        { id: 'A1', name: '对话轨', kind: 'audio', order: 3, locked: false, muted: false, clips: [] },
        { id: 'A2', name: '音乐轨', kind: 'audio', order: 4, locked: false, muted: false, clips: [] },
      ],
    },
    updated_at: '刚刚',
  };
}

function formatRelativeZh(iso?: string): string {
  if (!iso) return '刚刚编辑';
  if (!iso.includes('T')) return iso;
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return '刚刚编辑';
  const diffMin = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (diffMin < 1) return '刚刚编辑';
  if (diffMin < 60) return `已编辑 ${diffMin} 分钟前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `已编辑 ${diffHr} 小时前`;
  return `已编辑 ${Math.floor(diffHr / 24)} 天前`;
}

function hydrateProjectMedia(p: ProjectRecord, _idx = 0): ProjectRecord {
  const shots = (Array.isArray(p.shots) ? p.shots : []).map((s) => ({
    ...s,
    preview_url: s.preview_url || undefined,
  }));
  const rawTl = p.timeline_data;
  const timeline =
    rawTl && typeof rawTl === 'object'
      ? {
          ...rawTl,
          markers: Array.isArray(rawTl.markers) ? rawTl.markers : [],
          tracks: (Array.isArray(rawTl.tracks) ? rawTl.tracks : []).map((trk) => ({
            ...trk,
            clips: (Array.isArray(trk.clips) ? trk.clips : []).map((c) => ({
              ...c,
              preview_url: c.preview_url || undefined,
            })),
          })),
        }
      : undefined;
  return {
    ...p,
    settings: p.settings && typeof p.settings === 'object' ? p.settings : {},
    cover_url: p.cover_url || shots.find((s) => Boolean(s.preview_url))?.preview_url || undefined,
    updated_at: formatRelativeZh(p.updated_at),
    shots,
    timeline_data: timeline,
  };
}

export interface StudioDrawerContext {
  assetId?: string;
  previewUrl?: string;
  shotId?: string;
  prompt?: string;
  subMode?: string;
  packIds?: string[];
  promptPrefill?: string;
  cameraPreset?: Record<string, unknown>;
}

export type StudioPackType = 'character' | 'product' | 'scene' | 'style';

export interface StudioObjectPackData {
  id: string;
  project_id?: string | null;
  pack_type: StudioPackType;
  name: string;
  description?: string;
  ref_asset_ids?: string[];
  ref_weights?: Record<string, number>;
  attributes?: Record<string, unknown>;
  shot_states?: Array<{ shot_label: string; wardrobe: string; expression: string; note: string }>;
}

export type StudioObjectSelection =
  | {
      kind: 'pack';
      id: string;
      packType: StudioPackType;
      name: string;
      projectId?: string;
      pack?: StudioObjectPackData;
    }
  | {
      kind: 'character_bible';
      id: string;
      name: string;
      role?: string;
      appearance?: string;
      costume?: string;
      voice?: string;
      expression?: string;
      projectId: string;
    }
  | {
      kind: 'asset';
      id: string;
      mediaKind: 'image' | 'video' | 'audio';
      name: string;
      previewUrl?: string;
      mime?: string;
      projectId?: string;
      tags?: string[];
      collection?: string;
      favorite?: boolean;
    }
  | {
      kind: 'shot';
      id: string;
      projectId: string;
      title: string;
      prompt?: string;
      assetId?: string;
      previewUrl?: string;
      mime?: string;
      status?: string;
      locked?: boolean;
      durationFrames?: number;
    };

interface StudioState {
  theme: ThemeMode;
  uiScale: UiScaleMode;
  locale: UiLocale;
  bootstrapping: boolean;
  backendOnline: boolean;
  hardwareNotice: string;
  videoWorkersOnline: number;
  auxWorkersOnline: number;
  asrLocalReady: boolean;
  aiBrainReady: boolean;
  uxMap: Record<string, unknown> | null;
  liveAvailability: Record<string, { ready: boolean; label: string; detail: string }>;
  projects: ProjectRecord[];
  activeProjectId: string;
  activeMode: CreationMode;
  activeShotId: string | null;
  sharedPlayheadFrame: number;
  studioDrawerOpen: boolean;
  studioDrawerTab: 'image' | 'video' | 'audio' | 'camera';
  studioDrawerContext: StudioDrawerContext | null;
  selectedStudioObject: StudioObjectSelection | null;
  studioObjectsVersion: number;
  copilotOpen: boolean;
  copilotInitialQuery: string;
  viralCampaign: {
    refId: string;
    recipeId: string;
    adaptationId: string;
    prodRunId: string;
    projectId: string;
    targetMarket: string;
    targetLang: string;
  };
  agentSessionIds: Record<string, string>;
  directorMessages: Record<string, DirectorMessage[]>;
  workflowRuns: Record<string, WorkflowRunState>;
  timelineUndoStack: TimelineState[];
  timelineRedoStack: TimelineState[];
  projectHistoryStack: Record<string, Array<{ revision: string; label: string; shots: ShotItem[]; ts: string }>>;
  toastMessage: string | null;
  toastLevel: 'info' | 'success' | 'warning' | 'error';
  toastAction: { label: string; route?: string } | null;

  toggleTheme: () => void;
  setTheme: (theme: ThemeMode) => void;
  setUiScale: (scale: UiScaleMode) => void;
  toggleLocale: () => void;
  setToast: (msg: string | null, level?: 'info' | 'success' | 'warning' | 'error', action?: { label: string; route?: string } | null) => void;
  bootstrap: () => Promise<void>;
  selectProject: (projectId: string) => Promise<ProjectRecord | undefined>;
  setActiveMode: (mode: CreationMode) => void;
  setActiveShotId: (shotId: string | null) => void;
  setSharedPlayheadFrame: (frame: number) => void;
  openStudioDrawer: (
    tab: 'image' | 'video' | 'audio' | 'camera',
    ctx?: StudioDrawerContext | null,
  ) => void;
  closeStudioDrawer: () => void;
  inspectStudioObject: (obj: StudioObjectSelection | null) => void;
  closeObjectInspector: () => void;
  bumpStudioObjectsVersion: () => void;
  openCopilot: (query?: string) => void;
  closeCopilot: () => void;
  setViralCampaign: (patch: Partial<StudioState['viralCampaign']>) => void;
  cloneStarterRecipe: (recipeId: string, mode?: CreationMode) => Promise<ProjectRecord>;
  createProjectFromPrompt: (prompt: string, mode: CreationMode, opts?: { aspect?: string; duration_seconds?: number }) => Promise<ProjectRecord>;
  updateGuidedStep: (projectId: string, step: number) => Promise<void>;
  addShot: (projectId: string, title?: string, prompt?: string) => Promise<void>;
  updateShot: (projectId: string, shotId: string, patch: Partial<ShotItem>) => Promise<void>;
  reorderShots: (projectId: string, orderedIds: string[]) => Promise<void>;
  sendDirectorPrompt: (projectId: string, text: string, planningDepth?: 'normal' | 'deep') => Promise<void>;
  applyDirectorProposal: (projectId: string, planId: string | undefined, optionId: string) => Promise<void>;
  rejectDirectorProposal: (projectId: string, reason?: string, planId?: string) => Promise<void>;
  rollbackProjectRevision: (projectId: string, targetRevision?: string) => Promise<void>;
  invalidateAutoRunForShot: (projectId: string, shotId: string) => Promise<void>;
  submitShotGenerate: (projectId: string, shotId: string, capability?: string, params?: Record<string, unknown>) => Promise<void>;
  generateAllShots: (projectId: string, capability?: string, engine?: string) => Promise<void>;
  refreshWorkflowRun: (projectId: string) => Promise<void>;
  splitClip: (projectId: string, clipId: string, playheadFrame: number) => void;
  deleteClip: (projectId: string, clipId: string, ripple: boolean) => void;
  updateClip: (projectId: string, clipId: string, patch: Partial<TimelineClip>) => void;
  updateColorConfig: (projectId: string, patch: Partial<ColorConfig>) => void;
  updateAudioConfig: (projectId: string, patch: Partial<AudioMixConfig>) => void;
  toggleTrackFlag: (projectId: string, trackId: string, flag: 'muted' | 'locked') => void;
  appendClipToTrack: (projectId: string, trackId: string, clip: { asset_id: string; shot_id?: string; label: string; text?: string; duration_frames: number; preview_url?: string }) => Promise<void>;
  updateSubtitleClip: (projectId: string, clipId: string, text: string) => void;
  updateScriptOutline: (
    projectId: string,
    logline: string,
    outline: Array<{
      scene_id: string;
      scene_no?: number;
      title: string;
      location?: string;
      summary: string;
      dialogues?: Array<{ speaker: string; line: string }>;
    }>,
  ) => Promise<void>;
  undoTimeline: (projectId: string) => void;
  redoTimeline: (projectId: string) => void;
  addTimelineMarker: (projectId: string, frame: number, label: string) => void;
  setActiveAgentSession: (projectId: string, sessionId: string, messages?: DirectorMessage[]) => void;
  startAutoRun: (projectId: string) => Promise<void>;
  togglePauseAutoRun: (projectId: string) => Promise<void>;
  approveAutoRunStoryboard: (projectId: string) => Promise<void>;
  updateProjectSettings: (projectId: string, patch: Record<string, unknown>) => Promise<void>;
  exportTimelineOtio: (projectId: string) => Promise<string>;
}

const initialProjects: ProjectRecord[] = [createEmptyWorkspaceShell()];

const clipUpdateTimers = new Map<
  string,
  {
    timer: ReturnType<typeof setTimeout>;
    patch: Partial<TimelineClip>;
    seq: number;
    prevProj: ProjectRecord;
    prevUndoStack: TimelineState[];
    prevRedoStack: TimelineState[];
  }
>();

const shotUpdateTimers = new Map<
  string,
  {
    timer: ReturnType<typeof setTimeout>;
    patch: Partial<ShotItem>;
    seq: number;
    resolvers: Array<() => void>;
  }
>();

const subtitleUpdateTimers = new Map<
  string,
  { timer: ReturnType<typeof setTimeout>; text: string; seq: number; prevProj: ProjectRecord }
>();

const trackAppendSeq = new Map<string, number>();

export const useStudioStore = create<StudioState>((set, get) => ({
  theme: loadInitialTheme(),
  uiScale: loadInitialUiScale(),
  locale: loadInitialLocale(),
  bootstrapping: true,
  backendOnline: false,
  hardwareNotice: '等待算力机上线（尚未连入 6×16GB RTX 50 系显卡节点）',
  videoWorkersOnline: 0,
  auxWorkersOnline: 0,
  asrLocalReady: false,
  aiBrainReady: false,
  uxMap: null,
  liveAvailability: {},
  projects: initialProjects,
  activeProjectId: initialProjects[0].id,
  activeMode: 'guided',
  activeShotId: null,
  sharedPlayheadFrame: 0,
  studioDrawerOpen: false,
  studioDrawerTab: 'image',
  studioDrawerContext: null,
  selectedStudioObject: null,
  studioObjectsVersion: 0,
  copilotOpen: false,
  copilotInitialQuery: '',
  viralCampaign: (() => {
    try {
      const raw = typeof window !== 'undefined' ? window.sessionStorage.getItem('narralume_viral_campaign_v1') : null;
      if (raw) return { refId: '', recipeId: '', adaptationId: '', prodRunId: '', projectId: '', targetMarket: 'US', targetLang: 'en-US', ...JSON.parse(raw) };
    } catch {
      // ignore storage errors
    }
    return { refId: '', recipeId: '', adaptationId: '', prodRunId: '', projectId: '', targetMarket: 'US', targetLang: 'en-US' };
  })(),
  agentSessionIds: {},
  directorMessages: {},
  workflowRuns: {},
  timelineUndoStack: [],
  timelineRedoStack: [],
  projectHistoryStack: {},
  toastMessage: null,
  toastLevel: 'info',
  toastAction: null,

  setToast: (msg, level, action = null) => {
    const inferred: 'info' | 'success' | 'warning' | 'error' =
      level ||
      (!msg
        ? 'info'
        : /(失败|错误|报错|异常|不可用|拒绝|无法|超时|拦截|未通过)/.test(msg)
          ? 'error'
          : /(警告|请先|未连接|等待|离线|缺少|暂无|注意|锁定)/.test(msg)
            ? 'warning'
            : /(已保存|已创建|已完成|已提交|已采纳|已添加|已导出|已删除|已生成|已开启|已切回|已入队|已启动|已成功|已复制|已回滚|已恢复|已同步)/.test(msg)
              ? 'success'
              : 'info');
    set({ toastMessage: msg, toastLevel: inferred, toastAction: action ?? null });
  },

  setTheme: (theme) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(THEME_KEY, theme);
    }
    applyThemeToDom(theme);
    set({ theme });
  },

  toggleTheme: () => {
    const next: ThemeMode = get().theme === 'dark' ? 'light' : 'dark';
    get().setTheme(next);
  },

  setUiScale: (uiScale) => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(UI_SCALE_KEY, uiScale);
    }
    applyUiScaleToDom(uiScale);
    set({ uiScale });
  },

  toggleLocale: () => {
    const next: UiLocale = get().locale === 'zh' ? 'en' : 'zh';
    persistLocale(next);
    set({ locale: next });
    get().setToast(next === 'en' ? 'Switched UI to English' : '已切换为中文界面', 'info');
  },

  bootstrap: async () => {
    applyThemeToDom(get().theme);
    const projPromise = narralumeApi
      .listProjects()
      .then(async (projPage) => {
        const items = (projPage.items ?? []).map((p, i) => hydrateProjectMedia(p, i));
        const curActive = get().activeProjectId;
        const curStillExists = isBackendProjectId(curActive) && items.some((p) => p.id === curActive);
        const targetId = curStillExists ? curActive : items.length > 0 ? items[0].id : curActive;
        set({
          bootstrapping: false,
          backendOnline: true,
          projects: items.length > 0 ? items : get().projects,
          activeProjectId: targetId,
        });
        if (isBackendProjectId(targetId)) {
          try {
            const full = hydrateProjectMedia(await narralumeApi.getProject(targetId), 0);
            set((s) => ({
              projects: s.projects.some((p) => p.id === full.id)
                ? s.projects.map((p) => (p.id === full.id ? full : p))
                : [full, ...s.projects],
            }));
          } catch {
            // keep shallow item
          }
        }
      })
      .catch(() => {
        set({
          bootstrapping: false,
          backendOnline: false,
          hardwareNotice: '等待算力机上线（主控服务未连接或无显卡节点在线）',
        });
      });

    const healthPromise = narralumeApi
      .getHealth()
      .then((health) => {
        const hw = (health.hardware_honesty ?? {}) as Record<string, unknown>;
        set({
          bootstrapping: false,
          backendOnline: true,
          videoWorkersOnline: Number(hw.video_50xx_online ?? 0),
          auxWorkersOnline: Number(hw.aux_3050_online ?? 0),
          hardwareNotice: String(hw.notice ?? '等待算力机上线'),
        });
      })
      .catch(() => {});

    const uxMapPromise = narralumeApi
      .getUxCapabilityMap()
      .then((m) => {
        set({
          uxMap: m as unknown as Record<string, unknown>,
          liveAvailability: m.live_availability || {},
          asrLocalReady: Boolean(m.summary?.asr_local_ready),
          aiBrainReady: Boolean(m.summary?.ai_brain_ready),
        });
      })
      .catch(() => {});

    await Promise.allSettled([projPromise, healthPromise, uxMapPromise]);
  },

  selectProject: async (projectId) => {
    const switching = get().activeProjectId !== projectId;
    set(switching ? { activeProjectId: projectId, timelineUndoStack: [], timelineRedoStack: [] } : { activeProjectId: projectId });
    const local = get().projects.find((p) => p.id === projectId);
    if (get().backendOnline && isBackendProjectId(projectId)) {
      try {
        const full = hydrateProjectMedia(await narralumeApi.getProject(projectId));
        set((s) => ({
          projects: s.projects.some((p) => p.id === full.id)
            ? s.projects.map((p) => (p.id === full.id ? full : p))
            : [full, ...s.projects],
        }));
        if (!get().workflowRuns[projectId]) {
          narralumeApi
            .listProjectRuns(projectId)
            .then((res) => {
              const latest = (res.items || [])[0];
              if (latest) {
                set((s) => (s.workflowRuns[projectId] ? s : { workflowRuns: { ...s.workflowRuns, [projectId]: latest } }));
              }
            })
            .catch(() => {});
        }
        return full;
      } catch {
        return local;
      }
    }
    return local;
  },

  setActiveMode: (mode) => set({ activeMode: mode }),

  setActiveShotId: (shotId) => set({ activeShotId: shotId }),

  setSharedPlayheadFrame: (frame) => set({ sharedPlayheadFrame: Math.max(0, Math.round(frame)) }),

  openStudioDrawer: (tab, ctx = null) =>
    set({
      studioDrawerOpen: true,
      studioDrawerTab: tab,
      studioDrawerContext: ctx,
    }),

  closeStudioDrawer: () => set({ studioDrawerOpen: false }),

  inspectStudioObject: (obj) => set({ selectedStudioObject: obj }),

  closeObjectInspector: () => set({ selectedStudioObject: null }),

  bumpStudioObjectsVersion: () => set((s) => ({ studioObjectsVersion: s.studioObjectsVersion + 1 })),

  openCopilot: (query = '') => set({ copilotOpen: true, copilotInitialQuery: query }),

  closeCopilot: () => set({ copilotOpen: false }),

  setViralCampaign: (patch) =>
    set((s) => {
      const next = { ...s.viralCampaign, ...patch };
      try {
        if (typeof window !== 'undefined') {
          window.sessionStorage.setItem('narralume_viral_campaign_v1', JSON.stringify(next));
        }
      } catch {
        // ignore storage errors
      }
      return { viralCampaign: next };
    }),

  cloneStarterRecipe: async (recipeId, mode) => {
    const ux = get().uxMap as { starter_recipes?: Array<Record<string, unknown>> } | null;
    const recipe = (ux?.starter_recipes || []).find((r) => String(r.id) === recipeId);
    const chosenMode: CreationMode = mode || (String(recipe?.recommended_mode || 'guided') as CreationMode);
    if (get().backendOnline) {
      try {
        const created = hydrateProjectMedia(await narralumeApi.cloneStarterRecipe(recipeId, chosenMode));
        set((s) => ({
          projects: [created, ...s.projects.filter((p) => p.id !== created.id)],
          activeProjectId: created.id,
          activeMode: chosenMode,
          activeShotId: created.shots?.[0]?.id || null,
          sharedPlayheadFrame: 0,
        }));
        get().setToast(`已安全复制可编辑教学样板《${created.title}》，不影响原模板`, 'success');
        return created;
      } catch {
        // fall through to local creation if endpoint unavailable
      }
    }
    const prompt = String(recipe?.prompt || '新商业短片样板工程');
    return get().createProjectFromPrompt(prompt, chosenMode, { aspect: String(recipe?.aspect || '16:9') });
  },

  createProjectFromPrompt: async (prompt, mode, opts) => {
    const cleanPrompt = prompt.trim() || '我的新影视项目';
    const title = cleanPrompt.length > 14 ? `${cleanPrompt.slice(0, 12)}…` : cleanPrompt;
    const aspect = opts?.aspect || '16:9';
    const durationSeconds = opts?.duration_seconds || 60;
    const width = aspect === '9:16' ? 1080 : aspect === '1:1' ? 1080 : 1920;
    const height = aspect === '9:16' ? 1920 : aspect === '1:1' ? 1080 : 1080;
    try {
      let created = hydrateProjectMedia(
        await narralumeApi.createProject({
          title,
          prompt: cleanPrompt,
          active_mode: mode,
          idempotency_key: `ui-create-${Date.now()}`,
        }),
      );
      if (opts && (opts.aspect || opts.duration_seconds)) {
        try {
          const patched = await narralumeApi.projectCommand(created.id, {
            expected_revision: created.current_revision,
            command: 'update_meta',
            payload: { settings: { aspect, width, height, duration_seconds: durationSeconds } },
          });
          created = hydrateProjectMedia(patched.project);
        } catch {
          created = { ...created, settings: { ...(created.settings || {}), aspect, width, height, duration_seconds: durationSeconds } };
        }
      }
      set((s) => ({
        backendOnline: true,
        projects: [created, ...s.projects],
        activeProjectId: created.id,
        activeMode: mode,
      }));
      return created;
    } catch (err) {
      if (get().backendOnline) {
        get().setToast(`创建项目失败：${formatApiError(err)}`, 'error');
        throw err;
      }
      const id = `proj-${Date.now().toString(36)}`;
      const localProj: ProjectRecord = createEmptyWorkspaceShell(id, title, cleanPrompt, mode);
      localProj.settings = { ...(localProj.settings || {}), aspect, width, height, duration_seconds: durationSeconds };
      set((s) => ({
        projects: [localProj, ...s.projects],
        activeProjectId: localProj.id,
        activeMode: mode,
      }));
      return localProj;
    }
  },

  updateGuidedStep: async (projectId, step) => {
    set((s) => ({
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, guided_step: step } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      const exec = async (rev?: string) =>
        narralumeApi.projectCommand(projectId, {
          expected_revision: rev,
          command: 'update_meta',
          payload: { guided_step: step },
        });
      try {
        const cur = get().projects.find((p) => p.id === projectId);
        const res = await exec(cur?.current_revision);
        set((s) => ({
          projects: s.projects.map((p) => (p.id === projectId ? hydrateProjectMedia(res.project) : p)),
        }));
      } catch (err) {
        if (String(err).includes('409')) {
          try {
            const latest = await narralumeApi.getProject(projectId);
            const res = await exec(latest.current_revision);
            set((s) => ({
              projects: s.projects.map((p) => (p.id === projectId ? hydrateProjectMedia(res.project) : p)),
            }));
          } catch (retryErr) {
            get().setToast(`保存进度步骤失败（已保留本地状态）：${formatApiError(retryErr)}`, 'error');
          }
        } else {
          get().setToast(`保存进度步骤失败：${formatApiError(err)}`, 'error');
        }
      }
    }
  },

  addShot: async (projectId, title, prompt) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj) return;
    const nextOrder = (proj.shots?.length ?? 0) + 1;
    const newTitle = title || `新镜头 · 叙事延续 ${nextOrder}`;
    const newPrompt = prompt || '承接上一镜头光影与人物服装，缓慢推进镜头揭示关键细节。';
    if (get().backendOnline && isBackendProjectId(projectId)) {
      try {
        const res = await narralumeApi.projectCommand(projectId, {
          expected_revision: proj.current_revision,
          command: 'add_shot',
          payload: { title: newTitle, prompt: newPrompt, duration_frames: 144 },
        });
        set((s) => ({
          projects: s.projects.map((p) => (p.id === projectId ? hydrateProjectMedia(res.project) : p)),
        }));
        get().setToast(`已添加镜头：${newTitle}`, 'success');
        return;
      } catch (err) {
        get().setToast(`添加镜头失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    const newShot: ShotItem = {
      id: `${projectId}-shot-${Date.now()}`,
      project_id: projectId,
      scene_id: 'scene-01',
      order: nextOrder,
      title: newTitle,
      duration_frames: 144,
      prompt: newPrompt,
      ref_asset_ids: [],
      character_states: [],
      camera: { shot_size: 'medium', movement: 'tracking' },
      locked: false,
      sound_cues: [],
      preview_url: undefined,
      status: 'storyboard_ready',
    };
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId ? { ...p, shots: [...(p.shots ?? []), newShot] } : p,
      ),
    }));
    get().setToast(`已添加镜头：${newTitle}`, 'success');
  },

  updateShot: async (projectId, shotId, patch) => {
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId
          ? { ...p, shots: (p.shots ?? []).map((sh) => (sh.id === shotId ? { ...sh, ...patch } : sh)) }
          : p,
      ),
    }));
    if (!get().backendOnline || !isBackendProjectId(projectId)) return;

    await new Promise<void>((resolve) => {
      const key = `${projectId}:${shotId}`;
      const existing = shotUpdateTimers.get(key);
      if (existing) clearTimeout(existing.timer);
      const mergedPatch: Partial<ShotItem> = {
        ...(existing?.patch ?? {}),
        ...patch,
        ...(existing?.patch?.camera || patch.camera
          ? { camera: { ...(existing?.patch?.camera ?? {}), ...(patch.camera ?? {}) } }
          : {}),
      };
      const seq = (existing?.seq ?? 0) + 1;
      const resolvers = [...(existing?.resolvers ?? []), resolve];

      const timer = setTimeout(() => {
        const cur = shotUpdateTimers.get(key);
        if (!cur || cur.seq !== seq) {
          resolvers.forEach((fn) => fn());
          return;
        }
        const exec = async (rev?: string) =>
          narralumeApi.projectCommand(projectId, {
            expected_revision: rev,
            command: 'update_shot',
            payload: { shot_id: shotId, ...cur.patch },
          });

        const applyServerProject = (serverProj: ProjectRecord) => {
          const latest = shotUpdateTimers.get(key);
          if (latest && latest.seq !== seq) return;
          shotUpdateTimers.delete(key);
          const hydrated = hydrateProjectMedia(serverProj);
          set((s) => ({
            projects: s.projects.map((p) => {
              if (p.id !== projectId) return p;
              const localById = new Map((p.shots ?? []).map((sh) => [sh.id, sh]));
              const mergedShots = (hydrated.shots ?? []).map((sh) =>
                shotUpdateTimers.has(`${projectId}:${sh.id}`) ? (localById.get(sh.id) ?? sh) : sh,
              );
              return { ...hydrated, shots: mergedShots };
            }),
          }));
        };

        void (async () => {
          try {
            const curProj = get().projects.find((p) => p.id === projectId);
            const res = await exec(curProj?.current_revision);
            applyServerProject(res.project);
          } catch (err) {
            if (String(err).includes('409')) {
              try {
                const latestProj = await narralumeApi.getProject(projectId);
                const res = await exec(latestProj.current_revision);
                applyServerProject(res.project);
              } catch (retryErr) {
                const latest = shotUpdateTimers.get(key);
                if (!latest || latest.seq === seq) shotUpdateTimers.delete(key);
                get().setToast(`保存镜头修改失败：${formatApiError(retryErr)}`, 'error');
              }
            } else {
              const latest = shotUpdateTimers.get(key);
              if (!latest || latest.seq === seq) shotUpdateTimers.delete(key);
              get().setToast(`保存镜头修改失败：${formatApiError(err)}`, 'error');
            }
          } finally {
            cur.resolvers.forEach((fn) => fn());
          }
        })();
      }, 220);

      shotUpdateTimers.set(key, { timer, patch: mergedPatch, seq, resolvers });
    });
  },

  reorderShots: async (projectId, orderedIds) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj) return;
    const map = new Map((proj.shots ?? []).map((s) => [s.id, s]));
    const reordered = orderedIds
      .map((id, idx) => {
        const s = map.get(id);
        return s ? { ...s, order: idx + 1 } : null;
      })
      .filter((x): x is ShotItem => Boolean(x));
    set((s) => ({
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, shots: reordered } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      try {
        const cur = get().projects.find((p) => p.id === projectId);
        const res = await narralumeApi.projectCommand(projectId, {
          expected_revision: cur?.current_revision,
          command: 'reorder_shots',
          payload: { shot_ids: orderedIds },
        });
        set((s) => ({
          projects: s.projects.map((p) => (p.id === projectId ? hydrateProjectMedia(res.project) : p)),
        }));
      } catch (err) {
        if (String(err).includes('409')) {
          try {
            const latest = await narralumeApi.getProject(projectId);
            const res = await narralumeApi.projectCommand(projectId, {
              expected_revision: latest.current_revision,
              command: 'reorder_shots',
              payload: { shot_ids: orderedIds },
            });
            set((s) => ({
              projects: s.projects.map((p) => (p.id === projectId ? hydrateProjectMedia(res.project) : p)),
            }));
          } catch (retryErr) {
            get().setToast(`保存镜头排序失败：${formatApiError(retryErr)}`, 'error');
          }
        } else {
          get().setToast(`保存镜头排序失败：${formatApiError(err)}`, 'error');
        }
      }
    }
  },

  sendDirectorPrompt: async (projectId, text, planningDepth = 'normal') => {
    const clean = text.trim();
    if (!clean) return;
    const prev = get().directorMessages[projectId] ?? [];
    set((s) => ({
      directorMessages: { ...s.directorMessages, [projectId]: [...prev, { role: 'user', text: clean }] },
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      try {
        let sessId = get().agentSessionIds[projectId];
        if (!sessId) {
          const sess = await narralumeApi.createAgentSession(projectId, 'assisted');
          sessId = sess.id;
          set((s) => ({ agentSessionIds: { ...s.agentSessionIds, [projectId]: sessId } }));
        }
        const res = await narralumeApi.sendAgentMessage(sessId, clean, planningDepth);
        const msg = res.message as unknown as DirectorMessage;
        const proposals = (msg.proposals ?? []).map((pr) => ({
          ...pr,
          preview_url: pr.preview_url || undefined,
        }));
        set((s) => ({
          directorMessages: {
            ...s.directorMessages,
            [projectId]: [
              ...(s.directorMessages[projectId] ?? []),
              { ...msg, plan_id: res.plan_id, proposals, critic_warnings: res.critic_warnings ?? msg.critic_warnings },
            ],
          },
        }));
        return;
      } catch (err) {
        const friendly = formatApiError(err);
        set((s) => ({
          directorMessages: {
            ...s.directorMessages,
            [projectId]: [
              ...(s.directorMessages[projectId] ?? []),
              { role: 'director', text: `导演服务请求失败：${friendly}。请检查 AI 大脑连接或主控状态后重试。` },
            ],
          },
        }));
        get().setToast(`AI 导演请求失败：${friendly}`, 'error', { label: '检查 AI 大脑', route: '/settings?tab=ai' });
        return;
      }
    }
    const localReply: DirectorMessage = {
      role: 'director',
      text: '已结合当前故事圣经与人物设定，为你生成两个可选镜头方案，均保持人物、服装与全片冷调胶片风格一致：',
      proposals: [
        {
          option_id: 'opt-a',
          title: '方案一 · 中景跟随',
          camera_plan: '中景背后跟随',
          description: `从后方跟随人物沿主场景前行，回应「${clean.slice(0, 24)}」，强化空间纵深感。`,
          duration_frames: 144,
          continuity_locks: ['人物服装一致'],
          source: 'director',
          preview_url: undefined,
        },
        {
          option_id: 'opt-b',
          title: '方案二 · 侧面推进',
          camera_plan: '侧面平滑跟焦',
          description: `侧向推进捕捉神态与环境光影，回应「${clean.slice(0, 24)}」，保留地标呼应。`,
          duration_frames: 120,
          continuity_locks: ['人物服装一致'],
          source: 'director',
          preview_url: undefined,
        },
      ],
    };
    set((s) => ({
      directorMessages: {
        ...s.directorMessages,
        [projectId]: [...(s.directorMessages[projectId] ?? []), localReply],
      },
    }));
  },

  applyDirectorProposal: async (projectId, planId, optionId) => {
    const proj = get().projects.find((p) => p.id === projectId);
    let snap: { revision: string; label: string; shots: ShotItem[]; ts: string } | null = null;
    if (proj) {
      snap = {
        revision: proj.current_revision,
        label: `采纳 AI 导演方案前（${(proj.shots ?? []).length} 镜）`,
        shots: (proj.shots ?? []).map((s) => ({ ...s })),
        ts: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
      };
      set((s) => ({
        projectHistoryStack: {
          ...s.projectHistoryStack,
          [projectId]: [snap!, ...(s.projectHistoryStack[projectId] ?? [])].slice(0, 20),
        },
      }));
    }
    if (get().backendOnline && isBackendProjectId(projectId) && planId && proj) {
      try {
        await narralumeApi.applyAgentPlan(planId, optionId, proj.current_revision);
        await get().selectProject(projectId);
        get().setToast('已采纳导演方案并写入新版本（随时可一键撤销回滚）', 'success');
        return;
      } catch (err) {
        if (snap) {
          set((s) => ({
            projectHistoryStack: {
              ...s.projectHistoryStack,
              [projectId]: (s.projectHistoryStack[projectId] ?? []).filter((h) => h !== snap),
            },
          }));
        }
        if (String(err).includes('409')) {
          await get().selectProject(projectId);
          get().setToast('工程版本已更新，已自动刷新最新状态，请重新确认后采纳方案', 'warning');
          return;
        }
        get().setToast(`采纳导演方案失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    try {
      await get().addShot(projectId, optionId === 'opt-a' ? '方案一 · 中景跟随' : '方案二 · 侧面推进');
      get().setToast('已采纳导演方案并加入镜头序列（随时可一键撤销回滚）', 'success');
    } catch (err) {
      if (snap) {
        set((s) => ({
          projectHistoryStack: {
            ...s.projectHistoryStack,
            [projectId]: (s.projectHistoryStack[projectId] ?? []).filter((h) => h !== snap),
          },
        }));
      }
      get().setToast(`采纳导演方案失败：${formatApiError(err)}`, 'error');
    }
  },

  rejectDirectorProposal: async (projectId, reason, planId) => {
    const msgs = get().directorMessages[projectId] ?? [];
    const resolvedPlanId =
      planId ||
      [...msgs].reverse().find((m) => m.role === 'director' && Boolean(m.plan_id))?.plan_id;
    if (get().backendOnline && isBackendProjectId(projectId) && resolvedPlanId) {
      try {
        await narralumeApi.rejectAgentPlan(resolvedPlanId, reason);
      } catch (err) {
        get().setToast(`拒绝方案同步失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    const note = reason?.trim() ? `已拒绝该组方案（理由：${reason.trim()}），原工程与镜头保持不变。` : '已拒绝该组方案，原工程与镜头保持不变。你可以输入新想法重新生成。';
    set((s) => ({
      directorMessages: {
        ...s.directorMessages,
        [projectId]: [...(s.directorMessages[projectId] ?? []), { role: 'director', text: note }],
      },
    }));
    get().setToast('已拒绝方案，未修改当前工程', 'info');
  },

  rollbackProjectRevision: async (projectId, targetRevision) => {
    const history = get().projectHistoryStack[projectId] ?? [];
    const proj = get().projects.find((p) => p.id === projectId);
    const snap = targetRevision ? history.find((h) => h.revision === targetRevision) : history[0];
    let resolvedTarget = targetRevision || snap?.revision;
    if (!resolvedTarget && get().backendOnline && isBackendProjectId(projectId) && proj) {
      try {
        const revs = await narralumeApi.listRevisions(projectId);
        resolvedTarget = revs.items?.[1]?.id;
      } catch {
        // ignore revision lookup failure
      }
    }
    if (get().backendOnline && isBackendProjectId(projectId) && proj && resolvedTarget) {
      const finishRestore = async () => {
        await get().selectProject(projectId);
        set((s) => ({
          projectHistoryStack: snap
            ? { ...s.projectHistoryStack, [projectId]: (s.projectHistoryStack[projectId] ?? []).filter((h) => h !== snap) }
            : s.projectHistoryStack,
        }));
        get().setToast(
          snap
            ? `已回滚至：${snap.label}`
            : targetRevision
              ? '已恢复至所选服务端历史版本'
              : '已撤销回滚至上一服务端版本',
          'success',
        );
      };
      try {
        await narralumeApi.restoreProject(projectId, resolvedTarget, proj.current_revision);
        await finishRestore();
        return;
      } catch (err) {
        if (String(err).includes('409')) {
          try {
            const latest = await narralumeApi.getProject(projectId);
            await narralumeApi.restoreProject(projectId, resolvedTarget, latest.current_revision);
            await finishRestore();
            return;
          } catch (retryErr) {
            if (!snap) {
              get().setToast(`回滚历史版本失败：${formatApiError(retryErr)}`, 'error');
              return;
            }
          }
        } else if (!snap) {
          get().setToast(`回滚历史版本失败：${formatApiError(err)}`, 'error');
          return;
        }
      }
    }
    if (snap) {
      set((s) => ({
        projects: s.projects.map((p) =>
          p.id === projectId ? { ...p, shots: snap.shots, current_revision: snap.revision } : p,
        ),
        projectHistoryStack: {
          ...s.projectHistoryStack,
          [projectId]: (s.projectHistoryStack[projectId] ?? []).filter((h) => h !== snap),
        },
      }));
      get().setToast(`已撤销回滚至：${snap.label}`, 'success');
      return;
    }
    get().setToast('当前已是初始版本，无更早记录可撤销', 'info');
  },

  invalidateAutoRunForShot: async (projectId, shotId) => {
    const run = get().workflowRuns[projectId];
    if (run && get().backendOnline && !run.id.startsWith('run-')) {
      try {
        await narralumeApi.invalidateRun(run.id, [`shot:${shotId}`]);
        await get().refreshWorkflowRun(projectId);
        get().setToast('已保存单镜局部修改，仅更新受影响节点，已锁定镜头不受影响', 'success');
        return;
      } catch (err) {
        get().setToast(`通知流水线重算受影响节点失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    if (run) {
      set((s) => ({
        workflowRuns: {
          ...s.workflowRuns,
          [projectId]: {
            ...run,
            logs: [
              ...(run.logs ?? []),
              { message: `局部修改镜头 ${shotId}：已仅失效该镜与下游合成节点，其他已锁定镜头保持不变` },
            ],
          },
        },
      }));
    }
    get().setToast('已保存单镜局部修改，仅更新受影响节点，已锁定镜头不受影响', 'success');
  },

  submitShotGenerate: async (projectId, shotId, capability = 'video.generate', params = {}) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (get().backendOnline && isBackendProjectId(projectId) && proj) {
      try {
        const res = await narralumeApi.createShotTake(projectId, shotId, proj.current_revision, capability, params);
        const st = String(res.job.state ?? 'WAITING_DEVICE');
        const capZh =
          capability === 'video.extend'
            ? '末帧续写'
            : capability === 'video.retake'
              ? '局部重拍'
              : capability.startsWith('image.')
                ? '关键帧出图'
                : capability === 'enhance.video'
                  ? '超分增强'
                  : '视频生成';
        set((s) => ({
          projects: s.projects.map((p) =>
            p.id === projectId
              ? { ...p, shots: (p.shots ?? []).map((sh) => (sh.id === shotId ? { ...sh, status: st.toLowerCase() } : sh)) }
              : p,
          ),
        }));
        get().setToast(
          st === 'WAITING_DEVICE' ? `${capZh}任务已入队：等待算力机上线执行` : `${capZh}已提交至本地 50 系算力队列`,
          st === 'WAITING_DEVICE' ? 'warning' : 'success',
        );
        return;
      } catch (err) {
        get().setToast(`提交生成任务失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId
          ? { ...p, shots: (p.shots ?? []).map((sh) => (sh.id === shotId ? { ...sh, status: 'waiting_device' } : sh)) }
          : p,
      ),
    }));
    get().setToast('等待算力机上线（未接入显卡节点时不伪造生成进度）', 'warning');
  },

  generateAllShots: async (projectId, capability = 'video.generate', engine = 'auto') => {
    if (get().backendOnline && isBackendProjectId(projectId)) {
      try {
        const res = await narralumeApi.generateAllShots(projectId, { capability, engine });
        await get().selectProject(projectId);
        get().setToast(`已批量提交 ${res.queued_count} 个未锁定镜头（跳过已锁 ${res.skipped_count} 镜）`, 'success');
        return;
      } catch {
        // fallback per-shot
      }
    }
    const proj = get().projects.find((p) => p.id === projectId);
    for (const sh of proj?.shots ?? []) {
      if (!sh.locked) await get().submitShotGenerate(projectId, sh.id, capability, { engine });
    }
  },

  refreshWorkflowRun: async (projectId) => {
    if (!get().backendOnline) return;
    const cur = get().workflowRuns[projectId];
    try {
      if (cur) {
        const latest = await narralumeApi.getWorkflowRun(cur.id);
        set((s) => ({ workflowRuns: { ...s.workflowRuns, [projectId]: latest } }));
        await get().selectProject(projectId);
      } else if (isBackendProjectId(projectId)) {
        const res = await narralumeApi.listProjectRuns(projectId);
        const latest = (res.items || [])[0];
        if (latest) {
          set((s) => ({ workflowRuns: { ...s.workflowRuns, [projectId]: latest } }));
        }
      }
    } catch {
      // ignore transient poll error
    }
  },

  splitClip: (projectId, clipId, playheadFrame) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    const prevTl = proj.timeline_data;
    const prevUndoStack = get().timelineUndoStack;
    const prevRedoStack = get().timelineRedoStack;
    const ownerTrack = prevTl.tracks.find((t) => t.clips.some((c) => c.id === clipId));
    if (ownerTrack?.locked) {
      get().setToast(`轨道「${ownerTrack.name || ownerTrack.id}」已锁定，请先解锁后再分割`, 'warning');
      return;
    }
    const tlFps = prevTl.fps && prevTl.fps.den ? Math.max(1, prevTl.fps.num / prevTl.fps.den) : 24;
    const prevClipCount = prevTl.tracks.reduce((sum, t) => sum + t.clips.length, 0);
    const nextTracks = splitTrackClipWithOpenReel(prevTl.tracks, clipId, playheadFrame, tlFps);
    const nextClipCount = nextTracks.reduce((sum, t) => sum + t.clips.length, 0);
    if (nextTracks === prevTl.tracks || nextClipCount <= prevClipCount) {
      get().setToast('请将播放头移至选中片段内部后再分割', 'warning');
      return;
    }
    const nextTl: TimelineState = { ...prevTl, tracks: nextTracks };
    set((s) => ({
      timelineUndoStack: [...s.timelineUndoStack.slice(-24), prevTl],
      timelineRedoStack: [],
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, timeline_data: nextTl } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      const syncTl = async () => {
        try {
          const res = await narralumeApi.timelineCommand(projectId, {
            expected_revision: prevProj.current_revision,
            command: 'replace_tracks',
            payload: { tracks: nextTracks },
          });
          set((s) => ({
            projects: s.projects.map((p) =>
              p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p,
            ),
          }));
          get().setToast('已按播放头位置分割片段', 'success');
        } catch (err) {
          set((s) => ({
            timelineUndoStack: prevUndoStack,
            timelineRedoStack: prevRedoStack,
            projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)),
          }));
          get().setToast(`同步分割到主控失败：${formatApiError(err)}`, 'error');
        }
      };
      void syncTl();
    } else {
      get().setToast('已按播放头位置分割片段', 'success');
    }
  },

  deleteClip: (projectId, clipId, ripple) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    const prevTl = proj.timeline_data;
    const prevUndoStack = get().timelineUndoStack;
    const prevRedoStack = get().timelineRedoStack;
    const ownerTrack = prevTl.tracks.find((t) => t.clips.some((c) => c.id === clipId));
    if (ownerTrack?.locked) {
      get().setToast(`轨道「${ownerTrack.name || ownerTrack.id}」已锁定，请先解锁后再删除`, 'warning');
      return;
    }
    const tlFps = prevTl.fps && prevTl.fps.den ? Math.max(1, prevTl.fps.num / prevTl.fps.den) : 24;
    const nextTracks = deleteTrackClipWithOpenReel(prevTl.tracks, clipId, ripple, tlFps);
    const nextTl: TimelineState = { ...prevTl, tracks: nextTracks };
    set((s) => ({
      timelineUndoStack: [...s.timelineUndoStack.slice(-24), prevTl],
      timelineRedoStack: [],
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, timeline_data: nextTl } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      const syncTl = async () => {
        try {
          const res = await narralumeApi.timelineCommand(projectId, {
            expected_revision: prevProj.current_revision,
            command: 'replace_tracks',
            payload: { tracks: nextTracks },
          });
          set((s) => ({
            projects: s.projects.map((p) =>
              p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p,
            ),
          }));
          get().setToast(ripple ? '已执行波纹删除并自动收拢间隙' : '已删除选中片段', 'success');
        } catch (err) {
          set((s) => ({
            timelineUndoStack: prevUndoStack,
            timelineRedoStack: prevRedoStack,
            projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)),
          }));
          get().setToast(`同步删除到主控失败：${formatApiError(err)}`, 'error');
        }
      };
      void syncTl();
    } else {
      get().setToast(ripple ? '已执行波纹删除并自动收拢间隙' : '已删除选中片段', 'success');
    }
  },

  updateColorConfig: (projectId, patch) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    const nextColor = { ...proj.timeline_data.color_config, ...patch };
    const nextTl: TimelineState = { ...proj.timeline_data, color_config: nextColor };
    set((s) => ({
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, timeline_data: nextTl } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      narralumeApi
        .timelineCommand(projectId, {
          expected_revision: prevProj.current_revision,
          command: 'update_color',
          payload: { color_config: patch },
        })
        .then((res) => {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, current_revision: res.revision.id } : p)) }));
        })
        .catch((err) => {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)) }));
          get().setToast(`保存调色失败：${formatApiError(err)}`, 'error');
        });
    }
  },

  updateClip: (projectId, clipId, patch) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    const prevTl = proj.timeline_data;
    const prevUndoStack = get().timelineUndoStack;
    const prevRedoStack = get().timelineRedoStack;
    const ownerTrack = prevTl.tracks.find((t) => t.clips.some((c) => c.id === clipId));
    if (ownerTrack?.locked) {
      get().setToast('当前轨道已锁定，请先解锁后再编辑', 'warning');
      return;
    }
    const nextTracks = prevTl.tracks.map((t) => ({
      ...t,
      clips: t.clips.map((c) => (c.id === clipId ? { ...c, ...patch } : c)),
    }));
    const nextTl: TimelineState = { ...prevTl, tracks: nextTracks };
    set((s) => ({
      timelineUndoStack: [...s.timelineUndoStack.slice(-24), prevTl],
      timelineRedoStack: [],
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, timeline_data: nextTl } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      const key = `${projectId}:${clipId}`;
      const existing = clipUpdateTimers.get(key);
      if (existing) clearTimeout(existing.timer);
      const mergedPatch: Partial<TimelineClip> = {
        ...(existing?.patch ?? {}),
        ...patch,
        ...(existing?.patch?.transform || patch.transform
          ? { transform: { ...(existing?.patch?.transform ?? {}), ...(patch.transform ?? {}) } }
          : {}),
      };
      const baseProj = existing?.prevProj ?? prevProj;
      const baseUndo = existing?.prevUndoStack ?? prevUndoStack;
      const baseRedo = existing?.prevRedoStack ?? prevRedoStack;
      const seq = (existing?.seq ?? 0) + 1;
      const timer = setTimeout(() => {
        const cur = clipUpdateTimers.get(key);
        if (!cur || cur.seq !== seq) return;
        const curRev = get().projects.find((p) => p.id === projectId)?.current_revision ?? cur.prevProj.current_revision;
        narralumeApi
          .timelineCommand(projectId, {
            expected_revision: curRev,
            command: 'update_clip',
            payload: { clip_id: clipId, ...cur.patch },
          })
          .then((res) => {
            // Only apply server timeline if no newer local drag edit occurred while in flight
            const latest = clipUpdateTimers.get(key);
            if (latest && latest.seq !== seq) return;
            clipUpdateTimers.delete(key);
            set((s) => ({
              projects: s.projects.map((p) => (p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p)),
            }));
          })
          .catch((err) => {
            const latest = clipUpdateTimers.get(key);
            if (!latest || latest.seq === seq) {
              clipUpdateTimers.delete(key);
              set((s) => ({
                timelineUndoStack: cur.prevUndoStack,
                timelineRedoStack: cur.prevRedoStack,
                projects: s.projects.map((p) => (p.id === projectId ? cur.prevProj : p)),
              }));
            }
            get().setToast(`保存片段属性失败：${formatApiError(err)}`, 'error');
          });
      }, 180);
      clipUpdateTimers.set(key, {
        timer,
        patch: mergedPatch,
        seq,
        prevProj: baseProj,
        prevUndoStack: baseUndo,
        prevRedoStack: baseRedo,
      });
    }
  },

  updateAudioConfig: (projectId, patch) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    const nextAudio: AudioMixConfig = {
      loudness_lufs: -14,
      sidechain_ducking: true,
      dialogue_eq: true,
      ...(proj.timeline_data.audio_config ?? {}),
      ...patch,
    };
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId && p.timeline_data
          ? { ...p, timeline_data: { ...p.timeline_data, audio_config: nextAudio } }
          : p,
      ),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      narralumeApi
        .timelineCommand(projectId, {
          expected_revision: prevProj.current_revision,
          command: 'update_audio_config',
          payload: nextAudio as Record<string, unknown>,
        })
        .then((res) => {
          set((s) => ({
            projects: s.projects.map((p) => (p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p)),
          }));
        })
        .catch((err) => {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)) }));
          get().setToast(`保存混音配置失败：${formatApiError(err)}`, 'error');
        });
    }
  },

  toggleTrackFlag: (projectId, trackId, flag) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    let nextVal = false;
    const nextTracks = proj.timeline_data.tracks.map((t) => {
      if (t.id !== trackId) return t;
      nextVal = !t[flag];
      return { ...t, [flag]: nextVal };
    });
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId && p.timeline_data ? { ...p, timeline_data: { ...p.timeline_data, tracks: nextTracks } } : p,
      ),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      narralumeApi
        .timelineCommand(projectId, {
          expected_revision: prevProj.current_revision,
          command: 'toggle_track',
          payload: { track_id: trackId, [flag]: nextVal },
        })
        .then((res) => {
          set((s) => ({
            projects: s.projects.map((p) => (p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p)),
          }));
        })
        .catch((err) => {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)) }));
          get().setToast(`保存轨道状态失败：${formatApiError(err)}`, 'error');
        });
    }
  },

  appendClipToTrack: async (projectId, trackId, clipMeta) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    const prevTl = proj.timeline_data;
    const prevUndoStack = get().timelineUndoStack;
    const prevRedoStack = get().timelineRedoStack;
    const targetTrack = prevTl.tracks.find((t) => t.id === trackId);
    if (targetTrack?.locked) {
      get().setToast('当前轨道已锁定，请先解锁后再编辑', 'warning');
      return;
    }
    const nextTracks = prevTl.tracks.map((t) => {
      if (t.id !== trackId || t.locked) return t;
      const tail = t.clips.reduce((mx, c) => Math.max(mx, c.timeline_start_frame + c.timeline_duration_frames), 0);
      return {
        ...t,
        clips: [
          ...t.clips,
          {
            id: `clip-${trackId}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
            ...(clipMeta.shot_id ? { shot_id: clipMeta.shot_id } : {}),
            asset_id: clipMeta.asset_id,
            label: clipMeta.label,
            ...(clipMeta.text !== undefined ? { text: clipMeta.text } : {}),
            timeline_start_frame: tail,
            timeline_duration_frames: clipMeta.duration_frames,
            source_pts: 0,
            effects: [],
            transitions: [],
            keyframes: [],
            preview_url: clipMeta.preview_url,
          },
        ],
      };
    });
    const nextTl: TimelineState = { ...prevTl, tracks: nextTracks };
    set((s) => ({
      timelineUndoStack: [...s.timelineUndoStack.slice(-24), prevTl],
      timelineRedoStack: [],
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, timeline_data: nextTl } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      const seq = (trackAppendSeq.get(projectId) ?? 0) + 1;
      trackAppendSeq.set(projectId, seq);
      try {
        const res = await narralumeApi.timelineCommand(projectId, {
          expected_revision: prevProj.current_revision,
          command: 'replace_tracks',
          payload: { tracks: nextTracks },
        });
        if (trackAppendSeq.get(projectId) !== seq) return;
        set((s) => ({
          projects: s.projects.map((p) =>
            p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p,
          ),
        }));
        get().setToast(`已拖入素材「${clipMeta.label}」至 ${trackId} 轨道`, 'success');
      } catch (err) {
        if (trackAppendSeq.get(projectId) !== seq) return;
        set((s) => ({
          timelineUndoStack: prevUndoStack,
          timelineRedoStack: prevRedoStack,
          projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)),
        }));
        get().setToast(`同步轨道素材失败：${formatApiError(err)}`, 'error');
      }
    } else {
      get().setToast(`已拖入素材「${clipMeta.label}」至 ${trackId} 轨道`, 'success');
    }
  },

  updateSubtitleClip: (projectId, clipId, text) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    const ownerTrack = proj.timeline_data.tracks.find((t) => t.clips.some((c) => c.id === clipId));
    if (ownerTrack?.locked) {
      get().setToast('当前轨道已锁定，请先解锁后再编辑', 'warning');
      return;
    }
    const nextTracks = proj.timeline_data.tracks.map((t) =>
      t.kind !== 'subtitle'
        ? t
        : { ...t, clips: t.clips.map((c) => (c.id === clipId ? { ...c, label: text, text } : c)) },
    );
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId && p.timeline_data ? { ...p, timeline_data: { ...p.timeline_data, tracks: nextTracks } } : p,
      ),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      const key = `${projectId}:${clipId}`;
      const existing = subtitleUpdateTimers.get(key);
      if (existing) clearTimeout(existing.timer);
      const baseProj = existing?.prevProj ?? prevProj;
      const seq = (existing?.seq ?? 0) + 1;
      const timer = setTimeout(() => {
        const cur = subtitleUpdateTimers.get(key);
        if (!cur || cur.seq !== seq) return;
        const curRev = get().projects.find((p) => p.id === projectId)?.current_revision ?? cur.prevProj.current_revision;
        narralumeApi
          .timelineCommand(projectId, {
            expected_revision: curRev,
            command: 'update_clip',
            payload: { clip_id: clipId, label: cur.text, text: cur.text },
          })
          .then((res) => {
            const latest = subtitleUpdateTimers.get(key);
            if (latest && latest.seq !== seq) return;
            subtitleUpdateTimers.delete(key);
            set((s) => ({
              projects: s.projects.map((p) => {
                if (p.id !== projectId) return p;
                const pendingTexts = new Map<string, string>();
                for (const [k, v] of subtitleUpdateTimers.entries()) {
                  if (k.startsWith(`${projectId}:`)) {
                    pendingTexts.set(k.slice(projectId.length + 1), v.text);
                  }
                }
                const nextTimeline =
                  pendingTexts.size === 0
                    ? res.timeline
                    : {
                        ...res.timeline,
                        tracks: res.timeline.tracks.map((t) => ({
                          ...t,
                          clips: t.clips.map((c) => {
                            const pendingTxt = pendingTexts.get(c.id);
                            return pendingTxt !== undefined ? { ...c, label: pendingTxt, text: pendingTxt } : c;
                          }),
                        })),
                      };
                return { ...p, current_revision: res.revision.id, timeline_data: nextTimeline };
              }),
            }));
          })
          .catch((err) => {
            const latest = subtitleUpdateTimers.get(key);
            if (!latest || latest.seq === seq) {
              subtitleUpdateTimers.delete(key);
              set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? cur.prevProj : p)) }));
            }
            get().setToast(`保存字幕修改失败：${formatApiError(err)}`, 'error');
          });
      }, 220);
      subtitleUpdateTimers.set(key, { timer, text, seq, prevProj: baseProj });
    }
  },

  updateScriptOutline: async (projectId, logline, outline) => {
    const existing = get().projects.find((p) => p.id === projectId);
    const prevProj = existing;
    const prevScenes = Array.isArray(existing?.script_data?.scenes) ? existing.script_data.scenes : [];
    const mergedScenes = outline.map((item, idx) => {
      const prev =
        prevScenes[idx] && typeof prevScenes[idx] === 'object'
          ? (prevScenes[idx] as { scene_no?: number; location?: string; dialogues?: Array<{ speaker: string; line: string }> })
          : {};
      return { ...prev, ...item, scene_no: item.scene_no ?? prev.scene_no ?? idx + 1 };
    });
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId ? { ...p, script_data: { ...(p.script_data || {}), logline, outline, scenes: mergedScenes } } : p,
      ),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      try {
        const res = await narralumeApi.projectCommand(projectId, {
          expected_revision: prevProj?.current_revision,
          command: 'update_script',
          payload: { logline, outline, scenes: mergedScenes },
        });
        set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? hydrateProjectMedia(res.project) : p)) }));
        get().setToast('已保存多场次剧本大纲', 'success');
      } catch (err) {
        if (prevProj) {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)) }));
        }
        get().setToast(`保存剧本失败：${formatApiError(err)}`, 'error');
      }
    } else {
      get().setToast('已保存多场次剧本大纲', 'success');
    }
  },

  undoTimeline: (projectId) => {
    const stack = get().timelineUndoStack;
    const proj = get().projects.find((p) => p.id === projectId);
    if (stack.length === 0 || !proj?.timeline_data) return;
    const prevProj = proj;
    const prevUndoStack = stack;
    const prevRedoStack = get().timelineRedoStack;
    const prev = stack[stack.length - 1];
    set((s) => ({
      timelineUndoStack: s.timelineUndoStack.slice(0, -1),
      timelineRedoStack: [...s.timelineRedoStack, proj.timeline_data!],
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, timeline_data: prev } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      narralumeApi
        .timelineCommand(projectId, {
          expected_revision: prevProj.current_revision,
          command: 'replace_tracks',
          payload: { tracks: prev.tracks },
        })
        .then((res) => {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p)) }));
          get().setToast('已撤销上一步时间线操作', 'info');
        })
        .catch((err) => {
          set((s) => ({
            timelineUndoStack: prevUndoStack,
            timelineRedoStack: prevRedoStack,
            projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)),
          }));
          get().setToast(`同步撤销状态失败：${formatApiError(err)}`, 'error');
        });
    } else {
      get().setToast('已撤销上一步时间线操作', 'info');
    }
  },

  redoTimeline: (projectId) => {
    const stack = get().timelineRedoStack;
    const proj = get().projects.find((p) => p.id === projectId);
    if (stack.length === 0 || !proj?.timeline_data) return;
    const prevProj = proj;
    const prevUndoStack = get().timelineUndoStack;
    const prevRedoStack = stack;
    const next = stack[stack.length - 1];
    set((s) => ({
      timelineRedoStack: s.timelineRedoStack.slice(0, -1),
      timelineUndoStack: [...s.timelineUndoStack, proj.timeline_data!],
      projects: s.projects.map((p) => (p.id === projectId ? { ...p, timeline_data: next } : p)),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      narralumeApi
        .timelineCommand(projectId, {
          expected_revision: prevProj.current_revision,
          command: 'replace_tracks',
          payload: { tracks: next.tracks },
        })
        .then((res) => {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p)) }));
          get().setToast('已重做时间线操作', 'info');
        })
        .catch((err) => {
          set((s) => ({
            timelineUndoStack: prevUndoStack,
            timelineRedoStack: prevRedoStack,
            projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)),
          }));
          get().setToast(`同步重做状态失败：${formatApiError(err)}`, 'error');
        });
    } else {
      get().setToast('已重做时间线操作', 'info');
    }
  },

  addTimelineMarker: (projectId, frame, label) => {
    const proj = get().projects.find((p) => p.id === projectId);
    if (!proj?.timeline_data) return;
    const prevProj = proj;
    const nextMarkers = [...(proj.timeline_data.markers ?? []), { frame, label }];
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId && p.timeline_data ? { ...p, timeline_data: { ...p.timeline_data, markers: nextMarkers } } : p,
      ),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      narralumeApi
        .timelineCommand(projectId, {
          expected_revision: prevProj.current_revision,
          command: 'add_marker',
          payload: { frame, label },
        })
        .then((res) => {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? { ...p, current_revision: res.revision.id, timeline_data: res.timeline } : p)) }));
          get().setToast('已添加时间线标记', 'success');
        })
        .catch((err) => {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)) }));
          get().setToast(`保存时间线标记失败：${formatApiError(err)}`, 'error');
        });
    } else {
      get().setToast('已添加时间线标记', 'success');
    }
  },

  setActiveAgentSession: (projectId, sessionId, messages) => {
    set((s) => ({
      agentSessionIds: { ...s.agentSessionIds, [projectId]: sessionId },
      ...(messages !== undefined ? { directorMessages: { ...s.directorMessages, [projectId]: messages } } : {}),
    }));
  },

  startAutoRun: async (projectId) => {
    if (get().backendOnline && isBackendProjectId(projectId)) {
      try {
        const run = await narralumeApi.startWorkflowRun(projectId);
        set((s) => ({
          workflowRuns: { ...s.workflowRuns, [projectId]: run },
        }));
        get().setToast(
          run.state === 'WAITING_DEVICE' ? '自动成片已持久化排队：等待算力机上线' : '自动成片流水线已启动',
          run.state === 'WAITING_DEVICE' ? 'warning' : 'success',
        );
        return;
      } catch (err) {
        get().setToast(`启动自动成片失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    const localRun: WorkflowRunState = {
      id: `run-${Date.now().toString(36)}`,
      workflow_id: 'auto-film-v1',
      project_id: projectId,
      state: 'WAITING_DEVICE',
      steps: [
        { step_id: 'idea', title: '创意解析', subtitle: '创意提要', state: 'SUCCEEDED' },
        { step_id: 'script', title: '剧本生成', subtitle: '剧本大纲', state: 'SUCCEEDED' },
        { step_id: 'storyboard', title: '分镜设计', subtitle: '分镜方案', state: 'SUCCEEDED' },
        { step_id: 'video_gen', title: '视频生成', subtitle: '等待算力机', state: 'WAITING_DEVICE' },
        { step_id: 'export', title: '合成导出', subtitle: '合成设置', state: 'QUEUED' },
      ],
      logs: [{ message: '等待本地显卡算力节点上线（绝不伪造生成百分比）' }],
    };
    set((s) => ({
      workflowRuns: { ...s.workflowRuns, [projectId]: localRun },
    }));
    get().setToast('自动成片任务已创建，当前等待算力机上线', 'warning');
  },

  togglePauseAutoRun: async (projectId) => {
    const cur = get().workflowRuns[projectId];
    if (!cur) {
      await get().startAutoRun(projectId);
      return;
    }
    const paused = ['WAITING_MANUAL', 'PAUSED'].includes(cur.state);
    if (get().backendOnline && isBackendProjectId(projectId) && !cur.id.startsWith('run-')) {
      try {
        const updated = paused ? await narralumeApi.resumeRun(cur.id) : await narralumeApi.pauseRun(cur.id);
        set((s) => ({ workflowRuns: { ...s.workflowRuns, [projectId]: { ...cur, ...updated } } }));
        return;
      } catch (err) {
        get().setToast(`暂停/恢复自动成片失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    set((s) => ({
      workflowRuns: {
        ...s.workflowRuns,
        [projectId]: { ...cur, state: paused ? 'WAITING_DEVICE' : 'WAITING_MANUAL' },
      },
    }));
  },

  approveAutoRunStoryboard: async (projectId) => {
    const cur = get().workflowRuns[projectId];
    if (!cur) return;
    const nodeStates = (cur.outputs?.node_states ?? {}) as Record<string, string>;
    const waitingNodeId = Object.entries(nodeStates).find(([, st]) => st === 'WAITING_APPROVAL')?.[0];
    const targetStepId =
      cur.steps?.find((st) => st.state === 'WAITING_APPROVAL')?.step_id ||
      waitingNodeId ||
      cur.steps?.find((st) => st.state === 'WAITING_MANUAL')?.step_id ||
      'video_gen';
    if (get().backendOnline && isBackendProjectId(projectId) && !cur.id.startsWith('run-')) {
      try {
        const updated = await narralumeApi.approveRun(cur.id, targetStepId, 'approve');
        set((s) => ({
          workflowRuns: { ...s.workflowRuns, [projectId]: { ...cur, ...updated } },
        }));
        void get().selectProject(projectId);
        get().setToast('已批准分镜方案，等待算力机执行视频渲染', 'success');
        return;
      } catch (err) {
        get().setToast(`批准分镜失败：${formatApiError(err)}`, 'error');
        return;
      }
    }
    set((s) => ({
      workflowRuns: {
        ...s.workflowRuns,
        [projectId]: {
          ...cur,
          state: 'WAITING_DEVICE',
          steps: cur.steps.map((st) => (st.step_id === targetStepId ? { ...st, state: 'WAITING_DEVICE' } : st)),
        },
      },
    }));
  },

  updateProjectSettings: async (projectId, patch) => {
    const prevProj = get().projects.find((p) => p.id === projectId);
    const nextPrompt = typeof patch.prompt === 'string' ? patch.prompt : undefined;
    const nextTitle =
      typeof patch.title === 'string'
        ? patch.title
        : typeof patch.series_title === 'string' && patch.series_title.trim()
          ? patch.series_title.trim()
          : undefined;
    set((s) => ({
      projects: s.projects.map((p) =>
        p.id === projectId
          ? {
              ...p,
              ...(nextPrompt !== undefined ? { prompt: nextPrompt } : {}),
              ...(nextTitle !== undefined ? { title: nextTitle } : {}),
              settings: { ...p.settings, ...patch },
            }
          : p,
      ),
    }));
    if (get().backendOnline && isBackendProjectId(projectId)) {
      const payload: Record<string, unknown> = { settings: patch };
      if (nextPrompt !== undefined) payload.prompt = nextPrompt;
      if (nextTitle !== undefined) payload.title = nextTitle;
      try {
        const res = await narralumeApi.projectCommand(projectId, {
          expected_revision: prevProj?.current_revision,
          command: 'update_meta',
          payload,
        });
        set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? hydrateProjectMedia(res.project) : p)) }));
      } catch (err) {
        if (prevProj) {
          set((s) => ({ projects: s.projects.map((p) => (p.id === projectId ? prevProj : p)) }));
        }
        get().setToast(`保存项目设定失败：${formatApiError(err)}`, 'error');
      }
    }
  },

  exportTimelineOtio: async (projectId) => {
    if (get().backendOnline && isBackendProjectId(projectId)) {
      try {
        const res = await narralumeApi.exportProject(projectId, 'otio', '1080p_rec709');
        const downloadContent = typeof res.download_content === 'string' ? res.download_content : '';
        const downloadFilename =
          typeof res.download_filename === 'string' && res.download_filename ? res.download_filename : `${projectId}.otio`;
        const downloadMime =
          typeof res.download_mime === 'string' && res.download_mime ? res.download_mime : 'application/json;charset=utf-8';
        const downloadUrl = typeof res.download_url === 'string' ? res.download_url : '';
        if (typeof window !== 'undefined' && typeof document !== 'undefined') {
          if (downloadContent) {
            const blob = new Blob([downloadContent], { type: downloadMime });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = downloadFilename;
            document.body.appendChild(a);
            a.click();
            a.remove();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          } else if (downloadUrl) {
            const a = document.createElement('a');
            a.href = downloadUrl;
            a.download = downloadFilename;
            document.body.appendChild(a);
            a.click();
            a.remove();
          }
        }
        get().setToast(`已导出并下载专业时间线工程文件 ${downloadFilename}`, 'success');
        return downloadFilename;
      } catch (err) {
        get().setToast(`导出工程文件失败：${formatApiError(err)}`, 'error');
        throw err;
      }
    }
    get().setToast('已生成标准时间线导出计划（连接主控端后落盘工程文件）', 'info');
    return 'local_plan';
  },
}));
