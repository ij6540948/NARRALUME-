import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BookOpen, FolderPlus, Layers, Plus, RefreshCw, Rocket, Sparkles, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { ReferenceAnalysisDepth, SeriesAdaptPlanResponse, SeriesRecord, SeriesRefEpisodeInput, SeriesReferenceBible, SeriesReferenceItem } from '@/lib/types';
import { PILL, PRIMARY, Spin } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)] focus:outline-none';
const DEPTHS: Array<{ id: ReferenceAnalysisDepth; label: string; hint: string }> = [
  { id: 'full_deep', label: '全量深度逐镜拆解', hint: '默认推荐：逐镜提取景别、运镜、节奏与台词结构' },
  { id: 'standard', label: '标准拆解', hint: '常规切镜与主干情节提炼' },
  { id: 'keyframe_summary', label: '关键帧摘要', hint: '快速抽帧概览整体节奏' },
];
const PERMISSIONS = [
  { value: 'public_reference_abstract_only', label: '公开参考（仅学结构与节奏）' },
  { value: 'authorized_analysis_only', label: '已获分析授权（仅限受控拆解）' },
  { value: 'licensed', label: '已获书面授权参考' },
  { value: 'owned', label: '自有版权剧集' },
];

type EntryMode = 'url' | 'asset' | 'text';
interface DraftEp { key: string; episodeNumber: number; title: string; mode: EntryMode; url: string; assetId: string; text: string; }

const fmtBibleItem = (v: string | Record<string, unknown>): string => {
  if (typeof v === 'string') return sanitizeVisibleText(v);
  const label = v.name ?? v.title ?? v.label ?? v.location ?? v.item ?? v.trait ?? v.role ?? v.summary ?? v.description ?? '';
  const extra = v.detail ?? v.note ?? v.how ?? '';
  const combined = [label, extra].filter(Boolean).map(String).join('：');
  return sanitizeVisibleText(combined || '已登记基准');
};

const fmtPacingNote = (v: string | Record<string, unknown>): string => {
  if (typeof v === 'string') return sanitizeVisibleText(v);
  const ep = typeof v.episode_number === 'number' ? `第 ${v.episode_number} 集` : '';
  const parts: string[] = [];
  if (typeof v.shot_count === 'number') parts.push(`共 ${v.shot_count} 个镜头`);
  if (typeof v.beats_count === 'number') parts.push(`${v.beats_count} 个节奏节拍`);
  if (typeof v.text_excerpt === 'string' && v.text_excerpt.trim()) parts.push(v.text_excerpt.trim());
  if (typeof v.note === 'string' && v.note.trim()) parts.push(v.note.trim());
  if (typeof v.summary === 'string' && v.summary.trim()) parts.push(v.summary.trim());
  if (!parts.length) return fmtBibleItem(v);
  return sanitizeVisibleText([ep, parts.join('，')].filter(Boolean).join('：'));
};

const refStatusBadge = (item: SeriesReferenceItem): { label: string; cls: string } => {
  const st = item.status ?? (item.ready ? 'done' : item.can_analyze === false ? 'restricted' : item.analysis_job_id || item.job_id ? 'analyzing' : 'pending');
  switch (st) {
    case 'done':
      return { label: '已拆解', cls: 'bg-[var(--badge-done-bg)] text-[var(--badge-done-fg)]' };
    case 'analyzing':
      return { label: '拆解中', cls: 'bg-[var(--badge-active-bg)] text-[var(--badge-active-fg)]' };
    case 'restricted':
      return { label: '仅登记（授权限制）', cls: 'bg-[var(--surface-raised)] text-[var(--warning)]' };
    case 'pending':
    default:
      return { label: '待拆解', cls: 'bg-[var(--surface-raised)] text-[var(--muted)]' };
  }
};

const renderBibleList = (bible: SeriesReferenceBible | undefined, key: 'characters' | 'scenes' | 'props' | 'style_benchmarks') => {
  const list = bible?.[key];
  if (Array.isArray(list) && list.length > 0) return list.map(fmtBibleItem);
  if (key === 'style_benchmarks' && bible?.style) {
    return [typeof bible.style === 'string' ? sanitizeVisibleText(bible.style) : fmtBibleItem(bible.style)];
  }
  return [];
};

/** Full-series reference batch import (default full_deep) and merged cross-episode reference bible. */
export const SeriesRefImportPanel: React.FC = () => {
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { backendOnline, setToast } = useStudioStore();
  const seriesList = useQuery({ queryKey: ['series'], queryFn: narralumeApi.listSeries, enabled: backendOnline }).data?.items ?? [];
  const viralOpts = useQuery({ queryKey: ['viral-options'], queryFn: narralumeApi.viralOptions, enabled: backendOnline, staleTime: Infinity }).data;
  const videoAssets = (useQuery({ queryKey: ['assets', 'series-ref'], queryFn: () => narralumeApi.listAssets(), enabled: backendOnline }).data?.items ?? []).filter((a) => a.mime.startsWith('video/'));

  const [seriesId, setSeriesId] = useState('');
  const [quickTitle, setQuickTitle] = useState('');
  const [adaptGenre, setAdaptGenre] = useState('__auto__');
  const [worldPremise, setWorldPremise] = useState('');
  const [adaptPlan, setAdaptPlan] = useState<SeriesAdaptPlanResponse | null>(null);
  const activeSeriesId = seriesId && seriesList.some((s) => s.id === seriesId) ? seriesId : seriesList[0]?.id ?? '';
  useEffect(() => { if (!seriesId && seriesList[0]?.id) setSeriesId(seriesList[0].id); }, [seriesId, seriesList]);
  useEffect(() => { setAdaptPlan(null); }, [activeSeriesId]);

  const genreOptions = useMemo(
    () => [
      { value: '__auto__', label: '跟随新世界观自动定题材' },
      ...(viralOpts?.adaptation_genres ?? []).map((g) => (typeof g === 'string' ? { value: g, label: g } : { value: g.id, label: g.name })),
    ],
    [viralOpts?.adaptation_genres],
  );

  const adaptPlanMut = useMutation({
    mutationFn: () => {
      if (!activeSeriesId) throw new Error('请先选择或新建一部归属剧集');
      return narralumeApi.createSeriesAdaptPlan(activeSeriesId, {
        ...(adaptGenre !== '__auto__' ? { target_genre: adaptGenre } : {}),
        ...(worldPremise.trim() ? { request: worldPremise.trim(), new_world_premise: worldPremise.trim() } : {}),
      });
    },
    onSuccess: (res) => {
      setAdaptPlan(res);
      toast('已生成全剧跨集改编蓝图，可直接带入开工台连拍');
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const [permission, setPermission] = useState('public_reference_abstract_only');
  const [proofHash, setProofHash] = useState('');
  const [depth, setDepth] = useState<ReferenceAnalysisDepth>('full_deep');
  const [rows, setRows] = useState<DraftEp[]>([
    { key: 'ep-1', episodeNumber: 1, title: '第 1 集参考', mode: 'url', url: '', assetId: '', text: '' },
    { key: 'ep-2', episodeNumber: 2, title: '第 2 集参考', mode: 'url', url: '', assetId: '', text: '' },
  ]);

  const refsQuery = useQuery({
    queryKey: ['series-references', activeSeriesId],
    queryFn: () => narralumeApi.getSeriesReferences(activeSeriesId),
    enabled: backendOnline && Boolean(activeSeriesId),
    retry: false,
  });

  const buildReadyEpisodes = (): SeriesRefEpisodeInput[] =>
    rows
      .map((r) => ({
        episode_number: r.episodeNumber,
        title: r.title.trim() || `第 ${r.episodeNumber} 集`,
        ...(r.mode === 'url' && r.url.trim() ? { url: r.url.trim() } : {}),
        ...(r.mode === 'asset' && r.assetId ? { asset_id: r.assetId } : {}),
        ...(r.mode === 'text' && r.text.trim() ? { text: r.text.trim() } : {}),
      }))
      .filter((e) => e.url || e.asset_id || e.text);

  const quickCreate = useMutation({
    mutationFn: async () => {
      const title = quickTitle.trim() || '新建参考分析剧集';
      const created = await narralumeApi.createSeries({ title, logline: '' });
      const createdId = String(created.id ?? '');
      if (!createdId) throw new Error('未能创建剧集，请稍后重试');
      const createdTitle = String(created.title ?? title);
      return { id: createdId, title: createdTitle };
    },
    onSuccess: async ({ id, title }) => {
      await cache.cancelQueries({ queryKey: ['series'] });
      cache.setQueryData<{ items: SeriesRecord[] }>(['series'], (old) => {
        const prev = old?.items ?? [];
        if (prev.some((s) => s.id === id)) return old;
        return { items: [{ id, title, logline: '' }, ...prev] };
      });
      setSeriesId(id);
      setQuickTitle('');
      await cache.invalidateQueries({ queryKey: ['series'] });

      const readyEpisodes = buildReadyEpisodes();
      if (readyEpisodes.length > 0) {
        try {
          const res = await narralumeApi.importSeriesReferences({
            series_id: id,
            permission,
            ...(proofHash.trim() ? { proof_hash: proofHash.trim() } : {}),
            analysis_depth: depth,
            episodes: readyEpisodes,
          });
          await Promise.all([
            cache.invalidateQueries({ queryKey: ['series-references', id] }),
            cache.invalidateQueries({ queryKey: ['references'] }),
          ]);
          toast(`已新建剧集《${title}》并导入 ${res.imported_count} 集参考开始解析`);
          return;
        } catch (err) {
          setToast(sanitizeVisibleText(err instanceof Error ? err.message : '新建剧集成功，但导入参考失败'));
          return;
        }
      }
      toast(`已新建剧集《${title}》并自动选中，现在可以直接录入分集参考并解析`);
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const submit = useMutation({
    mutationFn: () => {
      if (!activeSeriesId) throw new Error('请先在上方快速新建或选择一部归属剧集');
      const episodes = buildReadyEpisodes();
      if (!episodes.length) throw new Error('请至少填写一集参考链接、已上传视频或剧本正文');
      return narralumeApi.importSeriesReferences({
        series_id: activeSeriesId,
        permission,
        ...(proofHash.trim() ? { proof_hash: proofHash.trim() } : {}),
        analysis_depth: depth,
        episodes,
      });
    },
    onSuccess: async (res) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['series-references', activeSeriesId] }),
        cache.invalidateQueries({ queryKey: ['references'] }),
      ]);
      const skipped = Number(res.skipped_analysis_count ?? 0);
      if (skipped > 0) {
        const eps = (res.skipped_analysis_reasons ?? []).map((r) => `第 ${r.episode_number} 集`).join('、');
        toast(`已导入 ${res.imported_count} 集参考，其中 ${skipped} 集因授权限制仅登记未拆解${eps ? `（${eps}）` : ''}`);
      } else {
        toast(`已批量导入 ${res.imported_count} 集参考并融合跨集参考圣经`);
      }
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const updateRow = (key: string, patch: Partial<DraftEp>) => setRows((cur) => cur.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  const addRow = () => setRows((cur) => [...cur, { key: `ep-${Date.now()}-${cur.length}`, episodeNumber: (cur.at(-1)?.episodeNumber ?? 0) + 1, title: `第 ${(cur.at(-1)?.episodeNumber ?? 0) + 1} 集参考`, mode: 'url', url: '', assetId: '', text: '' }]);
  const bible = refsQuery.data?.reference_bible;
  const importedRefs = refsQuery.data?.references ?? [];
  const pacingNotes = Array.isArray(bible?.pacing_notes) ? bible.pacing_notes.map(fmtPacingNote) : [];

  return (
    <div data-testid="series-ref-import-panel" className="grid grid-cols-1 gap-6 pb-14 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
      <section className="surface-card space-y-5 p-5">
        <header className="space-y-1">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]"><BookOpen className="h-4 w-4 text-[var(--accent)]" />整部参考剧批量解析与跨集基准</h2>
          <p className="text-[12.5px] text-[var(--muted)]">批量导入多集参考片或剧本，默认执行全量深度逐镜拆解，自动沉淀跨集人物、场景、道具与风格圣经。</p>
        </header>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <span className="block text-[12px] text-[var(--muted)]">归属目标剧集</span>
            <StudioSelect testId="series-ref-series-select" ariaLabel="归属目标剧集" value={activeSeriesId || '__empty__'} onValueChange={(v) => v !== '__empty__' && setSeriesId(v)} options={seriesList.length ? seriesList.map((s) => ({ value: s.id, label: s.title })) : [{ value: '__empty__', label: '暂无剧集（请在下方快速新建）' }]} className="w-full" />
          </div>
          <div className="space-y-1.5">
            <span className="block text-[12px] text-[var(--muted)]">参考授权级别</span>
            <StudioSelect testId="series-ref-permission-select" ariaLabel="参考授权级别" value={permission} onValueChange={setPermission} options={PERMISSIONS} className="w-full" />
          </div>
        </div>

        <div
          data-testid="series-ref-quick-create"
          className={`space-y-2 rounded-xl border p-3.5 ${
            seriesList.length === 0
              ? 'border-[var(--accent)]/55 bg-[var(--accent-soft)]/35'
              : 'border-[var(--border-subtle)] bg-[var(--bg)]'
          }`}
        >
          {seriesList.length === 0 && (
            <p className="text-[12.5px] font-medium text-[var(--text)]">
              当前还没有归属剧集，原地输入剧名即可新建并自动选中，无需切换页面。
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <input
              data-testid="series-ref-quick-title"
              value={quickTitle}
              onChange={(e) => setQuickTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (!quickCreate.isPending) quickCreate.mutate();
                }
              }}
              aria-label="快速新建剧集名称"
              placeholder={seriesList.length === 0 ? '输入新剧名（留空默认：新建参考分析剧集）' : '或直接输入新剧名，原地快速新建一部剧集'}
              className={`${FIELD} min-w-[200px] flex-1`}
            />
            <button
              type="button"
              data-testid="series-ref-quick-create-btn"
              disabled={quickCreate.isPending}
              onClick={() => quickCreate.mutate()}
              className={`${seriesList.length === 0 ? PRIMARY : PILL} shrink-0`}
            >
              {quickCreate.isPending ? <Spin /> : <FolderPlus className="h-3.5 w-3.5" />}
              <span>{quickCreate.isPending ? '正在新建…' : '快速新建一部剧集并解析'}</span>
            </button>
          </div>
        </div>

        <label className="block space-y-1.5">
          <span className="block text-[12px] text-[var(--muted)]">授权证明摘要指纹（可选，便于审计留痕）</span>
          <input data-testid="series-ref-proof-hash" value={proofHash} onChange={(e) => setProofHash(e.target.value)} placeholder="留空或粘贴书面授权凭证校验摘要" className={FIELD} />
        </label>

        <div className="space-y-2">
          <span className="block text-[12.5px] font-medium text-[var(--text)]">逐镜解析深度</span>
          <div role="group" aria-label="逐镜解析深度" className="flex flex-wrap gap-2">
            {DEPTHS.map((d) => (
              <button key={d.id} type="button" data-testid={`series-ref-depth-${d.id}`} aria-pressed={depth === d.id} onClick={() => setDepth(d.id)} className={PILL}>{d.label}</button>
            ))}
          </div>
          <p className="text-[12px] text-[var(--muted)]">{DEPTHS.find((d) => d.id === depth)?.hint}</p>
        </div>

        <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-[var(--text)]">分集参考清单（已添 {rows.length} 集）</span>
            <button type="button" data-testid="series-ref-add-row" onClick={addRow} className={PILL}><Plus className="h-3.5 w-3.5" />添加一集</button>
          </div>
          <ul className="space-y-2.5">
            {rows.map((r) => (
              <li key={r.key} className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <input type="number" min={1} value={r.episodeNumber} onChange={(e) => updateRow(r.key, { episodeNumber: Math.max(1, Number(e.target.value) || 1) })} aria-label="分集编号" className="metric-num h-8 w-16 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 text-right text-[12.5px]" />
                  <input value={r.title} onChange={(e) => updateRow(r.key, { title: e.target.value })} aria-label="分集标题" placeholder="分集标题" className={`${FIELD} min-w-[140px] flex-1 py-1.5`} />
                  <div role="group" aria-label="录入方式" className="flex gap-1">
                    {([['url', '链接'], ['asset', '素材库'], ['text', '剧本']] as const).map(([m, lbl]) => (
                      <button key={m} type="button" aria-pressed={r.mode === m} onClick={() => updateRow(r.key, { mode: m })} className={PILL}>{lbl}</button>
                    ))}
                  </div>
                  {rows.length > 1 && <button type="button" aria-label="移除该集" onClick={() => setRows((cur) => cur.filter((x) => x.key !== r.key))} className="rounded-full p-1.5 text-[var(--muted)] hover:text-[var(--error)]"><Trash2 className="h-3.5 w-3.5" /></button>}
                </div>
                {r.mode === 'url' && <input value={r.url} onChange={(e) => updateRow(r.key, { url: e.target.value })} placeholder="粘贴该集参考视频链接" className={FIELD} />}
                {r.mode === 'asset' && <StudioSelect ariaLabel="选择已上传视频素材" value={r.assetId || '__none__'} onValueChange={(v) => updateRow(r.key, { assetId: v === '__none__' ? '' : v })} options={[{ value: '__none__', label: videoAssets.length ? '选择素材库视频' : '素材库暂无视频' }, ...videoAssets.slice(0, 40).map((a) => ({ value: a.id, label: a.original_name }))]} className="w-full" />}
                {r.mode === 'text' && <textarea rows={2} value={r.text} onChange={(e) => updateRow(r.key, { text: e.target.value })} placeholder="粘贴该集参考剧本或分场梗概" className={FIELD} />}
              </li>
            ))}
          </ul>
          <div className="flex justify-end pt-1">
            <button type="button" data-testid="series-ref-submit" disabled={submit.isPending || !activeSeriesId} onClick={() => submit.mutate()} className={PRIMARY}>
              {submit.isPending ? <Spin /> : <Sparkles className="h-4 w-4" />}
              <span>{submit.isPending ? '正在导入并解析…' : '启动批量解析并融合基准'}</span>
            </button>
          </div>
        </div>
      </section>

      <aside className="space-y-5">
        <section data-testid="series-ref-bible-card" className="surface-card space-y-3.5 p-5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]"><Layers className="h-4 w-4 text-[var(--accent)]" />跨集融合参考圣经</h3>
              {typeof bible?.episode_count === 'number' && (
                <span data-testid="series-ref-episode-count" className="metric-num rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11.5px] text-[var(--muted)]">
                  已覆盖 {bible.episode_count} 集
                </span>
              )}
            </div>
            <button type="button" onClick={() => void refsQuery.refetch()} className={PILL}><RefreshCw className={`h-3.5 w-3.5 ${refsQuery.isFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} />刷新</button>
          </div>
          {bible?.summary && <p className="rounded-xl bg-[var(--bg)] px-3.5 py-2.5 text-[12.5px] leading-relaxed text-[var(--muted)]">{sanitizeVisibleText(bible.summary)}</p>}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {([['characters', '角色基准'], ['scenes', '场景基准'], ['props', '道具基准'], ['style_benchmarks', '风格与节奏基准']] as const).map(([key, title]) => {
              const items = renderBibleList(bible, key);
              return (
                <div key={key} className="space-y-1.5 rounded-xl bg-[var(--bg)] p-3">
                  <span className="text-[12px] font-medium text-[var(--muted)]">{title}（{items.length}）</span>
                  {items.length ? <ul className="space-y-1 text-[12.5px] text-[var(--text)]">{items.slice(0, 6).map((txt, i) => <li key={i} className="truncate">{txt}</li>)}</ul> : <p className="text-[12px] text-[var(--muted-dim)]">导入解析后自动汇总</p>}
                </div>
              );
            })}
          </div>
          {pacingNotes.length > 0 && (
            <div data-testid="series-ref-pacing-notes" className="space-y-1.5 rounded-xl bg-[var(--bg)] p-3">
              <span className="text-[12px] font-medium text-[var(--muted)]">节奏说明（{pacingNotes.length}）</span>
              <ul className="space-y-1 text-[12.5px] text-[var(--text)]">
                {pacingNotes.slice(0, 6).map((txt, i) => <li key={i} className="truncate">{txt}</li>)}
              </ul>
            </div>
          )}
        </section>

        <section data-testid="series-ref-adapt-plan-card" className="surface-card space-y-3.5 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text)]"><Sparkles className="h-4 w-4 text-[var(--accent)]" />全剧跨集深度改编蓝图</h3>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">保留参考剧跨集节奏骨架，一键重造全新世界观、主角团与逐集改编卡。</p>
            </div>
            {activeSeriesId && (
              <button type="button" data-testid="series-ref-jump-launch-btn" onClick={() => navigate(`/viral?tab=launch&series=${encodeURIComponent(activeSeriesId)}`)} className={PILL}>
                <Rocket className="h-3.5 w-3.5 text-[var(--accent)]" />前往开工台
              </button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <StudioSelect testId="series-ref-adapt-genre" ariaLabel="全剧移植目标题材" value={adaptGenre} onValueChange={setAdaptGenre} options={genreOptions} className="w-full" />
            <input data-testid="series-ref-adapt-premise" value={worldPremise} onChange={(e) => setWorldPremise(e.target.value)} aria-label="新世界观前提" placeholder="新世界观前提（可选，如：明代海运押镖商战）" className={`${FIELD} py-1.5`} />
          </div>
          <div className="flex justify-end">
            <button type="button" data-testid="series-ref-adapt-plan-btn" disabled={adaptPlanMut.isPending || !activeSeriesId} onClick={() => adaptPlanMut.mutate()} className={PRIMARY}>
              {adaptPlanMut.isPending ? <Spin /> : <Sparkles className="h-4 w-4" />}
              <span>{adaptPlanMut.isPending ? '正在重造全剧蓝图…' : '生成全剧跨集改编蓝图'}</span>
            </button>
          </div>
          {adaptPlan && (() => {
            const ab = adaptPlan.adapted_series_bible;
            const dna = adaptPlan.series_dna;
            const worldText = [
              ab?.world_premise,
              typeof ab?.series_engine === 'string' ? ab.series_engine : ab?.series_engine ? fmtBibleItem(ab.series_engine) : '',
              typeof adaptPlan.new_world === 'string' ? adaptPlan.new_world : adaptPlan.new_world ? fmtBibleItem(adaptPlan.new_world) : '',
              adaptPlan.world_premise,
              adaptPlan.story_core,
              adaptPlan.logline,
              adaptPlan.world_rules,
              adaptPlan.summary,
              dna?.core_hook_formula && `核心钩子公式：${dna.core_hook_formula}`,
            ].filter(Boolean).map((x) => sanitizeVisibleText(String(x))).join('；');
            const rawCast = ab?.core_characters?.length ? ab.core_characters : adaptPlan.core_cast?.length ? adaptPlan.core_cast : adaptPlan.characters ?? [];
            const eps = ab?.episode_cards?.length ? ab.episode_cards : adaptPlan.episodes?.length ? adaptPlan.episodes : adaptPlan.episode_plans ?? [];
            return (
              <div data-testid="series-ref-adapt-plan-result" className="space-y-3 border-t border-[var(--border-subtle)] pt-3 text-[12.5px]">
                {worldText && (
                  <div className="rounded-xl bg-[var(--bg)] p-3">
                    <span className="block text-[11.5px] font-medium text-[var(--accent)]">重造全剧新世界观</span>
                    <p className="mt-1 leading-relaxed text-[var(--text)]">{worldText}</p>
                  </div>
                )}
                {rawCast.length > 0 && (
                  <div className="space-y-1.5 rounded-xl bg-[var(--bg)] p-3">
                    <span className="block text-[11.5px] font-medium text-[var(--muted)]">核心主角团（{rawCast.length} 人）</span>
                    <ul className="space-y-1">
                      {rawCast.slice(0, 6).map((item, idx) => {
                        if (typeof item === 'string') return <li key={idx} className="text-[var(--text)]">{sanitizeVisibleText(item)}</li>;
                        const c = item as Record<string, unknown>;
                        const desc = [c.motivation, c.desire, c.flaw, c.arc, c.relationship].filter(Boolean).map((x) => sanitizeVisibleText(String(x))).join('；');
                        return (
                          <li key={idx} className="text-[var(--text)]">
                            <strong>{sanitizeVisibleText(String(c.name || c.who || `角色 ${idx + 1}`))}</strong>{c.role ? `（${sanitizeVisibleText(String(c.role))}）` : ''}{desc ? `：${desc}` : ''}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
                {eps.length > 0 && (
                  <div className="space-y-1.5 rounded-xl bg-[var(--bg)] p-3">
                    <span className="block text-[11.5px] font-medium text-[var(--muted)]">分集改编卡（{eps.length} 集）</span>
                    <ul className="space-y-1.5">
                      {eps.slice(0, 8).map((ep) => {
                        const rec = ep as Record<string, unknown>;
                        const mainLine = rec.new_meat || rec.conflict || rec.core_conflict || rec.goal || rec.summary;
                        const tailHook = rec.ending_hook || rec.cliffhanger;
                        return (
                          <li key={ep.episode_number} className="border-b border-[var(--border-subtle)] pb-1.5 last:border-b-0 last:pb-0">
                            <span className="metric-num font-semibold text-[var(--text)]">第 {ep.episode_number} 集{ep.title ? ` ${sanitizeVisibleText(ep.title)}` : ''}</span>
                            <p className="text-[var(--muted)]">{[ep.hook && `钩子：${sanitizeVisibleText(ep.hook)}`, mainLine && `主线：${sanitizeVisibleText(String(mainLine))}`, rec.turn && `转折：${sanitizeVisibleText(String(rec.turn))}`, tailHook && `集尾悬念：${sanitizeVisibleText(String(tailHook))}`].filter(Boolean).join('；')}</p>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </div>
            );
          })()}
        </section>

        <section data-testid="series-ref-list" className="surface-card overflow-hidden">
          <header className="flex items-center justify-between border-b border-[var(--border-subtle)] px-5 py-3">
            <h3 className="text-[14.5px] font-semibold text-[var(--text)]">已入库参考分集</h3>
            <span className="metric-num text-[12px] text-[var(--muted)]">共 {importedRefs.length} 集</span>
          </header>
          {importedRefs.length === 0 ? (
            <p className="px-5 py-8 text-center text-[12.5px] text-[var(--muted)]">该剧集尚无批量导入的参考分集，在左侧录入后即刻开始深度逐镜拆解。</p>
          ) : (
            <ul className="divide-y divide-[var(--border-subtle)]">
              {importedRefs.map((item, idx) => {
                const badge = refStatusBadge(item);
                return (
                  <li key={item.reference_id || item.id || idx} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-[12.5px]">
                    <div className="min-w-0 flex-1">
                      <span className="metric-num mr-2 rounded bg-[var(--surface-raised)] px-1.5 py-0.5 text-[11px] font-semibold">第 {item.episode_number ?? idx + 1} 集</span>
                      <span className="font-medium text-[var(--text)]">{sanitizeVisibleText(item.title || '未命名参考')}</span>
                      {typeof item.shot_count === 'number' && item.shot_count > 0 && <span className="metric-num ml-2 text-[11.5px] text-[var(--muted)]">已拆 {item.shot_count} 镜</span>}
                      {item.summary && <p className="mt-0.5 truncate text-[12px] text-[var(--muted)]">{sanitizeVisibleText(item.summary)}</p>}
                    </div>
                    <span data-testid="series-ref-status-badge" className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.cls}`}>
                      {badge.label}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </aside>
    </div>
  );
};
