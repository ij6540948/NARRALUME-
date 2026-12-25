import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Database, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useConfirm } from '@/components/ConfirmDialog';
import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

const BTN = 'inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';

const fmtBytes = (bytes: number | null | undefined) => {
  if (bytes == null || Number.isNaN(bytes)) return '不限';
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
};

const hitRate = (hits: number, misses: number) => {
  const total = hits + misses;
  return total > 0 ? `${Math.round((hits / total) * 100)}%（${hits}/${total}）` : '暂无统计';
};

const fmtSourceItems = (sources: Record<string, unknown>): Array<{ name: string; bytes: number | null; count?: number }> =>
  Object.entries(sources ?? {}).flatMap(([key, val]) => {
    if (typeof val === 'number') return [{ name: key, bytes: val }];
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const obj = val as Record<string, unknown>;
      if ('bytes' in obj || 'total_bytes' in obj) {
        return [{ name: String(obj.path ?? key), bytes: Number(obj.bytes ?? obj.total_bytes ?? 0), count: obj.count != null ? Number(obj.count) : undefined }];
      }
      return Object.entries(obj).map(([k, v]) => ({ name: `${key}/${k}`, bytes: typeof v === 'number' ? v : null }));
    }
    return [{ name: key, bytes: null }];
  });

/** 模型缓存占用概览、配额管理与手动/试运行淘汰面板（A17-13）。 */
export const ModelCachePanel: React.FC = () => {
  const { t } = useTranslation();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const overview = useQuery({ queryKey: ['model-cache'], queryFn: narralumeApi.modelCacheOverview });

  const [targetWorker, setTargetWorker] = useState('all');
  const [quotaGb, setQuotaGb] = useState('');
  const [warnRatio, setWarnRatio] = useState('0.85');
  const [evictQuotaByWorker, setEvictQuotaByWorker] = useState<Record<string, string>>({});

  const onError = (err: Error) => setToast(err.message);
  const saveQuota = useMutation({
    mutationFn: () =>
      narralumeApi.updateCacheQuota({
        disk_quota_gb: Number(quotaGb || 0),
        warn_ratio: Math.min(1, Math.max(0.1, Number(warnRatio || 0.85))),
        worker_id: targetWorker === 'all' ? '' : targetWorker,
      }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['model-cache'] });
      setToast(t('modelCache.quotaSaved', { defaultValue: '模型缓存配额已更新' }));
    },
    onError,
  });

  const evict = useMutation({
    mutationFn: ({ workerId, dryRun, targetQuotaGb }: { workerId: string; dryRun: boolean; targetQuotaGb?: number }) =>
      narralumeApi.triggerCacheEviction({ worker_id: workerId, dry_run: dryRun, ...(targetQuotaGb !== undefined && Number.isFinite(targetQuotaGb) && targetQuotaGb > 0 ? { quota_gb: targetQuotaGb } : {}) }),
    onSuccess: (job, vars) => {
      void cache.invalidateQueries({ queryKey: ['model-cache'] });
      setToast(vars.dryRun ? `已派发试运行清理（状态：${job.state}）` : `已派发缓存淘汰任务（状态：${job.state}）`);
    },
    onError,
  });

  const workers = overview.data?.workers ?? [];
  const evictions = overview.data?.evictions ?? [];
  const policy = overview.data?.policy ?? {};

  return (
    <section data-testid="model-cache-panel" className="space-y-4 border-t border-[var(--border-subtle)] pt-6 text-[13px] text-[var(--text)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="flex items-center gap-1.5 text-[15px] font-medium">
            <Database className="h-4 w-4 text-[var(--accent)]" />
            {t('modelCache.title', { defaultValue: '模型缓存配额与自动淘汰' })}
          </h3>
          <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
            {t('modelCache.hint', { defaultValue: '按最久未用原则自动淘汰冷模型，正在执行中的模型会受保护不被清理。' })}
          </p>
        </div>
        <button type="button" onClick={() => void overview.refetch()} className={BTN}>
          <RefreshCw className="h-3.5 w-3.5" />
          刷新
        </button>
      </div>

      {overview.error && <p role="alert" className="text-[var(--error)]">{(overview.error as Error).message}</p>}

      <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <p className="text-[12.5px] text-[var(--muted)]">
          当前全局上限：{Number(policy.disk_quota_gb ?? 0) > 0 ? `${String(policy.disk_quota_gb)} GB` : '未限制'} · 预警比例：{Math.round(Number(policy.warn_ratio ?? 0.85) * 100)}%
        </p>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
          <StudioSelect
            ariaLabel="配额作用节点"
            value={targetWorker}
            onValueChange={setTargetWorker}
            options={[{ value: 'all', label: '全部算力节点' }, ...workers.map((w) => ({ value: w.worker_id, label: w.worker_id }))]}
          />
          <input type="number" min={0} step={10} value={quotaGb} onChange={(e) => setQuotaGb(e.target.value)} aria-label="缓存上限 GB" placeholder="磁盘配额 GB（0 为不限）" className={FIELD} />
          <input type="number" min={0.1} max={1} step={0.05} value={warnRatio} onChange={(e) => setWarnRatio(e.target.value)} aria-label="预警比例" placeholder="预警比例（如 0.85）" className={FIELD} />
        </div>
        <button type="button" disabled={quotaGb.trim() === '' || saveQuota.isPending} onClick={() => saveQuota.mutate()} className={BTN}>
          {saveQuota.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          保存配额
        </button>
      </div>

      {workers.length > 0 ? (
        <ul className="divide-y divide-[var(--border-subtle)] rounded-2xl border border-[var(--border)] bg-[var(--surface)]">
          {workers.map((w) => (
            <li key={w.worker_id} className="space-y-2 px-4 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  {w.worker_id}
                  <span className="ml-2 text-[12px] font-normal text-[var(--muted)]">{w.pool}</span>
                </span>
                <span className={`text-[12px] ${w.over_quota ? 'text-[var(--error)]' : w.warn ? 'text-[var(--warning)]' : w.online ? 'text-[var(--success)]' : 'text-[var(--muted)]'}`}>
                  {w.over_quota ? '已超配额' : w.warn ? '接近上限' : w.online ? '在线' : '离线'}
                </span>
              </div>
              <p className="text-[12.5px] text-[var(--muted)]">
                已用 {fmtBytes(w.used_bytes)} · 配额 {w.quota_gb > 0 ? `${w.quota_gb} GB` : '不限'} · 剩余 {fmtBytes(w.remaining_bytes)}
              </p>
              <p className="text-[12px] text-[var(--muted)]">
                显存命中：{hitRate(w.stats.vram_hits, w.stats.vram_misses)} · 磁盘命中：{hitRate(w.stats.disk_hits, w.stats.disk_misses)}
              </p>
              {(() => {
                const sourceRows = fmtSourceItems(w.sources);
                return sourceRows.length > 0 ? (
                  <details data-testid={`cache-sources-${w.worker_id}`} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-2 text-[12px]">
                    <summary className="cursor-pointer font-medium text-[var(--text)]">
                      {t('modelCache.sourceDetails', { count: sourceRows.length, defaultValue: '占空间模型明细（{{count}} 项）' })}
                    </summary>
                    <ul className="mt-2 divide-y divide-[var(--border-subtle)]">
                      {sourceRows.map((row) => (
                        <li key={row.name} className="flex items-center justify-between gap-2 py-1 text-[var(--muted)]">
                          <span className="min-w-0 truncate text-[var(--text)]" title={row.name}>{row.name}</span>
                          <span className="shrink-0 tabular-nums">
                            {row.bytes != null ? fmtBytes(row.bytes) : '-'}
                            {row.count != null ? `（${row.count} 个文件）` : ''}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null;
              })()}
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="number"
                  min={1}
                  step={5}
                  value={evictQuotaByWorker[w.worker_id] ?? ''}
                  onChange={(e) => setEvictQuotaByWorker((prev) => ({ ...prev, [w.worker_id]: e.target.value }))}
                  aria-label={t('modelCache.targetQuotaGb', { defaultValue: '定向瘦身目标上限 GB' })}
                  placeholder={t('modelCache.targetQuotaPlaceholder', { defaultValue: '定向瘦身目标 GB（可选）' })}
                  className={`${FIELD} max-w-[190px]`}
                />
                <button
                  type="button"
                  disabled={evict.isPending}
                  onClick={() => {
                    const custom = evictQuotaByWorker[w.worker_id]?.trim();
                    evict.mutate({ workerId: w.worker_id, dryRun: true, targetQuotaGb: custom ? Number(custom) : undefined });
                  }}
                  className={BTN}
                >
                  试运行淘汰
                </button>
                <button
                  type="button"
                  disabled={evict.isPending}
                  onClick={() => {
                    const custom = evictQuotaByWorker[w.worker_id]?.trim();
                    const qv = custom ? Number(custom) : undefined;
                    void confirm({
                      title: '手动清理模型缓存',
                      description: `立即对节点 ${w.worker_id} 执行冷模型清理${qv ? `（目标瘦身至 ${qv} GB 以内）` : ''}？活跃任务正在使用的模型会自动保留。`,
                      confirmLabel: '立即清理',
                      danger: true,
                    }).then((ok) => {
                      if (ok) evict.mutate({ workerId: w.worker_id, dryRun: false, targetQuotaGb: qv });
                    });
                  }}
                  className={BTN}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  手动清理缓存
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        overview.data && <p className="text-[12.5px] text-[var(--muted)]">暂无算力节点上报模型缓存数据。</p>
      )}

      {evictions.length > 0 && (
        <details className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] px-4 py-3 text-[12.5px]">
          <summary className="cursor-pointer font-medium">淘汰历史记录（{evictions.length}）</summary>
          <ul className="mt-2 divide-y divide-[var(--border-subtle)] text-[var(--muted)]">
            {evictions.slice(0, 10).map((ev) => (
              <li key={ev.id} className="flex flex-wrap justify-between gap-2 py-1.5">
                <span>
                  节点 {String(ev.payload.worker_id ?? '-')} · {ev.payload.dry_run ? '试运行' : '实际淘汰'} · 保护 {Number(ev.payload.protected_count ?? 0)} 项
                </span>
                <span>{new Date(ev.at).toLocaleString('zh-CN')}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
      {confirmDialog}
    </section>
  );
};
