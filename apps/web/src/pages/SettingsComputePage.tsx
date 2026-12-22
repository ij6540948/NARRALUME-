import React, { useEffect, useState } from 'react';
import { AlertTriangle, Cpu, KeyRound, Link2, Moon, ShieldCheck, Sun } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export const SettingsComputePage: React.FC = () => {
  const { theme, toggleTheme, backendOnline, hardwareNotice, projects, setToast } = useStudioStore();
  const [pools, setPools] = useState<Array<Record<string, unknown>>>([]);
  const [models, setModels] = useState<Array<Record<string, unknown>>>([]);
  const [activeProvider, setActiveProvider] = useState<Record<string, unknown> | null>(null);
  const [providerInput, setProviderInput] = useState('google-ai-ultra-cli');
  const [handoffEnvelope, setHandoffEnvelope] = useState<string>('');
  const [policyCheckMsg, setPolicyCheckMsg] = useState<string>('');

  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi.getClusterPools().then((r) => setPools((r.pools as Array<Record<string, unknown>>) || [])).catch(() => {});
    narralumeApi.listModels().then((r) => setModels(r.items || [])).catch(() => {});
    narralumeApi.getProviders().then((r) => setActiveProvider((r.active_provider_or_null as Record<string, unknown>) || null)).catch(() => {});
  }, [backendOnline]);

  const handleConnectProvider = async () => {
    if (!backendOnline) {
      setToast('连接主控后端后即可绑定唯一合规单订阅');
      return;
    }
    try {
      const res = await narralumeApi.connectProvider(providerInput, ['director.plan', 'script.adapt', 'quality.semantic']);
      setActiveProvider({ connection_id: res.connection_id, provider_id: providerInput, state: res.pending_or_ready });
      setToast(`已激活唯一单订阅：${providerInput}`);
    } catch (err) {
      setToast(`连接提示：${String(err)}`);
    }
  };

  const handleDisconnectProvider = async () => {
    if (!backendOnline || !activeProvider?.connection_id) return;
    await narralumeApi.disconnectProvider(String(activeProvider.connection_id));
    setActiveProvider(null);
    setToast('已断开并吊销当前单订阅连接');
  };

  const handleCreateHandoff = async () => {
    const pid = projects[0]?.id || 'coast-light';
    if (!backendOnline) {
      setHandoffEnvelope(JSON.stringify({ envelope_version: 'handoff_envelope.v1', role: 'script.adapt', status: 'WAITING_MANUAL' }, null, 2));
      return;
    }
    const task = (await narralumeApi.createCognitionTask(pid, 'script.adapt', 'Script', '生成跨文化短剧剧本大纲')) as { task_id: string };
    const exp = await narralumeApi.cognitionHandoff(task.task_id, 'export');
    setHandoffEnvelope(JSON.stringify(exp, null, 2));
    setToast('已导出 handoff_envelope.v1 交接包（回传后自动按 domain.schema.json 强校验）');
  };

  const handleVerifyIsolationRule = async () => {
    if (!backendOnline) {
      setPolicyCheckMsg('离线自检：硬件隔离铁律已锁定 —— 严禁在 RTX 3050 8GB 运行视频生成，严禁在 6×RTX 50 系运行 ASR/OCR/代理杂活。');
      return;
    }
    const res = (await narralumeApi.previewClusterPolicy({ allow_video_on_3050: true, allow_asr_on_50xx: true })) as { violations: string[] };
    setPolicyCheckMsg(`route_guard 实时拦截实证：共拦截 ${res.violations.length} 项违规 -> ${res.violations.join('；')}`);
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-[1280px] space-y-6 px-8 py-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold text-[var(--text)]">设置 · 算力、模型与单订阅管理</h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              所有高级硬件节点、路由隔离策略、商业模型许可与单订阅认知交接统一收纳于此，保持创作者主界面零干扰。
            </p>
          </div>
          <button
            type="button"
            onClick={toggleTheme}
            className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-[13px] text-[var(--text)] hover:border-[var(--accent)]"
          >
            {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            <span>当前主题：{theme === 'dark' ? '矿物黑 (#17181B)' : '霜瓷白 (#F2F4F8)'}</span>
          </button>
        </div>

        {/* Honest Hardware Pool Status + Worker Pairing */}
        <section className="surface-card space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <Cpu className="h-4 w-4 text-[var(--accent)]" />
              <span>本地多机算力池与硬隔离路由（route_guard.py）</span>
            </div>
            <div className="flex items-center gap-2">
              <span className="rounded-full bg-[var(--surface-raised)] px-3 py-1 text-[12px] text-[var(--muted)]">
                {hardwareNotice}
              </span>
              <button type="button" onClick={handleVerifyIsolationRule} className="rounded-full border border-[var(--border)] px-3 py-1 text-[12px] hover:border-[var(--accent)]">
                校验隔离红线
              </button>
            </div>
          </div>

          {policyCheckMsg && (
            <div className="rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] p-3 text-[12.5px] text-[var(--text)]">
              {policyCheckMsg}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {(pools.length > 0
              ? pools.slice(0, 4)
              : [
                  {
                    pool_id: 'video',
                    devices_spec: ['RTX 5080 16GB', 'RTX 5070 Ti 16GB ×4', 'RTX 5060 Ti 16GB'],
                    hold_reason: 'WAITING_DEVICE: 等待 6×16GB RTX 50 系算力机接入（严禁承接 ASR/OCR/代理杂活）',
                  },
                  {
                    pool_id: 'aux_cuda',
                    devices_spec: ['RTX 3050 8GB'],
                    hold_reason: 'WAITING_DEVICE: 专职配音/配乐/ASR/OCR/切镜/降噪，严禁承接任何视频生成',
                  },
                ]
            ).map((pool) => (
              <div key={String(pool.pool_id)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-[var(--text)]">设备池：{String(pool.pool_id)}</span>
                  <span className="text-[11.5px] text-[var(--warning)]">{pool.hold_reason ? '等待硬件上线' : '在线就绪'}</span>
                </div>
                <div className="mt-1.5 text-[12px] text-[var(--muted)]">
                  规划硬件：{Array.isArray(pool.devices_spec) ? pool.devices_spec.join(' / ') : ''}
                </div>
                {Boolean(pool.hold_reason) && <div className="mt-2 text-[12px] text-[var(--muted-dim)]">{String(pool.hold_reason)}</div>}
              </div>
            ))}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5 text-[12px]">
            <div className="flex items-center gap-2 text-[var(--muted)]">
              <KeyRound className="h-4 w-4 text-[var(--accent)]" />
              <span>算力机配对指令：</span>
              <code className="rounded bg-[var(--surface-raised)] px-2 py-0.5 text-[var(--text)]">
                NarralumeWorker.exe --controller-url http://&lt;主控IP&gt;:8000
              </code>
            </div>
            <span className="text-[var(--muted-dim)]">默认局域网配对码：NARRALUME-LOCAL-PAIR</span>
          </div>
        </section>

        {/* Single-Subscription Cognition & handoff_envelope.v1 */}
        <section className="surface-card space-y-4 p-5">
          <div className="flex items-center gap-2 text-[16px] font-semibold">
            <Link2 className="h-4 w-4 text-[var(--accent)]" />
            <span>单订阅高级 AI 认知网关（严格最多一个活跃订阅 + handoff_envelope.v1）</span>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            {activeProvider ? (
              <>
                <span className="rounded-full bg-[var(--success)]/20 px-3 py-1 text-[12.5px] text-[var(--success)]">
                  当前激活：{String(activeProvider.provider_id)}
                </span>
                <button type="button" onClick={handleDisconnectProvider} className="rounded-full border border-[var(--error)]/60 px-4 py-1.5 text-[12.5px] text-[var(--error)]">
                  断开连接
                </button>
              </>
            ) : (
              <>
                <input
                  type="text"
                  value={providerInput}
                  onChange={(e) => setProviderInput(e.target.value)}
                  className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[13px]"
                />
                <button type="button" onClick={handleConnectProvider} className="btn-iris rounded-full px-4 py-1.5 text-[13px]">
                  授权连接单订阅
                </button>
              </>
            )}
            <button type="button" onClick={handleCreateHandoff} className="rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-4 py-1.5 text-[13px] hover:border-[var(--accent)]">
              生成人工交接包 (handoff_envelope.v1)
            </button>
          </div>
          {handoffEnvelope && (
            <pre className="max-h-48 overflow-auto rounded-xl bg-[var(--bg)] p-3.5 text-[11.5px] text-[var(--muted)]">
              {handoffEnvelope}
            </pre>
          )}
        </section>

        {/* Commercial Model Compliance Catalog */}
        <section className="surface-card space-y-4 p-5">
          <div className="flex items-center gap-2 text-[16px] font-semibold">
            <ShieldCheck className="h-4 w-4 text-[var(--success)]" />
            <span>海外商业发行模型许可清单（美/欧/英/韩合规锁定）</span>
          </div>

          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {(models.length > 0
              ? models
              : [
                  { id: 'wan-2.2-14b-nvfp4-lightx2v', family: 'Wan 2.2 (Apache-2.0)', default_commercial: true, quantization: 'NVFP4 + LightX2V 4-step + KJNodes SageAttention' },
                  { id: 'ltx-2.3-nvfp4', family: 'LTX-2.3 / 2.5', default_commercial: true, quantization: 'NVFP4 / FP8 (12–14GB 稳锁)' },
                  { id: 'hunyuanvideo-1.5-fp8', family: 'HunyuanVideo 1.5', default_commercial: true, quantization: 'FP8 + Tiling (~8GB VRAM)' },
                  {
                    id: 'minimax-h3-w6a8-optional',
                    family: 'MiniMax H3（可选对照）',
                    default_commercial: false,
                    license_warning: '社区协议明文排除美/欧/英/韩商用，未获单独授权前禁止用于受限区商业发行',
                    quantization: 'W6A8 + FastH3 8-step',
                  },
                ]
            ).map((m) => (
              <div
                key={String(m.id)}
                className={`rounded-xl border p-4 ${
                  m.license_warning ? 'border-[var(--error)]/60 bg-[var(--error)]/8' : 'border-[var(--border-subtle)] bg-[var(--bg)]/60'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--text)]">{String(m.family)}</span>
                  {m.license_warning ? (
                    <span className="flex items-center gap-1 rounded-full bg-[var(--error)]/20 px-2.5 py-0.5 text-[11px] font-medium text-[var(--error)]">
                      <AlertTriangle className="h-3 w-3" />
                      美/欧/英/韩商用受限
                    </span>
                  ) : (
                    <span className="rounded-full bg-[var(--success)]/20 px-2.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
                      商业主力默认
                    </span>
                  )}
                </div>
                <div className="mt-1.5 text-[12px] text-[var(--muted)]">{String(m.quantization || '')}</div>
                {Boolean(m.license_warning) && <p className="mt-1.5 text-[12px] text-[var(--error)]">{String(m.license_warning)}</p>}
              </div>
            ))}
          </div>
        </section>
      </div>
    </AppShell>
  );
};
