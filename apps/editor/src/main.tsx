import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { languageStore } from '@openreel/i18n';
import { followLanguageDictionary } from '@openreel/i18n/translate';
import type { VideoExportSettings } from '@openreel/core/export/types';
import type { Project } from '@openreel/core/types';

import '@/index.css';
import { AppProviders } from '@/components/AppProviders';
import { ToastContainer } from '@/components/Toast';
import { DEFAULT_VIDEO_SETTINGS } from '@openreel/core';
import { initCustomFonts } from '@/components/editor/inspector/font-options';
import { ONBOARDING_KEY } from '@/components/editor/tour/tour-steps';
import { EditorRoute } from '@/EditorRoute';
import { initWebI18n } from '@/i18n/init';
import { serializeProjectForAutoSave } from '@/services/auto-save';
import { runExportJob } from '@/services/export-queue/export-queue-runner';
import { readBrowserOutput } from '@/services/export-queue/export-queue-storage';
import { runWithEncoderRetry } from '@/services/export-queue/transient-encoder-error';
import { loadEngineModules } from '@/services/lazy-engines';
import { installRawWorker } from '@/services/raw-worker-client';
import { useAIConnectionStore, type AIProvider } from '@/stores/ai-connection-store';
import { useChatStore } from '@/stores/chat-store';
import { useEngineStore } from '@/stores/engine-store';
import { useProjectStore } from '@/stores/project-store';
import { useSceneDetectionDialogStore } from '@/stores/scene-detection-dialog-store';
import { useThemeStore } from '@/stores/theme-store';
import { useTimelineStore } from '@/stores/timeline-store';
import { useUIStore } from '@/stores/ui-store';

import { narralumeApi as api } from '../../web/src/lib/api';
import type { AssetRecord, SubtitleLook } from '../../web/src/lib/types';
import { arrive, cuesOf, isMedia, open, toMedia, toTracks, type Source } from './project';
import './theme.css';

const ScriptViewDialog = React.lazy(() => import('@/components/editor/ScriptViewDialog').then((m) => ({ default: m.ScriptViewDialog })));
const SearchModal = React.lazy(() => import('@/components/editor/SearchModal').then((m) => ({ default: m.SearchModal })));
const SceneDetectionDialog = React.lazy(() => import('@/components/editor/SceneDetectionDialog').then((m) => ({ default: m.SceneDetectionDialog })));

interface Order {
  frame: { width: number; height: number };
  settings: Partial<VideoExportSettings>;
  range?: { startTime: number; endTime: number };
}
declare global {
  interface Window {
    narralumeOrder?: () => Promise<Order>;
    narralumeDrawing?: (done: number) => Promise<void>;
    narralumeBroken?: (why: string) => Promise<void>;
  }
}

const projectId = new URLSearchParams(location.search).get('project')!;
const tell = (type: string, data: object = {}) => window.parent.postMessage({ from: 'editor', type, ...data }, location.origin);

let source: Source;
let saving: Promise<void> = Promise.resolve();
let timer = 0;
let last: Project;

/** 存回主控：剪辑器里新导入的素材先进素材库，再存工程和轨道。 */
async function save(): Promise<void> {
  const assets = { ...source.timeline.editor?.assets };
  for (const m of useProjectStore.getState().project.mediaLibrary.items) {
    if (!m.blob || m.isPlaceholder || source.assets.has(m.id) || assets[m.id]) continue;
    const added = (await api.uploadAssetFile(new File([m.blob], m.name, { type: m.blob.type }), projectId)) as unknown as AssetRecord;
    assets[m.id] = added.id;
  }
  const project = useProjectStore.getState().project;
  const swap = (id: string) => assets[id] ?? id;
  const doc = JSON.parse(serializeProjectForAutoSave(project)) as Project;
  const stored = {
    ...doc,
    mediaLibrary: { ...doc.mediaLibrary, items: [] },
    timeline: { ...doc.timeline, tracks: doc.timeline.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => ({ ...c, mediaId: swap(c.mediaId) })) })) },
  };
  const tracks = toTracks(project, source.timeline).map((t) => ({ ...t, clips: t.clips.map((c) => ({ ...c, asset_id: c.asset_id && swap(c.asset_id) })) }));
  source.timeline = (await api.timelineCommand(projectId, { command: 'save_editor', payload: { tracks, editor: { project: stored, assets, base: tracks } } })).timeline;
  tell('saved');
}
const queue = () => {
  window.clearTimeout(timer);
  timer = window.setTimeout(() => {
    saving = saving.then(save).catch((err: Error) => tell('error', { message: `没有存上：${err.message}` }));
  }, 1200);
};

const content = async (url: string) => {
  const res = await fetch(url);
  if (!res.ok) throw new Error('有素材读不出来');
  return res.blob();
};

/** 剪辑器里还没有的字幕，用它自己的加字幕功能放上字幕轨；编号沿用叙光的，方便对回镜头。 */
async function addCaptions(look: SubtitleLook): Promise<void> {
  const store = useProjectStore.getState;
  const fps = source.timeline.fps.num / source.timeline.fps.den;
  const have = new Set(store().project.textClips?.map((x) => x.id));
  const missing = cuesOf(source.timeline).filter((c) => !have.has(c.id));
  if (!missing.length) return;
  if (!store().project.timeline.tracks.some((t) => t.role === 'captions')) await store().addTrack('video', 0, { role: 'captions', name: '字幕轨' });
  const style = { fontFamily: look.family, fontSize: (Number(look.size) * source.size.height) / 1080, color: `#${look.fgcolour.slice(3)}`, backgroundColor: '', strokeColor: `#${look.olcolour.slice(3)}`, strokeWidth: Number(look.outline), position: look.valign === 'middle' ? ('center' as const) : (look.valign as 'top' | 'bottom'), safeMargin: look.safe };
  const names = new Map<string, string>();
  for (const c of missing) {
    const start = c.timeline_start_frame / fps;
    await store().addSubtitle({ id: c.id, text: c.text ?? c.label, startTime: start, endTime: start + c.timeline_duration_frames / fps, style });
    const made = store().project.textClips!.find((x) => !have.has(x.id) && !names.has(x.id));
    if (made) names.set(made.id, c.id);
  }
  const { project } = store();
  store().loadProject({ ...project, textClips: project.textClips!.map((x) => ({ ...x, id: names.get(x.id) ?? x.id })) });
}

/** 主控在后台打开时：用剪辑器自己的导出队列把整条时间线画出来，文件当下载交出去。 */
async function draw(order: Order): Promise<void> {
  await useProjectStore.getState().updateSettings(order.frame);
  const project = useProjectStore.getState().getFullProject();
  const id = crypto.randomUUID();
  const job = {
    id, sequenceName: project.name, presetLabel: '', outputName: `${id}.mp4`, usePreviews: false, status: 'running' as const, progress: 0, phase: '', createdAt: Date.now(), elapsedMs: 0, attempts: 1, range: order.range,
    settings: { ...DEFAULT_VIDEO_SETTINGS, ...order.settings, frameRate: project.settings.frameRate, audioSettings: { ...DEFAULT_VIDEO_SETTINGS.audioSettings, bitrate: 320 } },
  };
  let told = 0;
  const onProgress = (done: number) => {
    if (done - told < 0.01) return;
    told = done;
    void window.narralumeDrawing!(done);
  };
  await runWithEncoderRetry((time) => runExportJob(job, project, { onProgress, isCancelled: () => false }, time > 1 ? 'prefer-software' : 'prefer-hardware'));
  const link = document.createElement('a');
  link.href = URL.createObjectURL((await readBrowserOutput(id, 'mp4'))!);
  link.download = job.outputName;
  link.click();
}

async function start(): Promise<void> {
  const [project, timeline, list, options] = await Promise.all([api.getProject(projectId), api.getTimeline(projectId), api.listAssets(projectId), api.platformOptions()]);
  const { width, height } = options.aspects.find((a) => a.id === (project.settings.aspect ?? options.aspects[0].id))!;
  source = { project, timeline, assets: new Map(list.items.map((a) => [a.id, a])), size: { width, height } };
  await loadEngineModules();
  const first = open(source);
  const used = new Set(first.timeline.tracks.flatMap((t) => t.clips.map((c) => c.mediaId)));
  const ready = new Map(await Promise.all(first.mediaLibrary.items.filter((m) => used.has(m.id) && !m.isPlaceholder).map(async (m) => [m.id, await content(m.originalUrl!)] as const)));
  useProjectStore.getState().loadProject({ ...first, mediaLibrary: { ...first.mediaLibrary, items: first.mediaLibrary.items.map((m) => ({ ...m, blob: ready.get(m.id) ?? null })) } });
  await useEngineStore.getState().initialize();
  await addCaptions(options.subtitle);
  if (window.narralumeOrder) return draw(await window.narralumeOrder());
  // 剪辑器自带的 AI 剪辑，问的是主控这边当前登录的总导演；连接都由主控从配置读出来
  const ai = await api.cutConnection(projectId);
  useAIConnectionStore.getState().configure({ provider: ai.provider as AIProvider, baseUrl: `${location.origin}${ai.path}`, model: ai.model });
  jump(new URLSearchParams(location.search).get('shot'));
  last = useProjectStore.getState().project;
  useProjectStore.subscribe((s) => {
    if (s.project === last) return;
    last = s.project;
    queue();
  });
  await fill();
  if (ai.say && new URLSearchParams(location.search).get('cut') && timeline.tracks.every((t) => t.clips.length === 0)) {
    useUIStore.getState().setPanelVisible('agentChat', true);
    await useChatStore.getState().send(ai.say);
  }
}

/** 从分镜板点过来的：播放头停在那个镜头开头，并选中它。 */
function jump(shotId: string | null): void {
  const clip = shotId && source.timeline.tracks.flatMap((t) => (t.kind === 'video' ? t.clips : [])).find((c) => c.shot_id === shotId);
  if (!clip) return;
  const fps = source.timeline.fps.num / source.timeline.fps.den;
  useTimelineStore.getState().seekTo(clip.timeline_start_frame / fps);
  useTimelineStore.getState().scrollToPlayhead();
  const track = useProjectStore.getState().project.timeline.tracks.find((t) => t.clips.some((c) => c.id === clip.id));
  if (track) useUIStore.getState().select({ type: 'clip', id: clip.id, trackId: track.id });
}

/** 时间线上没用到的、后来新做好的素材，在后台放进剪辑器。 */
async function fill(): Promise<void> {
  const fps = source.timeline.fps.num / source.timeline.fps.den;
  source.assets = new Map((await api.listAssets(projectId)).items.map((a) => [a.id, a]));
  const known = new Set(Object.values(source.timeline.editor?.assets ?? {}));
  for (const asset of source.assets.values()) {
    const now = () => useProjectStore.getState().project.mediaLibrary.items;
    if (!isMedia(asset) || known.has(asset.id) || now().find((m) => m.id === asset.id)?.blob) continue;
    const item = { ...toMedia(asset, fps), blob: await content(`/api/v1/assets/${asset.id}/content`) };
    const { project } = useProjectStore.getState();
    last = { ...project, mediaLibrary: { ...project.mediaLibrary, items: [...now().filter((m) => m.id !== item.id), item] } };
    useProjectStore.setState({ project: last });
  }
  const latest = await api.getTimeline(projectId);
  const { project } = useProjectStore.getState();
  const arrived = arrive(project, latest);
  if (arrived.mediaLibrary.items.length === project.mediaLibrary.items.length) return;
  source.timeline = { ...latest, editor: source.timeline.editor };
  useProjectStore.getState().loadProject(arrived);
}

window.addEventListener('message', (e: MessageEvent<{ type: string; theme?: 'dark' | 'light' }>) => {
  if (e.origin !== location.origin) return;
  if (e.data.type === 'theme') useThemeStore.getState().setMode(e.data.theme!);
  if (e.data.type === 'media' && source) void fill().catch((err: Error) => tell('error', { message: err.message }));
  if (e.data.type === 'export') useUIStore.getState().openModal('export');
});

const Editor: React.FC = () => {
  const ready = useProjectStore((s) => s.hasOpenProject);
  const modal = useUIStore((s) => s.activeModal);
  const close = useUIStore((s) => s.closeModal);
  const detecting = useSceneDetectionDialogStore((s) => s.clipId);
  const [error, setError] = useState('');
  useEffect(() => {
    start().catch((err: Error) => {
      setError(err.message);
      void window.narralumeBroken?.(err.message);
      tell('error', { message: `剪辑台没有完全打开：${err.message}` });
    });
  }, []);
  const waiting = <div className="flex h-screen items-center justify-center text-[14px] text-fg-3">{error ? `没有打开：${error}` : '正在打开时间线…'}</div>;
  return (
    <div className="h-screen w-screen overflow-hidden bg-background text-text-primary">
      {ready ? <EditorRoute fallback={waiting} /> : waiting}
      <ToastContainer />
      <React.Suspense fallback={null}>
        {modal === 'scriptView' && <ScriptViewDialog isOpen onClose={close} />}
        {modal === 'search' && <SearchModal isOpen onClose={close} />}
        {ready && detecting !== null && <SceneDetectionDialog />}
      </React.Suspense>
    </div>
  );
};

initWebI18n();
if (!localStorage.getItem('narralume-editor-language')) {
  languageStore.setPreference('zh-CN');
  localStorage.setItem('narralume-editor-language', '1');
}
followLanguageDictionary();
localStorage.setItem(ONBOARDING_KEY, 'true');
useThemeStore.getState().setMode(localStorage.getItem('narralume-theme') === 'light' ? 'light' : 'dark');
installRawWorker();
void initCustomFonts();
createRoot(document.getElementById('root')!).render(
  <AppProviders>
    <Editor />
  </AppProviders>,
);
