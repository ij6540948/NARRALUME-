import React from 'react';
import { Award, Check, Compass, Film, Loader2, Play, ShieldCheck, SlidersHorizontal, Users } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Frame } from '@/components/Frame';
import { StudioSelect, StudioSlider, type SelectOption } from '@/components/StudioControls';
import type { CastCard } from '@/lib/types';
import { PRIMARY } from '@/pages/media/ui';
import { SCOPE_ITEMS, SOURCE_ITEMS, STRATEGY_ITEMS, type CreationSource, type ProductionScope, type ProductionStrategy } from './workbenchPresets';

export interface WorkbenchExecutionPreview {
  target: string;
  summary: string;
  detail: string;
}

export interface WorkbenchRecipePreview {
  label: string;
  score: number | null;
  traits: string[];
  constraints: string[];
}

export interface WorkbenchGuardCardProps {
  scope: ProductionScope;
  source: CreationSource;
  strategy: ProductionStrategy;
  isSeriesScope: boolean;
  isReferenceSource: boolean;
  activeRecipeTitle?: string;
  executionPreview?: WorkbenchExecutionPreview;
  recipePreview?: WorkbenchRecipePreview | null;
  aspect: string;
  onAspect: (v: string) => void;
  aspectOptions: SelectOption[];
  durationSeconds: number;
  onDurationSeconds: (n: number) => void;
  pilotGateAfter: number;
  onPilotGateAfter: (n: number) => void;
  budgetCap: number;
  onBudgetCap: (n: number) => void;
  videoWatermark: number;
  onVideoWatermark: (n: number) => void;
  castList: CastCard[];
  characterCount: number;
  selectedCastIds: string[];
  onToggleCast: (id: string) => void;
  launching: boolean;
  onLaunch: () => void;
}

/** Right-side pilot gate, budget cap, queue watermark, shared cast binding, and launch CTA. */
export const WorkbenchGuardCard: React.FC<WorkbenchGuardCardProps> = (p) => {
  const opensMakeStudio = p.source !== 'overseas_localize' && (p.scope === 'batch_variants' || (!p.isSeriesScope && p.isReferenceSource));
  const ctaLabel = p.launching
    ? '正在开工…'
    : p.source === 'overseas_localize'
      ? '前往海外批量译制台'
      : p.scope === 'single_shot' || p.scope === 'single_specialty'
        ? '前往工作台执行单项任务'
        : opensMakeStudio
          ? '进入爆款同款改编台'
          : p.isSeriesScope
            ? '启动整剧连拍并实时监控'
            : p.scope === 'single_clip'
              ? '启动单片段快速制作'
              : '立即启动制作';

  return (
    <aside className="surface-card sticky top-4 min-w-0 divide-y divide-[var(--border-subtle)] overflow-hidden">
      <section className="space-y-4 p-5">
        {p.executionPreview && (
          <div data-testid="workbench-execution-preview" aria-live="polite" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                <Compass className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                <span>开工执行预览</span>
              </span>
              <span className="rounded-md bg-[var(--accent-soft)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--accent)]">
                {p.executionPreview.target}
              </span>
            </div>
            <p className="text-[12.5px] leading-[1.55] text-[var(--muted)]">{p.executionPreview.summary}</p>
            {p.executionPreview.detail && (
              <p className="text-[12px] leading-[1.5] text-[var(--text)]">{p.executionPreview.detail}</p>
            )}
          </div>
        )}

        {p.recipePreview && (
          <div data-testid="workbench-recipe-preview" className="space-y-1.5 rounded-xl bg-[var(--surface-well)] px-3.5 py-2.5 text-[12px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-medium text-[var(--text)]">
                <Award className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                <span className="truncate">{p.recipePreview.label}</span>
              </span>
              <span className="metric-num rounded-md bg-[var(--badge-done-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--badge-done-fg)]">
                {p.recipePreview.score != null ? `实测评分 ${p.recipePreview.score.toFixed(2)}` : '待实测'}
              </span>
            </div>
            {p.recipePreview.traits.length > 0 && (
              <ul className="list-disc space-y-0.5 pl-4 text-[11.5px] text-[var(--muted)]">
                {p.recipePreview.traits.slice(0, 3).map((tr, i) => <li key={i} className="line-clamp-1">{tr}</li>)}
              </ul>
            )}
            {p.recipePreview.constraints.length > 0 && (
              <p className="text-[11.5px] text-[var(--muted)]">防洗稿底线：{p.recipePreview.constraints.slice(0, 2).join('；')}</p>
            )}
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 pt-0.5">
          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-[var(--muted)]">输出画幅</span>
            <StudioSelect testId="workbench-aspect-select" ariaLabel="输出画幅" value={p.aspect} onValueChange={p.onAspect} options={p.aspectOptions} className="w-full" />
          </div>
          <label className="space-y-1.5">
            <span className="block text-[12px] font-medium text-[var(--muted)]">单集时长（秒）</span>
            <input type="number" min={10} max={600} value={p.durationSeconds} onChange={(e) => p.onDurationSeconds(Math.max(10, Number(e.target.value) || 30))} aria-label="单集时长秒数" className="metric-num h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] px-3 text-right text-[13px] text-[var(--text)] transition-colors focus:border-[var(--accent)] focus:outline-none" />
          </label>
        </div>
      </section>

      <section className="space-y-4 p-5">
        <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
          <ShieldCheck className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
          <span>先试拍确认与预算控制</span>
        </h3>
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
            <span className="font-medium text-[var(--text)]">先试拍确认再量产</span>
            <span className="metric-num font-medium text-[var(--accent)]">{p.pilotGateAfter === 0 ? '直通不停顿' : `先试拍 ${p.pilotGateAfter} 集后确认`}</span>
          </div>
          <StudioSlider testId="workbench-pilot-gate-slider" ariaLabel="先试拍确认再量产集数" min={0} max={6} step={1} value={p.pilotGateAfter} onValueChange={p.onPilotGateAfter} />
          <p className="text-[11.5px] leading-[1.45] text-[var(--muted)]">先出样片确认画风、人物与声音一致，确认后再自动量产。</p>
        </div>
        <div className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
            <span className="font-medium text-[var(--text)]">单轮预算上限</span>
            <span className="metric-num font-medium text-[var(--text)]">上限 {p.budgetCap} 份生成</span>
          </div>
          <StudioSlider testId="workbench-budget-slider" ariaLabel="预算上限" min={4} max={200} step={2} value={p.budgetCap} onValueChange={p.onBudgetCap} />
          <p className="text-[11.5px] leading-[1.45] text-[var(--muted)]">到达上限自动暂停等你确认，绝不擅自切换付费接口。</p>
        </div>
        {p.isSeriesScope && (
          <div className="space-y-1.5">
            <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
              <span className="font-medium text-[var(--text)]">同时排拍镜头上限</span>
              <span className="metric-num text-[var(--muted)]">{p.videoWatermark} 个同时排队</span>
            </div>
            <StudioSlider testId="workbench-watermark-slider" ariaLabel="同时排拍镜头上限" min={2} max={32} step={1} value={p.videoWatermark} onValueChange={p.onVideoWatermark} />
            <p className="text-[11.5px] leading-[1.45] text-[var(--muted)]">同时排队的镜头达到上限时自动放慢，避免卡顿。</p>
          </div>
        )}
      </section>

      <section className="space-y-3.5 p-5">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
            <Users className="h-4 w-4 text-[var(--accent)]" aria-hidden="true" />
            <span>共享造型与音色绑定</span>
          </h3>
          <span className="metric-num text-[11.5px] text-[var(--muted)]">造型室 {p.castList.length} / 剧内 {p.characterCount}</span>
        </div>
        {p.castList.length === 0 ? (
          <p className="text-[12px] leading-[1.5] text-[var(--muted)]">
            暂无常驻造型，可前往 <Link to="/media?at=cast" className="text-[var(--accent)] underline underline-offset-2">共享造型室</Link> 建立定妆与专属音色，整剧多集将自动继承。
          </p>
        ) : (
          <ul className="max-h-[176px] space-y-1.5 overflow-y-auto pr-1">
            {p.castList.map((c) => {
              const picked = p.selectedCastIds.includes(c.id);
              const unready = !c.ready;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    data-testid={`bind-cast-${c.id}`}
                    disabled={unready}
                    title={unready ? '尚未定妆，请先在造型室选定主图' : undefined}
                    aria-pressed={picked}
                    onClick={() => !unready && p.onToggleCast(c.id)}
                    className={`flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-55 ${picked ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : 'border-transparent bg-[var(--surface-well)] hover:bg-[var(--surface-raised)]'}`}
                  >
                    <Frame src={c.cover ? `/api/v1/assets/${c.cover}/content` : null} alt={c.name} empty="" className="h-8 w-8 shrink-0 rounded-lg object-cover" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-medium text-[var(--text)]">{c.name}</span>
                      <span className="block text-[11px] text-[var(--muted)]">
                        {unready ? '尚未定妆，请先在造型室选定主图' : `定妆就绪${c.voice_id ? ' / 已绑音色' : ''}`}
                      </span>
                    </span>
                    {picked && <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        <div className="space-y-2.5 pt-1">
          {p.activeRecipeTitle && (
            <p className="truncate rounded-lg bg-[var(--accent-soft)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--accent)]">
              已绑定黄金配方：{p.activeRecipeTitle}
            </p>
          )}
          <p className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--muted)]">
            <span className="flex min-w-0 items-center gap-1.5 truncate">
              <SlidersHorizontal className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span className="truncate">{SCOPE_ITEMS.find((x) => x.id === p.scope)?.label} / {SOURCE_ITEMS.find((x) => x.id === p.source)?.label}</span>
            </span>
            <span className="shrink-0">{STRATEGY_ITEMS.find((x) => x.id === p.strategy)?.label}</span>
          </p>
          <button type="button" data-testid="workbench-launch-btn" disabled={p.launching} onClick={p.onLaunch} className={`${PRIMARY} h-10 w-full text-[13.5px]`}>
            {p.launching ? <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" /> : opensMakeStudio ? <Film className="h-4 w-4" aria-hidden="true" /> : <Play className="h-4 w-4" aria-hidden="true" />}
            <span>{ctaLabel}</span>
          </button>
        </div>
      </section>
    </aside>
  );
};
