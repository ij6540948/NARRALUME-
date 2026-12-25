import React, { useState } from 'react';
import * as Tabs from '@radix-ui/react-tabs';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Cpu, Download, FolderCog, Gauge, Handshake, Loader2, Plug, Radar, RefreshCw, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { ClusterWorker, ProviderProbeResponse } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const BTN = 'inline-flex h-8 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 text-[12.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)] disabled:opacity-50';
const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const SCOPES = ['director.plan', 'script.adapt', 'vision.deep', 'market.interpret', 'quality.semantic'] as const;
const SCOPE_LABELS: Record<string, string> = {
  'director.plan': '导演统筹',
  'script.adapt': '剧本改编',
  'vision.deep': '深度看图',
  'market.interpret': '市场解读',
  'quality.semantic': '画面质检',
};
const ROLE_SCHEMA: Record<string, string> = {
  'director.plan': 'ShotList',
  'script.adapt': 'Script',
  'vision.deep': 'SceneAnalysis',
  'market.interpret': 'MarketBrief',
  'quality.semantic': 'QualityReport',
};
const CAP_LABELS: Record<string, string> = {
  text: '文本生成',
  image: '视觉看图',
  video: '视频理解',
  audio: '语音理解',
  web_search: '联网检索',
  structured_output: '结构化输出',
  tools: '工具权限',
};

/** 集群资源池、路由策略、节点测速、模型目录切换、单订阅管理与人工交接面板。 */
export const ClusterProvidersPanel: React.FC<{ workers: ClusterWorker[] }> = ({ workers }) => {
  const { t } = useTranslation();
  const { projects, setToast } = useStudioStore();
  const cache = useQueryClient();
  const [sub, setSub] = useState<'pools' | 'policy' | 'providers'>('pools');
  const [benchHost, setBenchHost] = useState('127.0.0.1');
  const [benchPort, setBenchPort] = useState('5201');
  const [benchSec, setBenchSec] = useState('3');
  const [benchGbps, setBenchGbps] = useState('10');
  const [dirWorker, setDirWorker] = useState(workers[0]?.id ?? '');
  const [dirLines, setDirLines] = useState('');
  const [dirResult, setDirResult] = useState('');
  const [maxParallel, setMaxParallel] = useState('1');
  const [policyNote, setPolicyNote] = useState('');
  const [enableRx6700, setEnableRx6700] = useState(false);
  const [enableRx6600, setEnableRx6600] = useState(false);
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [approved, setApproved] = useState(false);
  const [providerId, setProviderId] = useState('');
  const [drainMode, setDrainMode] = useState<'drain' | 'cancel'>('drain');
  const [scopes, setScopes] = useState<string[]>(['director.plan', 'script.adapt']);
  const [probeOut, setProbeOut] = useState<ProviderProbeResponse | null>(null);
  const [cogProject, setCogProject] = useState(projects[0]?.id ?? '');
  const [cogRole, setCogRole] = useState<string>('director.plan');
  const [cogPrompt, setCogPrompt] = useState('');
  const [taskId, setTaskId] = useState('');
  const [taskInfo, setTaskInfo] = useState<Record<string, unknown> | null>(null);
  const [handoffExport, setHandoffExport] = useState<Record<string, unknown> | null>(null);
  const [handoffInput, setHandoffInput] = useState('');

  const pools = useQuery({ queryKey: ['cluster-pools'], queryFn: narralumeApi.clusterPools, enabled: sub === 'pools' });
  const bench = useQuery({ queryKey: ['cluster-bench'], queryFn: narralumeApi.getNetworkBench, enabled: sub === 'pools' });
  const providers = useQuery({ queryKey: ['v3-providers'], queryFn: narralumeApi.listProviders, enabled: sub === 'providers' });

  const onError = (err: Error) => setToast(err.message);
  const runBench = useMutation({
    mutationFn: () => narralumeApi.runNetworkBench({ target_host: benchHost.trim() || '127.0.0.1', port: Number(benchPort) || 5201, seconds: Number(benchSec) || 3, bidir: true, link_nominal_gbps: Number(benchGbps) || 10 }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['cluster-bench'] }); setToast(t('cluster.benchDone', { defaultValue: '节点双向网络测速已完成' })); },
    onError,
  });
  const saveDirs = useMutation({
    mutationFn: () => narralumeApi.updateWorkerModelDirs(dirWorker || workers[0]?.id || '', dirLines.split(/\r?\n|,/).map((s) => s.trim()).filter(Boolean)),
    onSuccess: (res) => { setDirResult(`已同步 ${res.model_dirs.length} 个模型目录${res.redownload_required ? '' : '，无需重新下载模型'}`); setToast('节点模型目录已切换'); },
    onError,
  });
  const doPreview = useMutation({
    mutationFn: () =>
      narralumeApi.previewClusterPolicy({
        change: {
          max_parallel_per_gpu: Number(maxParallel) || 1,
          ...(enableRx6700 || enableRx6600 ? { aux_amd_opt_in: { enable_rx6700: enableRx6700, enable_rx6600: enableRx6600 } } : {}),
          ...(policyNote.trim() ? { note: policyNote.trim() } : {}),
        },
      }),
    onSuccess: (res) => { setPreview(res); setApproved(false); },
    onError,
  });
  const doApply = useMutation({
    mutationFn: () => narralumeApi.applyClusterPolicy({ preview_id: String(preview?.preview_id ?? ''), operator_approval: approved, idempotency_key: crypto.randomUUID() }),
    onSuccess: (res) => { setToast(`策略已${res.queued_or_denied === 'applied' ? '生效' : '拒绝'}（版本 ${res.new_revision}）`); setPreview(null); void cache.invalidateQueries({ queryKey: ['cluster-pools'] }); },
    onError,
  });
  const connect = useMutation({
    mutationFn: () => narralumeApi.connectProvider({ provider_id: providerId || providers.data?.clients[0]?.id || '', consent_scope: scopes, idempotency_key: crypto.randomUUID() }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['v3-providers'] }); setToast('已建立外部单订阅连接'); },
    onError,
  });
  const switchProv = useMutation({
    mutationFn: (target: string | null) =>
      narralumeApi.switchProvider({
        target_provider_or_null: target,
        consent_scope: scopes,
        drain_or_cancel: drainMode,
        idempotency_key: crypto.randomUUID(),
      }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['v3-providers'] }); setToast(t('cluster.switched', { defaultValue: '已切换外部单订阅并保留授权范围' })); },
    onError,
  });
  const disconnect = useMutation({
    mutationFn: (connectionId: string) => narralumeApi.disconnectProvider({ connection_id: connectionId, drain_or_cancel: drainMode }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['v3-providers'] }); setToast(t('cluster.disconnected', { defaultValue: '已断开外部订阅连接' })); },
    onError,
  });
  const probeProv = useMutation({
    mutationFn: (pid: string) => narralumeApi.probeProvider(pid),
    onSuccess: (res) => { setProbeOut(res); setToast(res.available ? t('cluster.probeReady', { defaultValue: '能力探测完成：服务商可用' }) : t('cluster.probeUnavailable', { defaultValue: '能力探测完成：当前不可用，可改用本地或人工交接' })); },
    onError,
  });
  const createCog = useMutation({
    mutationFn: () =>
      narralumeApi.createCognitionTask({
        project_id: cogProject || projects[0]?.id || 'desk',
        role: cogRole,
        schema_id: ROLE_SCHEMA[cogRole] ?? 'Script',
        prompt: cogPrompt.trim(),
        idempotency_key: crypto.randomUUID(),
      }),
    onSuccess: (res) => { setTaskId(res.task_id); setTaskInfo(res); setHandoffExport(null); setToast(t('cluster.cognitionCreated', { defaultValue: '已创建认知协作任务' })); },
    onError,
  });
  const inspectCog = useMutation({ mutationFn: () => narralumeApi.getCognitionTask(taskId.trim()), onSuccess: setTaskInfo, onError });
  const exportHandoff = useMutation({ mutationFn: () => narralumeApi.cognitionHandoff(taskId.trim(), { action: 'export' }), onSuccess: setHandoffExport, onError });
  const importHandoff = useMutation({
    mutationFn: async () => {
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(handoffInput) as Record<string, unknown>;
      } catch {
        throw new Error(t('cluster.handoffFormatError', { defaultValue: '回传内容格式有误，请粘贴完整结构化内容' }));
      }
      return narralumeApi.cognitionHandoff(taskId.trim(), {
        action: 'import',
        expected_schema: ROLE_SCHEMA[cogRole] ?? undefined,
        payload: parsed,
        handoff_id: String(taskInfo?.handoff_id ?? handoffExport?.handoff_bundle_id ?? '') || undefined,
        confirmation_token: crypto.randomUUID(),
        idempotency_key: crypto.randomUUID(),
      });
    },
    onSuccess: (res) => { setTaskInfo(res); setHandoffInput(''); setToast(t('cluster.handoffImported', { defaultValue: '人工交接结果已校验入库' })); },
    onError,
  });

  const activeConn = providers.data?.active_provider_or_null ?? null;
  const activeWorkerId = dirWorker || workers[0]?.id || '';
  const selectedProviderId = providerId || providers.data?.clients[0]?.id || '';
  const envelopeText = handoffExport?.envelope ? JSON.stringify(handoffExport.envelope, null, 2) : '';
  const envelopePreviewText = envelopeText.replace(/\bJSON\b/gi, '结构化数据');
  const downloadEnvelope = () => {
    if (!envelopeText) return;
    const blob = new Blob([envelopeText], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(handoffExport?.handoff_bundle_id ?? 'handoff-bundle')}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Tabs.Root value={sub} onValueChange={(v) => setSub(v as 'pools' | 'policy' | 'providers')} data-testid="cluster-providers-panel" className="space-y-5 text-[13px] text-[var(--text)]">
      <Tabs.List aria-label={t('cluster.tabs', { defaultValue: '集群与连接分区' })} className="studio-tabs-list">
        {([['pools', t('cluster.tabPools', { defaultValue: '资源池与测速' }), Cpu], ['policy', t('cluster.tabPolicy', { defaultValue: '目录与调度策略' }), FolderCog], ['providers', t('cluster.tabProviders', { defaultValue: '单订阅与人工交接' }), Plug]] as const).map(([id, label, Icon]) => (
          <Tabs.Trigger key={id} value={id} data-testid={`cluster-tab-${id}`} className="studio-tab-trigger">
            <Icon className="h-3.5 w-3.5" />{label}
          </Tabs.Trigger>
        ))}
      </Tabs.List>

      <Tabs.Content value="pools" className="space-y-4">
          {pools.error && <p role="alert" className="text-[var(--error)]">{(pools.error as Error).message}</p>}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[repeat(2,minmax(0,1fr))]">
            {(pools.data?.pools ?? []).map((p) => (
              <div key={p.pool_id} className="surface-card space-y-1.5 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold">{p.pool_id}</span>
                  <span className={`shrink-0 whitespace-nowrap text-[12px] font-medium ${p.online_devices.length ? 'text-[var(--success)]' : 'text-[var(--muted)]'}`}>{p.online_devices.length ? `${p.online_devices.length} 台在线` : '暂无设备'}</span>
                </div>
                {p.device_role && <p className="text-[12.5px] text-[var(--muted)]">{p.device_role}</p>}
                <p className="metric-num text-[12px] text-[var(--muted)]">已认证能力：{p.qualification.length} 项 · 许可任务：{p.capabilities.length} 类</p>
                {p.hold_reason && <p className="text-[12px] text-[var(--warning)]">{p.hold_reason}</p>}
              </div>
            ))}
          </div>
          <div className="surface-card space-y-3 p-4">
            <h3 className="flex items-center gap-1.5 font-medium"><Gauge className="h-4 w-4 text-[var(--accent)]" />节点局域网测速</h3>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <input value={benchHost} onChange={(e) => setBenchHost(e.target.value)} aria-label="测速目标地址" placeholder="目标地址（127.0.0.1）" className={FIELD} />
              <input type="number" value={benchPort} onChange={(e) => setBenchPort(e.target.value)} aria-label="端口" placeholder="端口 5201" className={FIELD} />
              <input type="number" value={benchSec} onChange={(e) => setBenchSec(e.target.value)} aria-label="测速秒数" placeholder="时长秒" className={FIELD} />
              <input type="number" value={benchGbps} onChange={(e) => setBenchGbps(e.target.value)} aria-label="标称带宽 Gbps" placeholder="标称 Gbps" className={FIELD} />
            </div>
            <button type="button" disabled={runBench.isPending} onClick={() => runBench.mutate()} className={BTN}>
              {runBench.isPending && <Loader2 className="h-3.5 w-3.5 animate-spin" />}开始双向测速
            </button>
            <ul className="divide-y divide-[var(--border-subtle)] text-[12.5px]">
              {(bench.data?.items ?? []).slice(0, 5).map((item, idx) => (
                <li key={String(item.id ?? idx)} className="space-y-1 py-2">
                  <div className="flex flex-wrap justify-between gap-2">
                    <span className="font-medium">
                      {String(item.target_host ?? '本机')} · 上行 {String(item.send_mbps ?? '-')} Mbps（{String(item.send_MBps ?? '-')} MB/s） / 下行 {String(item.recv_mbps ?? '-')} Mbps（{String(item.recv_MBps ?? '-')} MB/s）
                    </span>
                    <span className="text-[var(--muted)]">{item.recorded_at ? new Date(String(item.recorded_at)).toLocaleString('zh-CN') : ''}</span>
                  </div>
                  <p className="text-[12px] text-[var(--muted)]">
                    延迟 {item.rtt_ms != null ? `${String(item.rtt_ms)} ms` : '未上报'} · 重传 {String(item.retransmits ?? 0)} 次 · 理论上限 {String(item.theoretical_max_MBps ?? '-')} MB/s
                    {item.unit_note ? `（${String(item.unit_note)}）` : ''}
                  </p>
                </li>
              ))}
              {bench.data && bench.data.items.length === 0 && <li className="py-1.5 text-[var(--muted)]">还没有测速记录。</li>}
            </ul>
          </div>
      </Tabs.Content>

      <Tabs.Content value="policy" className="space-y-4">
          <div className="surface-card space-y-3 p-4">
            <h3 className="font-semibold">节点模型目录切换（免重下）</h3>
            {workers.length > 0 ? (
              <StudioSelect ariaLabel="选择算力节点" value={activeWorkerId} onValueChange={setDirWorker} options={workers.map((w) => ({ value: w.id, label: `${w.gpu_name}（${w.id}）` }))} />
            ) : (
              <input value={dirWorker} onChange={(e) => setDirWorker(e.target.value)} aria-label="算力节点标识" placeholder="暂无在线节点，可手填节点标识" className={FIELD} />
            )}
            <textarea rows={2} value={dirLines} onChange={(e) => setDirLines(e.target.value)} aria-label="模型目录绝对路径" placeholder="每行一个绝对路径，例如 D:\Models 或 /mnt/models" className={FIELD} />
            <button type="button" disabled={!activeWorkerId || !dirLines.trim() || saveDirs.isPending} onClick={() => saveDirs.mutate()} className={BTN}>切换模型目录</button>
            {dirResult && <p role="status" className="text-[12.5px] text-[var(--success)]">{dirResult}</p>}
          </div>
          <div className="surface-card space-y-3 p-4">
            <h3 className="flex items-center gap-1.5 font-semibold"><ShieldAlert className="h-4 w-4 text-[var(--accent)]" />集群调度策略预览与应用</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input type="number" min={1} max={4} value={maxParallel} onChange={(e) => setMaxParallel(e.target.value)} aria-label="单卡最大并发" placeholder="单卡最大并发数" className={FIELD} />
              <input value={policyNote} onChange={(e) => setPolicyNote(e.target.value)} aria-label="调整说明" placeholder="策略调整说明（可选）" className={FIELD} />
            </div>
            <div data-testid="amd-opt-in-controls" className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[12px]">
              <p className="font-medium text-[var(--text)]">{t('cluster.amdOptInTitle', { defaultValue: '可选 AMD 辅助节点显式准入（默认关闭）' })}</p>
              <label className="flex items-center gap-2 text-[var(--muted)]">
                <input type="checkbox" data-testid="amd-optin-rx6700" checked={enableRx6700} onChange={(e) => setEnableRx6700(e.target.checked)} className="accent-[var(--accent)]" />
                <span>{t('cluster.amdOptInRx6700', { defaultValue: '显式启用 RX 6700（10GB，需已通过 Windows 后端探针测试）' })}</span>
              </label>
              <label className="flex items-center gap-2 text-[var(--muted)]">
                <input type="checkbox" data-testid="amd-optin-rx6600" checked={enableRx6600} onChange={(e) => setEnableRx6600(e.target.checked)} className="accent-[var(--accent)]" />
                <span>{t('cluster.amdOptInRx6600', { defaultValue: '显式启用 RX 6600（8GB，默认不启，启用后仅承接轻型兼容任务）' })}</span>
              </label>
            </div>
            <button type="button" disabled={doPreview.isPending} onClick={() => doPreview.mutate()} className={BTN}>预览策略影响</button>
            {preview && (
              <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[12.5px]">
                <p>预览编号：{String(preview.preview_id ?? '')} · 校验：{Array.isArray(preview.violations) && preview.violations.length ? preview.violations.join('；') : '通过硬件隔离校验'}</p>
                <label className="flex items-center gap-2"><input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} className="accent-[var(--accent)]" />我已确认变更影响并批准应用</label>
                <button type="button" disabled={!approved || doApply.isPending} onClick={() => doApply.mutate()} className={BTN}>应用策略</button>
              </div>
            )}
          </div>
      </Tabs.Content>

      <Tabs.Content value="providers" className="space-y-4">
          {providers.error && <p role="alert" className="text-[var(--error)]">{(providers.error as Error).message}</p>}
          <div className="surface-card space-y-3.5 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-semibold">{t('cluster.providerTitle', { defaultValue: '外部单订阅连接管理' })}</h3>
              <span className="text-[12px] text-[var(--muted)]">{activeConn ? `当前激活：${activeConn.provider_id}（已授权 ${activeConn.consent_scope.length} 项）` : '当前未激活外部单订阅'}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {SCOPES.map((sc) => (
                <label key={sc} title={sc} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-[12px]">
                  <input type="checkbox" checked={scopes.includes(sc)} onChange={() => setScopes((prev) => (prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]))} className="accent-[var(--accent)]" />{SCOPE_LABELS[sc] ?? sc}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(providers.data?.clients?.length ?? 0) > 0 && (
                <StudioSelect ariaLabel="选择外部订阅" value={selectedProviderId} onValueChange={setProviderId} options={providers.data!.clients.map((c) => ({ value: c.id, label: `${c.name}${c.installed ? '' : '（未安装）'}` }))} />
              )}
              <StudioSelect
                ariaLabel="切换时处理方式"
                value={drainMode}
                onValueChange={(v) => setDrainMode(v as 'drain' | 'cancel')}
                options={[
                  { value: 'drain', label: '等在跑任务完成再切换' },
                  { value: 'cancel', label: '立即取消在跑任务' },
                ]}
              />
              {!activeConn && <button type="button" disabled={connect.isPending || scopes.length === 0 || !selectedProviderId} onClick={() => connect.mutate()} className={BTN}>建立连接</button>}
              {activeConn && <button type="button" disabled={switchProv.isPending || scopes.length === 0 || !selectedProviderId} onClick={() => switchProv.mutate(selectedProviderId)} className={BTN}>切换订阅</button>}
              {activeConn && <button type="button" disabled={disconnect.isPending} onClick={() => disconnect.mutate(activeConn.connection_id)} className={BTN}>断开连接</button>}
              {selectedProviderId && (
                <button type="button" data-testid="probe-provider-btn" disabled={probeProv.isPending} onClick={() => probeProv.mutate(selectedProviderId)} className={BTN}>
                  {probeProv.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Radar className="h-3.5 w-3.5" />}探测实际可用能力
                </button>
              )}
            </div>
            {probeOut && (
              <div data-testid="provider-probe-result" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[12px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={probeOut.available ? 'font-medium text-[var(--success)]' : 'font-medium text-[var(--warning)]'}>
                    {probeOut.available ? '已探测可用' : `不可用：${probeOut.reason || probeOut.status}`}
                  </span>
                  <span className="text-[var(--muted)]">探测有效至：{new Date(probeOut.expires_at).toLocaleString('zh-CN')}</span>
                </div>
                <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                  {Object.entries(probeOut.capabilities).map(([cap, info]) => (
                    <li key={cap} className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)] px-2.5 py-1.5">
                      <span title={cap}>{CAP_LABELS[cap] ?? cap}</span>
                      <span className={info.supported ? 'text-[var(--success)]' : 'text-[var(--muted)]'} title={info.reason}>{info.supported ? '支持' : '不支持'}</span>
                    </li>
                  ))}
                </ul>
                {probeOut.local_or_manual_alternatives.length > 0 && (
                  <div className="space-y-1 border-t border-[var(--border-subtle)] pt-2 text-[var(--muted)]">
                    <p className="font-medium text-[var(--text)]">本地或人工替代方案：</p>
                    {probeOut.local_or_manual_alternatives.map((alt) => <p key={alt.mode}>• {alt.note}</p>)}
                  </div>
                )}
              </div>
            )}
          </div>
          <div className="surface-card space-y-3.5 p-5">
            <h3 className="flex items-center gap-1.5 font-semibold"><Handshake className="h-4 w-4 text-[var(--accent)]" />认知任务与人工交接</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <StudioSelect ariaLabel="关联项目" value={cogProject || projects[0]?.id || 'desk'} onValueChange={setCogProject} options={[{ value: 'desk', label: '工作台默认' }, ...projects.map((p) => ({ value: p.id, label: p.title }))]} />
              <StudioSelect ariaLabel="认知分工" value={cogRole} onValueChange={setCogRole} options={SCOPES.map((s) => ({ value: s, label: SCOPE_LABELS[s] ?? s }))} />
            </div>
            <input value={cogPrompt} onChange={(e) => setCogPrompt(e.target.value)} aria-label="任务要求" placeholder="填写希望外部 AI 完成的要求" className={FIELD} />
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={createCog.isPending} onClick={() => createCog.mutate()} className={BTN}>发起认知任务</button>
              <input value={taskId} onChange={(e) => setTaskId(e.target.value)} aria-label="认知任务编号" placeholder="已有任务编号" className={`${FIELD} max-w-[210px]`} />
              <button type="button" disabled={!taskId.trim() || inspectCog.isPending} onClick={() => inspectCog.mutate()} className={BTN}><RefreshCw className="h-3.5 w-3.5" />查状态</button>
              <button type="button" disabled={!taskId.trim() || exportHandoff.isPending} onClick={() => exportHandoff.mutate()} className={BTN}>导出交接包</button>
            </div>
            {taskInfo && <p role="status" className="text-[12.5px] text-[var(--muted)]">状态：{String(taskInfo.state ?? '')} · {String(taskInfo.route_reason ?? taskInfo.reason ?? '')}</p>}
            {handoffExport && (
              <div data-testid="handoff-envelope-preview" className="space-y-2 rounded-xl border border-[var(--accent)]/50 bg-[var(--bg)] p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12.5px] font-medium text-[var(--accent)]">交接包：{String(handoffExport.handoff_bundle_id ?? '')}</span>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => void navigator.clipboard.writeText(envelopeText).then(() => setToast('交接包内容已复制'))} className={BTN}><Copy className="h-3.5 w-3.5" />复制交接包</button>
                    <button type="button" onClick={downloadEnvelope} className={BTN}><Download className="h-3.5 w-3.5" />下载交接文件</button>
                  </div>
                </div>
                {envelopePreviewText && <pre className="max-h-[200px] overflow-auto rounded-lg bg-[var(--surface)] p-2.5 text-[11.5px] leading-relaxed text-[var(--text)]">{envelopePreviewText}</pre>}
              </div>
            )}
            <textarea rows={2} value={handoffInput} onChange={(e) => setHandoffInput(e.target.value)} aria-label="人工交接回传内容" placeholder="粘贴外部完成后的结构化结果" className={FIELD} />
            <button type="button" disabled={!taskId.trim() || !handoffInput.trim() || importHandoff.isPending} onClick={() => importHandoff.mutate()} className={BTN}>校验并回传结果</button>
          </div>
      </Tabs.Content>
    </Tabs.Root>
  );
};
