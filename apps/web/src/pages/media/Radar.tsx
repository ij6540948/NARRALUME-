import React, { useEffect, useMemo, useRef, useState } from 'react';
import { keepPreviousData, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Bookmark, Camera, Check, EyeOff, Flame, Link2, Play, Plus, RefreshCw, Search, ScrollText, ShieldCheck, Upload, X } from 'lucide-react';

import { Frame } from '@/components/Frame';
import { RadarExtensions } from '@/components/RadarExtensions';
import { StudioSelect, type SelectOption } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { formatRelativeTime } from '@/lib/time';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { ReferenceVideo, TrendCandidate, ViralOptions } from '@/lib/types';
import { Advice } from './Advice';
import { Discussions } from './Discussions';
import { Ranking, SiftBar, sifted, WatchDaily, type Sift } from './Ranking';
import { clock, compact, PILL, PRIMARY, Ring, Spin } from './ui';

export interface StudioSeed {
  references: string[];
  candidate?: TrendCandidate;
  idea?: string;
}

/** 两次观测之间每小时涨多少播放；只看过一次就没有。 */
export function growth(c: TrendCandidate): number | null {
  const seen = c.snapshots.filter((s) => s.metrics.views != null);
  if (seen.length < 2) return null;
  const [first, last] = [seen[0], seen[seen.length - 1]];
  const hours = (Date.parse(last.observed_at) - Date.parse(first.observed_at)) / 3_600_000;
  return hours >= 0.5 ? (last.metrics.views! - first.metrics.views!) / hours : null;
}
const isLink = (text: string) => /^https?:\/\/\S+$/.test(text.trim());
const ago = (iso?: string) => formatRelativeTime(iso, 'updated');

/** 上次没看完、没做完的参考片，接着来。 */
const Continue: React.FC<{ items: ReferenceVideo[]; onOpen: (seed: StudioSeed) => void }> = ({ items, onOpen }) => (
  <section aria-label="继续上次的" className="space-y-3">
    <h2 className="text-[15px] font-semibold text-[var(--text)]">继续上次的</h2>
    <ul className="flex gap-3.5 overflow-x-auto pb-1">
      {items.slice(0, 12).map((r) => {
        const working = r.job && !JOB_ENDED.includes(r.job.state);
        return (
          <li key={r.id} className="w-[220px] shrink-0">
            <button type="button" data-testid="continue-reference" onClick={() => onOpen({ references: [r.id] })} className="group block w-full text-left">
              <span className="relative block overflow-hidden rounded-xl border border-[var(--border-subtle)] group-hover:border-[var(--accent)]">
                <Frame src={r.cover ? `/api/v1/assets/${r.cover}/content` : null} alt={r.title} empty={working ? '' : r.text ? '文字稿' : r.ready ? '' : '没有拆完，点开重来'} className="aspect-video w-full object-cover" />
                {working && (
                  <span className="absolute inset-0 flex items-center justify-center bg-black/45">
                    <Ring value={r.job!.progress === null ? null : Math.round(r.job!.progress * 100)} label="拆解进度" />
                  </span>
                )}
              </span>
              <span className="mt-2 block truncate text-[12.5px] text-[var(--text)]">{r.title}</span>
            </button>
          </li>
        );
      })}
    </ul>
  </section>
);

/** 各平台热榜：一块一个平台，点一条就能拿来做片。 */
const HotBoards: React.FC<{ onOpen: (seed: StudioSeed) => void; refreshing: boolean; onRefresh: () => void }> = ({ onOpen, refreshing, onRefresh }) => {
  const { data } = useQuery({ queryKey: ['trends', 'hot'], queryFn: () => narralumeApi.listTrends({ cohort: 'hot_topics', limit: '500' }) });
  const [open, setOpen] = useState('');
  const boards = useMemo(() => {
    const by = new Map<string, TrendCandidate[]>();
    for (const c of data?.items ?? []) by.set(c.platform, [...(by.get(c.platform) ?? []), c]);
    return [...by].map(([name, rows]) => ({ name, rows: [...rows].sort((a, b) => (a.metrics.rank ?? 999) - (b.metrics.rank ?? 999)) }));
  }, [data]);
  const newest = data?.items.reduce((m, c) => (c.observed_at > m ? c.observed_at : m), '');
  const shown = open ? boards.filter((b) => b.name === open) : boards.slice(0, 4);
  return (
    <section aria-label="大家在看什么" className="space-y-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-[var(--text)]">
          大家在看什么 <span className="ml-2 text-[12.5px] font-normal text-[var(--muted)]">{ago(newest)}</span>
        </h2>
        <button type="button" data-testid="hot-refresh" disabled={refreshing} onClick={onRefresh} className={PILL}>
          {refreshing ? <Spin className="h-3.5 w-3.5" /> : <RefreshCw className="h-3.5 w-3.5" />}
          {refreshing ? '正在更新' : '更新热榜'}
        </button>
      </div>
      {boards.length > 0 && (
        <div className="flex gap-2 overflow-x-auto pb-1">
          <button type="button" aria-pressed={!open} onClick={() => setOpen('')} className={PILL}>
            全部
          </button>
          {boards.map((b) => (
            <button key={b.name} type="button" aria-pressed={open === b.name} onClick={() => setOpen(b.name)} className={PILL}>
              {b.name}
            </button>
          ))}
        </div>
      )}
      <div className={open ? '' : 'grid grid-cols-1 gap-x-8 gap-y-6 md:grid-cols-2 xl:grid-cols-4'}>
        {shown.map((b) => (
          <div key={b.name} className="min-w-0">
            {!open && <h3 className="mb-1.5 text-[13px] text-[var(--muted)]">{b.name}</h3>}
            <ol className={open ? 'grid grid-cols-1 gap-x-10 md:grid-cols-2' : ''}>
              {b.rows.slice(0, open ? 60 : 6).map((c, i) => (
                <li key={c.id} className="group flex items-center gap-3 border-b border-[var(--border-subtle)] py-2">
                  <span className={`timecode w-5 shrink-0 text-right text-[13px] ${i < 3 ? 'text-[var(--accent)]' : 'text-[var(--muted-dim)]'}`}>{c.metrics.rank ?? i + 1}</span>
                  <a href={c.provenance.source_receipt} target="_blank" rel="noreferrer" title={c.title} className="min-w-0 flex-1 truncate text-[13px] text-[var(--text)] hover:text-[var(--accent)]">
                    {c.title}
                  </a>
                  <button type="button" onClick={() => onOpen({ references: [], idea: c.title })} className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[12px] text-[var(--text)] opacity-0 focus-visible:opacity-100 group-hover:opacity-100">
                    拿来做片
                  </button>
                </li>
              ))}
            </ol>
          </div>
        ))}
      </div>
      {data && boards.length === 0 && !refreshing && <p className="py-6 text-[13.5px] text-[var(--muted)]">点“更新热榜”，抖音、快手、微博、B 站和海外的热点会一起取回来。</p>}
    </section>
  );
};

/** 这条数据是哪来的、什么时候看到的；来源没说的几栏不写，也不猜。 */
const Whence: React.FC<{ c: TrendCandidate; options: ViralOptions }> = ({ c, options }) => {
  const said = [
    ['面向', options.markets.find((m) => m.id === c.market)?.name ?? c.market],
    ['口播', c.language],
    ['字幕', c.subtitle_language],
    ['作者在', c.creator_region],
    ['观众在', c.audience_region],
  ].filter(([, v]) => v);
  return (
    <p className="mt-1 text-[12px] text-[var(--muted)]">
      {c.platform}，{new Date(c.observed_at).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' })} 看到
      {said.map(([k, v]) => `，${k}${v}`).join('')}
    </p>
  );
};

const SORTS = [
  ['views', '播放最多'],
  ['growth', '涨得最快'],
  ['new', '最近发现'],
] as const;

type ReferenceUploadPerm = 'authorized_analysis_only' | 'licensed' | 'owned';

const REFERENCE_UPLOAD_PERMS: SelectOption[] = [
  { value: 'authorized_analysis_only', label: '仅限分析（默认安全）' },
  { value: 'licensed', label: '已获翻拍授权' },
  { value: 'owned', label: '自有原创' },
];

export const Radar: React.FC<{ options: ViralOptions; onOpen: (seed: StudioSeed) => void }> = ({ options, onOpen }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const file = useRef<HTMLInputElement>(null);
  const search = options.sources.find((s) => s.needs_keyword && !s.asks_ai)!;
  const talk = options.sources.find((s) => s.asks_ai);
  const [sift, setSift] = useState<Sift>({});
  const hot = options.sources.find((s) => !s.needs_keyword);
  const [text, setText] = useState('');
  const [period, setPeriod] = useState(search.windows[1]?.id ?? search.windows[0]?.id ?? '');
  const [topic, setTopic] = useState('');
  const [sort, setSort] = useState<(typeof SORTS)[number][0]>('views');
  const [saved, setSaved] = useState(false);
  const [picks, setPicks] = useState<TrendCandidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [tasks, setTasks] = useState<{ search?: string; hot?: string }>({});
  const [uploadPerm, setUploadPerm] = useState<ReferenceUploadPerm>('authorized_analysis_only');
  const link = isLink(text);

  const references = useQuery({
    queryKey: ['references'],
    queryFn: narralumeApi.listReferences,
    refetchInterval: (q) => (q.state.data?.items.some((r) => r.job && !JOB_ENDED.includes(r.job.state)) ? 2000 : false),
  }).data?.items;
  const list = useInfiniteQuery({
    queryKey: ['trends', 'videos', topic, sort, saved, sift],
    queryFn: ({ pageParam }) => narralumeApi.listTrends({ ...sifted(sift, options), scope: search.id, cohort: topic, sort: sort === 'new' ? '' : 'views', saved: saved ? 'true' : '', cursor: pageParam }),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    placeholderData: keepPreviousData,
  });
  const watch = (id?: string) => ({ queryKey: ['job', id], queryFn: () => narralumeApi.getJob(id!), enabled: Boolean(id), refetchInterval: (q: { state: { data?: { state: string } } }) => (q.state.data && JOB_ENDED.includes(q.state.data.state) ? (false as const) : 1500) });
  const searching = useQuery(watch(tasks.search)).data;
  const heating = useQuery(watch(tasks.hot)).data;
  const done = `${searching?.state}${heating?.state}`;
  useEffect(() => {
    if (done.includes('succeeded')) void cache.invalidateQueries({ queryKey: ['trends'] });
  }, [done, cache]);

  const attempt = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const submit = () =>
    attempt(async () => {
      if (link) {
        const id = await narralumeApi.addReference({ url: text.trim() }, 'public_reference_abstract_only');
        await cache.invalidateQueries({ queryKey: ['references'] });
        setText('');
        onOpen({ references: [id] });
        return;
      }
      const keyword = text.trim();
      const { job_id } = await narralumeApi.collectTrends({ source: search.id, keyword, window: period });
      setTasks((t) => ({ ...t, search: job_id }));
      setTopic(keyword);
      setSaved(false);
    });
  const upload = (f?: File) =>
    f &&
    attempt(async () => {
      const asset = await narralumeApi.uploadAssetFile(f, undefined, { rightsBasis: uploadPerm });
      const id = await narralumeApi.addReference({ asset_id: String(asset.id), title: f.name }, uploadPerm);
      await cache.invalidateQueries({ queryKey: ['references'] });
      onOpen({ references: [id] });
    });
  const [script, setScript] = useState<string | null>(null);
  const addScript = () =>
    attempt(async () => {
      const id = await narralumeApi.addReference({ text: script!.trim() }, 'public_reference_abstract_only');
      await cache.invalidateQueries({ queryKey: ['references'] });
      setScript(null);
      onOpen({ references: [id] });
    });
  const mark = (c: TrendCandidate, action: 'save' | 'exclude') =>
    attempt(async () => {
      await narralumeApi.markTrend(c.id, action);
      await cache.invalidateQueries({ queryKey: ['trends'] });
    });
  const saveSnapshot = (c: TrendCandidate) =>
    attempt(async () => {
      const res = await narralumeApi.createTrendSnapshot({
        candidate_id: c.id,
        observed_at: new Date().toISOString(),
        metrics: c.metrics as Record<string, unknown>,
        source_receipt: c.provenance.source_receipt,
      });
      await cache.invalidateQueries({ queryKey: ['trends'] });
      setToast(res.quality_flags.length ? `已保存趋势快照（提示：${res.quality_flags.join('、')}）` : '已保存趋势快照，稍后可对比播放涨速');
    });
  /** 几条融在一起：先把还没拆的都拆上，再一起进工作室。 */
  const blend = () =>
    attempt(async () => {
      const ids: string[] = [];
      for (const c of picks) {
        const known = references?.find((r) => r.url === c.provenance.source_receipt);
        ids.push(
          known?.id ??
            (await narralumeApi.addReference(
              {
                url: c.provenance.source_receipt,
                title: c.title,
                summary: c.provenance.text || c.provenance.story || c.category || undefined,
                tags: [c.platform, c.category].filter(Boolean),
              },
              'public_reference_abstract_only',
            )),
        );
      }
      await cache.invalidateQueries({ queryKey: ['references'] });
      setPicks([]);
      onOpen({ references: ids });
    });

  const topics = list.data?.pages[0]?.topics ?? [];
  const rows = (list.data?.pages ?? []).flatMap((p) => p.items);
  const items = sort === 'growth' ? [...rows].filter((c) => growth(c) !== null).sort((a, b) => growth(b)! - growth(a)!) : rows;
  const looking = searching && !JOB_ENDED.includes(searching.state);
  const refreshing = Boolean(heating && !JOB_ENDED.includes(heating.state));
  return (
    <div className="space-y-10 pb-24">
      <form
        className="mx-auto max-w-[860px] space-y-3.5 pt-4"
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) void submit();
        }}
      >
        <h1 className="text-center text-[26px] font-semibold text-[var(--text)]">看到好片子，照着做一条你的</h1>
        <div className="flex items-center gap-2 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-2 pl-5 focus-within:border-[var(--accent)]">
          {link ? <Link2 className="h-5 w-5 shrink-0 text-[var(--accent)]" /> : <Search className="h-5 w-5 shrink-0 text-[var(--muted)]" />}
          <input data-testid="radar-input" value={text} onChange={(e) => setText(e.target.value)} aria-label="贴视频链接或写题材" placeholder="贴一条视频链接，或者写个题材看看什么在火" className="min-w-0 flex-1 bg-transparent py-2 text-[15px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
          <input ref={file} type="file" hidden accept="video/*" data-testid="radar-file" onChange={(e) => void upload(e.target.files?.[0])} />
          <button type="button" title="上传本地参考视频（按下方所选权属入库）" aria-label="上传视频" disabled={busy} onClick={() => file.current?.click()} className="flex h-10 w-10 items-center justify-center rounded-xl text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
            <Upload className="h-[18px] w-[18px]" />
          </button>
          <button type="submit" data-testid="radar-go" disabled={busy || !text.trim()} className="btn-iris flex h-10 items-center gap-2 rounded-xl px-5 text-[14px] font-medium text-[var(--on-accent)] disabled:opacity-50">
            {busy ? <Spin /> : <ArrowRight className="h-4 w-4" />}
            {link ? '拆开看看' : '找爆款'}
          </button>
        </div>
        <p data-testid="radar-public-abstract-badge" className="flex items-center justify-center gap-1.5 text-[12px] text-[var(--muted)]">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
          <span>公开爆款仅学结构与节奏，不下载原片像素</span>
        </p>
        {script !== null && (
          <div data-speak className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 focus-within:border-[var(--accent)]">
            <textarea autoFocus data-testid="script-text" rows={8} value={script} onChange={(e) => setScript(e.target.value)} aria-label="剧本或小说原文" placeholder="把剧本、小说章节或者口播稿贴在这里。会拆出它的结构、情绪和手法，再照着改编成你的" className="w-full resize-none bg-transparent text-[14px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
            <div className="flex items-center justify-between gap-3">
              <label className={`${PILL} cursor-pointer`}>
                打开文本文件
                <input type="file" hidden accept=".txt,.md,.srt" onChange={(e) => void e.target.files?.[0]?.text().then(setScript)} />
              </label>
              <button type="button" data-testid="script-go" disabled={busy || !script.trim()} onClick={() => void addScript()} className={PRIMARY}>
                {busy ? <Spin /> : <ArrowRight className="h-4 w-4" />}
                拆剧本
              </button>
            </div>
          </div>
        )}
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button type="button" data-testid="script-open" aria-pressed={script !== null} onClick={() => setScript(script === null ? '' : null)} className={PILL}>
            <ScrollText className="h-3.5 w-3.5" />
            拆一段剧本或小说
          </button>
          {!link &&
            search.windows.map((w) => (
              <button key={w.id} type="button" aria-pressed={period === w.id} onClick={() => setPeriod(w.id)} className={PILL}>
                {w.name}
              </button>
            ))}
          <div className="inline-flex items-center gap-1.5 pl-1">
            <span className="text-[12px] text-[var(--muted)]">参考片权属</span>
            <StudioSelect
              testId="radar-upload-perm"
              ariaLabel="本地参考片上传权属"
              value={uploadPerm}
              onValueChange={(v) => setUploadPerm(v as ReferenceUploadPerm)}
              options={REFERENCE_UPLOAD_PERMS}
              className="min-w-[168px]"
            />
          </div>
        </div>
      </form>

      {references && references.length > 0 && <Continue items={references} onOpen={onOpen} />}

      {hot && <HotBoards onOpen={onOpen} refreshing={refreshing} onRefresh={() => void attempt(async () => setTasks({ ...tasks, hot: (await narralumeApi.collectTrends({ source: hot.id })).job_id }))} />}

      <Advice options={options} onIdea={(idea) => onOpen({ references: [], idea })} />

      {talk && <Discussions source={talk} options={options} onIdea={(idea) => onOpen({ references: [], idea })} />}

      <RadarExtensions />

      <section aria-label="爆款视频" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[15px] font-semibold text-[var(--text)]">{topic ? `“${topic}”里跑出来的` : '爆款视频'}</h2>
          <div className="flex flex-wrap items-center gap-2">
            {SORTS.map(([id, label]) => (
              <button key={id} type="button" aria-pressed={sort === id} onClick={() => setSort(id)} className={PILL}>
                {label}
              </button>
            ))}
            <button type="button" aria-pressed={saved} onClick={() => setSaved(!saved)} className={PILL}>
              <Bookmark className="h-3.5 w-3.5" />
              我收藏的
            </button>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SiftBar options={options} value={sift} onChange={setSift} />
          {topic && <WatchDaily source={search.id} keyword={topic} window={period} />}
        </div>
        {topics.length > 0 && (
          <div className="flex gap-2 overflow-x-auto pb-1">
            <button type="button" aria-pressed={!topic} onClick={() => setTopic('')} className={PILL}>
              全部题材
            </button>
            {topics.map((t) => (
              <button key={t.name} type="button" aria-pressed={topic === t.name} onClick={() => setTopic(t.name)} className={PILL}>
                {t.name} <span className="text-[var(--muted)]">{t.count}</span>
              </button>
            ))}
          </div>
        )}
        {looking && (
          <div role="status" className="flex items-center gap-3 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] px-4 py-3 text-[13.5px] text-[var(--text)]">
            <Spin /> 正在找“{topic}”里播放最多的视频，找到就会出现在下面。
            <button type="button" onClick={() => void attempt(async () => void (await narralumeApi.cancelJob(searching.id)))} className={`${PILL} ml-auto`}>
              停下
            </button>
          </div>
        )}
        {searching?.state === 'failed' && (
          <p role="alert" className="rounded-xl border border-[var(--border)] px-4 py-3 text-[13px] text-[var(--text)]">
            这次没有找成：{searching.wait_reason}
          </p>
        )}
        <ul data-testid="radar-wall" className="grid grid-cols-1 gap-x-5 gap-y-7 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
          {looking && items.length === 0 && Array.from({ length: 8 }, (_, i) => <li key={i} aria-hidden="true" className="aspect-video animate-pulse rounded-2xl bg-[var(--surface-raised)] motion-reduce:animate-none" />)}
          {items.map((c) => {
            const picked = picks.some((p) => p.id === c.id);
            const up = growth(c);
            return (
              <li key={c.id} className="group min-w-0">
                <div className={`relative overflow-hidden rounded-2xl border ${picked ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]' : 'border-[var(--border-subtle)] group-hover:border-[var(--accent)]'}`}>
                  <button type="button" data-testid="radar-card" aria-label={`打开 ${c.title}`} onClick={() => onOpen({ references: references?.filter((r) => r.url === c.provenance.source_receipt).map((r) => r.id).slice(0, 1) ?? [], candidate: c })} className="block w-full">
                    {c.provenance.thumbnail ? <img src={c.provenance.thumbnail} alt="" loading="lazy" referrerPolicy="no-referrer" className="aspect-video w-full object-cover" /> : <span className="block aspect-video w-full bg-[var(--surface-raised)]" />}
                    <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/30">
                      <span className="flex h-14 w-14 items-center justify-center rounded-full bg-black/55 text-white opacity-0 group-hover:opacity-100">
                        <Play className="ml-0.5 h-6 w-6" />
                      </span>
                    </span>
                    <span className="timecode absolute bottom-2 right-2 rounded-md bg-black/70 px-1.5 text-[11.5px] text-white">{clock(c.provenance.seconds)}</span>
                  </button>
                  <div className={`absolute right-2 top-2 flex gap-1.5 ${picked ? '' : 'opacity-0 focus-within:opacity-100 group-hover:opacity-100'}`}>
                    <button type="button" title={picked ? '不放进来了' : '和别的一起参考'} aria-label={`一起参考 ${c.title}`} aria-pressed={picked} onClick={() => setPicks(picked ? picks.filter((p) => p.id !== c.id) : [...picks, c])} className={`flex h-8 w-8 items-center justify-center rounded-full ${picked ? 'bg-[var(--accent)] text-[var(--on-accent)]' : 'bg-black/60 text-white'}`}>
                      {picked ? <Check className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                    </button>
                    <button type="button" title="收藏" aria-label={`收藏 ${c.title}`} aria-pressed={c.disposition === 'saved'} onClick={() => void mark(c, 'save')} className={`flex h-8 w-8 items-center justify-center rounded-full ${c.disposition === 'saved' ? 'bg-[var(--accent)] text-[var(--on-accent)]' : 'bg-black/60 text-white'}`}>
                      <Bookmark className="h-4 w-4" />
                    </button>
                    <button type="button" data-testid="radar-save-snapshot" title="保存趋势快照" aria-label={`保存趋势快照 ${c.title}`} onClick={() => void saveSnapshot(c)} className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-[var(--accent)] hover:text-[var(--on-accent)]">
                      <Camera className="h-4 w-4" />
                    </button>
                    <button type="button" title="不再显示" aria-label={`不再显示 ${c.title}`} onClick={() => void mark(c, 'exclude')} className="flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white">
                      <EyeOff className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <h3 className="mt-3 line-clamp-2 text-[14px] leading-snug text-[var(--text)]">{c.title}</h3>
                <p className="mt-1.5 flex flex-wrap items-baseline gap-x-3 text-[12.5px] text-[var(--muted)]">
                  <span className="text-[15px] font-semibold text-[var(--text)]">{c.metrics.views == null ? '没有公开播放量' : `${compact(c.metrics.views)} 播放`}</span>
                  {up !== null && (
                    <span className="flex items-center gap-1 text-[var(--accent)]">
                      <Flame className="h-3.5 w-3.5" />
                      每小时涨 {compact(up)}
                    </span>
                  )}
                  <span className="truncate">{c.provenance.author}</span>
                </p>
                <Whence c={c} options={options} />
              </li>
            );
          })}
        </ul>
        {list.data && items.length === 0 && !looking && (
          <p className="py-10 text-center text-[14px] text-[var(--muted)]">{saved ? '还没有收藏。看到喜欢的点一下书签。' : sort === 'growth' && rows.length ? '同一批视频至少隔半小时再找一次，才算得出涨得多快。' : '在上面写个题材，比如“宠物”“开箱”“短剧”，播放最多的会排在这里。'}</p>
        )}
        {list.hasNextPage && (
          <button type="button" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()} className={`${PILL} mx-auto`}>
            {list.isFetchingNextPage && <Spin className="h-3.5 w-3.5" />}
            再看一些
          </button>
        )}
      </section>

      <Ranking options={options} />

      {picks.length > 0 && (
        <div data-testid="blend-bar" className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-4 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-2 pl-3 pr-2 shadow-2xl">
          <span className="flex -space-x-3">
            {picks.map((p) => (
              <img key={p.id} src={p.provenance.thumbnail ?? ''} alt={p.title} referrerPolicy="no-referrer" className="h-9 w-14 rounded-lg border-2 border-[var(--surface-raised)] object-cover" />
            ))}
          </span>
          <button type="button" disabled={busy} onClick={() => void blend()} className={PRIMARY}>
            {busy && <Spin />}
            {picks.length > 1 ? `把这 ${picks.length} 条的长处融成一条` : '照这条做我的'}
          </button>
          <button type="button" aria-label="都不选了" onClick={() => setPicks([])} className="p-2 text-[var(--muted)] hover:text-[var(--text)]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
    </div>
  );
};
