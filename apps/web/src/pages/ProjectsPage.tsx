import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Activity, Check, CheckSquare, Clapperboard, Download, Film, FolderPlus, LayoutGrid, List, Loader2, Plus, RotateCcw, Search, Trash2, Upload, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { MoreButton, RightClick } from '@/components/Actions';
import { AppShell } from '@/components/AppShell';
import { useConfirm } from '@/components/ConfirmDialog';
import { Frame } from '@/components/Frame';
import { SeriesLiveMonitor } from '@/components/SeriesLiveMonitor';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { BatchExportItemReq, ProjectRecord } from '@/lib/types';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { useProjectActions } from '@/lib/useProjectActions';
import { editedAgo, useStudioStore } from '@/store/useStudioStore';
import { Choice, clock, Option, PILL, PRIMARY } from './media/ui';

const VIRTUALIZE_THRESHOLD = 80;

const SHOWS = [
  ['all', '全部'],
  ['doing', '进行中'],
  ['done', '已完成'],
  ['trash', '回收站'],
] as const;
const SORTS = [
  ['updated_at', '最近编辑'],
  ['created_at', '最近新建'],
  ['title', '按名字'],
] as const;
const VIEW_KEY = 'narralume.projects.view';

export const projectState = (p: ProjectRecord) => {
  const film = p.settings.film as { seconds?: number } | undefined;
  return { done: p.status === 'completed', text: p.status === 'completed' && film?.seconds ? `成片 ${clock(film.seconds)}` : editedAgo(p.updated_at) };
};

/** 项目墙：先看到作品，再谈管理。系列当分组用，角色到造型室去做。 */
export const ProjectsPage: React.FC = () => {
  const { t } = useTranslation();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { projects, updateProjectTitle, backendOnline, bootstrap, setToast, watchRun } = useStudioStore();
  const series = useQuery({ queryKey: ['series'], queryFn: narralumeApi.listSeries, enabled: backendOnline }).data?.items ?? [];
  const trashed = useQuery({ queryKey: ['trash'], queryFn: narralumeApi.listTrash, enabled: backendOnline }).data?.items ?? [];
  const [show, setShow] = useState<(typeof SHOWS)[number][0]>('all');
  const [group, setGroup] = useState('');
  const [sort, setSort] = useState<(typeof SORTS)[number][0]>('updated_at');
  const [query, setQuery] = useState('');
  const [grid, setGrid] = useState(() => window.localStorage.getItem(VIEW_KEY) !== 'list');
  const [batchMode, setBatchMode] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [renaming, setRenaming] = useState('');
  const [naming, setNaming] = useState(false);
  const [seriesMonitorOpen, setSeriesMonitorOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchPreset, setBatchPreset] = useState('__project__');
  const [batchAspects, setBatchAspects] = useState<string[]>([]);
  const [batchLoudness, setBatchLoudness] = useState('__default__');
  const [batchFast, setBatchFast] = useState(false);
  const [batchOverrides, setBatchOverrides] = useState<Record<string, { preset?: string; aspect?: string; chapter_shot_id?: string }>>({});
  const [batchExporting, setBatchExporting] = useState(false);
  const platformOpts = usePlatformOptions().data;
  const [gridCols, setGridCols] = useState(4);
  const importRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const actions = useProjectActions(series, setRenaming);
  const inTrash = show === 'trash';
  const word = query.trim().toLowerCase();
  const shown = (inTrash ? trashed : projects)
    .filter((p) => (show === 'doing' ? p.status !== 'completed' : show === 'done' ? p.status === 'completed' : true))
    .filter((p) => (!group || p.series_id === group) && `${p.title}\n${p.prompt}`.toLowerCase().includes(word))
    .sort((a, b) => (sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN') : String(b[sort]).localeCompare(String(a[sort]))));
  const chosen = picked.filter((id) => shown.some((p) => p.id === id));
  const shouldVirtualize = shown.length > VIRTUALIZE_THRESHOLD;

  useEffect(() => {
    if (!shouldVirtualize || !scrollRef.current) return;
    const el = scrollRef.current;
    const measure = () => setGridCols(el.clientWidth >= 1440 ? 5 : el.clientWidth >= 1120 ? 4 : el.clientWidth >= 760 ? 3 : 2);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shouldVirtualize]);

  const virtualizer = useVirtualizer({
    count: shouldVirtualize ? (grid ? Math.ceil(shown.length / gridCols) : shown.length) : 0,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => (grid ? 268 : 72),
    overscan: 4,
  });

  const toggle = (id: string) => setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  const change = (v: boolean) => (setGrid(v), window.localStorage.setItem(VIEW_KEY, v ? 'grid' : 'list'));
  const press = (e: React.MouseEvent, p: ProjectRecord) => (e.ctrlKey || e.metaKey || e.shiftKey || batchMode || chosen.length || inTrash ? toggle(p.id) : actions.open(p));
  const act = (work: () => Promise<unknown>) => void actions.attempt(work).then(() => setPicked([]));

  const handleImportBundle = async (file?: File) => {
    if (!file) return;
    setImporting(true);
    try {
      const restored = await narralumeApi.importProjectBundle(file);
      await bootstrap();
      void cache.invalidateQueries({ queryKey: ['series'] });
      void cache.invalidateQueries({ queryKey: ['trash'] });
      toast(t('projects.bundleImported', { title: restored.title, defaultValue: '已恢复项目《{{title}}》' }), {
        duration: 8000,
        action: { label: t('projects.openImported', { defaultValue: '打开项目' }), onClick: () => navigate(`/projects/${restored.id}/${restored.active_mode || 'guided'}`) },
      });
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('projects.bundleImportFailed', { defaultValue: '导入项目包失败' }));
    } finally {
      setImporting(false);
    }
  };

  const handleBatchExport = async () => {
    if (!chosen.length || batchExporting) return;
    setBatchExporting(true);
    try {
      const specs: BatchExportItemReq[] = chosen.map((project_id) => {
        const ov = batchOverrides[project_id] ?? {};
        const presetVal = ov.preset && ov.preset !== '__project__' ? ov.preset : batchPreset !== '__project__' ? batchPreset : undefined;
        const aspectList = ov.aspect && ov.aspect !== '__global__' ? [ov.aspect] : batchAspects;
        return {
          project_id,
          ...(presetVal ? { preset: presetVal } : {}),
          ...(aspectList.length ? { aspects: aspectList } : {}),
          ...(batchLoudness !== '__default__' ? { loudness: batchLoudness } : {}),
          fast: batchFast,
          ...(ov.chapter_shot_id && ov.chapter_shot_id !== '__all__' ? { chapter_shot_id: ov.chapter_shot_id } : {}),
        };
      });
      const res = await narralumeApi.batchExport(specs);
      const okItems = res.items.filter((x) => x.state !== 'failed');
      const failItems = res.items.filter((x) => x.state === 'failed');
      okItems.forEach((item) => void watchRun(item.project_id));
      if (okItems.length > 0 && failItems.length === 0) {
        toast(t('projects.batchExportSubmitted', { count: okItems.length, defaultValue: '已提交 {{count}} 个项目的批量导出任务' }));
        setPicked([]);
        setBatchMode(false);
        setBatchOpen(false);
      } else if (okItems.length > 0) {
        toast(t('projects.batchExportPartial', { ok: okItems.length, fail: failItems.length, reason: failItems[0]?.error || '', defaultValue: '已提交 {{ok}} 个导出任务，{{fail}} 个未提交：{{reason}}' }), { duration: 9000 });
        setPicked([]);
        setBatchMode(false);
        setBatchOpen(false);
      } else {
        setToast(t('projects.batchExportFailed', { reason: failItems[0]?.error || '没有可导出的项目', defaultValue: '批量导出未能提交：{{reason}}' }));
      }
    } catch (err) {
      setToast(err instanceof Error ? err.message : t('projects.batchExportError', { defaultValue: '批量导出提交失败' }));
    } finally {
      setBatchExporting(false);
    }
  };

  const name = (p: ProjectRecord) =>
    renaming === p.id ? (
      <input
        autoFocus
        defaultValue={p.title}
        aria-label="新名字"
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => (e.key === 'Enter' ? e.currentTarget.blur() : e.key === 'Escape' && setRenaming(''))}
        onBlur={(e) => {
          setRenaming('');
          if (e.target.value.trim() && e.target.value !== p.title) void updateProjectTitle(p.id, e.target.value.trim());
        }}
        className="w-full rounded-lg border border-[var(--accent)] bg-[var(--bg)] px-2 py-1 text-[14.5px]"
      />
    ) : (
      <span className="block truncate text-[14.5px] font-medium text-[var(--text)]">{p.title}</span>
    );
  const mark = (p: ProjectRecord) => (
    <button
      type="button"
      role="checkbox"
      aria-checked={chosen.includes(p.id)}
      aria-label={`选中《${p.title}》`}
      onClick={(e) => (e.stopPropagation(), toggle(p.id))}
      className={`flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full border transition-[opacity,background-color,border-color] ${
        chosen.includes(p.id)
          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)] opacity-100'
          : batchMode
            ? 'border-white/75 bg-black/55 text-transparent opacity-100 backdrop-blur-sm hover:border-[var(--accent)]'
            : 'border-white/75 bg-black/45 text-transparent opacity-0 backdrop-blur-sm focus-visible:opacity-100 group-hover:opacity-100'
      }`}
    >
      <Check className="h-3.5 w-3.5" />
    </button>
  );

  const renderItem = (p: ProjectRecord) => {
    const seriesTitle = p.series_id ? series.find((s) => s.id === p.series_id)?.title : undefined;
    const hasFilm = Boolean(p.settings.film?.asset_id);
    const state = projectState(p);
    return (
      <RightClick key={p.id} actions={inTrash ? [{ label: '拿回来', icon: RotateCcw, run: () => act(() => narralumeApi.trashProjects([p.id], false)) }] : actions.of(p)}>
        {grid ? (
          <li data-testid="project-card" onClick={(e) => press(e, p)} className="group cursor-pointer">
            <div className={`relative aspect-video overflow-hidden rounded-2xl bg-[var(--stage-bg)] transition-transform duration-200 group-hover:-translate-y-0.5 ${chosen.includes(p.id) ? 'ring-2 ring-[var(--accent)]' : 'ring-1 ring-inset ring-white/10'}`}>
              <Frame src={p.cover_url} alt={p.title} className="h-full w-full object-cover transition-transform duration-500 ease-out group-hover:scale-[1.03]" />
              <span className="absolute left-2.5 top-2.5 z-10">{mark(p)}</span>
              {!inTrash && <MoreButton label={`《${p.title}》的操作`} actions={actions.of(p)} className="absolute bottom-2.5 right-2.5 z-10 bg-black/55 text-white opacity-0 backdrop-blur-sm transition-opacity focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100" />}
            </div>
            <div className="mt-2.5 px-0.5">{name(p)}</div>
            <p className="mt-1 flex flex-wrap items-center gap-1.5 px-0.5 text-[12px] text-[var(--muted)]">
              <span className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${state.done ? 'bg-[var(--badge-done-bg)] text-[var(--badge-done-fg)]' : 'bg-[var(--badge-active-bg)] text-[var(--badge-active-fg)]'}`}>{state.done ? '已完成' : '进行中'}</span>
              {hasFilm && (
                <span data-testid="project-badge-film" className="inline-flex items-center gap-1 rounded-md bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                  <Film className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span>成片就绪</span>
                </span>
              )}
              {seriesTitle && (
                <span data-testid="project-badge-series" title={seriesTitle} className="max-w-[132px] truncate rounded-md bg-[var(--surface-well)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                  {seriesTitle}{p.episode_number > 0 ? ` 第${p.episode_number}集` : ''}
                </span>
              )}
              <span className="metric-num truncate">{state.text}</span>
            </p>
          </li>
        ) : (
          <li data-testid="project-card" onClick={(e) => press(e, p)} className="group flex cursor-pointer items-center gap-4 border-b border-[var(--border-subtle)] px-4 py-2.5 transition-colors last:border-b-0 hover:bg-[var(--surface-raised)]">
            {mark(p)}
            <Frame src={p.cover_url} alt="" empty="" className="h-11 w-[78px] shrink-0 rounded-lg object-cover" />
            <span className="min-w-0 flex-1">{name(p)}</span>
            {hasFilm && (
              <span data-testid="project-badge-film" className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                <Film className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>成片就绪</span>
              </span>
            )}
            <span className="w-[152px] truncate text-[12.5px] text-[var(--muted)]">
              {seriesTitle ? `${seriesTitle}${p.episode_number > 0 ? ` 第${p.episode_number}集` : ''}` : ''}
            </span>
            <span className="metric-num w-[170px] text-[12.5px] text-[var(--muted)]">{state.text}</span>
            {!inTrash && <MoreButton label={`《${p.title}》的操作`} actions={actions.of(p)} className="text-[var(--muted)] hover:bg-[var(--surface-hover)]" />}
          </li>
        )}
      </RightClick>
    );
  };

  const showSeriesStrip = !inTrash && (series.length > 0 || naming);

  return (
    <AppShell>
      <div className="mx-auto max-w-[1560px] space-y-5 px-6 py-5 xl:px-8">
        <header className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[var(--border-subtle)] pb-4">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text)]">{t('projects.title', { defaultValue: '项目' })}</h1>
            <div role="group" aria-label="项目状态筛选" className="studio-well inline-flex items-center gap-0.5 rounded-xl p-0.5">
              {SHOWS.map(([id, label]) => (
                <button key={id} type="button" data-testid={`show-${id}`} aria-pressed={show === id} onClick={() => (setShow(id), setPicked([]))} className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-transparent px-3 text-[12.5px] font-medium whitespace-nowrap text-[var(--muted)] transition-[background-color,color,border-color] hover:text-[var(--text)] aria-pressed:border-[var(--border-subtle)] aria-pressed:bg-[var(--surface)] aria-pressed:text-[var(--text)] aria-pressed:shadow-[var(--shadow-tab-active)]">
                  {label}
                  {id === 'trash' && trashed.length > 0 && <span className="metric-num text-[11px] text-[var(--muted)]">{trashed.length}</span>}
                </button>
              ))}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <label className="relative w-[168px] xl:w-[210px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="在项目里找" placeholder="在项目里找" className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] pl-8 pr-3 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)] transition-colors hover:border-[var(--border)] focus:border-[var(--accent)] focus:bg-[var(--surface)]" />
            </label>
            <Choice label="排序" value={SORTS.find(([id]) => id === sort)![1]}>
              {(close) => SORTS.map(([id, label]) => <Option key={id} on={sort === id} onClick={() => (setSort(id), close())}>{label}</Option>)}
            </Choice>
            <div className="studio-well flex h-8 items-center rounded-lg p-0.5">
              {([[true, '网格', LayoutGrid], [false, '列表', List]] as const).map(([v, label, Icon]) => (
                <button key={label} type="button" aria-label={label} title={label} aria-pressed={grid === v} onClick={() => change(v)} className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-pressed:bg-[var(--surface)] aria-pressed:text-[var(--text)] aria-pressed:shadow-[var(--shadow-tab-active)]">
                  <Icon className="h-3.5 w-3.5" />
                </button>
              ))}
            </div>
            <span aria-hidden="true" className="mx-0.5 hidden h-4 w-px bg-[var(--border-subtle)] sm:inline-block" />
            <button type="button" data-testid="projects-batch-mode-btn" aria-pressed={batchMode} onClick={() => { setBatchMode((v) => { if (v) setPicked([]); return !v; }); }} className={`${PILL} ${batchMode ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : ''}`}>
              <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{batchMode ? t('projects.exitBatchMode', { defaultValue: '退出批量' }) : t('projects.batchMode', { defaultValue: '批量整理' })}</span>
            </button>
            <button type="button" onClick={() => navigate('/floor')} className={PILL}>
              <Clapperboard className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{t('projects.floor', { defaultValue: '制作现场' })}</span>
            </button>
            <input ref={importRef} type="file" accept=".zip" hidden data-testid="import-project-input" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; void handleImportBundle(file); }} />
            <button type="button" data-testid="import-project-btn" disabled={importing} onClick={() => importRef.current?.click()} className={PILL}>
              {importing ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" /> : <Upload className="h-3.5 w-3.5" aria-hidden="true" />}
              <span>{importing ? t('projects.importingBundle', { defaultValue: '正在导入…' }) : t('projects.importBundle', { defaultValue: '导入项目包' })}</span>
            </button>
            {!inTrash && !showSeriesStrip && (
              <button type="button" onClick={() => setNaming(true)} title="新建系列分组" className={PILL}>
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>新系列</span>
              </button>
            )}
            <button type="button" onClick={() => navigate('/')} className={PRIMARY}>
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>{t('projects.newProject', { defaultValue: '新建项目' })}</span>
            </button>
          </div>
        </header>

        {showSeriesStrip && (
          <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
            <span className="mr-0.5 text-[var(--muted)]">系列</span>
            <button type="button" aria-pressed={!group} onClick={() => setGroup('')} className={PILL}>
              不限
            </button>
            {series.map((s) => (
              <span key={s.id} className="group/series relative">
                <button type="button" aria-pressed={group === s.id} onClick={() => setGroup(s.id)} className={PILL}>
                  <span>{s.title}</span>
                  <span className="metric-num text-[var(--muted)]">{projects.filter((p) => p.series_id === s.id).length}</span>
                </button>
                {group === s.id && (
                  <button type="button" aria-label={`拆掉系列“${s.title}”`} title="拆掉这个系列，里面的片子都留着" onClick={() => (setGroup(''), act(() => narralumeApi.deleteSeries(s.id)))} className="absolute -right-1.5 -top-1.5 flex h-5 w-5 cursor-pointer items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--muted)] hover:text-[var(--error)]">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
            {naming ? (
              <input autoFocus aria-label="系列的名字" placeholder="系列的名字，回车建好" onKeyDown={(e) => { const title = e.currentTarget.value.trim(); if (e.key === 'Escape') setNaming(false); if (e.key === 'Enter' && title) (setNaming(false), act(() => narralumeApi.createSeries({ title, logline: '' }))); }} onBlur={() => setNaming(false)} className="h-8 w-[200px] rounded-lg border border-[var(--accent)] bg-[var(--surface)] px-3 text-[12.5px] text-[var(--text)]" />
            ) : (
              <button type="button" onClick={() => setNaming(true)} className={PILL}>
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
                <span>新系列</span>
              </button>
            )}
            {series.length > 0 && (
              <button type="button" data-testid="projects-series-monitor-toggle" aria-pressed={seriesMonitorOpen} onClick={() => setSeriesMonitorOpen((v) => !v)} className={`${PILL} ml-auto`}>
                <Activity className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />
                <span>{seriesMonitorOpen ? t('projects.hideSeriesMonitor', { defaultValue: '收起整剧监控' }) : t('projects.showSeriesMonitor', { defaultValue: '整剧实时监控' })}</span>
              </button>
            )}
          </div>
        )}

        {batchMode && (
          <div data-testid="projects-batch-hint" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-4 py-2 text-[12.5px] text-[var(--text)]">
            <span>{inTrash ? '已开启批量选择：勾选回收站项目可批量恢复或彻底删除' : '已开启批量选择：勾选多个项目可一键批量导出或移入系列'}</span>
            <div className="flex items-center gap-2">
              {shown.length > 0 && chosen.length < shown.length && <button type="button" onClick={() => setPicked(shown.map((p) => p.id))} className={PILL}>全选当前 {shown.length} 个</button>}
              <button type="button" onClick={() => { setBatchMode(false); setPicked([]); }} className={PILL}>完成整理</button>
            </div>
          </div>
        )}

        {!inTrash && seriesMonitorOpen && series.length > 0 && <SeriesLiveMonitor initialSeriesId={group || series[0]?.id} />}

        {shown.length === 0 ? (
          <div data-testid="projects-empty-state" className="cinema-ambient flex flex-col items-center justify-center gap-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] px-6 py-20 text-center">
            <p className="text-[14.5px] text-[var(--muted)]">
              {inTrash ? t('projects.emptyTrash', { defaultValue: '回收站是空的。' }) : word || group || show !== 'all' ? t('projects.empty', { defaultValue: '还没有匹配的项目' }) : t('projects.emptyAll', { defaultValue: '还没有项目。新建一部作品，或者导入已备份的项目包即可开始。' })}
            </p>
            {!inTrash && (
              <div className="flex flex-wrap items-center justify-center gap-2.5">
                {(word || group || show !== 'all') && (
                  <button type="button" data-testid="clear-project-filters" onClick={() => { setQuery(''); setGroup(''); setShow('all'); }} className={PILL}>
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{t('projects.clearFilters', { defaultValue: '清空筛选' })}</span>
                  </button>
                )}
                <button type="button" data-testid="empty-new-project" onClick={() => navigate('/')} className={PRIMARY}>
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  <span>{t('projects.newProject', { defaultValue: '新建项目' })}</span>
                </button>
              </div>
            )}
          </div>
        ) : shouldVirtualize ? (
          <div ref={scrollRef} data-testid="projects-virtual-scroller" className={`h-[calc(100vh-220px)] min-h-[420px] overflow-y-auto pr-1 ${grid ? '' : 'rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)]'}`}>
            <div style={{ height: `${virtualizer.getTotalSize()}px`, position: 'relative', width: '100%' }}>
              {virtualizer.getVirtualItems().map((vRow) => {
                const items = grid ? shown.slice(vRow.index * gridCols, vRow.index * gridCols + gridCols) : shown.slice(vRow.index, vRow.index + 1);
                return (
                  <ul key={vRow.key} data-index={vRow.index} ref={virtualizer.measureElement} style={{ position: 'absolute', top: 0, left: 0, width: '100%', transform: `translateY(${vRow.start}px)`, ...(grid ? { gridTemplateColumns: `repeat(${gridCols}, minmax(0, 1fr))` } : {}) }} className={grid ? 'grid gap-x-5 pb-6' : ''}>
                    {items.map(renderItem)}
                  </ul>
                );
              })}
            </div>
          </div>
        ) : grid ? (
          <ul className="grid grid-cols-1 gap-x-5 gap-y-6 sm:grid-cols-[repeat(2,minmax(0,1fr))] lg:grid-cols-[repeat(3,minmax(0,1fr))] xl:grid-cols-[repeat(4,minmax(0,1fr))] 2xl:grid-cols-[repeat(5,minmax(0,1fr))]">{shown.map(renderItem)}</ul>
        ) : (
          <ul className="overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] shadow-[var(--shadow-card)]">{shown.map(renderItem)}</ul>
        )}
      </div>

      {chosen.length > 0 && (
        <div role="toolbar" aria-label="批量操作" className="studio-floating-dock fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 py-2 pl-5 pr-2.5 text-[13px] text-[var(--text)]">
          <span className="metric-num font-medium">选了 {chosen.length} 个</span>
          <button type="button" onClick={() => setPicked(shown.map((p) => p.id))} className={PILL}>
            全选
          </button>
          {inTrash ? (
            <>
              <button type="button" onClick={() => act(() => narralumeApi.trashProjects(chosen, false))} className={PILL}>
                <RotateCcw className="h-3.5 w-3.5" />
                拿回来
              </button>
              <button
                type="button"
                onClick={() => void confirm({ title: '彻底删掉项目', description: `彻底删掉这 ${chosen.length} 个项目？剧本、分镜、剪辑都找不回来；素材文件还留在“我的素材”。`, confirmLabel: '彻底删掉', danger: true }).then((ok) => { if (ok) void act(() => narralumeApi.purgeProjects(chosen)); })}
                className={`${PILL} text-[var(--error)]`}
              >
                彻底删掉
              </button>
            </>
          ) : (
            <>
              <button type="button" data-testid="batch-export-btn" disabled={batchExporting} onClick={() => setBatchOpen(true)} className={PILL}>
                {batchExporting ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Download className="h-3.5 w-3.5" />}
                {batchExporting ? t('projects.batchExporting', { defaultValue: '正在提交…' }) : t('projects.batchExport', { defaultValue: '批量导出' })}
              </button>
              {series.length > 0 && (
                <Choice label={t('projects.moveToSeries', { defaultValue: '放进系列' })} value="">
                  {(close) => actions.moves(chosen, true).map((m) => <Option key={m.label} on={false} onClick={() => (m.run(), setPicked([]), close())}>{m.label}</Option>)}
                </Choice>
              )}
              <button type="button" data-testid="trash-chosen" onClick={() => void actions.trash(chosen).then(() => setPicked([]))} className={PILL}>
                <Trash2 className="h-3.5 w-3.5" />
                {t('projects.delete', { defaultValue: '删除' })}
              </button>
            </>
          )}
          <button type="button" aria-label="不选了" onClick={() => (setPicked([]), setBatchMode(false))} className="rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--text)]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      <Dialog.Root open={batchOpen} onOpenChange={setBatchOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
          <Dialog.Content data-testid="batch-export-modal" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[min(640px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
            <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-6 py-4">
              <Dialog.Title className="text-[16px] font-semibold">{t('projects.batchExportTitle', { count: chosen.length, defaultValue: '批量导出配置（已选 {{count}} 个项目）' })}</Dialog.Title>
              <Dialog.Close aria-label={t('common.close', { defaultValue: '关闭' })} className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
            </header>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-6 py-4 text-[13px]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[var(--muted)]">{t('projects.batchPreset', { defaultValue: '清晰度与成片规格' })}</span>
                <StudioSelect
                  testId="batch-export-preset"
                  ariaLabel="批量清晰度预设"
                  value={batchPreset}
                  onValueChange={setBatchPreset}
                  options={[{ value: '__project__', label: '沿用各项目默认' }, ...(platformOpts?.render_presets.filter((p) => p.kind === 'film') ?? []).map((p) => ({ value: p.id, label: p.name }))]}
                />
              </div>
              <div className="space-y-1.5">
                <span className="block text-[var(--muted)]">{t('projects.batchAspects', { defaultValue: '导出画幅（可多选，不选则沿用各项目默认）' })}</span>
                <div className="flex flex-wrap gap-1.5">
                  {(platformOpts?.aspects ?? []).map((a) => {
                    const active = batchAspects.includes(a.id);
                    return (
                      <button key={a.id} type="button" aria-pressed={active} onClick={() => setBatchAspects(active ? batchAspects.filter((x) => x !== a.id) : [...batchAspects, a.id])} className="rounded-md border border-[var(--border)] px-2.5 py-1 tabular-nums text-[var(--muted)] aria-pressed:border-[var(--accent)] aria-pressed:text-[var(--text)]">
                        {a.id}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <span className="text-[var(--muted)]">{t('projects.batchLoudness', { defaultValue: '声音响度标准' })}</span>
                <StudioSelect
                  ariaLabel="批量声音响度"
                  value={batchLoudness}
                  onValueChange={setBatchLoudness}
                  options={[{ value: '__default__', label: '使用默认标准' }, ...(platformOpts?.loudness_targets ?? []).map((l) => ({ value: l.id, label: l.name }))]}
                />
              </div>
              <label className="flex items-center justify-between gap-3">
                <span className="text-[var(--muted)]">{t('projects.batchFast', { defaultValue: '用显卡加快合成（快速模式）' })}</span>
                <StudioSwitch ariaLabel="批量快速模式" checked={batchFast} onCheckedChange={setBatchFast} />
              </label>
              <details className="studio-disclosure">
                <summary>{t('projects.batchPerProject', { defaultValue: '各项目单独覆写（可选）' })}</summary>
                <ul className="space-y-2 border-t border-[var(--border-subtle)] px-3.5 pb-3.5 pt-3">
                  {chosen.map((pid) => {
                    const proj = shown.find((p) => p.id === pid);
                    if (!proj) return null;
                    const ov = batchOverrides[pid] ?? {};
                    const chapters = proj.settings.chapters ?? [];
                    return (
                      <li key={pid} className="space-y-1.5 rounded-lg bg-[var(--surface)] p-2.5">
                        <span className="block truncate font-medium">{proj.title}</span>
                        <div className="flex flex-wrap gap-2">
                          <StudioSelect ariaLabel={`${proj.title} 规格`} value={ov.preset ?? '__project__'} onValueChange={(v) => setBatchOverrides((prev) => ({ ...prev, [pid]: { ...prev[pid], preset: v } }))} options={[{ value: '__project__', label: '跟随批量规格' }, ...(platformOpts?.render_presets.filter((p) => p.kind === 'film') ?? []).map((p) => ({ value: p.id, label: p.name }))]} />
                          <StudioSelect ariaLabel={`${proj.title} 画幅`} value={ov.aspect ?? '__global__'} onValueChange={(v) => setBatchOverrides((prev) => ({ ...prev, [pid]: { ...prev[pid], aspect: v } }))} options={[{ value: '__global__', label: '跟随批量画幅' }, ...(platformOpts?.aspects ?? []).map((a) => ({ value: a.id, label: a.id }))]} />
                          {chapters.length > 0 && (
                            <StudioSelect ariaLabel={`${proj.title} 章节`} value={ov.chapter_shot_id ?? '__all__'} onValueChange={(v) => setBatchOverrides((prev) => ({ ...prev, [pid]: { ...prev[pid], chapter_shot_id: v } }))} options={[{ value: '__all__', label: '整条成片' }, ...chapters.map((c) => ({ value: c.shot_id, label: c.name }))]} />
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </details>
            </div>
            <footer className="flex justify-end gap-2 border-t border-[var(--border-subtle)] px-6 py-3.5">
              <Dialog.Close className={PILL}>{t('common.cancel', { defaultValue: '取消' })}</Dialog.Close>
              <button type="button" data-testid="batch-export-submit" disabled={batchExporting} onClick={() => void handleBatchExport()} className={PRIMARY}>
                {batchExporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
                {t('projects.batchExportConfirm', { defaultValue: '开始批量导出' })}
              </button>
            </footer>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {confirmDialog}
    </AppShell>
  );
};
