import { create } from 'zustand';
import { toast } from 'sonner';
import i18n, { getInitialLocale, LOCALE_STORAGE_KEY, normalizeLocale, setDocumentLocale, type SupportedLocale } from '@/i18n';
import { ApiError, narralumeApi } from '@/lib/api';
import { loadShortcuts, resetShortcutsToDefault, saveShortcutsToStorage, type ShortcutMap } from '@/lib/shortcuts';
import type {
  CapabilitiesResponse,
  CreationMode,
  Mentioned,
  Publishing,
  Touching,
  JobRecord,
  ProjectRecord,
  ShotItem,
  ThemeMode,
  WorkflowRunState,
} from '@/lib/types';

const THEME_KEY = 'narralume-theme';
export const LAYOUT_STORAGE_PREFIXES = ['react-resizable-panels:', 'narralume-layout:', 'narralume-sidebar'];
export const RUN_ENDED = ['SUCCEEDED', 'FAILED', 'CANCELED'];
export const JOB_ENDED = ['succeeded', 'failed', 'cancelled'];

function runFingerprint(run: WorkflowRunState | undefined, jobs: JobRecord[] | undefined): string {
  const runPart = run ? `${run.id}:${run.state}:${run.steps.map((s) => `${s.step_id}=${s.state}`).join(',')}` : 'none';
  const jobPart = (jobs ?? [])
    .map((j) => {
      const updated = (j as JobRecord & { updated_at?: string }).updated_at ?? j.created_at ?? '';
      return `${j.id}=${j.state}:${j.progress ?? ''}:${updated}:${j.outputs?.length ?? 0}`;
    })
    .join(',');
  return `${runPart}|${jobPart}`;
}

function loadInitialTheme(): ThemeMode {
  if (typeof window === 'undefined') return 'dark';
  return window.localStorage.getItem(THEME_KEY) === 'light' ? 'light' : 'dark';
}

export function applyThemeToDom(theme: ThemeMode): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.theme = theme;
  document.body.style.backgroundColor = theme === 'light' ? '#F2F4F8' : '#17181B';
}

export function editedAgo(iso?: string): string {
  const ts = Date.parse(iso ?? '');
  if (Number.isNaN(ts)) return '';
  const minutes = Math.max(0, Math.floor((Date.now() - ts) / 60000));
  if (minutes < 1) return '刚刚编辑';
  if (minutes < 60) return `已编辑 ${minutes} 分钟前`;
  if (minutes < 1440) return `已编辑 ${Math.floor(minutes / 60)} 小时前`;
  return `已编辑 ${Math.floor(minutes / 1440)} 天前`;
}

interface StudioState {
  theme: ThemeMode;
  locale: SupportedLocale;
  shortcuts: ShortcutMap;
  resetLayoutVersion: number;
  capabilities: CapabilitiesResponse | null;
  ready: boolean;
  backendOnline: boolean;
  hardwareNotice: string;
  videoWorkersOnline: number;
  projects: ProjectRecord[];
  activeProjectId: string;
  activeMode: CreationMode;
  /** 还在等导演回答的话，按对话记；换页面再回来也还在。 */
  asking: Record<string, { text: string; mentions: Mentioned[] }>;
  workflowRuns: Record<string, WorkflowRunState>;
  jobs: Record<string, JobRecord[]>;

  toggleTheme: () => void;
  setTheme: (theme: ThemeMode) => void;
  setLocale: (locale: SupportedLocale) => void;
  setShortcuts: (shortcuts: ShortcutMap) => void;
  resetShortcuts: () => void;
  triggerResetLayout: () => void;
  loadCapabilities: () => Promise<CapabilitiesResponse | null>;
  setToast: (msg: string) => void;
  touching: Touching | null;
  setTouching: (touching: Touching | null) => void;
  publishing: Publishing | null;
  setPublishing: (publishing: Publishing | null) => void;
  bootstrap: () => Promise<void>;
  selectProject: (projectId: string) => Promise<ProjectRecord | undefined>;
  setActiveMode: (mode: CreationMode) => void;
  createProjectFromPrompt: (prompt: string, mode: CreationMode, settings?: Record<string, unknown>) => Promise<ProjectRecord | undefined>;
  updateGuidedStep: (projectId: string, step: number) => Promise<void>;
  addShot: (projectId: string, title?: string, prompt?: string) => Promise<void>;
  updateShot: (projectId: string, shotId: string, patch: Partial<ShotItem>) => Promise<void>;
  /** 对镜头发一条命令；成了返回 true。 */
  changeShots: (projectId: string, what: string, name: string, payload: Record<string, unknown>) => Promise<boolean>;
  putAssetOnShot: (projectId: string, shotId: string, assetId: string) => Promise<boolean>;
  /** 回答到了返回 true；没成就返回 false，话还留在界面上可以再发。 */
  askDirector: (talkId: string, text: string, mentions: Mentioned[], afterShotId?: string) => Promise<boolean>;
  sketchProposal: (projectId: string, key: string, prompt: string) => Promise<void>;
  selectTake: (projectId: string, shotId: string, takeId: string) => Promise<void>;
  rollbackProjectRevision: (projectId: string, targetRevision: string) => Promise<void>;
  submitShotGenerate: (projectId: string, shotId: string, seed?: number) => Promise<boolean>;
  filmShots: (projectId: string, shotIds: string[]) => Promise<void>;
  filmScene: (projectId: string, sceneId: string) => Promise<void>;
  useOwnMedia: (projectId: string, shotId: string, file: File) => Promise<void>;
  runAudioJob: (projectId: string, kind: string, params: Record<string, unknown>, assetIds?: string[]) => Promise<void>;
  updateScriptOutline: (projectId: string, logline: string, outline: Array<{ scene_id: string; title: string; summary: string }>) => Promise<void>;
  startRun: (projectId: string, inputs: Record<string, unknown>) => Promise<boolean>;
  watchRun: (projectId: string) => Promise<void>;
  pauseRun: (projectId: string) => Promise<void>;
  resumeRun: (projectId: string) => Promise<void>;
  stopRun: (projectId: string) => Promise<void>;
  approveRunStep: (projectId: string) => Promise<void>;
  setCheckpoint: (projectId: string, stepId: string, on: boolean) => Promise<void>;
  restartFromStep: (projectId: string, stepId: string) => Promise<void>;
  useOwnSheet: (projectId: string, name: string, file: File) => Promise<void>;
  updateProjectTitle: (projectId: string, title: string) => Promise<void>;
  updateIdea: (projectId: string, prompt: string, settings: Record<string, unknown>) => Promise<boolean>;
  updateProjectSettings: (projectId: string, patch: Record<string, unknown>) => Promise<void>;
}

export const useStudioStore = create<StudioState>((set, get) => {
  const find = (id: string) => get().projects.find((p) => p.id === id);
  const put = (project: ProjectRecord) =>
    set((s) => ({
      projects: s.projects.some((p) => p.id === project.id) ? s.projects.map((p) => (p.id === project.id ? project : p)) : [project, ...s.projects],
    }));
  const patch = (id: string, change: Partial<ProjectRecord>) =>
    set((s) => ({ projects: s.projects.map((p) => (p.id === id ? { ...p, ...change } : p)) }));

  /** 失败就把主控给的原因告诉用户，再取回主控上的真实状态。 */
  async function attempt<T>(what: string, action: () => Promise<T>, projectId?: string): Promise<T | undefined> {
    try {
      return await action();
    } catch (err) {
      const offline = !(err instanceof ApiError);
      toast(`${what}没有成功：${offline ? '主控没有连接' : (err as ApiError).message}`, { duration: 9000 });
      if (offline) set({ backendOnline: false });
      if (projectId && !offline) await refresh(projectId);
      return undefined;
    }
  }

  async function refresh(projectId: string): Promise<ProjectRecord | undefined> {
    const project = await narralumeApi.getProject(projectId).catch(() => undefined);
    if (project) put(project);
    return project;
  }

  /** 同一项目的修改排队提交，每次都带上最新版本号。 */
  const queues = new Map<string, Promise<unknown>>();
  function enqueue<T>(projectId: string, action: () => Promise<T>): Promise<T> {
    const next = (queues.get(projectId) ?? Promise.resolve()).catch(() => undefined).then(action);
    queues.set(projectId, next);
    return next;
  }

  const command = (projectId: string, what: string, name: string, payload: Record<string, unknown>) =>
    attempt(
      what,
      () =>
        enqueue(projectId, async () => {
          const res = await narralumeApi.projectCommand(projectId, { expected_revision: find(projectId)?.current_revision, command: name, payload });
          put(res.project);
          return res.project;
        }),
      projectId,
    );

  const putRun = (projectId: string, run: WorkflowRunState) => set((s) => ({ workflowRuns: { ...s.workflowRuns, [projectId]: run } }));
  const watching = new Set<string>();
  async function controlRun(projectId: string, what: string, action: (runId: string) => Promise<WorkflowRunState>): Promise<void> {
    const run = get().workflowRuns[projectId];
    if (!run) return;
    const updated = await attempt(what, () => action(run.id));
    if (updated) putRun(projectId, updated);
    void get().watchRun(projectId);
  }

  return {
    theme: loadInitialTheme(),
    locale: getInitialLocale(),
    shortcuts: loadShortcuts(),
    resetLayoutVersion: 0,
    capabilities: null,
    ready: false,
    backendOnline: false,
    hardwareNotice: '',
    videoWorkersOnline: 0,
    projects: [],
    activeProjectId: '',
    activeMode: 'guided',
    asking: {},
    touching: null,
    setTouching: (touching) => set({ touching }),
    publishing: null,
    setPublishing: (publishing) => set({ publishing }),
    workflowRuns: {},
    jobs: {},

    setToast: (msg) => void toast(msg),
    setTheme: (theme) => {
      window.localStorage.setItem(THEME_KEY, theme);
      applyThemeToDom(theme);
      set({ theme });
    },
    toggleTheme: () => get().setTheme(get().theme === 'dark' ? 'light' : 'dark'),
    setLocale: (locale) => {
      const next = normalizeLocale(locale);
      if (typeof window !== 'undefined') window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
      setDocumentLocale(next);
      void i18n.changeLanguage(next);
      set({ locale: next });
      if (get().backendOnline) {
        void narralumeApi.savePreferences({ defaults: { locale: next } }).catch((err: unknown) => {
          console.debug('[studio] savePreferences(locale) skipped:', err);
        });
      }
    },
    setShortcuts: (next) => {
      saveShortcutsToStorage(next);
      set({ shortcuts: next });
      if (get().backendOnline) {
        void narralumeApi.savePreferences({ defaults: { shortcuts: next } }).catch((err: unknown) => {
          console.debug('[studio] savePreferences(shortcuts) skipped:', err);
        });
      }
    },
    resetShortcuts: () => {
      const defaults = resetShortcutsToDefault();
      set({ shortcuts: defaults });
      if (get().backendOnline) {
        void narralumeApi.savePreferences({ defaults: { shortcuts: defaults } }).catch((err: unknown) => {
          console.debug('[studio] savePreferences(resetShortcuts) skipped:', err);
        });
      }
    },
    triggerResetLayout: () => {
      if (typeof window !== 'undefined') {
        const toRemove: string[] = [];
        for (let i = 0; i < window.localStorage.length; i += 1) {
          const key = window.localStorage.key(i);
          if (key && (LAYOUT_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix)) || key === 'openreel-workspaces')) {
            toRemove.push(key);
          }
        }
        toRemove.forEach((key) => window.localStorage.removeItem(key));
      }
      set((s) => ({ resetLayoutVersion: s.resetLayoutVersion + 1 }));
      toast(i18n.t('common.layoutResetDone'));
    },
    loadCapabilities: async () => {
      try {
        const caps = await narralumeApi.getCapabilities();
        set({ capabilities: caps });
        return caps;
      } catch (err) {
        console.debug('[studio] loadCapabilities failed:', err);
        return get().capabilities;
      }
    },
    setActiveMode: (mode) => set({ activeMode: mode }),

    bootstrap: async () => {
      applyThemeToDom(get().theme);
      setDocumentLocale(get().locale);
      try {
        const [health, page, caps] = await Promise.all([
          narralumeApi.getHealth(),
          narralumeApi.listProjects(),
          narralumeApi.getCapabilities().catch(() => null),
        ]);
        const hw = (health.hardware_honesty ?? {}) as Record<string, unknown>;
        set((s) => ({
          backendOnline: true,
          capabilities: caps ?? s.capabilities,
          videoWorkersOnline: Number(hw.video_50xx_online ?? 0),
          hardwareNotice: String(hw.notice ?? ''),
          projects: page.items.map((p) => ({ ...p, shots: s.projects.find((x) => x.id === p.id)?.shots })),
          activeProjectId: s.activeProjectId || page.items[0]?.id || '',
        }));
      } catch {
        set({ backendOnline: false, hardwareNotice: '主控没有连接' });
      }
      set({ ready: true });
    },

    selectProject: async (projectId) => {
      if (get().activeProjectId !== projectId) set({ activeProjectId: projectId });
      const project = await attempt('打开项目', () => narralumeApi.getProject(projectId));
      if (project) {
        put(project);
        void get().watchRun(projectId);
      }
      return project;
    },

    createProjectFromPrompt: async (prompt, mode, settings) => {
      const idea = prompt.trim();
      const firstLine = idea.split('\n')[0];
      const title = firstLine.length > 14 ? `${firstLine.slice(0, 12)}…` : firstLine || '未命名作品';
      const project = await attempt('新建项目', () => narralumeApi.createProject({ title, prompt: idea, active_mode: mode, settings, idempotency_key: crypto.randomUUID() }));
      if (project) {
        put(project);
        set({ backendOnline: true, activeProjectId: project.id, activeMode: mode });
      }
      return project;
    },

    updateGuidedStep: async (projectId, step) => void (await command(projectId, '切换步骤', 'update_meta', { guided_step: step })),
    updateProjectSettings: async (projectId, change) => void (await command(projectId, '保存设置', 'update_meta', { settings: change })),
    updateScriptOutline: async (projectId, logline, outline) => {
      if (await command(projectId, '保存剧本', 'update_script', { logline, outline })) toast('剧本已保存');
    },
    addShot: async (projectId, title, prompt) => {
      const n = (find(projectId)?.shots?.length ?? 0) + 1;
      if (await command(projectId, '添加镜头', 'add_shot', { title: title || `镜头 ${n}`, prompt: prompt ?? '' })) toast('已添加镜头');
    },
    updateShot: async (projectId, shotId, change) => {
      patch(projectId, { shots: find(projectId)?.shots?.map((s) => (s.id === shotId ? { ...s, ...change } : s)) });
      await command(projectId, '修改镜头', 'update_shot', { shot_id: shotId, ...change });
    },
    changeShots: async (projectId, what, name, payload) => Boolean(await command(projectId, what, name, payload)),

    askDirector: async (talkId, text, mentions, afterShotId) => {
      if (get().asking[talkId]) return false;
      set((s) => ({ asking: { ...s.asking, [talkId]: { text, mentions } } }));
      const done = await attempt('导演', () => narralumeApi.askDirector(talkId, text, mentions, afterShotId));
      set((s) => ({ asking: Object.fromEntries(Object.entries(s.asking).filter(([id]) => id !== talkId)) }));
      return Boolean(done);
    },
    /** 给方案先画一张草图，看过再决定。 */
    sketchProposal: async (projectId, key, prompt) => {
      const aspect = find(projectId)?.settings.aspect;
      if (await attempt('画草图', () => narralumeApi.createJob(projectId, 'image.generate', { prompt, aspect_ratio: aspect, proposal: key }))) void get().watchRun(projectId);
    },
    selectTake: async (projectId, shotId, takeId) => {
      const done = await attempt('换版本', () => enqueue(projectId, () => narralumeApi.selectShotTake(projectId, shotId, takeId, find(projectId)?.current_revision)), projectId);
      if (done) await refresh(projectId);
    },
    rollbackProjectRevision: async (projectId, targetRevision) => {
      const done = await attempt('恢复版本', () => enqueue(projectId, () => narralumeApi.restoreProject(projectId, targetRevision, find(projectId)?.current_revision)), projectId);
      if (done) {
        await refresh(projectId);
        toast('已恢复到所选版本');
      }
    },

    filmScene: async (projectId, sceneId) => {
      const res = await attempt('连着拍', () => narralumeApi.filmScene(projectId, sceneId));
      if (!res) return;
      await refresh(projectId);
      void get().watchRun(projectId);
      toast(res.job.state === 'WAITING_DEVICE' ? '已排队，等装了第二引擎的显卡机上线后自动开始' : '开始连着拍这一场，拍完自动分到每个镜头');
    },
    filmShots: async (projectId, shotIds) => {
      const res = await attempt('提交出片', () => narralumeApi.createTakes(projectId, shotIds));
      await refresh(projectId);
      if (!res) return;
      void get().watchRun(projectId);
      toast(res.items.some((x) => x.job.state === 'WAITING_DEVICE') ? `${res.items.length} 个镜头已排队，等显卡机上线后自动开始` : `${res.items.length} 个镜头已开始出片`);
    },
    submitShotGenerate: async (projectId, shotId, seed) => {
      const res = await attempt('提交出片', () => enqueue(projectId, () => narralumeApi.createShotTake(projectId, shotId, find(projectId)?.current_revision, seed)), projectId);
      if (!res) return false;
      await refresh(projectId);
      void get().watchRun(projectId);
      toast(res.job.state === 'WAITING_DEVICE' ? '已排队，等显卡机上线后自动开始' : '已开始出片');
      return true;
    },
    putAssetOnShot: async (projectId, shotId, assetId) => {
      const done = await attempt('换画面', async () => {
        await narralumeApi.linkAssets(projectId, [assetId]); // 素材库里拿来的先归进项目，剪辑台才找得到
        return narralumeApi.useOwnMedia(projectId, shotId, assetId);
      }, projectId);
      if (done) await refresh(projectId);
      return Boolean(done);
    },
    useOwnMedia: async (projectId, shotId, file) => {
      const done = await attempt('使用自己的素材', async () => {
        const asset = await narralumeApi.uploadAssetFile(file, projectId);
        return narralumeApi.useOwnMedia(projectId, shotId, String(asset.id));
      }, projectId);
      if (done) {
        await refresh(projectId);
        toast('这个镜头已换成你的素材');
      }
    },

    runAudioJob: async (projectId, kind, params, assetIds) => {
      const job = await attempt('提交声音任务', () => narralumeApi.createJob(projectId, kind, params, assetIds));
      if (!job) return;
      toast(job.state === 'WAITING_DEVICE' ? '已排队，等能做声音的电脑上线后自动开始' : '已开始，做好后会出现在剪辑页的素材里');
      void get().watchRun(projectId);
    },

    /** 开一条流程。正在跑的先停下，做完的内容都留着。 */
    startRun: async (projectId, inputs) => {
      const run = await attempt('启动制作', async () => {
        const now = get().workflowRuns[projectId];
        if (now && !RUN_ENDED.includes(now.state)) await narralumeApi.stopRun(now.id);
        return narralumeApi.startWorkflowRun(projectId, inputs);
      });
      if (!run) return false;
      putRun(projectId, run);
      void get().watchRun(projectId);
      return true;
    },
    /** Poll active workflow and job progress using a lightweight state fingerprint (A29-14). */
    watchRun: async (projectId) => {
      if (watching.has(projectId)) return;
      watching.add(projectId);
      try {
        for (;;) {
          const prevFingerprint = runFingerprint(get().workflowRuns[projectId], get().jobs[projectId]);
          const [run, page] = await Promise.all([narralumeApi.latestRun(projectId), narralumeApi.listJobs(projectId)]);
          if (run) putRun(projectId, run);
          set((s) => ({ jobs: { ...s.jobs, [projectId]: page.items } }));
          const nextFingerprint = runFingerprint(run ?? undefined, page.items);
          if (prevFingerprint !== nextFingerprint) await refresh(projectId);
          if ((!run || RUN_ENDED.includes(run.state)) && page.items.every((j) => JOB_ENDED.includes(j.state))) return;
          const waitMs = typeof document !== 'undefined' && document.hidden ? 6000 : 2500;
          await new Promise((done) => window.setTimeout(done, waitMs));
        }
      } catch {
        set({ backendOnline: false });
      } finally {
        watching.delete(projectId);
      }
    },
    pauseRun: (projectId) => controlRun(projectId, '暂停', (id) => narralumeApi.pauseRun(id)),
    resumeRun: (projectId) => controlRun(projectId, '继续', (id) => narralumeApi.resumeRun(id)),
    stopRun: (projectId) => controlRun(projectId, '停止', (id) => narralumeApi.stopRun(id)),
    approveRunStep: (projectId) => {
      const step = get().workflowRuns[projectId]?.steps.find((s) => s.state === 'WAITING_APPROVAL');
      return step ? controlRun(projectId, '确认', (id) => narralumeApi.approveRun(id, step.step_id, 'approve')) : Promise.resolve();
    },
    setCheckpoint: (projectId, stepId, on) => controlRun(projectId, '改确认点', (id) => narralumeApi.setCheckpoint(id, stepId, on)),
    restartFromStep: (projectId, stepId) =>
      controlRun(projectId, '重做这一步', async (id) => {
        await narralumeApi.invalidateRun(id, [stepId]);
        return narralumeApi.resumeRun(id);
      }),
    useOwnSheet: async (projectId, name, file) => {
      const done = await attempt('换设定图', async () => {
        const asset = await narralumeApi.uploadAssetFile(file, projectId);
        return narralumeApi.useOwnSheet(projectId, name, String(asset.id));
      });
      if (done) await refresh(projectId);
    },
    updateProjectTitle: async (projectId, title) => void (await command(projectId, '改名', 'update_meta', { title })),
    updateIdea: async (projectId, prompt, settings) => Boolean(await command(projectId, '保存创意', 'update_meta', { prompt, settings })),
  };
});
