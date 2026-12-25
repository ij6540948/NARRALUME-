import React, { useEffect, useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, ArchiveRestore, HardDrive, Loader2, Package, Puzzle, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { useConfirm } from '@/components/ConfirmDialog';
import { StudioSwitch } from '@/components/StudioControls';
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
  const [hotEnabled, setHotEnabled] = useState(true);
  const [hotDir, setHotDir] = useState('');
  const [hotMaxGb, setHotMaxGb] = useState('100');
  const [prefetchMbps, setPrefetchMbps] = useState('200');
  const [prefetchConc, setPrefetchConc] = useState('2');
  const [prefetchBw, setPrefetchBw] = useState('25M');
  const [retentionDays, setRetentionDays] = useState('14');
  const [quarantineDays, setQuarantineDays] = useState('7');
  const [requireBackupOrig, setRequireBackupOrig] = useState(true);
  const [bpWorkers, setBpWorkers] = useState('');
  const [bpNetMbps, setBpNetMbps] = useState('180');
  const [bpDiskMbps, setBpDiskMbps] = useState('250');
  const [bpPenalty, setBpPenalty] = useState('5');
  const [gcBatchId, setGcBatchId] = useState('');
  const [gcOut, setGcOut] = useState<Record<string, unknown> | null>(null);
  const [reclaimOut, setReclaimOut] = useState<Record<string, unknown> | null>(null);
  const [repairOut, setRepairOut] = useState<Record<string, unknown> | null>(null);
  const [bundleLabel, setBundleLabel] = useState('');
  const [pluginText, setPluginText] = useState('');
  const [pluginCheck, setPluginCheck] = useState<Record<string, unknown> | null>(null);

  const storage = useQuery({ queryKey: ['ops-storage'], queryFn: narralumeApi.platformStorage, enabled: sub === 'storage' });
  useEffect(() => {
    const cfg = storage.data?.config as Record<string, Record<string, unknown>> | undefined;
    if (!cfg) return;
    if (typeof cfg.primary_vault_root === 'string') setVaultRoot(cfg.primary_vault_root);
    const hc = cfg.hot_cache;
    if (hc) {
      setHotEnabled(hc.enabled !== false);
      setHotDir(String(hc.dir ?? ''));
      if (hc.max_gb != null) setHotMaxGb(String(hc.max_gb));
    }
    const pf = cfg.prefetch;
    if (pf) {
      if (pf.max_mbps != null) setPrefetchMbps(String(pf.max_mbps));
      if (pf.concurrency != null) setPrefetchConc(String(pf.concurrency));
      if (pf.bwlimit_rclone != null) setPrefetchBw(String(pf.bwlimit_rclone));
    }
    const gc = cfg.gc;
    if (gc) {
      if (gc.retention_days != null) setRetentionDays(String(gc.retention_days));
      if (gc.quarantine_days != null) setQuarantineDays(String(gc.quarantine_days));
      setRequireBackupOrig(gc.require_backup_for_originals !== false);
    }
    const bp = cfg.storage_host_backpressure;
    if (bp) {
      if (Array.isArray(bp.worker_ids)) setBpWorkers(bp.worker_ids.map(String).join(', '));
      if (bp.net_mbps_threshold != null) setBpNetMbps(String(bp.net_mbps_threshold));
      if (bp.disk_busy_mbps_threshold != null) setBpDiskMbps(String(bp.disk_busy_mbps_threshold));
      if (bp.penalty_weight != null) setBpPenalty(String(bp.penalty_weight));
    }
  }, [storage.data]);
  const health = useQuery({ queryKey: ['ops-health'], queryFn: narralumeApi.healthServices, enabled: sub === 'health' });
  const version = useQuery({ queryKey: ['ops-version'], queryFn: narralumeApi.platformVersion, enabled: sub === 'health' });
  const diag = useQuery({ queryKey: ['ops-diag'], queryFn: narralumeApi.platformDiagnostics, enabled: sub === 'health' });
  const bundles = useQuery({ queryKey: ['ops-bundles'], queryFn: narralumeApi.listBundles, enabled: sub === 'bundles' });
  const plugins = useQuery({ queryKey: ['ops-plugins'], queryFn: narralumeApi.listPlugins, enabled: sub === 'bundles' });

  const onError = (err: Error) => setToast(err.message);
  const saveStorage = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = {
        hot_cache: { enabled: hotEnabled, dir: hotDir.trim(), max_gb: Number(hotMaxGb) || 100 },
        prefetch: { max_mbps: Number(prefetchMbps) || 200, concurrency: Number(prefetchConc) || 2, bwlimit_rclone: prefetchBw.trim() || '25M' },
        gc: { retention_days: Number(retentionDays) || 14, quarantine_days: Number(quarantineDays) || 7, require_backup_for_originals: requireBackupOrig },
        storage_host_backpressure: {
          worker_ids: bpWorkers.split(/[\s,，]+/).map((s) => s.trim()).filter(Boolean),
          net_mbps_threshold: Number(bpNetMbps) || 180,
          disk_busy_mbps_threshold: Number(bpDiskMbps) || 250,
          penalty_weight: Number(bpPenalty) || 5,
        },
      };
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
  const testPlugin = useMutation({
    mutationFn: (id: string) => narralumeApi.testPluginHook(id, { hook: 'transform_params', payload: { capability: 'color.grade', params: {} } }),
    onSuccess: (res) => {
      const ok = Boolean(res.executed);
      setToast(ok ? t('ops.pluginHookPassed', { defaultValue: '插件钩子实测执行成功' }) : t('ops.pluginHookEmpty', { defaultValue: '插件已响应钩子检测' }));
    },
    onError,
  });

  const quota = (storage.data?.quota ?? {}) as Record<string, unknown>;
  const services = (health.data?.services ?? {}) as Record<string, Record<string, unknown>>;
  const pluginList = (plugins.data?.plugins ?? []) as Array<Record<string, unknown>>;
  const legacyCount = Object.keys((plugins.data?.uninstalled_metadata ?? {}) as Record<string, unknown>).length;

  return (
    <Tabs.Root value={sub} onValueChange={(v) => setSub(v as 'storage' | 'health' | 'bundles')} data-testid="ops-storage-panel" className="space-y-5 text-[13px] text-[var(--text)]">
      <Tabs.List aria-label={t('ops.tabs', { defaultValue: '运维分区' })} className="flex flex-wrap gap-2">
        {([['storage', t('settings.storage', { defaultValue: '存储与清理' }), HardDrive], ['health', t('settings.diagnostics', { defaultValue: '系统诊断' }), Activity], ['bundles', `${t('settings.bundles', { defaultValue: '版本快照' })}与${t('settings.plugins', { defaultValue: '插件管理' })}`, Package]] as const).map(([id, label, Icon]) => (
          <Tabs.Trigger key={id} value={id} data-testid={`ops-tab-${id}`} className={`${BTN} data-[state=active]:border-[var(--accent)] data-[state=active]:bg-[var(--accent-soft)]`}>
            <Icon className="h-3.5 w-3.5" />{label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>

      <Tabs.Content value="storage" className="space-y-4">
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
              <details data-testid="ops-storage-advanced" className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 px-3.5 py-2.5">
                <summary className="cursor-pointer font-medium text-[var(--text)]">{t('ops.advancedStorage', { defaultValue: '热缓存、预取限速、回收策略与背压阈值' })}</summary>
                <div className="mt-3 space-y-3 border-t border-[var(--border-subtle)] pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[12.5px] text-[var(--muted)]">{t('ops.hotCacheLabel', { defaultValue: '启用本地热缓存加速' })}</span>
                    <StudioSwitch ariaLabel="启用本地热缓存" checked={hotEnabled} onCheckedChange={setHotEnabled} />
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <input value={hotDir} onChange={(e) => setHotDir(e.target.value)} aria-label="热缓存目录路径" placeholder="热缓存路径（留空用默认目录）" className={FIELD} />
                    <input type="number" min={1} value={hotMaxGb} onChange={(e) => setHotMaxGb(e.target.value)} aria-label="热缓存上限 GB" placeholder="热缓存上限 GB（如 100）" className={FIELD} />
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <input type="number" min={1} value={prefetchMbps} onChange={(e) => setPrefetchMbps(e.target.value)} aria-label="预取限速 Mbps" placeholder="预取限速 Mbps（200）" className={FIELD} />
                    <input type="number" min={1} max={16} value={prefetchConc} onChange={(e) => setPrefetchConc(e.target.value)} aria-label="预取并发数" placeholder="预取并发（2）" className={FIELD} />
                    <input value={prefetchBw} onChange={(e) => setPrefetchBw(e.target.value)} aria-label="同步带宽上限" placeholder="同步限速（如 25M）" className={FIELD} />
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    <input type="number" min={0} max={3650} value={retentionDays} onChange={(e) => setRetentionDays(e.target.value)} aria-label="回收保留天数" placeholder="保留天数（14）" className={FIELD} />
                    <input type="number" min={1} max={365} value={quarantineDays} onChange={(e) => setQuarantineDays(e.target.value)} aria-label="隔离区保留天数" placeholder="隔离区天数（7）" className={FIELD} />
                    <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px]">
                      <span>原片需已备份才回收</span>
                      <StudioSwitch ariaLabel="原片需已备份才回收" checked={requireBackupOrig} onCheckedChange={setRequireBackupOrig} />
                    </label>
                  </div>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
                    <input value={bpWorkers} onChange={(e) => setBpWorkers(e.target.value)} aria-label="文件宿主机节点列表" placeholder="宿主机节点（逗号分隔）" className={FIELD} />
                    <input type="number" min={10} value={bpNetMbps} onChange={(e) => setBpNetMbps(e.target.value)} aria-label="网口背压阈值 Mbps" placeholder="网口背压 Mbps（180）" className={FIELD} />
                    <input type="number" min={10} value={bpDiskMbps} onChange={(e) => setBpDiskMbps(e.target.value)} aria-label="磁盘背压阈值 MB/s" placeholder="磁盘背压 MB/s（250）" className={FIELD} />
                    <input type="number" min={1} max={50} value={bpPenalty} onChange={(e) => setBpPenalty(e.target.value)} aria-label="背压惩罚权重" placeholder="惩罚权重（5）" className={FIELD} />
                  </div>
                </div>
              </details>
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
      </Tabs.Content>

      <Tabs.Content value="health" className="space-y-4">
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
      </Tabs.Content>

      <Tabs.Content value="bundles" className="space-y-4">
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
                  <div className="flex items-center gap-2">
                    <button type="button" disabled={testPlugin.isPending} onClick={() => testPlugin.mutate(String(p.id))} className={BTN}>{t('ops.testPluginHook', { defaultValue: '测试钩子' })}</button>
                    <button type="button" disabled={removePlugin.isPending} onClick={() => removePlugin.mutate(String(p.id))} className={BTN}>卸载</button>
                  </div>
                </li>
              ))}
              {plugins.data && pluginList.length === 0 && <li className="py-2 text-[var(--muted)]">尚未登记扩展插件{legacyCount > 0 ? `（已保留 ${legacyCount} 个卸载插件的旧项目信息）` : ''}。</li>}
            </ul>
          </div>
      </Tabs.Content>
      {confirmDialog}
    </Tabs.Root>
  );
};
