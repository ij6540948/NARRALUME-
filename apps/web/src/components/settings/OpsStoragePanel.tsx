import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ArchiveRestore, HardDrive, Loader2, Package, Puzzle, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useConfirm } from '@/components/ConfirmDialog';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

const BTN = 'inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const SVC_NAMES: Record<string, string> = { postgres: '数据库', temporal: '任务调度', canvas: '画布服务', flows: '工作流服务', local_worker: '本机算力' };
const fmtMb = (bytes: unknown) => `${(Number(bytes || 0) / 1048576).toFixed(1)} MB`;

/** 运维与耐久面板：服务健康、版本状态、分级存储配额、安全回收、自检修复、版本快照与插件管理。 */
export const OpsStoragePanel: React.FC = () => {
  const { t } = useTranslation();
  const { confirm, dialog: confirmDialog } = useConfirm();
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const [sub, setSub] = useState<'storage' | 'health' | 'bundles'>('storage');
  const [vaultRoot, setVaultRoot] = useState('');
  const [minFreeGb, setMinFreeGb] = useState('');
  const [warnFreeGb, setWarnFreeGb] = useState('');
  const [retentionDays, setRetentionDays] = useState('14');
  const [gcBatchId, setGcBatchId] = useState('');
  const [gcOut, setGcOut] = useState<Record<string, unknown> | null>(null);
  const [reclaimOut, setReclaimOut] = useState<Record<string, unknown> | null>(null);
  const [repairOut, setRepairOut] = useState<Record<string, unknown> | null>(null);
  const [bundleLabel, setBundleLabel] = useState('');
  const [pluginText, setPluginText] = useState('');
  const [pluginCheck, setPluginCheck] = useState<Record<string, unknown> | null>(null);

  const storage = useQuery({ queryKey: ['ops-storage'], queryFn: narralumeApi.platformStorage, enabled: sub === 'storage' });
  const health = useQuery({ queryKey: ['ops-health'], queryFn: narralumeApi.healthServices, enabled: sub === 'health' });
  const version = useQuery({ queryKey: ['ops-version'], queryFn: narralumeApi.platformVersion, enabled: sub === 'health' });
  const diag = useQuery({ queryKey: ['ops-diag'], queryFn: narralumeApi.platformDiagnostics, enabled: sub === 'health' });
  const bundles = useQuery({ queryKey: ['ops-bundles'], queryFn: narralumeApi.listBundles, enabled: sub === 'bundles' });
  const plugins = useQuery({ queryKey: ['ops-plugins'], queryFn: narralumeApi.listPlugins, enabled: sub === 'bundles' });

  const onError = (err: Error) => setToast(err.message);
  const saveStorage = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {};
      if (vaultRoot.trim()) body.primary_vault_root = vaultRoot.trim();
      const q: Record<string, number> = {};
      if (minFreeGb.trim()) q.min_free_gb = Number(minFreeGb);
      if (warnFreeGb.trim()) q.warn_free_gb = Number(warnFreeGb);
      if (Object.keys(q).length) body.quota = q;
      return narralumeApi.updatePlatformStorage(body);
    },
    onSuccess: (next) => { cache.setQueryData(['ops-storage'], next); setToast(t('ops.storageSaved', { defaultValue: '存储路径与配额已保存' })); },
    onError,
  });
  const dryRunGc = useMutation({ mutationFn: () => narralumeApi.storageGcDryRun(retentionDays ? Number(retentionDays) : undefined), onSuccess: setGcOut, onError });
  const runGc = useMutation({
    mutationFn: () => narralumeApi.storageGcRun({ retention_days: retentionDays ? Number(retentionDays) : undefined }),
    onSuccess: (res) => {
      setGcOut(res);
      if (res.batch_id) setGcBatchId(String(res.batch_id));
      void cache.invalidateQueries({ queryKey: ['ops-storage'] });
      setToast(t('ops.gcDone', { defaultValue: '已安全移入隔离区，可随时恢复' }));
    },
    onError,
  });
  const restoreGc = useMutation({
    mutationFn: () => narralumeApi.storageGcRestore(gcBatchId.trim()),
    onSuccess: (res) => { void cache.invalidateQueries({ queryKey: ['ops-storage'] }); setToast(`已恢复 ${Number(res.restored_count ?? 0)} 个隔离文件`); },
    onError,
  });
  const reclaimCache = useMutation({
    mutationFn: narralumeApi.storageReclaimCache,
    onSuccess: (res) => { setReclaimOut(res); void cache.invalidateQueries({ queryKey: ['ops-storage'] }); setToast(`已回收可重建缓存 ${fmtMb(res.bytes)}`); },
    onError,
  });
  const repair = useMutation({
    mutationFn: (dryRun: boolean) => narralumeApi.repairDiagnostics(dryRun),
    onSuccess: (res, dryRun) => { setRepairOut(res); if (!dryRun) void cache.invalidateQueries({ queryKey: ['ops-diag'] }); setToast(dryRun ? '已完成安全修复试运行' : '安全修复已执行'); },
    onError,
  });
  const snapBundle = useMutation({
    mutationFn: () => narralumeApi.snapshotBundle({ label: bundleLabel.trim() || undefined }),
    onSuccess: () => { setBundleLabel(''); void cache.invalidateQueries({ queryKey: ['ops-bundles'] }); setToast(t('ops.bundleCreated', { defaultValue: '版本快照已生成' })); },
    onError,
  });
  const rollback = useMutation({
    mutationFn: (id: string) => narralumeApi.rollbackBundle(id),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['ops-bundles'] }); setToast(t('ops.bundleRolledBack', { defaultValue: '已回滚至所选快照' })); },
    onError,
  });
  const parseManifest = () => {
    try {
      const m = JSON.parse(pluginText) as Record<string, unknown>;
      if (!m || typeof m !== 'object' || Array.isArray(m)) throw new Error('invalid');
      return m;
    } catch {
      setToast(t('ops.manifestParseError', { defaultValue: '插件配置清单格式有误，请检查括号与引号' }));
      return null;
    }
  };
  const checkPlugin = useMutation({ mutationFn: async () => { const m = parseManifest(); return m ? narralumeApi.validatePlugin(m) : null; }, onSuccess: (r) => r && setPluginCheck(r), onError });
  const addPlugin = useMutation({
    mutationFn: async () => { const m = parseManifest(); return m ? narralumeApi.registerPlugin(m) : null; },
    onSuccess: (r) => { if (!r) return; setPluginText(''); setPluginCheck(null); void cache.invalidateQueries({ queryKey: ['ops-plugins'] }); setToast(t('ops.pluginRegistered', { defaultValue: '插件已登记' })); },
    onError,
  });
  const removePlugin = useMutation({
    mutationFn: (id: string) => narralumeApi.unregisterPlugin(id),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['ops-plugins'] }); setToast(t('ops.pluginRemoved', { defaultValue: '插件已卸载，旧项目信息已保留' })); },
    onError,
  });

  const quota = (storage.data?.quota ?? {}) as Record<string, unknown>;
  const services = (health.data?.services ?? {}) as Record<string, Record<string, unknown>>;
  const pluginList = (plugins.data?.plugins ?? []) as Array<Record<string, unknown>>;
  const legacyCount = Object.keys((plugins.data?.uninstalled_metadata ?? {}) as Record<string, unknown>).length;

  return (
    <div data-testid="ops-storage-panel" className="space-y-5 text-[13px] text-[var(--text)]">
      <div role="tablist" aria-label={t('ops.tabs', { defaultValue: '运维分区' })} className="flex flex-wrap gap-2">
        {([['storage', t('settings.storage', { defaultValue: '存储与清理' }), HardDrive], ['health', t('settings.diagnostics', { defaultValue: '系统诊断' }), Activity], ['bundles', `${t('settings.bundles', { defaultValue: '版本快照' })}与${t('settings.plugins', { defaultValue: '插件管理' })}`, Package]] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" role="tab" aria-selected={sub === id} onClick={() => setSub(id)} className={`${BTN} ${sub === id ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : ''}`}>
            <Icon className="h-3.5 w-3.5" />{label}
          </button>
        ))}
      </div>

      {sub === 'storage' && (
        <div className="space-y-4">
          {storage.error && <p role="alert" className="text-[var(--error)]">{(storage.error as Error).message}</p>}
          {storage.data && (
            <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{t('ops.vaultStatus', { defaultValue: '分级存储与磁盘配额' })}</span>
                <span className={quota.ok ? 'text-[var(--success)]' : 'text-[var(--error)]'}>{quota.ok ? '空间充足' : String(quota.message || '空间紧张')}</span>
              </div>
              <p className="break-all text-[12.5px] text-[var(--muted)]">路径：{String(quota.path ?? '默认')} · 剩余 {String(quota.free_gb ?? '-')} GB / 总计 {String(quota.total_gb ?? '-')} GB（预警 {String(quota.warn_free_gb ?? '-')} GB / 停派 {String(quota.min_free_gb ?? '-')} GB）</p>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <input value={vaultRoot} onChange={(e) => setVaultRoot(e.target.value)} aria-label="主存储绝对路径" placeholder="新主存储绝对路径（留空不改）" className={FIELD} />
                <input type="number" min={1} value={minFreeGb} onChange={(e) => setMinFreeGb(e.target.value)} aria-label="停派预留 GB" placeholder={`停派预留 GB（现 ${String(quota.min_free_gb ?? 20)}）`} className={FIELD} />
                <input type="number" min={1} value={warnFreeGb} onChange={(e) => setWarnFreeGb(e.target.value)} aria-label="预警线 GB" placeholder={`预警线 GB（现 ${String(quota.warn_free_gb ?? 50)}）`} className={FIELD} />
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={saveStorage.isPending} onClick={() => saveStorage.mutate()} className={BTN}>保存存储配置</button>
                <button type="button" disabled={reclaimCache.isPending} onClick={() => reclaimCache.mutate()} className={BTN}>
                  {reclaimCache.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}一键清理可重建缓存
                </button>
              </div>
              {reclaimOut && <p role="status" className="text-[12.5px] text-[var(--muted)]">已清理：上传残留 {Number(reclaimOut.uploads ?? 0)} · 代理 {Number(reclaimOut.proxies ?? 0)} · 热缓存 {Number(reclaimOut.hot_cache_evicted ?? 0)}，共 {fmtMb(reclaimOut.bytes)}</p>}
            </div>
          )}
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="font-medium">{t('ops.gcTitle', { defaultValue: '安全垃圾回收与隔离恢复' })}</h3>
            <p className="text-[12.5px] text-[var(--muted)]">引用中、保留期内或未备份原片受保护；清理仅移入隔离区，可按批次恢复。</p>
            <div className="flex flex-wrap items-center gap-2">
              <input type="number" min={0} max={3650} value={retentionDays} onChange={(e) => setRetentionDays(e.target.value)} aria-label="保留天数" className={`${FIELD} w-[110px]`} />
              <button type="button" disabled={dryRunGc.isPending} onClick={() => dryRunGc.mutate()} className={BTN}>试运行扫描</button>
              <button type="button" disabled={runGc.isPending} onClick={() => void confirm({ title: '执行安全清理', description: '将可回收文件移入隔离区？隔离区文件可随时恢复。', confirmLabel: '执行清理', danger: false }).then((ok) => { if (ok) runGc.mutate(); })} className={BTN}>执行清理</button>
              <input value={gcBatchId} onChange={(e) => setGcBatchId(e.target.value)} aria-label="隔离批次号" placeholder="隔离批次号" className={`${FIELD} w-[170px]`} />
              <button type="button" disabled={!gcBatchId.trim() || restoreGc.isPending} onClick={() => restoreGc.mutate()} className={BTN}><ArchiveRestore className="h-3.5 w-3.5" />恢复隔离批次</button>
            </div>
            {gcOut && <p role="status" className="text-[12.5px] text-[var(--muted)]">{'batch_id' in gcOut ? `批次 ${String(gcOut.batch_id)}：移入 ${Number(gcOut.quarantined_count ?? 0)} 项，释放 ${fmtMb(gcOut.reclaimed_bytes)}` : `试运行：可回收 ${Array.isArray(gcOut.candidates) ? gcOut.candidates.length : 0} 项（${fmtMb(gcOut.reclaimable_bytes)}）`}</p>}
          </div>
        </div>
      )}

      {sub === 'health' && (
        <div className="space-y-4">
          {(health.error || version.error || diag.error) && <p role="alert" className="text-[var(--error)]">{((health.error ?? version.error ?? diag.error) as Error).message}</p>}
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-medium">服务健康与版本信息</h3>
              <button type="button" onClick={() => { void health.refetch(); void version.refetch(); void diag.refetch(); }} className={BTN}><RefreshCw className="h-3.5 w-3.5" />刷新</button>
            </div>
            {version.data && <p className="text-[12.5px] text-[var(--muted)]">程序 {version.data.app_version} · 协议 {version.data.schema_version} · 迁移 {version.data.alembic_revision ?? '未读'} / 目标 {version.data.head_revision ?? '未读'} · {version.data.offline_mode ? '完全离线' : '联网可用'}</p>}
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {Object.entries(services).map(([k, s]) => (
                <li key={k} className="flex items-center justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2">
                  <span>{SVC_NAMES[k] ?? k}</span>
                  <span className={s.up ? 'text-[var(--success)]' : 'text-[var(--error)]'}>{s.up ? `正常（${String(s.latency_ms ?? 0)} ms）` : '离线'}</span>
                </li>
              ))}
            </ul>
          </div>
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 font-medium"><ShieldCheck className="h-4 w-4 text-[var(--accent)]" />一键自检诊断与安全修复</span>
              <span className={diag.data?.ok ? 'text-[var(--success)]' : 'text-[var(--warning)]'}>{diag.data ? (diag.data.ok ? '全部通过' : '发现待处理项') : '检查中…'}</span>
            </div>
            {diag.data && <p className="text-[12.5px] text-[var(--muted)]">端口冲突：{Array.isArray(diag.data.port_conflicts) ? diag.data.port_conflicts.length : 0} · 配置异常：{Array.isArray(diag.data.config_issues) ? diag.data.config_issues.length : 0} · 数据库：{diag.data.database_ok ? '正常' : '异常'}</p>}
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={repair.isPending} onClick={() => repair.mutate(true)} className={BTN}>试运行修复</button>
              <button type="button" disabled={repair.isPending} onClick={() => repair.mutate(false)} className={BTN}>执行安全修复</button>
            </div>
            {repairOut && <p role="status" className="text-[12.5px] text-[var(--muted)]">{repairOut.dry_run ? '试运行' : '已执行'}：共 {Array.isArray(repairOut.actions) ? repairOut.actions.length : 0} 项修复动作。</p>}
          </div>
        </div>
      )}

      {sub === 'bundles' && (
        <div className="space-y-4">
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="font-medium">{t('settings.bundles', { defaultValue: '版本快照与回滚' })}</h3>
            <div className="flex flex-wrap gap-2">
              <input value={bundleLabel} onChange={(e) => setBundleLabel(e.target.value)} aria-label="快照备注" placeholder="快照名称（可选）" className={`${FIELD} max-w-[260px]`} />
              <button type="button" disabled={snapBundle.isPending} onClick={() => snapBundle.mutate()} className={BTN}>生成快照</button>
            </div>
            <ul className="divide-y divide-[var(--border-subtle)]">
              {(bundles.data?.bundles ?? []).map((b, i) => {
                const bid = String(b.bundle_id ?? b.id ?? i);
                return (
                  <li key={bid} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="truncate">{String(b.label || bid)} <span className="text-[12px] text-[var(--muted)]">{String(b.app_version ?? '')}</span></span>
                    <button type="button" disabled={rollback.isPending} onClick={() => void confirm({ title: '回滚版本快照', description: `回滚到快照“${String(b.label || bid)}”？`, confirmLabel: '确认回滚', danger: true }).then((ok) => { if (ok) rollback.mutate(bid); })} className={BTN}>回滚到此版</button>
                  </li>
                );
              })}
              {bundles.data && bundles.data.bundles.length === 0 && <li className="py-2 text-[var(--muted)]">还没有生成过发行快照。</li>}
            </ul>
          </div>
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="flex items-center gap-1.5 font-medium"><Puzzle className="h-4 w-4 text-[var(--accent)]" />{t('settings.plugins', { defaultValue: '插件清单校验与登记' })}</h3>
            <textarea rows={3} value={pluginText} onChange={(e) => setPluginText(e.target.value)} aria-label="插件配置清单" placeholder="粘贴插件配置清单内容（含标识、版本、兼容区间、权限与校验值）" className={FIELD} />
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={!pluginText.trim() || checkPlugin.isPending} onClick={() => checkPlugin.mutate()} className={BTN}>校验清单</button>
              <button type="button" disabled={!pluginText.trim() || addPlugin.isPending} onClick={() => addPlugin.mutate()} className={BTN}>登记插件</button>
            </div>
            {pluginCheck && <p role="status" className={`text-[12.5px] ${pluginCheck.valid ? 'text-[var(--success)]' : 'text-[var(--error)]'}`}>{pluginCheck.valid ? `校验通过（主控协议 ${String(pluginCheck.controller_api_version ?? '')}）` : `校验未通过：${(Array.isArray(pluginCheck.errors) ? pluginCheck.errors : []).join('；')}`}</p>}
            <ul className="divide-y divide-[var(--border-subtle)]">
              {pluginList.map((p) => (
                <li key={String(p.id)} className="flex items-center justify-between gap-2 py-2">
                  <span>{String(p.name ?? p.id)} <span className="text-[12px] text-[var(--muted)]">v{String(p.version ?? '')}</span></span>
                  <button type="button" disabled={removePlugin.isPending} onClick={() => removePlugin.mutate(String(p.id))} className={BTN}>卸载</button>
                </li>
              ))}
              {plugins.data && pluginList.length === 0 && <li className="py-2 text-[var(--muted)]">尚未登记扩展插件{legacyCount > 0 ? `（已保留 ${legacyCount} 个卸载插件的旧项目信息）` : ''}。</li>}
            </ul>
          </div>
        </div>
      )}
      {confirmDialog}
    </div>
  );
};
