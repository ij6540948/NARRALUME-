import React, { useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { languageStore } from '@openreel/i18n';
import { followLanguageDictionary } from '@openreel/i18n/translate';
import type { VideoExportSettings } from '@openreel/core/export/types';
import type { Project } from '@openreel/core/types';

import '@/index.css';
import { AppProviders } from '@/components/AppProviders';
import { ToastContainer } from '@/components/Toast';
import { DEFAULT_VIDEO_SETTINGS, mergeReframeKeyframes, type ReframeMotionPreset, type ReframeSubjectMode } from '@openreel/core';
import { initCustomFonts } from '@/components/editor/inspector/font-options';
import { ONBOARDING_KEY } from '@/components/editor/tour/tour-steps';
import { EditorRoute } from '@/EditorRoute';
import { useProjectRecovery } from '@/hooks/useProjectRecovery';
import { initWebI18n } from '@/i18n/init';
import { computeSubjectReframe } from '@/services/auto-reframe-subject';
import { serializeProjectForAutoSave } from '@/services/auto-save';
import { runExportJob } from '@/services/export-queue/export-queue-runner';
import { readBrowserOutput } from '@/services/export-queue/export-queue-storage';
import { runWithEncoderRetry } from '@/services/export-queue/transient-encoder-error';
import { loadEngineModules } from '@/services/lazy-engines';
import { keyboardShortcuts } from '@/services/keyboard-shortcuts';
import { startRawThumbnailSync } from '@/services/raw-thumbnails';
import { installRawWorker } from '@/services/raw-worker-client';
import { useAIConnectionStore, type AIProvider } from '@/stores/ai-connection-store';
import { useChatStore } from '@/stores/chat-store';
import { useEditorWorkspaceStore } from '@/stores/editor-workspace-store';
import { useEngineStore } from '@/stores/engine-store';
import { previewProxyCache } from '@/stores/preview-proxy-store';
import { useProjectStore } from '@/stores/project-store';
import { useSceneDetectionDialogStore } from '@/stores/scene-detection-dialog-store';
import { useThemeStore } from '@/stores/theme-store';
import { useTimelineStore } from '@/stores/timeline-store';
import { useUIStore } from '@/stores/ui-store';
import { useWorkspaceLayoutStore } from '@/stores/workspace-layout-store';

import { narralumeApi as api } from '../../web/src/lib/api';
import { openPreviewChannel, type PreviewChannelHandle } from '../../web/src/lib/previewChannel';
import { SHORTCUT_ACTIONS, SHORTCUTS_STORAGE_KEY, toOpenReelCombo } from '../../web/src/lib/shortcuts';
import type { AssetRecord, SubtitleLook } from '../../web/src/lib/types';
import { arrive, cuesOf, isMedia, open, originalUrlOf, proxyUrlOf, toMedia, toTracks, type Source } from './project';
import './theme.css';

const RecoveryDialog = React.lazy(() => import('@/components/welcome/RecoveryDialog').then((m) => ({ default: m.RecoveryDialog })));
const ScriptViewDialog = React.lazy(() => import('@/components/editor/ScriptViewDialog').then((m) => ({ default: m.ScriptViewDialog })));
const SearchModal = React.lazy(() => import('@/components/editor/SearchModal').then((m) => ({ default: m.SearchModal })));
const SceneDetectionDialog = React.lazy(() => import('@/components/editor/SceneDetectionDialog').then((m) => ({ default: m.SceneDetectionDialog })));

interface Order {
  frame: { width: number; height: number };
  settings: Partial<VideoExportSettings>;
  range?: { startTime: number; endTime: number };
  encoder?: 'prefer-hardware' | 'prefer-software' | 'auto';
}
interface ReframeSummary {
  width: number;
  height: number;
  clips: number;
  personFrames: number;
  heuristicFrames: number;
}
declare global {
  interface Window {
    narralumeOrder?: () => Promise<Order>;
    narralumeDrawing?: (done: number) => Promise<void>;
    narralumeBroken?: (why: string) => Promise<void>;
    narralumeReframe?: (width: number, height: number, subject?: ReframeSubjectMode, motion?: ReframeMotionPreset) => Promise<ReframeSummary>;
  }
}

const searchParam = (name: string): string | null => {
  const own = new URLSearchParams(location.search).get(name);
  if (own) return own;
  if (window.parent !== window && window.parent.location.origin === location.origin) {
    return new URLSearchParams(window.parent.location.search).get(name);
  }
  return null;
};
const projectId = new URLSearchParams(location.search).get('project')!;
const tell = (type: string, data: object = {}) => window.parent.postMessage({ from: 'editor', type, ...data }, location.origin);

let source: Source;
let saving: Promise<void> = Promise.resolve();
let timer = 0;
let last: Project;
let previewChannel: PreviewChannelHandle | null = null;
const requestedProxies = new Set<string>();

/** Sync NARRALUME shortcuts into OpenReel's native keyboardShortcuts service (A01-10). */
function applyEditorShortcuts(map: Record<string, string>): void {
  for (const meta of SHORTCUT_ACTIONS) {
    if (!meta.openreelId || typeof map[meta.id] !== 'string') continue;
    const combo = toOpenReelCombo(map[meta.id]);
    if (!combo) continue;
    const conflict = keyboardShortcuts.findConflict(combo, meta.openreelId);
    if (conflict && conflict.id !== meta.openreelId) keyboardShortcuts.setShortcut(conflict.id, `alt+${conflict.defaultKey}`);
    keyboardShortcuts.setShortcut(meta.openreelId, combo);
  }
}

/** Broadcast throttled playhead/clip state over BroadcastChannel to PreviewWindowPage (A01-11). */
function installPreviewSync(): void {
  previewChannel?.close();
  previewChannel = openPreviewChannel(projectId);
  const broadcast = () => {
    if (!previewChannel) return;
    const { playheadPosition, playbackState } = useTimelineStore.getState();
    const clip = useProjectStore.getState().project.timeline.tracks
      .filter((t) => t.type === 'video' && t.role !== 'captions' && !t.hidden)
      .flatMap((t) => t.clips)
      .find((c) => playheadPosition >= c.startTime && playheadPosition <= c.startTime + c.duration);
    const assetId = clip && !clip.mediaId.startsWith('shot:') ? clip.mediaId : null;
    const shotClip = clip && source?.timeline.tracks.filter((t) => t.kind === 'video').flatMap((t) => t.clips).find((c) => c.id === clip.id || (assetId && c.asset_id === assetId));
    const shotId = shotClip?.shot_id ?? (clip?.mediaId.startsWith('shot:') ? clip.mediaId.slice(5) : null);
    previewChannel.post({ type: 'state', currentTime: playheadPosition, playing: playbackState === 'playing', shotId, assetId, source: 'editor' });
  };
  previewChannel.subscribe((msg) => { if (msg.type === 'ping') broadcast(); });
  let lastSent = 0;
  let pending = 0;
  let prevPlaying = useTimelineStore.getState().playbackState === 'playing';
  let prevTime = useTimelineStore.getState().playheadPosition;
  useTimelineStore.subscribe((s) => {
    const playing = s.playbackState === 'playing';
    if (playing === prevPlaying && Math.abs(s.playheadPosition - prevTime) < 0.01) return;
    const stateChanged = playing !== prevPlaying;
    prevPlaying = playing;
    prevTime = s.playheadPosition;
    const now = Date.now();
    if (stateChanged || now - lastSent >= 80) {
      window.clearTimeout(pending);
      pending = 0;
      lastSent = now;
      broadcast();
    } else if (!pending) {
      pending = window.setTimeout(() => { pending = 0; lastSent = Date.now(); broadcast(); }, 80 - (now - lastSent));
    }
  });
  window.addEventListener('beforeunload', () => { previewChannel?.close(); previewChannel = null; });
}

/** Hydrate a backend-generated proxy into OpenReel's native previewProxyCache without altering originalUrl. */
async function hydrateBackendProxy(asset: AssetRecord): Promise<void> {
  if (!source?.preferProxy) return;
  const proxyUrl = proxyUrlOf(asset);
  if (!proxyUrl) return;
  const current = useProjectStore.getState().project.mediaLibrary.items.find((m) => m.id === asset.id);
  if (!current || current.isPlaceholder || !current.blob) return;
  const existing = previewProxyCache.store.getState().entries[asset.id];
  if (existing?.status === 'ready' && existing.source.blob === current.blob) return;
  try {
    const proxyBlob = await content(proxyUrl);
    const live = useProjectStore.getState().project.mediaLibrary.items.find((m) => m.id === asset.id);
    if (!live || live.blob !== current.blob) return;
    const width = asset.media_info?.video?.width || live.metadata.width || 960;
    const height = asset.media_info?.video?.height || live.metadata.height || 540;
    previewProxyCache.hydrate(live, proxyBlob, { width, height, preset: 'medium' });
  } catch (err) {
    console.debug('[editor] proxy hydrate skipped for', asset.id, err);
  }
}

/** Queue background proxy creation for >=1080p videos lacking proxies and hydrate OpenReel's native previewProxyCache (A29-07). */
async function ensureProxies(assets: Iterable<AssetRecord>): Promise<void> {
  const todo: AssetRecord[] = [];
  let ready = 0;
  for (const a of assets) {
    if (!a.mime.startsWith('video/')) continue;
    if (proxyUrlOf(a)) {
      ready += 1;
      void hydrateBackendProxy(a);
      continue;
    }
    if (Math.max(a.media_info?.video?.width ?? 0, a.media_info?.video?.height ?? 0) >= 1080 && !requestedProxies.has(a.id)) todo.push(a);
  }
  tell('proxy-status', { generating: todo.length, ready });
  let generating = todo.length;
  for (const asset of todo) {
    requestedProxies.add(asset.id);
    try {
      const res = await api.createAssetProxy(asset.id);
      if (res.proxy_ids?.length) {
        ready += 1;
        const updated: AssetRecord = { ...asset, proxy_ids: res.proxy_ids };
        source.assets.set(asset.id, updated);
        void hydrateBackendProxy(updated);
      }
    } catch (err) {
      console.debug('[editor] proxy request skipped for', asset.id, err);
    }
    generating = Math.max(0, generating - 1);
    tell('proxy-status', { generating, ready });
  }
}

/** Drop an asset from NARRALUME into the timeline at the current playhead (A01-04). */
async function dropAssetToTimeline(assetId: string): Promise<void> {
  let asset = source.assets.get(assetId);
  if (!asset) {
    source.assets = new Map((await api.listAssets(projectId)).items.map((a) => [a.id, a]));
    asset = source.assets.get(assetId);
  }
  if (!asset) {
    const found = (await api.listAssets()).items.find((a) => a.id === assetId);
    if (!found) throw new Error('找不到拖入的素材');
    await api.linkAssets(projectId, [found.id]);
    source.assets.set(found.id, found);
    asset = found;
  }
  if (!isMedia(asset)) throw new Error('只支持拖入视频、音频或图片素材');
  const fps = source.timeline.fps.num / source.timeline.fps.den;
  const item = { ...toMedia(asset, fps), blob: await content(originalUrlOf(asset)) };
  const cur = useProjectStore.getState().project;
  last = { ...cur, mediaLibrary: { ...cur.mediaLibrary, items: [...cur.mediaLibrary.items.filter((m) => m.id !== item.id), item] } };
  useProjectStore.setState({ project: last });
  void hydrateBackendProxy(asset);
  const isAudio = asset.mime.startsWith('audio/');
  const pickTrack = () => useProjectStore.getState().project.timeline.tracks.find((t) => !t.locked && (isAudio ? t.type === 'audio' : t.type === 'video' && t.role !== 'captions'));
  let track = pickTrack();
  if (!track) { await useProjectStore.getState().addTrack(isAudio ? 'audio' : 'video'); track = pickTrack(); }
  const startTime = Math.max(0, useTimelineStore.getState().playheadPosition);
  const placed = await useProjectStore.getState().placeMediaClip(asset.id, track?.id, startTime);
  if (!placed.success && track) {
    const added = await useProjectStore.getState().addClip(track.id, asset.id, startTime);
    if (!added.success) throw new Error(added.error?.message ?? '无法插入到时间线');
  }
  last = useProjectStore.getState().project;
  queue();
  tell('dropped', { assetId: asset.id });
}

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
  const wrapWidthRatio = Math.max(0.2, Math.min(1, 1 - 2 * look.safe));
  const posY = look.valign === 'top' ? Math.min(0.45, look.safe + 0.04) : look.valign === 'middle' ? 0.5 : Math.max(0.55, 1 - look.safe - 0.04);
  const style = { fontFamily: look.family, fontSize: (Number(look.size) * source.size.height) / 1080, color: `#${look.fgcolour.slice(3)}`, backgroundColor: '', strokeColor: `#${look.olcolour.slice(3)}`, strokeWidth: Number(look.outline), position: look.valign === 'middle' ? ('center' as const) : (look.valign as 'top' | 'bottom'), safeMargin: look.safe };
  const names = new Map<string, string>();
  for (const c of missing) {
    const start = c.timeline_start_frame / fps;
    const created = await store().addSubtitle({ id: c.id, text: c.text ?? c.label, startTime: start, endTime: start + c.timeline_duration_frames / fps, style }, { wrapWidthRatio });
    const made = created ?? store().project.textClips!.find((x) => !have.has(x.id) && !names.has(x.id));
    if (made) {
      store().updateTextStyle(made.id, { strokeColor: style.strokeColor, strokeWidth: style.strokeWidth });
      store().updateTextTransform(made.id, { position: { x: 0.5, y: posY } });
      names.set(made.id, c.id);
    }
  }
  const { project } = store();
  store().loadProject({ ...project, textClips: project.textClips!.map((x) => ({ ...x, id: names.get(x.id) ?? x.id })) });
}

/** Batch auto-reframe across all video clips using OpenReel native subject tracking in one undo step. */
async function reframeAll(width: number, height: number, subject: ReframeSubjectMode = 'auto', motion: ReframeMotionPreset = 'default'): Promise<ReframeSummary> {
  const videoEngine = useEngineStore.getState().getVideoEngine();
  if (!videoEngine) throw new Error('视频引擎尚未就绪');
  const current = useProjectStore.getState().project;
  const mediaById = new Map(current.mediaLibrary.items.map((m) => [m.id, m]));
  const targets = current.timeline.tracks
    .filter((t) => t.type === 'video' && t.role !== 'captions')
    .flatMap((t) => t.clips)
    .flatMap((clip) => {
      const media = mediaById.get(clip.mediaId);
      return media && media.type === 'video' && !media.isPlaceholder ? [{ clip, media }] : [];
    });
  let personFrames = 0;
  let heuristicFrames = 0;
  const computed: Array<{ clipId: string; keyframes: Awaited<ReturnType<typeof computeSubjectReframe>>['keyframes'] }> = [];
  for (const { clip, media } of targets) {
    const out = await computeSubjectReframe({ clip, media, videoEngine, projectWidth: width, projectHeight: height, subject, motion, follow: true, centerBias: 0.25 });
    personFrames += out.personFrames;
    heuristicFrames += out.heuristicFrames;
    computed.push({ clipId: clip.id, keyframes: out.keyframes });
  }
  const store = useProjectStore.getState();
  store.beginHistoryGroup('Auto Reframe All');
  try {
    const resized = await useProjectStore.getState().updateSettings({ width, height });
    if (!resized.success) throw new Error(resized.error?.message ?? '无法切换画幅尺寸');
    for (const item of computed) {
      const latest = useProjectStore.getState().getClip(item.clipId);
      if (latest) useProjectStore.getState().updateClipKeyframes(item.clipId, mergeReframeKeyframes(latest.keyframes, item.keyframes));
    }
  } finally {
    useProjectStore.getState().endHistoryGroup();
  }
  queue();
  const summary: ReframeSummary = { width, height, clips: computed.length, personFrames, heuristicFrames };
  tell('reframed', summary);
  return summary;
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
  const onProgress = (done: number, phase: string) => {
    console.debug(`[export-phase] progress ${phase || 'encoding'} ${done.toFixed(4)}`);
    if (done < 1 && done - told < 0.002) return;
    told = done;
    void window.narralumeDrawing!(done);
  };
  const mode = order.encoder ?? 'prefer-software';
  if (mode === 'prefer-software') {
    await runExportJob(job, project, { onProgress, isCancelled: () => false }, 'prefer-software');
  } else if (mode === 'prefer-hardware') {
    await runExportJob(job, project, { onProgress, isCancelled: () => false }, 'prefer-hardware');
  } else {
    await runWithEncoderRetry((time) => runExportJob(job, project, { onProgress, isCancelled: () => false }, time > 1 ? 'prefer-software' : 'prefer-hardware'));
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL((await readBrowserOutput(id, 'mp4'))!);
  link.download = job.outputName;
  link.click();
}

/** Read OpenReel native chapter markers to set In/Out range and open the native export modal. */
function focusChapter(chapterShotId: string | null): void {
  if (!chapterShotId) return;
  const { project } = useProjectStore.getState();
  const chapters = [...project.timeline.markers].filter((m) => m.kind === 'chapter').sort((a, b) => a.time - b.time);
  const idx = chapters.findIndex((m) => m.id === `chapter:${chapterShotId}`);
  if (idx < 0) return;
  const startTime = chapters[idx].time;
  const endTime = chapters[idx + 1]?.time ?? project.timeline.duration;
  useTimelineStore.getState().seekTo(startTime);
  useTimelineStore.getState().scrollToPlayhead();
  if (endTime > startTime) useTimelineStore.getState().setLoopRange(startTime, endTime);
  useUIStore.getState().openModal('export');
}

async function start(): Promise<void> {
  const headlessRender = Boolean(window.narralumeOrder);
  const [project, timeline, list, options] = await Promise.all([api.getProject(projectId), api.getTimeline(projectId), api.listAssets(projectId), api.platformOptions()]);
  const { width, height } = options.aspects.find((a) => a.id === (project.settings.aspect ?? options.aspects[0].id))!;
  source = { project, timeline, assets: new Map(list.items.map((a) => [a.id, a])), size: { width, height }, subtitleSafe: options.subtitle.safe, preferProxy: !headlessRender };
  await loadEngineModules();
  const first = open(source);
  const used = new Set(first.timeline.tracks.flatMap((t) => t.clips.map((c) => c.mediaId)));
  if (headlessRender) {
    const ready = new Map(await Promise.all(first.mediaLibrary.items.filter((m) => used.has(m.id) && !m.isPlaceholder).map(async (m) => [m.id, await content(m.originalUrl!)] as const)));
    useProjectStore.getState().loadProject({ ...first, mediaLibrary: { ...first.mediaLibrary, items: first.mediaLibrary.items.map((m) => ({ ...m, blob: ready.get(m.id) ?? null })) } });
    await useEngineStore.getState().initialize();
    await addCaptions(options.subtitle);
    window.narralumeReframe = reframeAll;
    return draw(await window.narralumeOrder!());
  }
  useProjectStore.getState().loadProject(first);
  await useEngineStore.getState().initialize();
  await addCaptions(options.subtitle);
  window.narralumeReframe = reframeAll;
  const usedItems = first.mediaLibrary.items.filter((m) => used.has(m.id) && !m.isPlaceholder && m.originalUrl);
  for (let i = 0; i < usedItems.length; i += 3) {
    const batch = usedItems.slice(i, i + 3);
    const blobs = new Map(await Promise.all(batch.map(async (m) => [m.id, await content(m.originalUrl!)] as const)));
    const cur = useProjectStore.getState().project;
    last = { ...cur, mediaLibrary: { ...cur.mediaLibrary, items: cur.mediaLibrary.items.map((m) => (blobs.has(m.id) ? { ...m, blob: blobs.get(m.id)! } : m)) } };
    useProjectStore.setState({ project: last });
    for (const m of batch) {
      const asset = source.assets.get(m.id);
      if (asset) void hydrateBackendProxy(asset);
    }
  }
  const ai = await api.cutConnection(projectId);
  useAIConnectionStore.getState().configure({ provider: ai.provider as AIProvider, baseUrl: `${location.origin}${ai.path}`, model: ai.model });
  jump(searchParam('shot'));
  focusChapter(searchParam('chapter'));
  installPreviewSync();
  last = useProjectStore.getState().project;
  useProjectStore.subscribe((s) => { if (s.project === last) return; last = s.project; queue(); });
  void ensureProxies(source.assets.values());
  void fill().catch((err: Error) => console.debug('[editor] background fill skipped:', err.message));
  if (ai.say && searchParam('cut') && timeline.tracks.every((t) => t.clips.length === 0)) {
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

/** Stream-fill all project & newly arrived assets into OpenReel's native media library in background batches (A29-07 / A29-14). */
async function fill(): Promise<void> {
  const fps = source.timeline.fps.num / source.timeline.fps.den;
  source.assets = new Map((await api.listAssets(projectId)).items.map((a) => [a.id, a]));
  const known = new Set(Object.values(source.timeline.editor?.assets ?? {}));
  const pendingAssets = [...source.assets.values()].filter((a) => isMedia(a) && !known.has(a.id) && !useProjectStore.getState().project.mediaLibrary.items.find((m) => m.id === a.id)?.blob);
  for (let i = 0; i < pendingAssets.length; i += 2) {
    const chunk = pendingAssets.slice(i, i + 2);
    const loaded = await Promise.all(chunk.map(async (a) => ({ ...toMedia(a, fps), blob: await content(originalUrlOf(a)) })));
    const ids = new Set(loaded.map((x) => x.id));
    const { project } = useProjectStore.getState();
    last = { ...project, mediaLibrary: { ...project.mediaLibrary, items: [...project.mediaLibrary.items.filter((m) => !ids.has(m.id)), ...loaded] } };
    useProjectStore.setState({ project: last });
    for (const a of chunk) void hydrateBackendProxy(a);
    await new Promise((done) => window.setTimeout(done, 0));
  }
  const latest = await api.getTimeline(projectId);
  const { project } = useProjectStore.getState();
  const arrived = arrive(project, latest);
  if (arrived.mediaLibrary.items.length === project.mediaLibrary.items.length) return;
  source.timeline = { ...latest, editor: source.timeline.editor };
  useProjectStore.getState().loadProject(arrived);
}

window.addEventListener(
  'message',
  (e: MessageEvent<{ type: string; theme?: 'dark' | 'light'; locale?: 'zh-CN' | 'en'; map?: Record<string, string>; assetId?: string; width?: number; height?: number; subject?: ReframeSubjectMode; motion?: ReframeMotionPreset }>) => {
    if (e.origin !== location.origin || !e.data) return;
    if (e.data.type === 'theme' && e.data.theme) useThemeStore.getState().setMode(e.data.theme);
    if (e.data.type === 'locale' && (e.data.locale === 'zh-CN' || e.data.locale === 'en')) languageStore.setPreference(e.data.locale);
    if (e.data.type === 'shortcuts' && e.data.map) applyEditorShortcuts(e.data.map);
    if (e.data.type === 'reset-layout') { useWorkspaceLayoutStore.getState().applyWorkspace('editing'); useWorkspaceLayoutStore.getState().resetActiveWorkspace(); }
    if (e.data.type === 'open-media') { useUIStore.getState().setPanelVisible('mediaLibrary', true); useEditorWorkspaceStore.getState().setSection('media'); }
    if (e.data.type === 'drop-asset' && e.data.assetId && source) void dropAssetToTimeline(e.data.assetId).catch((err: Error) => tell('error', { message: `拖入素材没有成功：${err.message}` }));
    if (e.data.type === 'media' && source) void fill().catch((err: Error) => tell('error', { message: err.message }));
    if (e.data.type === 'export') useUIStore.getState().openModal('export');
    if (e.data.type === 'reframe' && source && e.data.width && e.data.height) {
      void reframeAll(e.data.width, e.data.height, e.data.subject ?? 'auto', e.data.motion ?? 'default').catch((err: Error) => tell('error', { message: `重构图没有完成：${err.message}` }));
    }
  },
);

const Editor: React.FC = () => {
  const ready = useProjectStore((s) => s.hasOpenProject);
  const modal = useUIStore((s) => s.activeModal);
  const openModal = useUIStore((s) => s.openModal);
  const close = useUIStore((s) => s.closeModal);
  const detecting = useSceneDetectionDialogStore((s) => s.clipId);
  const { showDialog, availableSaves, recover, dismiss, clearAll } = useProjectRecovery();
  const [error, setError] = useState('');
  const headless = Boolean(window.narralumeOrder);

  const handleKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (keyboardShortcuts.isSearchPaletteEvent(e)) {
        e.preventDefault();
        openModal('search');
      }
    },
    [openModal],
  );

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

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
        {!headless && showDialog && availableSaves.length > 0 && (
          <RecoveryDialog saves={availableSaves} onRecover={recover} onDismiss={dismiss} onClearAll={clearAll} />
        )}
      </React.Suspense>
    </div>
  );
};

initWebI18n();
languageStore.setPreference(localStorage.getItem('narralume-locale') === 'en' ? 'en' : 'zh-CN');
try {
  const savedShortcuts = localStorage.getItem(SHORTCUTS_STORAGE_KEY);
  if (savedShortcuts) applyEditorShortcuts(JSON.parse(savedShortcuts) as Record<string, string>);
} catch {
  // Ignore malformed localStorage shortcut entries and keep OpenReel defaults.
}
followLanguageDictionary();
localStorage.setItem(ONBOARDING_KEY, 'true');
useThemeStore.getState().setMode(localStorage.getItem('narralume-theme') === 'light' ? 'light' : 'dark');
installRawWorker();
startRawThumbnailSync();
void initCustomFonts();
createRoot(document.getElementById('root')!).render(
  <AppProviders>
    <Editor />
  </AppProviders>,
);
