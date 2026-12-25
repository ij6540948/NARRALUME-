import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, AudioLines, CheckCircle2, Crop, Film, Images, Loader2, Music, PanelLeftClose, PanelLeftOpen, Plus, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router-dom';

import { AppShell } from '@/components/AppShell';
import { PlainHint } from '@/components/PlainHint';
import { useProject } from '@/components/ProjectRoute';
import { ResizableGroup, ResizableHandle, ResizablePanel, usePanelRef } from '@/components/ResizableShell';
import { narralumeApi } from '@/lib/api';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { AssetRecord } from '@/lib/types';

const FIELD = 'w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const GO = 'btn-iris flex w-full items-center justify-center rounded-full py-2 text-[13.5px] font-medium disabled:opacity-50';

/** 要显卡做的声音：写台词出配音，写感觉出配乐。做好自动进剪辑器的素材。 */
const SoundMaker: React.FC<{ projectId: string; working: boolean }> = ({ projectId, working }) => {
  const runAudioJob = useStudioStore((s) => s.runAudioJob);
  const [speech, setSpeech] = useState('');
  const [music, setMusic] = useState('');
  return (
    <Popover.Root>
      <Popover.Trigger data-testid="sound-maker" className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[13px] font-medium text-[var(--text)] hover:border-[var(--accent)]">
        {working ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <AudioLines className="h-3.5 w-3.5" />}
        配音配乐
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className="z-50 w-[340px] space-y-5 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-4 text-[var(--text)] shadow-2xl">
          <Link to={`/projects/${projectId}/sound`} data-testid="open-sound" className="flex items-center justify-between rounded-xl border border-[var(--border)] px-3 py-2.5 text-[13.5px] hover:border-[var(--accent)]">
            逐句配音、音效和配乐
            <ArrowRight className="h-4 w-4 text-[var(--muted)]" />
          </Link>
          <form
            className="space-y-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              void runAudioJob(projectId, 'audio.tts', { text: speech.trim() });
            }}
          >
            <label className="block space-y-2 text-[13px]">
              <span>念出来</span>
              <textarea rows={3} value={speech} onChange={(e) => setSpeech(e.target.value)} placeholder="写下要念的话" className={FIELD} />
            </label>
            <button type="submit" disabled={!speech.trim()} className={GO}>
              生成配音
            </button>
          </form>
          <form
            className="space-y-2.5"
            onSubmit={(e) => {
              e.preventDefault();
              void runAudioJob(projectId, 'audio.music', { prompt: music.trim() });
            }}
          >
            <label className="block space-y-2 text-[13px]">
              <span>配一段音乐</span>
              <textarea rows={2} value={music} onChange={(e) => setMusic(e.target.value)} placeholder="什么感觉？比如：清晨，安静，一点点钢琴" className={FIELD} />
            </label>
            <button type="submit" disabled={!music.trim()} className={GO}>
              生成配乐
            </button>
          </form>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

type AssetFilterKind = 'all' | 'video' | 'image' | 'audio';

/** 专业手动：OpenReel 剪辑台宿主，负责左侧素材抽屉、代理状态、智能重构图与双向消息同步。 */
export const ManualEditorPage: React.FC = () => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const project = useProject();
  const { theme, locale, shortcuts, resetLayoutVersion, jobs, watchRun, selectProject, setToast } = useStudioStore();
  const options = usePlatformOptions().data;
  const [params] = useSearchParams();
  const editor = useRef<HTMLIFrameElement>(null);
  const trayPanelRef = usePanelRef();
  const [trayCollapsed, setTrayCollapsed] = useState(false);
  const [showAllAssets, setShowAllAssets] = useState(false);
  const [kindFilter, setKindFilter] = useState<AssetFilterKind>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [draggingAssetId, setDraggingAssetId] = useState('');
  const [insertingId, setInsertingId] = useState('');
  const [reframing, setReframing] = useState(false);
  const [reframeOpen, setReframeOpen] = useState(false);
  const [proxyStatus, setProxyStatus] = useState({ generating: 0, ready: 0 });

  const projectAssetsQuery = useQuery({ queryKey: ['assets', project.id], queryFn: () => narralumeApi.listAssets(project.id) });
  const allAssetsQuery = useQuery({ queryKey: ['assets', ''], queryFn: () => narralumeApi.listAssets(), enabled: showAllAssets });
  const projectAssetIds = useMemo(() => new Set((projectAssetsQuery.data?.items ?? []).map((a) => a.id)), [projectAssetsQuery.data]);
  const filteredAssets = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const list = showAllAssets ? (allAssetsQuery.data?.items ?? []) : (projectAssetsQuery.data?.items ?? []);
    return list
      .filter((a) => /^(video|image|audio)\//.test(a.mime) && !/^(library$|cast-)/.test(a.project_id ?? ''))
      .filter((a) => (kindFilter === 'all' ? true : a.mime.startsWith(`${kindFilter}/`)))
      .filter((a) => (!q ? true : a.original_name.toLowerCase().includes(q)))
      .slice(0, 150);
  }, [showAllAssets, allAssetsQuery.data, projectAssetsQuery.data, kindFilter, searchQuery]);

  const send = useCallback((message: object) => editor.current?.contentWindow?.postMessage(message, location.origin), []);
  const syncAll = useCallback(() => {
    send({ type: 'theme', theme });
    send({ type: 'locale', locale });
    send({ type: 'shortcuts', map: shortcuts });
  }, [send, theme, locale, shortcuts]);

  const mine = jobs[project.id] ?? [];
  const done = mine.filter((j) => j.state === 'succeeded').length;

  useEffect(() => void watchRun(project.id), [project.id, watchRun]);
  useEffect(() => send({ type: 'theme', theme }), [send, theme]);
  useEffect(() => send({ type: 'locale', locale }), [send, locale]);
  useEffect(() => send({ type: 'shortcuts', map: shortcuts }), [send, shortcuts]);
  useEffect(() => { if (resetLayoutVersion > 0) send({ type: 'reset-layout' }); }, [send, resetLayoutVersion]);
  useEffect(() => send({ type: 'media' }), [send, done]);
  useEffect(() => {
    const hear = (e: MessageEvent<{ from?: string; type?: string; message?: string; generating?: number; ready?: number; width?: number; height?: number; clips?: number }>) => {
      if (e.origin !== location.origin || e.data?.from !== 'editor') return;
      if (e.data.type === 'saved') void selectProject(project.id);
      if (e.data.type === 'error') { setReframing(false); if (e.data.message) setToast(e.data.message); }
      if (e.data.type === 'proxy-status') setProxyStatus({ generating: Number(e.data.generating ?? 0), ready: Number(e.data.ready ?? 0) });
      if (e.data.type === 'dropped') setToast(t('editor.droppedToast', { defaultValue: '素材已插入时间线' }));
      if (e.data.type === 'reframed') {
        setReframing(false);
        setToast(t('editor.reframedToast', { width: e.data.width ?? 0, height: e.data.height ?? 0, clips: e.data.clips ?? 0, defaultValue: '已完成智能重构图（{{width}}×{{height}}，处理 {{clips}} 个片段）' }));
      }
    };
    window.addEventListener('message', hear);
    return () => window.removeEventListener('message', hear);
  }, [project.id, selectProject, setToast, t]);

  const insertAssetById = async (assetId: string) => {
    if (!assetId) return;
    setInsertingId(assetId);
    try {
      if (!projectAssetIds.has(assetId)) {
        await narralumeApi.linkAssets(project.id, [assetId]);
        void cache.invalidateQueries({ queryKey: ['assets', project.id] });
      }
      send({ type: 'drop-asset', assetId });
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('editor.insertFailed', { defaultValue: '插入时间线失败' }));
    } finally {
      setInsertingId('');
    }
  };
  const toggleTray = () => {
    const panel = trayPanelRef.current;
    if (!panel) return;
    if (panel.isCollapsed()) { panel.expand(); setTrayCollapsed(false); } else { panel.collapse(); setTrayCollapsed(true); }
  };
  const triggerReframe = (width: number, height: number) => { setReframeOpen(false); setReframing(true); send({ type: 'reframe', width, height }); };

  const toolbarActions = (
    <div className="flex items-center gap-1.5">
      <button type="button" data-testid="toggle-editor-tray" onClick={toggleTray} title={trayCollapsed ? '展开素材抽屉' : '收起素材抽屉'} className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]">
        {trayCollapsed ? <PanelLeftOpen className="h-3.5 w-3.5" /> : <PanelLeftClose className="h-3.5 w-3.5" />}
        <span className="hidden 2xl:inline">{t('editor.assetTray', { defaultValue: '素材' })}</span>
      </button>
      <span data-testid="proxy-status-chip" title={proxyStatus.generating > 0 ? t('editor.proxyGenerating', { count: proxyStatus.generating, defaultValue: '代理预览生成中（{{count}}）' }) : t('editor.proxyReady', { defaultValue: '代理预览已开启' })} className={`inline-flex items-center gap-1 rounded-full border px-2 py-1 text-[11.5px] ${proxyStatus.generating > 0 ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)]'}`}>
        {proxyStatus.generating > 0 ? <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)] motion-reduce:animate-none" /> : <CheckCircle2 className="h-3 w-3 text-[var(--success)]" />}
        <span className="hidden 2xl:inline">{proxyStatus.generating > 0 ? t('editor.proxyGenerating', { count: proxyStatus.generating, defaultValue: '代理预览生成中（{{count}}）' }) : t('editor.proxyReady', { defaultValue: '代理预览已开启' })}</span>
      </span>
      <Popover.Root open={reframeOpen} onOpenChange={setReframeOpen}>
        <Popover.Trigger data-testid="editor-reframe-btn" disabled={reframing} title={t('editor.smartReframe', { defaultValue: '智能重构图' })} className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50">
          {reframing ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Crop className="h-3.5 w-3.5" />}
          <span className="hidden 2xl:inline">{t('editor.smartReframe', { defaultValue: '智能重构图' })}</span>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={8} className="z-50 w-[260px] space-y-2 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-3 text-[var(--text)] shadow-2xl">
            <div className="text-[13px] font-semibold">{t('editor.reframePickAspect', { defaultValue: '选择目标画幅并追踪主体' })}</div>
            <div className="space-y-1">
              {(options?.aspects ?? []).map((a) => (
                <div key={a.id} className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-1.5 hover:bg-[var(--surface-hover)]">
                  <button type="button" data-testid={`reframe-aspect-${a.id}`} onClick={() => triggerReframe(a.width, a.height)} className="flex min-w-0 flex-1 items-center justify-between text-left text-[12.5px]">
                    <span className="font-medium">{a.id}</span>
                    <span className="timecode text-[11.5px] text-[var(--muted)]">{a.width}×{a.height}</span>
                  </button>
                  <PlainHint why={a.why} recommended={a.recommended} label={a.id} />
                </div>
              ))}
            </div>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <SoundMaker projectId={project.id} working={mine.some((j) => j.kind.startsWith('audio.') && !JOB_ENDED.includes(j.state))} />
    </div>
  );

  const renderAssetCard = (asset: AssetRecord) => {
    const isAudio = asset.mime.startsWith('audio/');
    const busy = insertingId === asset.id;
    return (
      <li
        key={asset.id}
        draggable
        data-testid="editor-tray-item"
        onDragStart={(e) => { setDraggingAssetId(asset.id); e.dataTransfer.setData('text/plain', asset.id); e.dataTransfer.effectAllowed = 'copy'; }}
        onDragEnd={() => setDraggingAssetId('')}
        className="group flex flex-col gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-1.5 hover:border-[var(--accent)]"
      >
        <div className="relative overflow-hidden rounded-lg bg-[var(--surface-raised)]">
          {isAudio ? (
            <div className="flex aspect-video items-center justify-center text-[var(--muted)]"><Music className="h-5 w-5" /></div>
          ) : (
            <img src={`/api/v1/assets/${asset.id}/thumbnail`} alt={asset.original_name} draggable={false} loading="lazy" className="aspect-video w-full object-cover" />
          )}
          <span className="absolute bottom-1 left-1 rounded bg-black/65 px-1.5 py-0.5 text-[10px] text-white">{isAudio ? '音频' : asset.mime.startsWith('video/') ? '视频' : '图片'}</span>
        </div>
        <div className="truncate px-0.5 text-[11.5px] text-[var(--text)]" title={asset.original_name}>{asset.original_name}</div>
        <button type="button" data-testid={`insert-asset-${asset.id}`} disabled={busy} onClick={() => void insertAssetById(asset.id)} className="flex items-center justify-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:opacity-40">
          {busy ? <Loader2 className="h-3 w-3 animate-spin motion-reduce:animate-none" /> : <Plus className="h-3 w-3" />}
          <span>{t('editor.insertTimeline', { defaultValue: '插入时间线' })}</span>
        </button>
      </li>
    );
  };

  return (
    <AppShell inWorkspace onExport={() => send({ type: 'export' })} actions={toolbarActions}>
      <ResizableGroup orientation="horizontal" storageId="narralume-manual-split" className="h-full w-full overflow-hidden">
        <ResizablePanel id="manual-tray" panelRef={trayPanelRef} collapsible collapsedSize={0} defaultSize={244} minSize={192} maxSize={360} onResize={(s) => setTrayCollapsed(s.inPixels <= 24)} className="h-full bg-[var(--surface)]">
          <aside data-testid="editor-asset-tray" className="flex h-full min-h-0 flex-col gap-2.5 border-r border-[var(--border-subtle)] p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                <Images className="h-4 w-4 text-[var(--accent)]" />
                <span>{t('editor.assetTrayTitle', { defaultValue: '素材抽屉' })}</span>
              </span>
              <button type="button" onClick={toggleTray} aria-label={t('editor.collapseTray', { defaultValue: '收起素材抽屉' })} className="rounded-lg p-1 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                <PanelLeftClose className="h-3.5 w-3.5" />
              </button>
            </div>
            <div role="radiogroup" aria-label={t('editor.assetScope', { defaultValue: '素材范围' })} className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg)] p-1 text-[12px]">
              {([[false, t('editor.scopeProject', { defaultValue: '这部片子' })], [true, t('editor.scopeAll', { defaultValue: '全部素材' })]] as const).map(([v, label]) => (
                <button key={label} type="button" role="radio" aria-checked={showAllAssets === v} onClick={() => setShowAllAssets(v)} className={`rounded-lg py-1 font-medium ${showAllAssets === v ? 'bg-[var(--accent-soft)] text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}>{label}</button>
              ))}
            </div>
            <label className="relative block">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
              <input type="search" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} aria-label={t('editor.filterAssets', { defaultValue: '筛选素材' })} placeholder={t('editor.filterAssets', { defaultValue: '筛选素材名称…' })} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] py-1.5 pl-8 pr-2.5 text-[12px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
            </label>
            <div className="flex flex-wrap gap-1 text-[11.5px]">
              {([['all', '全部'], ['video', '视频'], ['image', '图片'], ['audio', '音频']] as const).map(([k, label]) => (
                <button key={k} type="button" aria-pressed={kindFilter === k} onClick={() => setKindFilter(k)} className={`rounded-full border px-2.5 py-0.5 ${kindFilter === k ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border-subtle)] text-[var(--muted)] hover:text-[var(--text)]'}`}>{label}</button>
              ))}
            </div>
            {filteredAssets.length === 0 ? (
              <p className="py-8 text-center text-[12px] text-[var(--muted)]">{t('editor.emptyAssets', { defaultValue: '暂无符合条件的素材' })}</p>
            ) : (
              <ul className="grid min-h-0 flex-1 grid-cols-2 gap-2 overflow-y-auto pr-0.5">{filteredAssets.map(renderAssetCard)}</ul>
            )}
          </aside>
        </ResizablePanel>
        <ResizableHandle orientation="horizontal" label={t('editor.resizeTray', { defaultValue: '调整素材抽屉宽度' })} />
        <ResizablePanel id="manual-editor" minSize={420} className="relative h-full min-w-0">
          <iframe ref={editor} data-testid="editor-frame" title="剪辑" onLoad={syncAll} src={`/editor/?project=${project.id}&shot=${params.get('shot') ?? ''}&cut=${params.get('cut') ?? ''}`} allow="fullscreen; microphone; camera; display-capture; clipboard-write" className="block h-full w-full border-0 bg-[var(--bg)]" />
          {draggingAssetId && (
            <div
              data-testid="editor-drop-overlay"
              onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; }}
              onDrop={(e) => { e.preventDefault(); const droppedId = draggingAssetId || e.dataTransfer.getData('text/plain'); setDraggingAssetId(''); if (droppedId) void insertAssetById(droppedId); }}
              className="absolute inset-3 z-30 flex flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg)]/80 text-[var(--text)] backdrop-blur-sm"
            >
              <Film className="h-7 w-7 text-[var(--accent)]" />
              <span className="text-[15px] font-semibold">{t('editor.dropMaskTitle', { defaultValue: '松手即可插入时间线' })}</span>
              <span className="text-[12.5px] text-[var(--muted)]">{t('editor.dropMaskDesc', { defaultValue: '自动关联素材到当前项目并放到播放头位置' })}</span>
            </div>
          )}
        </ResizablePanel>
      </ResizableGroup>
    </AppShell>
  );
};
