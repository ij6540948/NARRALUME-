import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Award, FileSpreadsheet, RefreshCw, Rocket, RotateCcw, Search, ShieldOff, Upload } from 'lucide-react';
import { useDropzone } from 'react-dropzone';
import { toast } from 'sonner';

import { useConfirm } from '@/components/ConfirmDialog';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { ProductionFeedbackImportResponse, RecipeLibraryItem } from '@/lib/types';
import { PILL, PRIMARY, Spin } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:border-[var(--accent)] focus:outline-none';
const STATUS_FILTERS = [
  { id: '', label: '全部' },
  { id: 'golden', label: '黄金配方' },
  { id: 'draft', label: '草稿' },
  { id: 'deprecated', label: '已弃用' },
] as const;

const statusBadge = (status: string) =>
  status === 'golden'
    ? { label: '黄金配方', cls: 'bg-[var(--badge-done-bg)] text-[var(--badge-done-fg)]' }
    : status === 'deprecated'
      ? { label: '已弃用', cls: 'bg-[var(--error-soft)] text-[var(--error)]' }
      : { label: '草稿', cls: 'bg-[var(--surface-raised)] text-[var(--muted)]' };

export interface GoldenRecipeFeedbackPanelProps {
  onUseRecipe: (recipe: RecipeLibraryItem) => void;
}

/** Golden Recipe Library lifecycle workbench & F09 batch operating feedback importer. */
export const GoldenRecipeFeedbackPanel: React.FC<GoldenRecipeFeedbackPanelProps> = ({ onUseRecipe }) => {
  const cache = useQueryClient();
  const { backendOnline, setToast } = useStudioStore();
  const { confirm, dialog: confirmDialog } = useConfirm();

  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [busyId, setBusyId] = useState('');
  const [tableText, setTableText] = useState('');
  const [fileName, setFileName] = useState('');
  const [platform, setPlatform] = useState('');
  const [defaultRunId, setDefaultRunId] = useState('');
  const [importRes, setImportRes] = useState<ProductionFeedbackImportResponse | null>(null);

  const recipesQuery = useQuery({
    queryKey: ['recipes', q.trim(), status],
    queryFn: () => narralumeApi.listRecipes({ ...(q.trim() ? { q: q.trim() } : {}), ...(status ? { status } : {}), limit: 100 }),
    enabled: backendOnline,
    retry: false,
  });

  const handleLifecycle = async (item: RecipeLibraryItem, action: 'promote_golden' | 'deprecate' | 'rollback') => {
    const rid = item.recipe_id || item.id || '';
    if (!rid || busyId) return;
    const name = item.title || item.name || rid.slice(0, 10);
    if (action === 'deprecate' && !(await confirm({ title: '弃用配方', description: `确认弃用「${name}」？弃用后不再推荐用于新批次直拍，历史版本仍完整留档。`, confirmLabel: '确认弃用', danger: true }))) return;
    if (action === 'rollback' && !(await confirm({ title: '回滚上一版本', description: `确认将「${name}」从 v${item.version} 回滚至上一版？回滚操作会写入审计日志。`, confirmLabel: '确认回滚', danger: true }))) return;
    setBusyId(rid);
    try {
      const res = await narralumeApi.recipeLifecycle(rid, { action, reason: action === 'deprecate' ? '创作者在配方库手动弃用' : undefined });
      await cache.invalidateQueries({ queryKey: ['recipes'] });
      toast(action === 'promote_golden' ? `已晋升为黄金配方（v${res.version}）` : action === 'rollback' ? `已回滚至版本 v${res.version}` : '已标记为已弃用');
    } catch (err) {
      setToast(sanitizeVisibleText(err instanceof Error ? err.message : '配方状态更新失败'));
    } finally {
      setBusyId('');
    }
  };

  const drop = useDropzone({
    multiple: false,
    onDrop: (files) => {
      const f = files[0];
      if (!f) return;
      setFileName(f.name);
      void f.text().then((txt) => setTableText(txt));
    },
  });

  const doImport = useMutation({
    mutationFn: () => {
      const trimmed = tableText.trim();
      if (!trimmed) throw new Error('请先选择经营数据文件或粘贴表格内容');
      const fmt: 'csv' | 'json' = trimmed.startsWith('{') || trimmed.startsWith('[') ? 'json' : 'csv';
      return narralumeApi.importProductionFeedback({
        format: fmt,
        content: trimmed,
        ...(platform.trim() ? { default_platform: platform.trim() } : {}),
        ...(defaultRunId.trim() ? { default_run_id: defaultRunId.trim() } : {}),
      });
    },
    onSuccess: async (res) => {
      setImportRes(res);
      await cache.invalidateQueries({ queryKey: ['batches'] });
      toast(`经营数据回流完成：成功导入 ${res.imported} 条，命中发布回执 ${res.matched_receipts} 条`);
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  const items = recipesQuery.data?.items ?? [];
  const unmatchedCount = importRes ? (Array.isArray(importRes.unmatched_rows) ? importRes.unmatched_rows.length : Number(importRes.unmatched_rows ?? 0)) : 0;

  return (
    <div data-testid="golden-recipe-feedback-panel" className="grid grid-cols-1 gap-6 pb-14 xl:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)]">
      <section className="surface-card space-y-4 p-5">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]"><Award className="h-4 w-4 text-[var(--accent)]" />黄金配方库</h2>
            <p className="text-[12.5px] text-[var(--muted)]">集中沉淀经实测验证的高效改编配方，支持晋升、回滚、弃用与一键直拍开工。</p>
          </div>
          <button type="button" onClick={() => void recipesQuery.refetch()} className={PILL}><RefreshCw className={`h-3.5 w-3.5 ${recipesQuery.isFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} />刷新</button>
        </header>

        <div className="flex flex-wrap items-center gap-2.5">
          <label className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
            <input data-testid="recipe-search-input" value={q} onChange={(e) => setQ(e.target.value)} aria-label="检索黄金配方" placeholder="按名称、市场或特征检索配方…" className={`${FIELD} pl-9`} />
          </label>
          <div role="group" aria-label="按状态筛选配方" className="flex flex-wrap gap-1.5">
            {STATUS_FILTERS.map((f) => (
              <button key={f.id || 'all'} type="button" data-testid={`recipe-filter-${f.id || 'all'}`} aria-pressed={status === f.id} onClick={() => setStatus(f.id)} className={PILL}>{f.label}</button>
            ))}
          </div>
        </div>

        {items.length === 0 ? (
          <p className="rounded-xl border border-dashed border-[var(--border)] px-4 py-10 text-center text-[13px] text-[var(--muted)]">
            {recipesQuery.isLoading ? '正在加载配方库…' : '暂无符合条件的配方记录，完成爆款拆解与改编后将自动沉淀至此。'}
          </p>
        ) : (
          <ul data-testid="golden-recipes-list" className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]">
            {items.map((item) => {
              const rid = item.recipe_id || item.id || '';
              const badge = statusBadge(item.status);
              const score = item.score ?? item.avg_score;
              return (
                <li key={rid} data-testid={`recipe-item-${rid}`} className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-[14px] font-semibold text-[var(--text)]">{sanitizeVisibleText(item.title || item.name || `配方 ${rid.slice(0, 8)}`)}</span>
                      <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${badge.cls}`}>{badge.label}</span>
                      <span className="metric-num rounded bg-[var(--surface-raised)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">v{item.version}</span>
                    </div>
                    <p className="metric-num flex flex-wrap gap-3 text-[12px] text-[var(--muted)]">
                      {item.market && <span>市场：{sanitizeVisibleText(item.market)}</span>}
                      <span>评分：{score != null ? Number(score).toFixed(2) : '待实测'}</span>
                      <span>累计批次：{item.runs_count ?? item.run_count ?? 0}</span>
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      data-testid={`recipe-use-${rid}`}
                      onClick={() =>
                        onUseRecipe({
                          ...item,
                          references: item.references?.length ? item.references : item.source_reference_id ? [{ id: item.source_reference_id }] : [],
                        })
                      }
                      className={PRIMARY}
                    >
                      <Rocket className="h-3.5 w-3.5" />
                      用此配方开工
                    </button>
                    {item.status !== 'golden' && <button type="button" data-testid={`recipe-promote-${rid}`} disabled={busyId === rid} onClick={() => void handleLifecycle(item, 'promote_golden')} className={PILL}><Award className="h-3.5 w-3.5 text-[var(--accent)]" />晋升黄金配方</button>}
                    {(item.history_count ?? 0) > 0 && <button type="button" data-testid={`recipe-rollback-${rid}`} disabled={busyId === rid} onClick={() => void handleLifecycle(item, 'rollback')} className={PILL}><RotateCcw className="h-3.5 w-3.5" />回滚上一版</button>}
                    {item.status !== 'deprecated' && <button type="button" data-testid={`recipe-deprecate-${rid}`} disabled={busyId === rid} onClick={() => void handleLifecycle(item, 'deprecate')} className={`${PILL} text-[var(--error)]`}><ShieldOff className="h-3.5 w-3.5" />弃用</button>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section data-testid="f09-batch-feedback-importer" className="surface-card space-y-4 p-5">
        <header className="space-y-1">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]"><FileSpreadsheet className="h-4 w-4 text-[var(--accent)]" />经营数据批量回流</h2>
          <p className="text-[12.5px] text-[var(--muted)]">导入平台导出的表格或数据文件，系统自动按发布回执精确匹配对应批次与变体，驱动黄金配方持续进化。</p>
        </header>

        <div {...drop.getRootProps()} data-testid="feedback-import-dropzone" className={`cursor-pointer rounded-xl border border-dashed px-4 py-5 text-center text-[13px] transition-colors ${drop.isDragActive ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)]'}`}>
          <input {...drop.getInputProps()} />
          <Upload className="mx-auto mb-1.5 h-5 w-5 text-[var(--accent)]" />
          <p>{fileName ? `已载入文件：${fileName}` : '拖拽平台导出的经营数据表格文件到此处，或点击选取'}</p>
        </div>

        <textarea data-testid="feedback-import-textarea" rows={5} value={tableText} onChange={(e) => setTableText(e.target.value)} aria-label="经营数据表格内容" placeholder="也可直接粘贴平台导出的经营数据表头与明细行（包含发布回执号、播放、完播率、点赞等）" className={FIELD} />

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <input value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="默认平台名称" placeholder="默认平台（可选，如抖音）" className={`${FIELD} py-1.5`} />
          <input value={defaultRunId} onChange={(e) => setDefaultRunId(e.target.value)} aria-label="默认归属批次编号" placeholder="默认生产批次号（可选）" className={`${FIELD} py-1.5`} />
        </div>

        <div className="flex justify-end">
          <button type="button" data-testid="feedback-import-submit" disabled={doImport.isPending || !tableText.trim()} onClick={() => doImport.mutate()} className={PRIMARY}>
            {doImport.isPending ? <Spin /> : <Upload className="h-4 w-4" />}
            <span>{doImport.isPending ? '正在导入匹配…' : '批量导入并匹配发布回执'}</span>
          </button>
        </div>

        {importRes && (
          <div data-testid="feedback-import-result" className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-4 text-[12.5px]">
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="rounded-lg bg-[var(--surface)] px-2 py-2"><span className="block text-[11px] text-[var(--muted)]">已导入记录</span><strong className="metric-num text-[17px] text-[var(--success)]">{importRes.imported}</strong></div>
              <div className="rounded-lg bg-[var(--surface)] px-2 py-2"><span className="block text-[11px] text-[var(--muted)]">命中发布回执</span><strong className="metric-num text-[17px] text-[var(--accent)]">{importRes.matched_receipts}</strong></div>
              <div className="rounded-lg bg-[var(--surface)] px-2 py-2"><span className="block text-[11px] text-[var(--muted)]">未匹配行</span><strong className="metric-num text-[17px] text-[var(--warning)]">{unmatchedCount}</strong></div>
            </div>
            {importRes.run_ids.length > 0 && <p className="text-[12px] text-[var(--muted)]">已关联生产批次：{importRes.run_ids.slice(0, 6).join('、')}</p>}
            {importRes.errors.length > 0 && (
              <ul className="space-y-1 text-[12px] text-[var(--error)]">
                {importRes.errors.slice(0, 8).map((err, i) => (
                  <li key={i}>{typeof err === 'string' ? sanitizeVisibleText(err) : `第 ${(err.row_index ?? i) + 1} 行：${sanitizeVisibleText(err.reason || err.message || '格式校验未通过')}`}</li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>
      {confirmDialog}
    </div>
  );
};
