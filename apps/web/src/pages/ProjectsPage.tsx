import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Clapperboard, Check, FolderPlus, LayoutGrid, List, Plus, RotateCcw, Search, Trash2, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';

import { MoreButton, RightClick } from '@/components/Actions';
import { AppShell } from '@/components/AppShell';
import { Frame } from '@/components/Frame';
import { narralumeApi } from '@/lib/api';
import type { ProjectRecord } from '@/lib/types';
import { useProjectActions } from '@/lib/useProjectActions';
import { editedAgo, useStudioStore } from '@/store/useStudioStore';
import { Choice, clock, Option, PILL, PRIMARY } from './media/ui';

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
  const navigate = useNavigate();
  const { projects, updateProjectTitle, backendOnline } = useStudioStore();
  const series = useQuery({ queryKey: ['series'], queryFn: narralumeApi.listSeries, enabled: backendOnline }).data?.items ?? [];
  const trashed = useQuery({ queryKey: ['trash'], queryFn: narralumeApi.listTrash, enabled: backendOnline }).data?.items ?? [];
  const [show, setShow] = useState<(typeof SHOWS)[number][0]>('all');
  const [group, setGroup] = useState('');
  const [sort, setSort] = useState<(typeof SORTS)[number][0]>('updated_at');
  const [query, setQuery] = useState('');
  const [grid, setGrid] = useState(() => window.localStorage.getItem(VIEW_KEY) !== 'list');
  const [picked, setPicked] = useState<string[]>([]);
  const [renaming, setRenaming] = useState('');
  const [naming, setNaming] = useState(false);
  const actions = useProjectActions(series, setRenaming);
  const inTrash = show === 'trash';
  const word = query.trim().toLowerCase();
  const shown = (inTrash ? trashed : projects)
    .filter((p) => (show === 'doing' ? p.status !== 'completed' : show === 'done' ? p.status === 'completed' : true))
    .filter((p) => (!group || p.series_id === group) && `${p.title}\n${p.prompt}`.toLowerCase().includes(word))
    .sort((a, b) => (sort === 'title' ? a.title.localeCompare(b.title, 'zh-CN') : String(b[sort]).localeCompare(String(a[sort]))));
  const chosen = picked.filter((id) => shown.some((p) => p.id === id));
  const toggle = (id: string) => setPicked((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));
  const change = (v: boolean) => (setGrid(v), window.localStorage.setItem(VIEW_KEY, v ? 'grid' : 'list'));
  const press = (e: React.MouseEvent, p: ProjectRecord) => (e.ctrlKey || e.metaKey || e.shiftKey || chosen.length || inTrash ? toggle(p.id) : actions.open(p));
  const act = (work: () => Promise<unknown>) => void actions.attempt(work).then(() => setPicked([]));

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
    <button type="button" role="checkbox" aria-checked={chosen.includes(p.id)} aria-label={`选中《${p.title}》`} onClick={(e) => (e.stopPropagation(), toggle(p.id))} className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${chosen.includes(p.id) ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-white/70 bg-black/40 text-transparent opacity-0 focus-visible:opacity-100 group-hover:opacity-100'}`}>
      <Check className="h-3.5 w-3.5" />
    </button>
  );

  return (
    <AppShell>
      <div className="mx-auto max-w-[1680px] space-y-6 px-8 py-7">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="mr-3 text-[24px] font-semibold text-[var(--text)]">项目</h1>
          {SHOWS.map(([id, label]) => (
            <button key={id} type="button" data-testid={`show-${id}`} aria-pressed={show === id} onClick={() => (setShow(id), setPicked([]))} className={PILL}>
              {label}
              {id === 'trash' && trashed.length > 0 && <span className="text-[var(--muted)]">{trashed.length}</span>}
            </button>
          ))}
          <label className="relative ml-auto w-[240px]">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted-dim)]" />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="在项目里找" placeholder="在项目里找" className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-10 pr-4 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
          </label>
          <Choice label="排序" value={SORTS.find(([id]) => id === sort)![1]}>
            {(close) => SORTS.map(([id, label]) => <Option key={id} on={sort === id} onClick={() => (setSort(id), close())}>{label}</Option>)}
          </Choice>
          <div className="flex rounded-full border border-[var(--border)] p-0.5">
            {([[true, '网格', LayoutGrid], [false, '列表', List]] as const).map(([v, label, Icon]) => (
              <button key={label} type="button" aria-label={label} title={label} aria-pressed={grid === v} onClick={() => change(v)} className="rounded-full p-1.5 text-[var(--muted)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--text)]">
                <Icon className="h-4 w-4" />
              </button>
            ))}
          </div>
          <button type="button" onClick={() => navigate('/floor')} className={PILL}>
            <Clapperboard className="h-3.5 w-3.5" />
            制作现场
          </button>
          <button type="button" onClick={() => navigate('/')} className={PRIMARY}>
            <Plus className="h-4 w-4" />
            新建项目
          </button>
        </div>

        {!inTrash && (
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="mr-1 text-[var(--muted)]">系列</span>
            <button type="button" aria-pressed={!group} onClick={() => setGroup('')} className={PILL}>
              不限
            </button>
            {series.map((s) => (
              <span key={s.id} className="group/series relative">
                <button type="button" aria-pressed={group === s.id} onClick={() => setGroup(s.id)} className={PILL}>
                  {s.title}
                  <span className="text-[var(--muted)]">{projects.filter((p) => p.series_id === s.id).length}</span>
                </button>
                {group === s.id && (
                  <button type="button" aria-label={`拆掉系列“${s.title}”`} title="拆掉这个系列，里面的片子都留着" onClick={() => (setGroup(''), act(() => narralumeApi.deleteSeries(s.id)))} className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--muted)] hover:text-[var(--error)]">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </span>
            ))}
            {naming ? (
              <input
                autoFocus
                aria-label="系列的名字"
                placeholder="系列的名字，回车建好"
                onKeyDown={(e) => {
                  const title = e.currentTarget.value.trim();
                  if (e.key === 'Escape') setNaming(false);
                  if (e.key === 'Enter' && title) (setNaming(false), act(() => narralumeApi.createSeries({ title, logline: '' })));
                }}
                onBlur={() => setNaming(false)}
                className="w-[200px] rounded-full border border-[var(--accent)] bg-[var(--bg)] px-4 py-1.5 text-[13px]"
              />
            ) : (
              <button type="button" onClick={() => setNaming(true)} className={PILL}>
                <FolderPlus className="h-3.5 w-3.5" />
                新系列
              </button>
            )}
          </div>
        )}

        {shown.length === 0 ? (
          <p className="py-24 text-center text-[14px] text-[var(--muted)]">
            {inTrash ? '回收站是空的。' : word || group || show !== 'all' ? '没有符合的项目。' : <>还没有项目。到 <Link to="/" className="text-[var(--accent)] underline underline-offset-4">首页</Link> 写一句想法，就能开始第一部。</>}
          </p>
        ) : grid ? (
          <ul className="grid grid-cols-2 gap-x-5 gap-y-7 lg:grid-cols-3 2xl:grid-cols-5">
            {shown.map((p) => (
              <RightClick key={p.id} actions={inTrash ? [{ label: '拿回来', icon: RotateCcw, run: () => act(() => narralumeApi.trashProjects([p.id], false)) }] : actions.of(p)}>
                <li data-testid="project-card" onClick={(e) => press(e, p)} className="group cursor-pointer">
                  <div className={`relative overflow-hidden rounded-2xl border ${chosen.includes(p.id) ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)] group-hover:border-[var(--accent)]'}`}>
                    <Frame src={p.cover_url} alt={p.title} className="aspect-video w-full object-cover" />
                    <span className="absolute left-2.5 top-2.5">{mark(p)}</span>
                    {!inTrash && <MoreButton label={`《${p.title}》的操作`} actions={actions.of(p)} className="absolute bottom-2 right-2 bg-black/55 text-white opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100" />}
                  </div>
                  <div className="mt-3">{name(p)}</div>
                  <p className="mt-1 flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
                    <span className={`rounded-md px-2 py-0.5 text-[11.5px] ${projectState(p).done ? 'bg-[#65A983]/20 text-[var(--success)]' : 'bg-[var(--accent-soft)] text-[var(--accent)]'}`}>{projectState(p).done ? '已完成' : '进行中'}</span>
                    {projectState(p).text}
                  </p>
                </li>
              </RightClick>
            ))}
          </ul>
        ) : (
          <ul className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border)]">
            {shown.map((p) => (
              <RightClick key={p.id} actions={inTrash ? [{ label: '拿回来', icon: RotateCcw, run: () => act(() => narralumeApi.trashProjects([p.id], false)) }] : actions.of(p)}>
                <li data-testid="project-card" onClick={(e) => press(e, p)} className="group flex cursor-pointer items-center gap-4 px-4 py-2.5 hover:bg-[var(--surface)]">
                  {mark(p)}
                  <Frame src={p.cover_url} alt="" empty="" className="h-12 w-[84px] shrink-0 rounded-lg object-cover" />
                  <span className="min-w-0 flex-1">{name(p)}</span>
                  <span className="w-[160px] truncate text-[13px] text-[var(--muted)]">{series.find((s) => s.id === p.series_id)?.title}</span>
                  <span className="w-[190px] text-[13px] text-[var(--muted)]">{projectState(p).text}</span>
                  {!inTrash && <MoreButton label={`《${p.title}》的操作`} actions={actions.of(p)} className="text-[var(--muted)] hover:bg-[var(--surface-hover)]" />}
                </li>
              </RightClick>
            ))}
          </ul>
        )}
      </div>

      {chosen.length > 0 && (
        <div role="toolbar" aria-label="批量操作" className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-2 pl-5 pr-2.5 text-[13.5px] text-[var(--text)] shadow-2xl">
          选了 {chosen.length} 个
          <button type="button" onClick={() => setPicked(shown.map((p) => p.id))} className={PILL}>
            全选
          </button>
          {inTrash ? (
            <>
              <button type="button" onClick={() => act(() => narralumeApi.trashProjects(chosen, false))} className={PILL}>
                <RotateCcw className="h-3.5 w-3.5" />
                拿回来
              </button>
              <button type="button" onClick={() => window.confirm(`彻底删掉这 ${chosen.length} 个项目？剧本、分镜、剪辑都找不回来；素材文件还留在“我的素材”。`) && act(() => narralumeApi.purgeProjects(chosen))} className={`${PILL} text-[var(--error)]`}>
                彻底删掉
              </button>
            </>
          ) : (
            <>
              {series.length > 0 && (
                <Choice label="放进系列" value="">
                  {(close) => actions.moves(chosen, true).map((m) => <Option key={m.label} on={false} onClick={() => (m.run(), setPicked([]), close())}>{m.label}</Option>)}
                </Choice>
              )}
              <button type="button" data-testid="trash-chosen" onClick={() => void actions.trash(chosen).then(() => setPicked([]))} className={PILL}>
                <Trash2 className="h-3.5 w-3.5" />
                删除
              </button>
            </>
          )}
          <button type="button" aria-label="不选了" onClick={() => setPicked([])} className="rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--text)]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </AppShell>
  );
};
