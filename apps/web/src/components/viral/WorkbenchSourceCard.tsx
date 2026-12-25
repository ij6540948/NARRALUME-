import React, { useRef } from 'react';
import { Award, Check, FileText, Globe2, Layers, Loader2, Plus, Wand2 } from 'lucide-react';

import { Frame } from '@/components/Frame';
import { StudioSelect } from '@/components/StudioControls';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { ProjectRecord, RecipeLibraryItem, ReferenceVideo, SeriesRecord, SeriesSplitNovelResponse } from '@/lib/types';
import { PILL } from '@/pages/media/ui';
import type { CreationSource, ProductionScope } from './workbenchPresets';

const FIELD =
  'studio-well w-full px-3.5 py-2.5 text-[13.5px] leading-[1.5] text-[var(--text)] placeholder:text-[var(--muted)] transition-colors focus:border-[var(--accent)] focus:outline-none';

const INLINE_ACTION =
  'inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--surface-well)] px-2.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50';

export interface WorkbenchSourceCardProps {
  scope: ProductionScope;
  source: CreationSource;
  isSeriesScope: boolean;
  isReferenceSource: boolean;
  seriesList: SeriesRecord[];
  selectedSeriesId: string;
  onSeriesChange: (id: string) => void;
  newSeriesTitle: string;
  onNewSeriesTitle: (v: string) => void;
  newSeriesLogline: string;
  onNewSeriesLogline: (v: string) => void;
  brief: string;
  onBrief: (v: string) => void;
  novelText: string;
  onNovelText: (v: string) => void;
  maxEpisodes: number;
  onMaxEpisodes: (n: number) => void;
  splitting: boolean;
  splitResult: SeriesSplitNovelResponse | null;
  onSplitNovel: () => void;
  references: ReferenceVideo[];
  selectedRefIds: string[];
  onToggleRef: (id: string) => void;
  recipes: RecipeLibraryItem[];
  selectedRecipeId: string;
  onSelectRecipe: (id: string) => void;
  projects: ProjectRecord[];
  baseProjectId: string;
  onSelectBaseProject: (id: string) => void;
  onSwitchTab?: (tab: string) => void;
  existingEpisodes: ProjectRecord[];
  selectedEpisodeNums: number[];
  onToggleEpisode: (num: number) => void;
  queuedSeriesIds: string[];
  onToggleQueuedSeries: (id: string) => void;
}

/** Dynamic source, novel-split, reference picker, and episode/series-queue inputs. */
export const WorkbenchSourceCard: React.FC<WorkbenchSourceCardProps> = (p) => {
  const fileRef = useRef<HTMLInputElement>(null);
  const seriesOptions = [{ value: '__new__', label: '新建一部剧集' }, ...p.seriesList.map((s) => ({ value: s.id, label: s.title }))];

  return (
    <div className="space-y-5 border-t border-[var(--border-subtle)] pt-5">
      {(p.isSeriesScope || p.source === 'novel_split' || p.source === 'reference_series' || p.source === 'overseas_localize') && (
        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <span className="block text-[12.5px] font-medium text-[var(--muted)]">归属剧集</span>
            <StudioSelect testId="workbench-series-select" ariaLabel="归属剧集" value={p.selectedSeriesId} onValueChange={p.onSeriesChange} options={seriesOptions} className="w-full" />
          </div>
          {p.selectedSeriesId === '__new__' && (
            <label className="block space-y-1.5">
              <span className="block text-[12.5px] font-medium text-[var(--muted)]">新剧集名称</span>
              <input data-testid="workbench-series-title" value={p.newSeriesTitle} onChange={(e) => p.onNewSeriesTitle(e.target.value)} placeholder="例如：雨夜渡口奇谭" className={`${FIELD} h-9 py-1.5`} />
            </label>
          )}
        </div>
      )}

      {p.source === 'novel_split' ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-2 text-[13.5px] font-medium text-[var(--text)]">
              <FileText className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <span>长篇小说原文拆集</span>
            </span>
            <input ref={fileRef} type="file" hidden accept=".txt,.md" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void f.text().then(p.onNovelText); }} />
            <button type="button" onClick={() => fileRef.current?.click()} className={INLINE_ACTION}><Plus className="h-3.5 w-3.5" aria-hidden="true" /><span>导入文本文件</span></button>
          </div>
          <textarea data-testid="workbench-novel-input" rows={5} value={p.novelText} onChange={(e) => p.onNovelText(e.target.value)} placeholder="粘贴带章节标题的小说正文（如：第一章 雾中来客 … 第二章 渡口密信 …），系统将按章节自动拆分并建立分集工程。" className={FIELD} />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
              <span>最多拆出</span>
              <input type="number" min={1} max={200} value={p.maxEpisodes} onChange={(e) => p.onMaxEpisodes(Math.max(1, Number(e.target.value) || 1))} aria-label="最大拆集数量" className="studio-well metric-num h-8 w-20 px-2.5 text-right text-[13px] text-[var(--text)] focus:border-[var(--accent)] focus:outline-none" />
              <span>集</span>
            </label>
            <button type="button" data-testid="workbench-split-novel-btn" disabled={p.splitting || !p.novelText.trim()} onClick={p.onSplitNovel} className={PILL}>
              {p.splitting ? <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" /> : <Wand2 className="h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />}
              <span>{p.splitting ? '正在拆章建集…' : '按章节自动拆分成多集'}</span>
            </button>
          </div>
          {p.splitResult && (
            <div data-testid="workbench-split-result" className="space-y-2 border-t border-[var(--border-subtle)] pt-3 text-[12.5px]">
              <p className="font-medium text-[var(--success)]">已识别 {p.splitResult.chapter_count} 章（单位：{p.splitResult.chapter_unit || '章节'}），已生成 {p.splitResult.projects.length} 个分集工程</p>
              {p.splitResult.warnings.length > 0 && <p className="text-[var(--warning)]">提示：{p.splitResult.warnings.map(sanitizeVisibleText).join('；')}</p>}
              {p.splitResult.problems.length > 0 && <p className="text-[var(--error)]">异常：{p.splitResult.problems.map(sanitizeVisibleText).join('；')}</p>}
              {p.splitResult.projects.length > 0 && (
                <ul className="flex flex-wrap gap-1.5">
                  {p.splitResult.projects.slice(0, 10).map((ep) => (
                    <li key={ep.project_id} className="rounded-lg bg-[var(--surface-well)] px-2.5 py-1 text-[12px] text-[var(--text)]">第 {ep.episode_number} 集 {ep.title}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3.5">
          <label className="block space-y-1.5">
            <span className="block text-[12.5px] font-medium text-[var(--muted)]">
              {p.source === 'existing_script'
                ? '粘贴已有完整剧本或分场大纲'
                : p.source === 'unfinished_script'
                  ? '粘贴未完成剧本片段与续写方向'
                  : p.source === 'existing_project_recipe'
                    ? '补充本次套用黄金配方或既有工程的创作诉求'
                    : p.isReferenceSource
                      ? '改编目标与原创诉求（保留节奏，换故事与人物）'
                      : '创作梗概、卖点或剧集核心冲突'}
            </span>
            <textarea data-testid="workbench-brief-input" rows={5} value={p.brief} onChange={(e) => p.onBrief(e.target.value)} placeholder="写清楚你想讲的故事、核心反转或品牌卖点；未完成剧本可直接粘贴已有段落与期望走向。" className={FIELD} />
          </label>
          {p.selectedSeriesId === '__new__' && p.isSeriesScope && (
            <label className="block space-y-1.5">
              <span className="block text-[12.5px] font-medium text-[var(--muted)]">剧集核心定位（写入全剧设定档案）</span>
              <input value={p.newSeriesLogline} onChange={(e) => p.onNewSeriesLogline(e.target.value)} placeholder="例如：民国雨夜渡口悬疑短剧，每集 90 秒" className={`${FIELD} h-9 py-1.5`} />
            </label>
          )}
        </div>
      )}

      {p.source === 'existing_project_recipe' && (
        <div data-testid="workbench-recipe-picker" className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)]">
              <Award className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
              <span>选择已有黄金配方或既有工程</span>
            </span>
            {p.onSwitchTab && (
              <button type="button" onClick={() => p.onSwitchTab!('recipes')} className="text-[12.5px] font-medium text-[var(--accent)] hover:underline underline-offset-4">前往黄金配方库</button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <span className="block text-[12px] text-[var(--muted)]">复用黄金配方</span>
              <StudioSelect
                testId="workbench-recipe-select"
                ariaLabel="选择黄金配方"
                value={p.selectedRecipeId || '__none__'}
                onValueChange={(v) => p.onSelectRecipe(v === '__none__' ? '' : v)}
                options={[
                  { value: '__none__', label: p.recipes.length ? '暂不绑定配方' : '暂无已保存配方' },
                  ...p.recipes.map((r) => ({ value: r.recipe_id || r.id || '', label: `${r.status === 'golden' ? '[黄金] ' : ''}${r.title || r.name || (r.recipe_id || '').slice(0, 8)} · v${r.version}` })),
                ]}
                className="w-full"
              />
            </div>
            <div className="space-y-1.5">
              <span className="block text-[12px] text-[var(--muted)]">基于既有工程继续（可选）</span>
              <StudioSelect
                testId="workbench-base-project-select"
                ariaLabel="选择既有工程"
                value={p.baseProjectId || '__none__'}
                onValueChange={(v) => p.onSelectBaseProject(v === '__none__' ? '' : v)}
                options={[{ value: '__none__', label: '新建独立作品' }, ...p.projects.slice(0, 40).map((pr) => ({ value: pr.id, label: pr.title }))]}
                className="w-full"
              />
            </div>
          </div>
        </div>
      )}

      {(p.source === 'reference_series' || p.source === 'overseas_localize') && p.onSwitchTab && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[var(--surface-well)] px-4 py-3 text-[12.5px]">
          <span className="flex items-center gap-2 text-[var(--muted)]">
            {p.source === 'reference_series' ? <Layers className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" /> : <Globe2 className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />}
            <span>{p.source === 'reference_series' ? '整部参考剧建议先在专属解析台批量导入各集，自动汇总全剧风格参考档案。' : '多语种批量配音、全剧术语表注入与双工具盲测可在海外批量译制台一键发起。'}</span>
          </span>
          <button type="button" onClick={() => p.onSwitchTab!(p.source === 'reference_series' ? 'series-ref' : 'overseas')} className="shrink-0 font-medium text-[var(--accent)] hover:underline underline-offset-4">
            {p.source === 'reference_series' ? '打开整部参考剧解析台' : '打开海外批量译制台'}
          </button>
        </div>
      )}

      {p.isReferenceSource && (
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
          <div className="flex items-center justify-between gap-2 text-[12.5px]">
            <span className="font-medium text-[var(--text)]">选择已入库参考作品（已选 {p.selectedRefIds.length} 条）</span>
            <span className="text-[var(--muted)]">{p.source === 'multi_reference' ? '支持多选融合长处' : '点击选取参考来源'}</span>
          </div>
          {p.references.length === 0 ? (
            <p className="text-[12.5px] text-[var(--muted)]">暂无已解析参考片，可先在「爆款雷达与采集」粘贴链接或上传视频。</p>
          ) : (
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {p.references.slice(0, 8).map((ref) => {
                const picked = p.selectedRefIds.includes(ref.id);
                return (
                  <li key={ref.id}>
                    <button type="button" aria-pressed={picked} onClick={() => p.onToggleRef(ref.id)} className={`flex w-full items-center gap-3 rounded-xl border p-2 text-left transition-colors ${picked ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-transparent bg-[var(--surface-well)] hover:bg-[var(--surface-raised)]'}`}>
                      <Frame src={ref.cover ? `/api/v1/assets/${ref.cover}/content` : null} alt={ref.title} empty="" className="h-10 w-16 shrink-0 rounded-lg object-cover" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-medium text-[var(--text)]">{ref.title}</span>
                        <span className="block text-[11.5px] text-[var(--muted)]">{ref.ready ? '拆解完成' : '待拆解'}</span>
                      </span>
                      {picked && <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {p.scope === 'selected_episodes' && p.existingEpisodes.length > 0 && (
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
          <span className="block text-[13px] font-medium text-[var(--text)]">勾选本次拍摄分集（不选默认全剧，已选 {p.selectedEpisodeNums.length} 集）</span>
          <div className="flex flex-wrap gap-1.5">
            {p.existingEpisodes.map((ep) => {
              const num = ep.episode_number || 1;
              return <button key={ep.id} type="button" aria-pressed={p.selectedEpisodeNums.includes(num)} onClick={() => p.onToggleEpisode(num)} className={PILL}>第 {num} 集 {ep.title}</button>;
            })}
          </div>
        </div>
      )}

      {p.scope === 'multi_series_queue' && p.seriesList.length > 0 && (
        <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-4">
          <span className="block text-[13px] font-medium text-[var(--text)]">后续排队剧集（主剧完成后顺序衔接，已选 {p.queuedSeriesIds.length} 部）</span>
          <div className="flex flex-wrap gap-1.5">
            {p.seriesList.filter((s) => s.id !== p.selectedSeriesId).map((s) => (
              <button key={s.id} type="button" aria-pressed={p.queuedSeriesIds.includes(s.id)} onClick={() => p.onToggleQueuedSeries(s.id)} className={PILL}>{s.title}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
