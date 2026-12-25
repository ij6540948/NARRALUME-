import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cpu, FolderCog, Gauge, Handshake, Loader2, Plug, RefreshCw, ShieldAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import type { ClusterWorker } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const BTN = 'inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const FIELD = 'w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const SCOPES = ['director.plan', 'script.adapt', 'vision.deep', 'market.interpret', 'quality.semantic'] as const;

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
  const [preview, setPreview] = useState<Record<string, unknown> | null>(null);
  const [approved, setApproved] = useState(false);
  const [providerId, setProviderId] = useState('');
  const [scopes, setScopes] = useState<string[]>(['director.plan', 'script.adapt']);
  const [cogProject, setCogProject] = useState(projects[0]?.id ?? '');
  const [cogRole, setCogRole] = useState('director.plan');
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
    mutationFn: () => narralumeApi.previewClusterPolicy({ change: { max_parallel_per_gpu: Number(maxParallel) || 1, ...(policyNote.trim() ? { note: policyNote.trim() } : {}) } }),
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
    mutationFn: (target: string | null) => narralumeApi.switchProvider({ target_provider_or_null: target, idempotency_key: crypto.randomUUID() }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['v3-providers'] }); setToast('已切换外部单订阅'); },
    onError,
  });
  const disconnect = useMutation({
    mutationFn: (connectionId: string) => narralumeApi.disconnectProvider({ connection_id: connectionId }),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['v3-providers'] }); setToast('已断开外部订阅连接'); },
    onError,
  });
  const createCog = useMutation({
    mutationFn: () => narralumeApi.createCognitionTask({ project_id: cogProject || projects[0]?.id || 'desk', role: cogRole, prompt: cogPrompt.trim(), idempotency_key: crypto.randomUUID() }),
    onSuccess: (res) => { setTaskId(res.task_id); setTaskInfo(res); setHandoffExport(null); setToast('已创建认知协作任务'); },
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
        throw new Error('回传内容格式有误，请粘贴完整结构化内容');
      }
      return narralumeApi.cognitionHandoff(taskId.trim(), { action: 'import', payload: parsed, handoff_id: String(taskInfo?.handoff_id ?? handoffExport?.handoff_bundle_id ?? '') || undefined, confirmation_token: crypto.randomUUID(), idempotency_key: crypto.randomUUID() });
    },
    onSuccess: (res) => { setTaskInfo(res); setHandoffInput(''); setToast('人工交接结果已校验入库'); },
    onError,
  });

  const activeConn = providers.data?.active_provider_or_null ?? null;
  const activeWorkerId = dirWorker || workers[0]?.id || '';

  return (
    <div data-testid="cluster-providers-panel" className="space-y-5 text-[13px] text-[var(--text)]">
      <div role="tablist" aria-label={t('cluster.tabs', { defaultValue: '集群与连接分区' })} className="flex flex-wrap gap-2">
        {([['pools', '资源池与测速', Cpu], ['policy', '目录与调度策略', FolderCog], ['providers', '单订阅与人工交接', Plug]] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" role="tab" aria-selected={sub === id} onClick={() => setSub(id)} className={`${BTN} ${sub === id ? 'border-[var(--accent)] bg-[var(--accent-soft)]' : ''}`}>
            <Icon className="h-3.5 w-3.5" />{label}
          </button>
        ))}
      </div>

      {sub === 'pools' && (
        <div className="space-y-4">
          {pools.error && <p role="alert" className="text-[var(--error)]">{(pools.error as Error).message}</p>}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {(pools.data?.pools ?? []).map((p) => (
              <div key={p.pool_id} className="space-y-1.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{p.pool_id}</span>
                  <span className={p.online_devices.length ? 'text-[var(--success)]' : 'text-[var(--muted)]'}>{p.online_devices.length ? `${p.online_devices.length} 台在线` : '暂无设备'}</span>
                </div>
                {p.device_role && <p className="text-[12.5px] text-[var(--muted)]">{p.device_role}</p>}
                <p className="text-[12px] text-[var(--muted)]">已认证能力：{p.qualification.length} 项 · 许可任务：{p.capabilities.length} 类</p>
                {p.hold_reason && <p className="text-[12px] text-[var(--warning)]">{p.hold_reason}</p>}
              </div>
            ))}
          </div>
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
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
                <li key={String(item.id ?? idx)} className="flex flex-wrap justify-between gap-2 py-1.5">
                  <span>{String(item.target_host ?? '本机')} · 上行 {String(item.tx_mbps ?? item.send_mbps ?? '-')} / 下行 {String(item.rx_mbps ?? item.recv_mbps ?? '-')} Mbps</span>
                  <span className="text-[var(--muted)]">{item.recorded_at ? new Date(String(item.recorded_at)).toLocaleString('zh-CN') : ''}</span>
                </li>
              ))}
              {bench.data && bench.data.items.length === 0 && <li className="py-1.5 text-[var(--muted)]">还没有测速记录。</li>}
            </ul>
          </div>
        </div>
      )}

      {sub === 'policy' && (
        <div className="space-y-4">
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="font-medium">节点模型目录切换（免重下）</h3>
            {workers.length > 0 ? (
              <StudioSelect ariaLabel="选择算力节点" value={activeWorkerId} onValueChange={setDirWorker} options={workers.map((w) => ({ value: w.id, label: `${w.gpu_name}（${w.id}）` }))} />
            ) : (
              <input value={dirWorker} onChange={(e) => setDirWorker(e.target.value)} aria-label="算力节点标识" placeholder="暂无在线节点，可手填节点标识" className={FIELD} />
            )}
            <textarea rows={2} value={dirLines} onChange={(e) => setDirLines(e.target.value)} aria-label="模型目录绝对路径" placeholder="每行一个绝对路径，例如 D:\Models 或 /mnt/models" className={FIELD} />
            <button type="button" disabled={!activeWorkerId || !dirLines.trim() || saveDirs.isPending} onClick={() => saveDirs.mutate()} className={BTN}>切换模型目录</button>
            {dirResult && <p role="status" className="text-[12.5px] text-[var(--success)]">{dirResult}</p>}
          </div>
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="flex items-center gap-1.5 font-medium"><ShieldAlert className="h-4 w-4 text-[var(--accent)]" />集群调度策略预览与应用</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <input type="number" min={1} max={4} value={maxParallel} onChange={(e) => setMaxParallel(e.target.value)} aria-label="单卡最大并发" placeholder="单卡最大并发数" className={FIELD} />
              <input value={policyNote} onChange={(e) => setPolicyNote(e.target.value)} aria-label="调整说明" placeholder="策略调整说明（可选）" className={FIELD} />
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
        </div>
      )}

      {sub === 'providers' && (
        <div className="space-y-4">
          {providers.error && <p role="alert" className="text-[var(--error)]">{(providers.error as Error).message}</p>}
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="font-medium">外部单订阅连接管理</h3>
              <span className="text-[12px] text-[var(--muted)]">{activeConn ? `当前激活：${activeConn.provider_id}` : '当前未激活外部单订阅'}</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {SCOPES.map((sc) => (
                <label key={sc} className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] px-2.5 py-1 text-[12px]">
                  <input type="checkbox" checked={scopes.includes(sc)} onChange={() => setScopes((prev) => (prev.includes(sc) ? prev.filter((x) => x !== sc) : [...prev, sc]))} className="accent-[var(--accent)]" />{sc}
                </label>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {(providers.data?.clients?.length ?? 0) > 0 && (
                <StudioSelect ariaLabel="选择外部订阅" value={providerId || providers.data!.clients[0].id} onValueChange={setProviderId} options={providers.data!.clients.map((c) => ({ value: c.id, label: `${c.name}${c.installed ? '' : '（未安装）'}` }))} />
              )}
              {!activeConn && <button type="button" disabled={connect.isPending || scopes.length === 0} onClick={() => connect.mutate()} className={BTN}>建立连接</button>}
              {activeConn && <button type="button" disabled={switchProv.isPending} onClick={() => switchProv.mutate(providerId || providers.data?.clients[0]?.id || null)} className={BTN}>切换订阅</button>}
              {activeConn && <button type="button" disabled={disconnect.isPending} onClick={() => disconnect.mutate(activeConn.connection_id)} className={BTN}>断开连接</button>}
            </div>
          </div>
          <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <h3 className="flex items-center gap-1.5 font-medium"><Handshake className="h-4 w-4 text-[var(--accent)]" />认知任务与人工交接</h3>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <StudioSelect ariaLabel="关联项目" value={cogProject || projects[0]?.id || 'desk'} onValueChange={setCogProject} options={[{ value: 'desk', label: '工作台默认' }, ...projects.map((p) => ({ value: p.id, label: p.title }))]} />
              <StudioSelect ariaLabel="认知分工" value={cogRole} onValueChange={setCogRole} options={SCOPES.map((s) => ({ value: s, label: s }))} />
            </div>
            <input value={cogPrompt} onChange={(e) => setCogPrompt(e.target.value)} aria-label="任务要求" placeholder="填写希望外部 AI 完成的要求" className={FIELD} />
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" disabled={createCog.isPending} onClick={() => createCog.mutate()} className={BTN}>发起认知任务</button>
              <input value={taskId} onChange={(e) => setTaskId(e.target.value)} aria-label="认知任务编号" placeholder="已有任务编号" className={`${FIELD} max-w-[210px]`} />
              <button type="button" disabled={!taskId.trim() || inspectCog.isPending} onClick={() => inspectCog.mutate()} className={BTN}><RefreshCw className="h-3.5 w-3.5" />查状态</button>
              <button type="button" disabled={!taskId.trim() || exportHandoff.isPending} onClick={() => exportHandoff.mutate()} className={BTN}>导出交接包</button>
            </div>
            {taskInfo && <p role="status" className="text-[12.5px] text-[var(--muted)]">状态：{String(taskInfo.state ?? '')} · {String(taskInfo.route_reason ?? taskInfo.reason ?? '')}</p>}
            {handoffExport && <p className="text-[12px] text-[var(--accent)]">交接包：{String(handoffExport.handoff_bundle_id ?? '')}（已生成，可在下方回传结果）</p>}
            <textarea rows={2} value={handoffInput} onChange={(e) => setHandoffInput(e.target.value)} aria-label="人工交接回传内容" placeholder="粘贴外部完成后的结构化结果" className={FIELD} />
            <button type="button" disabled={!taskId.trim() || !handoffInput.trim() || importHandoff.isPending} onClick={() => importHandoff.mutate()} className={BTN}>校验并回传结果</button>
          </div>
        </div>
      )}
    </div>
  );
};
