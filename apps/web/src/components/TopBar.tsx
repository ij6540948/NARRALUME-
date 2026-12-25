import React, { useEffect, useMemo, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { Command } from 'cmdk';
import { useQuery } from '@tanstack/react-query';
import {
  Activity, AudioLines, Award, Bell, BookOpen, Box, ChevronDown, Compass, Film, Flame, FolderOpen,
  GitCompare, Globe2, Home, ImageIcon, Keyboard, Languages, Layers, Moon, Music, Plus, Rocket,
  RotateCcw, Search, Settings, SlidersHorizontal, Sparkles, Sun, Upload, User, UserRound, Wand2,
  Waypoints, Workflow, Wrench,
} from 'lucide-react';
import { useHotkeys } from 'react-hotkeys-hook';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';

import { Frame } from '@/components/Frame';
import { ShortcutsDialog } from '@/components/ShortcutsDialog';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import { toHotkeysHookBinding } from '@/lib/shortcuts';
import type { ProjectRecord, TouchupTool } from '@/lib/types';
import { JOB_ENDED, RUN_ENDED, useStudioStore } from '@/store/useStudioStore';

const ROUND = 'relative flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]';
const PANEL = 'z-[70] rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] text-[var(--text)] shadow-[var(--shadow-elevated)]';
const ROW = 'flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-left text-[13px] text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)]';

const FEATURED_REFINE_IDS = ['redo_part', 'new_camera', 'erase_video', 'upscale_video', 'talk', 'clothes', 'layers', 'by_words'] as const;
const FEATURED_AUDIO_IDS = ['voices', 'denoise', 'dub', 'loudness'] as const;
type HubItem = { id: string; label: string; hint?: string; icon: React.ComponentType<{ className?: string }>; onSelect: () => void };

/** Calm studio floor health indicator opening /floor; compact icon-only in workspace for zero 1366px overflow. */
export const StudioHealthLight: React.FC<{ compact?: boolean }> = ({ compact = false }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const online = useStudioStore((s) => s.backendOnline);
  const { data } = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, enabled: online, refetchInterval: 20_000, retry: false });
  const onlineWorkers = (data?.workers ?? []).filter((w) => w.health === 'online').length;
  const activeJobs = (data?.active_jobs ?? []).filter((j) => !JOB_ENDED.includes(j.state)).length;
  const iconTone = !online ? 'text-[var(--muted)]' : activeJobs > 0 ? 'text-[var(--accent)]' : onlineWorkers > 0 ? 'text-[var(--success)]' : 'text-[var(--muted)]';
  const tip = !online
    ? t('topbar.floorOffline', { defaultValue: '算力状态：主控未连接' })
    : activeJobs > 0
      ? t('topbar.floorRunning', { jobs: activeJobs, workers: onlineWorkers, defaultValue: '算力状态：{{jobs}} 个任务进行中，{{workers}} 台设备在线' })
      : onlineWorkers > 0
        ? t('topbar.floorReady', { workers: onlineWorkers, defaultValue: '算力状态：{{workers}} 台设备在线待命' })
        : t('topbar.floorIdle', { defaultValue: '算力状态：查看任务与显卡队列' });
  const titleText = t('topbar.floorTitle', { defaultValue: '打开多卡制作现场与实时队列' });

  return (
    <button
      type="button"
      data-testid="studio-health-pill"
      aria-label={tip}
      title={titleText}
      onClick={() => navigate('/floor')}
      className={compact ? `${ROUND} shrink-0` : 'flex h-8 w-8 shrink-0 cursor-pointer xl:w-auto xl:px-2.5 items-center justify-center gap-1.5 rounded-lg text-[12.5px] font-medium whitespace-nowrap text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]'}
    >
      <Activity className={`h-3.5 w-3.5 shrink-0 ${iconTone}`} aria-hidden="true" />
      {!compact && <span className="hidden xl:inline">{t('topbar.floorLabel', { defaultValue: '算力状态' })}</span>}
      {!compact && activeJobs > 0 && (
        <span className="metric-num hidden xl:inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-strong)] px-1 text-[10.5px] font-medium text-[var(--on-accent)]">{activeJobs}</span>
      )}
    </button>
  );
};

/** Global command palette & Goal-Grouped Capability Hub powered by `cmdk` and `react-hotkeys-hook` (A01-10 / A21-12). */
export const GlobalSearch: React.FC<{ small?: boolean }> = ({ small }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const { shortcuts, backendOnline, activeProjectId, createProjectFromPrompt, setTouching } = useStudioStore();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const routeProjectId = location.pathname.match(/^\/projects\/([^/]+)/)?.[1] ?? '';

  const { data } = useQuery({ queryKey: ['search', text], queryFn: () => narralumeApi.search(text), enabled: open && Boolean(text.trim()), placeholderData: (old) => old });
  const touchupData = useQuery({ queryKey: ['touchup-options'], queryFn: narralumeApi.touchupOptions, enabled: open && backendOnline, staleTime: 60_000 }).data;

  const searchBinding = toHotkeysHookBinding(shortcuts['global.search']);
  useHotkeys(searchBinding || 'mod+k', () => setOpen((v) => !v), { scopes: ['global'], enableOnFormTags: false, preventDefault: true, enabled: Boolean(searchBinding) }, [searchBinding]);

  const go = (to: string) => { setOpen(false); setText(''); navigate(to); };
  const openTouchupTool = (opts?: { focusTool?: string; title?: string }) => {
    setOpen(false);
    setText('');
    setTouching({ title: opts?.title || t('search.hub.allRefineTitle', { defaultValue: 'AI 画面与声音精修' }), assets: [], projectId: routeProjectId || undefined, focusTool: opts?.focusTool });
  };
  const triggerExport = () => {
    setOpen(false);
    setText('');
    const btn = document.querySelector<HTMLButtonElement>('[data-testid="topbar-export-btn"]');
    if (btn) btn.click();
    else if (routeProjectId) navigate(`/projects/${routeProjectId}/guided`);
  };
  const createFromSearch = async () => {
    const prompt = text.trim();
    if (!prompt) return;
    if (!backendOnline) { go('/'); return; }
    const created = await createProjectFromPrompt(prompt, 'guided');
    if (created) go(`/projects/${created.id}/guided`);
  };

  const allTouchupTools = useMemo(() => (touchupData?.groups ?? []).flatMap((g) => g.items.map((tool) => ({ tool, group: g.name }))), [touchupData]);
  const totalRefine = allTouchupTools.length;
  const qLower = text.trim().toLowerCase();
  const match = (e: HubItem) => !qLower || `${e.label} ${e.hint ?? ''}`.toLowerCase().includes(qLower);

  const contextItems = useMemo<HubItem[]>(() => {
    if (!routeProjectId) return [];
    const refineLabel = totalRefine > 0 ? t('search.hub.allRefineCount', { count: totalRefine, defaultValue: '全部 {{count}} 项 AI 精修' }) : t('search.hub.allRefineTitle', { defaultValue: 'AI 画面与声音精修' });
    return [
      { id: 'ctx-sound', label: t('nav.sound', { defaultValue: '声音台' }), hint: t('search.hub.ctxSoundHint', { defaultValue: '逐句配音、音效、配乐与对口型' }), icon: AudioLines, onSelect: () => go(`/projects/${routeProjectId}/sound`) },
      { id: 'ctx-canvas', label: t('nav.canvas'), hint: t('search.hub.ctxCanvasHint', { defaultValue: '二维故事板与参考拼贴画布' }), icon: Waypoints, onSelect: () => go(`/projects/${routeProjectId}/canvas`) },
      { id: 'ctx-stage', label: t('nav.stage'), hint: t('search.hub.ctxStageHint', { defaultValue: '机位、布光与三维舞台预演' }), icon: Box, onSelect: () => go(`/projects/${routeProjectId}/stage`) },
      { id: 'ctx-manual', label: t('search.hub.ctxManual', { defaultValue: '专业时间线精剪' }), hint: t('search.hub.ctxManualHint', { defaultValue: '多轨剪辑、字幕与代理流畅预览' }), icon: SlidersHorizontal, onSelect: () => go(`/projects/${routeProjectId}/manual`) },
      { id: 'ctx-export', label: t('topbar.export'), hint: t('topbar.exportHint'), icon: Upload, onSelect: triggerExport },
      { id: 'ctx-refine', label: refineLabel, hint: t('search.hub.ctxRefineHint', { defaultValue: '重拍几秒、换运镜、去杂物与音频处理' }), icon: Wand2, onSelect: () => openTouchupTool() },
    ].filter(match);
  }, [routeProjectId, totalRefine, qLower, t]);

  const goalGroups = useMemo(() => {
    const soundTarget = routeProjectId || activeProjectId ? `/projects/${routeProjectId || activeProjectId}/sound` : '/studio';
    const audioHits = FEATURED_AUDIO_IDS.map((id) => allTouchupTools.find((x) => x.tool.id === id)).filter(Boolean) as Array<{ tool: TouchupTool; group: string }>;
    return [
      {
        key: 'start',
        heading: t('search.hub.groupStart', { defaultValue: '起步、整剧与爆款复刻' }),
        items: [
          { id: 'home', label: t('search.places.home'), hint: t('search.hub.homeHint', { defaultValue: '一句话或剧本直接开新片' }), icon: Home, onSelect: () => go('/') },
          { id: 'viral-launch', label: t('search.hub.viralLaunch', { defaultValue: '爆款复刻与整剧开工台' }), hint: t('search.hub.viralLaunchHint', { defaultValue: '单条爆款复刻或小说拆集连拍' }), icon: Rocket, onSelect: () => go('/viral?tab=launch') },
          { id: 'viral-radar', label: t('search.places.radar'), hint: t('search.hub.radarHint', { defaultValue: '国内外热榜采集与选题建议' }), icon: Flame, onSelect: () => go('/viral?tab=radar') },
          { id: 'viral-series-ref', label: t('home.viralBridgeSeriesRef'), hint: t('search.hub.seriesRefHint', { defaultValue: '导入参考剧集拆解节奏与结构' }), icon: BookOpen, onSelect: () => go('/viral?tab=series-ref') },
          { id: 'studio', label: t('search.places.studio'), hint: t('search.hub.studioHint', { defaultValue: '不建项目直接生图、生视频、局部重绘' }), icon: Sparkles, onSelect: () => go('/studio') },
          { id: 'projects', label: t('search.places.projects'), hint: t('search.hub.projectsHint', { defaultValue: '管理全部项目、系列剧与离线包' }), icon: FolderOpen, onSelect: () => go('/projects') },
        ].filter(match),
      },
      {
        key: 'castSound',
        heading: t('search.hub.groupCastSound', { defaultValue: '角色造型、声音与对口型' }),
        items: [
          { id: 'cast', label: t('search.places.cast'), hint: t('search.hub.castHint', { defaultValue: '定妆角色多角度与音色，全剧一致' }), icon: UserRound, onSelect: () => go('/media?at=cast') },
          { id: 'library', label: t('search.places.library'), hint: t('search.hub.libraryHint', { defaultValue: '统一管理视频、图片、音频与标签' }), icon: Layers, onSelect: () => go('/media?at=library') },
          { id: 'sound-desk', label: t('search.hub.soundDesk', { defaultValue: '项目声音台：配音、音效与配乐' }), hint: t('search.hub.soundDeskHint', { defaultValue: '逐句台词配音、对口型与原声控制' }), icon: AudioLines, onSelect: () => go(soundTarget) },
          ...audioHits.map(({ tool, group: gName }) => ({ id: `aud-${tool.id}`, label: tool.name, hint: tool.what || gName, icon: Music, onSelect: () => openTouchupTool({ focusTool: tool.id, title: tool.name }) })),
        ].filter(match),
      },
      {
        key: 'editOverseas',
        heading: t('search.hub.groupEditOverseas', { defaultValue: '剪辑、包装与多语种出海' }),
        items: [
          { id: 'overseas', label: t('search.hub.overseas', { defaultValue: '海外多语种批量配音与译制' }), hint: t('search.hub.overseasHint', { defaultValue: '整剧多语种翻译、配音与字幕出海' }), icon: Globe2, onSelect: () => go('/viral?tab=overseas') },
          { id: 'recipes', label: t('search.hub.recipes', { defaultValue: '黄金配方与效果回流' }), hint: t('search.hub.recipesHint', { defaultValue: '复用验证过的高完播结构配方' }), icon: Award, onSelect: () => go('/viral?tab=recipes') },
          { id: 'compare', label: t('search.hub.compare', { defaultValue: '原片对照与剪辑派生' }), hint: t('search.hub.compareHint', { defaultValue: '对照授权参考并安全派生剪辑版' }), icon: GitCompare, onSelect: () => go('/viral?tab=compare') },
          { id: 'monitor', label: t('viral.tabs.monitor', { defaultValue: '整剧与批量实时监控' }), hint: t('search.hub.monitorHint', { defaultValue: '分集进度、显卡负载与试拍把关' }), icon: Activity, onSelect: () => go('/viral?tab=monitor') },
          { id: 'production', label: t('search.places.production'), hint: t('search.hub.productionHint', { defaultValue: '查看批量变体状态与发布数据' }), icon: Film, onSelect: () => go('/media?at=production') },
        ].filter(match),
      },
      {
        key: 'ops',
        heading: t('search.hub.groupOps', { defaultValue: '多卡制作现场、自动流水线与设置' }),
        items: [
          { id: 'floor', label: t('search.hub.floor', { defaultValue: '多卡制作现场与任务排队' }), hint: t('search.hub.floorHint', { defaultValue: '实时查看各项目进度、加急与显卡状态' }), icon: Activity, onSelect: () => go('/floor') },
          { id: 'flows', label: t('search.hub.flows', { defaultValue: '可视化自动流水线' }), hint: t('search.hub.flowsHint', { defaultValue: '编排定时批量任务与自动流转' }), icon: Workflow, onSelect: () => go('/flows') },
          { id: 'stages', label: t('search.places.stages'), icon: SlidersHorizontal, onSelect: () => go('/settings?at=stages') },
          { id: 'machines', label: t('search.places.machines'), icon: Settings, onSelect: () => go('/settings?at=machines') },
          { id: 'models', label: t('search.places.models'), icon: Settings, onSelect: () => go('/settings?at=models') },
          { id: 'settings', label: t('nav.settings'), icon: Settings, onSelect: () => go('/settings') },
        ].filter(match),
      },
    ];
  }, [routeProjectId, activeProjectId, allTouchupTools, qLower, t]);

  const refineTools = useMemo(() => {
    if (!allTouchupTools.length) return [];
    if (!qLower) return FEATURED_REFINE_IDS.map((id) => allTouchupTools.find((x) => x.tool.id === id)).filter(Boolean) as Array<{ tool: TouchupTool; group: string }>;
    return allTouchupTools.filter(({ tool, group }) => `${tool.name} ${tool.what} ${group}`.toLowerCase().includes(qLower)).slice(0, 16);
  }, [allTouchupTools, qLower]);
  const showAllRefine = !qLower || `${t('search.hub.allRefineTitle', { defaultValue: 'AI 画面与声音精修' })} 精修 refine`.toLowerCase().includes(qLower);

  const item = 'flex cursor-pointer items-center gap-3 rounded-xl px-3 py-2 text-[13.5px] data-[selected=true]:bg-[var(--accent-soft)]';
  const group = '[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-[12.5px] [&_[cmdk-group-heading]]:text-[var(--muted)]';
  const picture = 'h-9 w-14 shrink-0 rounded-md object-cover';
  const tools = data?.tools ?? [];

  const renderHubGroup = (key: string, heading: string, items: HubItem[], accent = false, testId?: string) =>
    items.length > 0 ? (
      <Command.Group key={key} heading={heading} data-testid={testId} className={group}>
        {items.map(({ id, label, hint, icon: Icon, onSelect }) => (
          <Command.Item key={id} value={`${key}:${id}`} onSelect={onSelect} className={item}>
            <Icon className={`h-4 w-4 shrink-0 ${accent ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}`} />
            <span className={`min-w-0 shrink-0 ${accent ? 'font-medium' : ''}`}>{label}</span>
            {hint && <span className="ml-auto truncate text-[12px] text-[var(--muted)]">{hint}</span>}
          </Command.Item>
        ))}
      </Command.Group>
    ) : null;

  return (
    <>
      <button
        type="button"
        data-testid="global-search"
        aria-label={t('search.ariaLabel')}
        onClick={() => setOpen(true)}
        className={small ? ROUND : 'flex h-8 w-[228px] cursor-pointer xl:w-[264px] items-center justify-between gap-2 rounded-full bg-[var(--surface-well)] px-3.5 text-[12.5px] text-[var(--muted)] ring-1 ring-[var(--border-subtle)] transition-colors hover:ring-[var(--border)] hover:text-[var(--text)]'}
      >
        <span className="flex min-w-0 items-center gap-2">
          <Search className="h-3.5 w-3.5 shrink-0" />
          {!small && <span className="truncate">{t('search.placeholder')}</span>}
        </span>
        {!small && (
          <kbd aria-hidden="true" className="hidden rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted-dim)] ring-1 ring-[var(--border-subtle)] xl:inline-block">
            ⌘K
          </kbd>
        )}
      </button>
      <Command.Dialog open={open} onOpenChange={setOpen} shouldFilter={false} label={t('search.dialogLabel')} overlayClassName="fixed inset-0 z-[90] bg-black/55 backdrop-blur-[2px]" contentClassName="fixed left-1/2 top-[10vh] z-[91] w-[min(700px,92vw)] -translate-x-1/2 overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
        <div className="flex items-center gap-3 border-b border-[var(--border-subtle)] px-5">
          <Search className="h-4 w-4 text-[var(--muted)]" />
          <Command.Input value={text} onValueChange={setText} placeholder={t('search.inputPlaceholder')} className="w-full bg-transparent py-4 text-[15px] !outline-none placeholder:text-[var(--muted-dim)]" />
        </div>
        <Command.List className="max-h-[62vh] overflow-y-auto p-2">
          <Command.Empty data-testid="search-empty" className="px-4 py-6 text-center">
            <p className="text-[14px] font-medium text-[var(--text)]">{t('search.emptyTitle', { query: text.trim() })}</p>
            <p className="mt-1 text-[12.5px] text-[var(--muted)]">{t('search.emptyHint')}</p>
            <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
              {text.trim() && (
                <button type="button" data-testid="search-empty-create" onClick={() => void createFromSearch()} className="btn-iris flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium">
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{t('search.createFromQuery', { query: text.trim().slice(0, 18) })}</span>
                </button>
              )}
              <button type="button" data-testid="search-empty-upload" onClick={() => go('/media?at=library')} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]">
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('search.uploadAsset')}</span>
              </button>
              <button type="button" data-testid="search-empty-radar" onClick={() => go('/media?at=radar')} className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)]">
                <Compass className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{t('search.openRadar')}</span>
              </button>
              {text.trim() && (
                <button type="button" data-testid="search-empty-clear" onClick={() => setText('')} className="rounded-full border border-[var(--border-subtle)] px-3.5 py-1.5 text-[12.5px] text-[var(--muted)] hover:text-[var(--text)]">
                  {t('search.clearQuery')}
                </button>
              )}
            </div>
          </Command.Empty>
          {text.trim() && data && (
            <>
              {data.projects.length > 0 && (
                <Command.Group heading={t('search.groupProjects')} className={group}>
                  {data.projects.map((p) => (
                    <Command.Item key={p.id} value={p.id} onSelect={() => go(`/projects/${p.id}/${p.mode}`)} className={item}>
                      <Frame src={p.cover_url} alt="" empty="" className={picture} />
                      {p.title}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {data.shots.length > 0 && (
                <Command.Group heading={t('search.groupShots')} className={group}>
                  {data.shots.map((s) => (
                    <Command.Item key={s.id} value={s.id} onSelect={() => go(`/projects/${s.project_id}/assisted?shot=${s.id}`)} className={item}>
                      <Frame src={s.preview_url} alt="" empty="" className={picture} />
                      <span className="min-w-0 truncate">{s.title}</span>
                      <span className="ml-auto shrink-0 text-[12px] text-[var(--muted)]">{s.project}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {data.cast.length > 0 && (
                <Command.Group heading={t('search.groupCast')} className={group}>
                  {data.cast.map((c) => (
                    <Command.Item key={c.id} value={c.id} onSelect={() => go(`/media?at=cast&kind=${c.kind}&open=${c.id}`)} className={item}>
                      <UserRound className="h-4 w-4 text-[var(--muted)]" />
                      {c.name}
                      <span className="ml-auto text-[12px] text-[var(--muted)]">{c.kind_name}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {data.assets.length > 0 && (
                <Command.Group heading={t('search.groupAssets')} className={group}>
                  {data.assets.map((a) => (
                    <Command.Item key={a.id} value={a.id} onSelect={() => go(`/media?at=library&q=${encodeURIComponent(a.name)}`)} className={item}>
                      {a.mime.startsWith('audio/') ? <Music className="h-4 w-4 text-[var(--muted)]" /> : <ImageIcon className="h-4 w-4 text-[var(--muted)]" />}
                      <span className="truncate">{a.name}</span>
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
              {tools.length > 0 && (
                <Command.Group heading={t('search.groupTools')} data-testid="search-group-tools" className={group}>
                  {tools.map((tool) => (
                    <Command.Item key={tool.id} value={`tool:${tool.id}`} onSelect={() => go(tool.route || '/studio')} className={item}>
                      <Wrench className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                      <span className="min-w-0 flex-1 truncate">{tool.name}</span>
                      {tool.description && <span className="max-w-[240px] truncate text-[12px] text-[var(--muted)]">{tool.description}</span>}
                    </Command.Item>
                  ))}
                </Command.Group>
              )}
            </>
          )}
          {renderHubGroup('ctx', t('search.hub.groupContext', { defaultValue: '当前页面马上能做的' }), contextItems, true, 'search-group-context')}
          {renderHubGroup(goalGroups[0].key, goalGroups[0].heading, goalGroups[0].items)}
          {(showAllRefine || refineTools.length > 0) && (
            <Command.Group heading={totalRefine > 0 ? t('search.hub.groupRefineCount', { count: totalRefine, defaultValue: '画面与声音特种精修（共 {{count}} 项）' }) : t('search.hub.groupRefine', { defaultValue: '画面与声音特种精修' })} data-testid="search-group-refine" className={group}>
              {showAllRefine && (
                <Command.Item value="refine:all" onSelect={() => openTouchupTool()} className={item}>
                  <Wand2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                  <span className="min-w-0 shrink-0 font-medium">{totalRefine > 0 ? t('search.hub.browseAllRefine', { count: totalRefine, defaultValue: '打开全部 {{count}} 项精修工具箱' }) : t('search.hub.allRefineTitle', { defaultValue: 'AI 画面与声音精修' })}</span>
                  <span className="ml-auto truncate text-[12px] text-[var(--muted)]">{t('search.hub.browseAllRefineHint', { defaultValue: '选一件素材即可直达全部效果' })}</span>
                </Command.Item>
              )}
              {refineTools.map(({ tool, group: gName }) => (
                <Command.Item key={tool.id} value={`refine:${tool.id}`} onSelect={() => openTouchupTool({ focusTool: tool.id, title: tool.name })} className={item}>
                  <Sparkles className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                  <span className="min-w-0 shrink-0">{tool.name}</span>
                  <span className="ml-auto truncate text-[12px] text-[var(--muted)]">{tool.what || gName}</span>
                </Command.Item>
              ))}
            </Command.Group>
          )}
          {goalGroups.slice(1).map((g) => renderHubGroup(g.key, g.heading, g.items))}
        </Command.List>
      </Command.Dialog>
    </>
  );
};

/** Notification bell showing waiting approvals, active jobs, and finished renders. */
export const TopBell: React.FC = () => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const online = useStudioStore((s) => s.backendOnline);
  const runs = useQuery({ queryKey: ['productions'], queryFn: narralumeApi.runsAttention, enabled: online, refetchInterval: 15_000 }).data?.items ?? [];
  const jobs = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, enabled: online && open, refetchInterval: 5_000 }).data?.active_jobs ?? [];
  const waiting = runs.filter((r) => r.attention.length > 0 || r.state === 'FAILED');
  const doing = runs.filter((r) => !waiting.includes(r) && !RUN_ENDED.includes(r.state));
  const done = runs.filter((r) => r.state === 'SUCCEEDED').slice(0, 4);
  const alone = jobs.filter((j) => !runs.some((r) => r.project_id === j.project_id && !RUN_ENDED.includes(r.state)));
  const count = waiting.length;
  useEffect(() => {
    const plain = document.title.replace(/^(（\d+ 件事等你）|\(\d+ waiting\) )/, '');
    document.title = count ? `${t('topbar.waitingTitlePrefix', { count })}${plain}` : plain;
    if (count && document.hidden && 'Notification' in window && Notification.permission === 'granted') {
      new Notification(t('topbar.desktopNotifyTitle'), { body: waiting[0].title, tag: 'narralume' });
    }
  }, [count, t]);
  const open_ = (r: (typeof runs)[number]) => {
    setOpen(false);
    navigate(`/projects/${r.project_id}/${r.mode === 'guided' ? 'guided' : 'auto'}`);
  };
  const line = (r: (typeof runs)[number], text: string, warn = false) => (
    <button key={r.project_id} type="button" onClick={() => open_(r)} className={ROW}>
      <Frame src={r.cover && `/api/v1/assets/${r.cover}/content`} alt="" empty="" className="h-11 w-[72px] shrink-0 rounded-lg object-cover" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{r.title}</span>
        <span className={`line-clamp-2 text-[12.5px] ${warn ? 'text-[var(--warning)]' : 'text-[var(--muted)]'}`}>{text}</span>
        {!warn && !RUN_ENDED.includes(r.state) && <progress max={100} value={r.percent} aria-label={t('topbar.progressLabel', { title: r.title })} className="mt-1 h-1 w-full accent-[var(--accent)]" />}
      </span>
    </button>
  );
  const head = 'px-3 pb-1 pt-3 text-[12.5px] text-[var(--muted)]';
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-testid="top-bell" aria-label={count ? t('topbar.waitingCount', { count }) : t('topbar.notifications')} className={ROUND}>
        <Bell className="h-3.5 w-3.5" />
        {count > 0 && <span className="metric-num absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-strong)] px-1 text-[10.5px] font-medium text-[var(--on-accent)]">{count}</span>}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className={`${PANEL} max-h-[70vh] w-[380px] overflow-y-auto p-2`}>
          {!waiting.length && !doing.length && !alone.length && !done.length && <p className="px-4 py-8 text-center text-[13.5px] text-[var(--muted)]">{t('topbar.noNotifications')}</p>}
          {waiting.length > 0 && <h3 className={head}>{t('topbar.needsDecision')}</h3>}
          {waiting.map((r) => line(r, r.attention[0]?.title ?? t('topbar.stepFailed', { step: r.step }), true))}
          {(doing.length > 0 || alone.length > 0) && <h3 className={head}>{t('topbar.inProgress')}</h3>}
          {doing.map((r) => line(r, r.saying || (r.shots && r.shots_ready < r.shots ? t('topbar.shotsProgress', { step: r.step, ready: r.shots_ready, total: r.shots }) : r.step)))}
          {alone.slice(0, 6).map((j) => (
            <div key={j.id} className="px-3 py-2 text-[13px]">
              <span className="flex justify-between gap-3">
                {JOB_NAMES[j.kind] ?? j.kind}
                <span className="truncate text-[12.5px] text-[var(--muted)]">{j.wait_reason ?? (j.progress ? `${Math.round(j.progress * 100)}%` : t('topbar.working'))}</span>
              </span>
            </div>
          ))}
          {done.length > 0 && <h3 className={head}>{t('topbar.recentlyFinished')}</h3>}
          {done.map((r) => line(r, t('topbar.filmReady')))}
          {'Notification' in window && Notification.permission === 'default' && (
            <button type="button" onClick={() => void Notification.requestPermission()} className={`${ROW} mt-1 justify-center text-[var(--accent)]`}>
              {t('topbar.enableDesktopNotify')}
            </button>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** Account menu with AI status, theme, zh-CN/en locale switcher, shortcuts modal, and layout reset. */
export const AccountMenu: React.FC<{ onTour: () => void }> = ({ onTour }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const { theme, setTheme, locale, setLocale, shortcuts, triggerResetLayout, backendOnline } = useStudioStore();
  const prefs = useQuery({ queryKey: ['preferences'], queryFn: narralumeApi.preferences, enabled: backendOnline && open }).data;
  const machines = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, enabled: backendOnline && open }).data?.workers ?? [];
  const ai = prefs?.ai.find((a) => a.active);

  const helpBinding = toHotkeysHookBinding(shortcuts['global.help']);
  useHotkeys(
    helpBinding || 'shift+slash',
    () => setShortcutsOpen((v) => !v),
    {
      scopes: ['global'],
      enableOnFormTags: false,
      preventDefault: true,
      enabled: Boolean(helpBinding),
    },
    [helpBinding],
  );

  const go = (to: string) => {
    setOpen(false);
    navigate(to);
  };
  return (
    <>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger data-testid="account-menu" aria-label={t('topbar.account')} className={`${ROUND} bg-[var(--surface-raised)] text-[var(--text)]`}>
          <User className="h-4 w-4" />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content align="end" sideOffset={10} className={`${PANEL} w-[300px] p-2`}>
            <button type="button" onClick={() => go('/settings?at=ai')} className={ROW}>
              <span className="min-w-0 flex-1">
                <span className="block">{t('topbar.aiWriter')}</span>
                <span className="block truncate text-[12.5px] text-[var(--muted)]">{ai ? `${ai.name}${ai.model ? `, ${ai.model}` : ''}${ai.installed ? '' : `, ${t('topbar.aiNotInstalled')}`}` : '…'}</span>
              </span>
            </button>
            <button type="button" onClick={() => go('/settings?at=machines')} className={ROW}>
              <span className="min-w-0 flex-1">
                <span className="block">{t('topbar.machines')}</span>
                <span className="block text-[12.5px] text-[var(--muted)]">{t('topbar.machinesOnline', { online: machines.filter((m) => m.health === 'online').length, total: machines.length })}</span>
              </span>
            </button>
            <div role="radiogroup" aria-label={t('topbar.appearance')} className="my-1 flex gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-1">
              {([['dark', t('topbar.darkTheme'), Moon], ['light', t('topbar.lightTheme'), Sun]] as const).map(([id, label, Icon]) => (
                <button key={id} type="button" role="radio" data-testid={`theme-${id}`} aria-checked={theme === id} onClick={() => setTheme(id)} className="flex flex-1 items-center justify-center gap-2 rounded-lg py-1.5 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-checked:bg-[var(--surface-raised)] aria-checked:text-[var(--text)] aria-checked:shadow-[var(--shadow-tab-active)]">
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
            <div role="radiogroup" aria-label={t('topbar.language')} className="my-1 flex gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-1">
              {([['zh-CN', '中文'], ['en', 'English']] as const).map(([id, label]) => (
                <button key={id} type="button" role="radio" data-testid={`locale-${id}`} aria-checked={locale === id} onClick={() => setLocale(id)} className="flex flex-1 items-center justify-center gap-1.5 rounded-lg py-1.5 text-[12.5px] font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-checked:bg-[var(--surface-raised)] aria-checked:text-[var(--text)] aria-checked:shadow-[var(--shadow-tab-active)]">
                  <Languages className="h-3.5 w-3.5" aria-hidden="true" />
                  {label}
                </button>
              ))}
            </div>
            <button type="button" data-testid="open-shortcuts-btn" onClick={() => (setOpen(false), setShortcutsOpen(true))} className={ROW}>
              <Keyboard className="h-4 w-4 text-[var(--muted)]" />
              {t('topbar.shortcuts')}
            </button>
            <button type="button" data-testid="reset-layout-btn" onClick={() => (setOpen(false), triggerResetLayout())} className={ROW}>
              <RotateCcw className="h-4 w-4 text-[var(--muted)]" />
              {t('topbar.resetLayout')}
            </button>
            <button type="button" data-testid="start-tour" onClick={() => (setOpen(false), onTour())} className={ROW}>
              <Compass className="h-4 w-4 text-[var(--muted)]" />
              {t('topbar.startTour')}
            </button>
            <button type="button" onClick={() => go('/settings')} className={ROW}>
              <Settings className="h-4 w-4 text-[var(--muted)]" />
              {t('nav.settings')}
            </button>
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
      <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
    </>
  );
};

/** Project switcher keeping the current workspace mode. */
export const ProjectSwitch: React.FC<{ project: ProjectRecord; place: string }> = ({ project, place }) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const projects = useStudioStore((s) => s.projects);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger data-testid="project-switch" title={project.title} className="flex min-w-0 max-w-[96px] xl:max-w-[112px] 2xl:max-w-[144px] min-[1800px]:max-w-[210px] items-center gap-1 rounded-lg px-1.5 py-1 text-[13.5px] font-medium text-[var(--text)] hover:bg-[var(--surface)]">
        <span className="truncate">{project.title}</span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={10} className={`${PANEL} max-h-[60vh] w-[320px] overflow-y-auto p-2`}>
          {projects.slice(0, 30).map((p) => (
            <button key={p.id} type="button" aria-current={p.id === project.id} onClick={() => (setOpen(false), navigate(`/projects/${p.id}/${place}`))} className={`${ROW} aria-[current=true]:bg-[var(--accent-soft)]`}>
              <Frame src={p.cover_url} alt="" empty="" className="h-9 w-14 shrink-0 rounded-md object-cover" />
              <span className="truncate">{p.title}</span>
            </button>
          ))}
          <button type="button" onClick={() => (setOpen(false), navigate('/projects'))} className={`${ROW} mt-1 text-[var(--accent)]`}>
            {t('topbar.allProjects')}
          </button>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

