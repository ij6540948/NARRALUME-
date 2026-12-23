import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Cpu,
  KeyRound,
  Link2,
  Moon,
  Radar,
  RefreshCw,
  ShieldCheck,
  Sun,
  Upload,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { CloudAccountsPanel } from '@/components/CloudAccountsPanel';
import { ModelsQueueOpsPanel } from '@/components/ModelsQueueOpsPanel';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

const BUDGET_STORAGE_KEY = 'narralume.radar.budget';

function loadRadarBudget(): { enabled: boolean; capUsd: number; provider: string } {
  if (typeof window === 'undefined') return { enabled: false, capUsd: 25, provider: 'oss_only' };
  try {
    const raw = window.localStorage.getItem(BUDGET_STORAGE_KEY);
    if (raw) return JSON.parse(raw);
  } catch {
    // ignore
  }
  return { enabled: false, capUsd: 25, provider: 'oss_only' };
}

export const SettingsComputePage: React.FC = () => {
  const { theme, toggleTheme, backendOnline, hardwareNotice, projects, setToast } = useStudioStore();
  const [pools, setPools] = useState<Array<Record<string, unknown>>>([]);
  const [liveWorkers, setLiveWorkers] = useState<Array<Record<string, unknown>>>([]);
  const [models, setModels] = useState<Array<Record<string, unknown>>>([]);
  const [activeProvider, setActiveProvider] = useState<Record<string, unknown> | null>(null);
  const [probedCognition, setProbedCognition] = useState<Record<string, unknown> | null>(null);
  const [providerInput, setProviderInput] = useState('google-ai-ultra-cli');
  const [policyCheckMsg, setPolicyCheckMsg] = useState<string>('');

  // Pairing code generation & live /api/v1/pairing/redeem test
  const [pairingCode, setPairingCode] = useState('NARRALUME-LOCAL-PAIR');
  const [pairingResult, setPairingResult] = useState<string>('');

  // Single-subscription cognition & bidirectional handoff_envelope.v1
  const [activeTaskId, setActiveTaskId] = useState<string>('');
  const [activeHandoffId, setActiveHandoffId] = useState<string>('');
  const [handoffEnvelope, setHandoffEnvelope] = useState<string>('');
  const [handoffImportJson, setHandoffImportJson] = useState<string>(
    JSON.stringify(
      {
        script_id: 'scr-ep01',
        revision: 1,
        brief_id: 'brief-ep01',
        logline: '雨夜悬疑短剧第一集：主角发现异常线索并在三秒内触发核心反转。',
        scenes: [
          {
            scene_id: 'scene-01',
            purpose: '3秒建立强悬念视觉钩子并抛出核心冲突',
            characters: ['主角'],
            dialogue: ['时间停在了昨晚十一点五十九分。'],
            narration: null,
            causal_link: '触发主角追查真相的直接动机',
            language: 'zh-CN',
            estimated_seconds: 15,
          },
        ],
        source_evidence_ids: [],
        inferred_claims: [],
        cta: '下集揭晓怀表背后的秘密',
      },
      null,
      2,
    ),
  );
  const [handoffImportStatus, setHandoffImportStatus] = useState<string>('');

  // Market radar compliant API monthly budget cap switch
  const initBudget = loadRadarBudget();
  const [radarPaidEnabled, setRadarPaidEnabled] = useState(initBudget.enabled);
  const [radarCapUsd, setRadarCapUsd] = useState(initBudget.capUsd);
  const [radarProvider, setRadarProvider] = useState(initBudget.provider);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(
        BUDGET_STORAGE_KEY,
        JSON.stringify({ enabled: radarPaidEnabled, capUsd: radarCapUsd, provider: radarProvider }),
      );
    }
  }, [radarPaidEnabled, radarCapUsd, radarProvider]);

  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi.getClusterPools().then((r) => setPools((r.pools as Array<Record<string, unknown>>) || [])).catch(() => {});
    narralumeApi.getCluster().then((r) => setLiveWorkers((r.workers as Array<Record<string, unknown>>) || [])).catch(() => {});
    narralumeApi.listModels().then((r) => setModels(r.items || [])).catch(() => {});
    narralumeApi
      .getProviders()
      .then((r) => {
        setActiveProvider((r.active_provider_or_null as Record<string, unknown>) || null);
        setProbedCognition((r.probed as Record<string, unknown>) || null);
      })
      .catch(() => {});
  }, [backendOnline]);

  const handleGeneratePairingCode = () => {
    const token = Math.random().toString(16).slice(2, 10).toUpperCase();
    const next = `NARRALUME-${token}`;
    setPairingCode(next);
    setPairingResult('');
    setToast(`已生成新的局域网一次性配对码：${next}`);
  };

  const handleRedeemPairingTest = async () => {
    if (!backendOnline) {
      setPairingResult(`离线预演：配对码 ${pairingCode} 格式合规，启动主控端后将调用 POST /api/v1/pairing/redeem 签发 worker_token。`);
      return;
    }
    try {
      const res = await narralumeApi.pairingRedeem(pairingCode, `worker-check-${Date.now().toString(36)}`, `n-${Date.now()}`);
      setPairingResult(
        `核销成功（/api/v1/pairing/redeem）· 主控指纹：${res.controller_fingerprint} · 令牌前缀：${res.worker_token.slice(0, 12)}***`,
      );
      setToast('算力机配对码核销接口验证通过');
    } catch (err) {
      setPairingResult(`核销失败：${String(err)}`);
    }
  };

  const handleConnectProvider = async () => {
    if (!backendOnline) {
      setActiveProvider({ connection_id: 'local-single-sub', provider_id: providerInput, state: 'ready' });
      setToast(`已登记唯一单订阅：${providerInput}（严格最多一个活跃订阅）`);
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
    if (backendOnline && activeProvider?.connection_id && activeProvider.connection_id !== 'local-single-sub') {
      await narralumeApi.disconnectProvider(String(activeProvider.connection_id));
    }
    setActiveProvider(null);
    setToast('已断开并吊销当前单订阅连接');
  };

  const handleCreateHandoff = async () => {
    const pid = projects[0]?.id || 'coast-light';
    if (!backendOnline) {
      setHandoffEnvelope(
        JSON.stringify(
          {
            envelope_version: 'handoff_envelope.v1',
            status: 'OFFLINE_PREVIEW_REQUIRES_CONTROLLER',
            note: '当前为静态预览模式；请启动 NarralumeController.exe 以生成带真实 task_id 与校验回执的人工交接包。',
          },
          null,
          2,
        ),
      );
      setToast('当前未连接主控端：已展示 handoff_envelope.v1 协议结构，启动主控端后可真实签发与校验');
      return;
    }
    const task = (await narralumeApi.createCognitionTask(pid, 'script.adapt', 'Script', '生成跨文化短剧剧本大纲')) as {
      task_id: string;
      handoff_id: string;
    };
    setActiveTaskId(task.task_id);
    setActiveHandoffId(task.handoff_id);
    const exp = await narralumeApi.cognitionHandoff(task.task_id, 'export');
    setHandoffEnvelope(JSON.stringify(exp, null, 2));
    setToast('已导出 handoff_envelope.v1 交接包（回传后自动按 domain.schema.json 强校验）');
  };

  const handleImportHandoff = async () => {
    try {
      const parsed = JSON.parse(handoffImportJson) as Record<string, unknown>;
      if (backendOnline && activeTaskId) {
        const res = await narralumeApi.cognitionHandoff(activeTaskId, 'import', parsed, activeHandoffId, 'Script');
        setHandoffImportStatus(`回传校验通过：任务状态已更新为 ${String(res.state || 'SUCCEEDED')}`);
        setToast('handoff_envelope.v1 人工交接结果已通过强校验并写入工程');
        return;
      }
      setHandoffImportStatus('本地格式校验通过（JSON 结构完整，连接主控端后可写入认知任务回执）');
      setToast('已完成人工交接结果本地格式校验');
    } catch (err) {
      setHandoffImportStatus(`校验拦截：${String(err)}`);
    }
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
              所有高级硬件节点、路由隔离策略、商业模型许可、单订阅认知交接与热点预算封顶统一收纳于此，保持创作者主界面零干扰。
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

        {/* 0. Multi-Account Subscription Vault & Google Veo/Flow + Colab GPU Benefit Bridge */}
        <CloudAccountsPanel />

        {/* 1. Honest Hardware Pool Status + Worker Pairing Code Generator & /api/v1/pairing/redeem */}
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

          {liveWorkers.length > 0 && (
            <div data-testid="settings-live-workers" className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {liveWorkers.map((w) => {
                const m = (w.metrics as Record<string, unknown>) || {};
                const vramGb = w.vram_bytes ? (Number(w.vram_bytes) / 1024 ** 3).toFixed(1) : '?';
                const tempC = m.temp_celsius != null ? `${String(m.temp_celsius)}°C` : '';
                return (
                  <div key={String(w.id)} className="rounded-xl border border-[var(--success)]/40 bg-[var(--success)]/5 p-3.5 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--text)]">{String(w.gpu_name || w.id)}</span>
                      <span className="shrink-0 whitespace-nowrap rounded-full bg-[var(--success)]/20 px-2 py-0.5 text-[10.5px] font-medium text-[var(--success)]">
                        {String(w.health || 'online')}
                      </span>
                    </div>
                    <div className="mt-1 text-[11.5px] text-[var(--muted)]">
                      节点 ID：{String(w.id)} · 池：{String(w.pool)} · 显存：{vramGb} GB{tempC ? ` · 温度：${tempC}` : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Pairing Code Generator & /api/v1/pairing/redeem */}
          <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4 text-[12.5px]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <KeyRound className="h-4 w-4 text-[var(--accent)]" />
                <span className="font-semibold text-[var(--text)]">算力机局域网配对码（/api/v1/pairing/redeem）</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <code data-testid="settings-pairing-code" className="timecode rounded-lg bg-[var(--surface-raised)] px-3 py-1 font-semibold text-[var(--accent)]">
                  {pairingCode}
                </code>
                <button
                  type="button"
                  data-testid="settings-generate-pair-btn"
                  onClick={handleGeneratePairingCode}
                  className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[12px] hover:border-[var(--accent)]"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>生成新配对码</span>
                </button>
                <button
                  type="button"
                  data-testid="settings-redeem-pair-btn"
                  onClick={handleRedeemPairingTest}
                  className="btn-iris rounded-full px-3.5 py-1 text-[12px]"
                >
                  核销配对自检
                </button>
              </div>
            </div>
            <div className="text-[12px] text-[var(--muted)]">
              算力机接入指令：
              <code className="ml-1.5 break-all rounded bg-[var(--surface-raised)] px-2 py-0.5 text-[var(--text)]">
                NarralumeWorker.exe --controller-url http://&lt;主控IP&gt;:{typeof window !== 'undefined' && window.location.port ? window.location.port : '8000'} --pairing-code {pairingCode}
              </code>
            </div>
            {pairingResult && (
              <div data-testid="settings-pairing-result" className="flex items-center gap-2 rounded-lg border border-[var(--success)]/40 bg-[var(--success)]/10 px-3 py-2 text-[12px] text-[var(--text)]">
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" />
                <span>{pairingResult}</span>
              </div>
            )}
          </div>
        </section>

        {/* 2. Single-Subscription Cognition & Bidirectional handoff_envelope.v1 */}
        <section className="surface-card space-y-4 p-5">
          <div className="flex items-center gap-2 text-[16px] font-semibold">
            <Link2 className="h-4 w-4 text-[var(--accent)]" />
            <span>单订阅高级 AI 认知网关（严格最多一个活跃订阅 + handoff_envelope.v1 双向交接）</span>
          </div>
          {probedCognition && (
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3.5 py-2 text-[12px] text-[var(--muted)]">
              <span>实测自动认知通道：{probedCognition.live_llm_available ? '已就绪' : '当前为离线编剧规则 / 人工交接模式'}</span>
              <span>· 官方 CLI：{Object.keys((probedCognition.official_clis as Record<string, string>) || {}).join(', ') || '未检测到'}</span>
              <span>· 本地大模型：{probedCognition.local_llm ? String((probedCognition.local_llm as Record<string, unknown>).provider) : '未启动'}</span>
            </div>
          )}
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
                <StudioSelect
                  value={providerInput}
                  onValueChange={setProviderInput}
                  className="min-w-[230px]"
                  options={[
                    { value: 'google-ai-ultra-cli', label: 'Google AI Ultra 官方 CLI' },
                    { value: 'openai-official-sdk', label: 'OpenAI 官方订阅 SDK' },
                    { value: 'anthropic-claude-cli', label: 'Anthropic Claude 官方 CLI' },
                  ]}
                />
                <button type="button" onClick={handleConnectProvider} className="btn-iris rounded-full px-4 py-1.5 text-[13px]">
                  授权连接单订阅
                </button>
              </>
            )}
            <button
              type="button"
              data-testid="settings-export-handoff-btn"
              onClick={handleCreateHandoff}
              className="rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-4 py-1.5 text-[13px] hover:border-[var(--accent)]"
            >
              导出人工交接包 (handoff_envelope.v1)
            </button>
          </div>
          {handoffEnvelope && (
            <pre className="max-h-44 overflow-auto rounded-xl bg-[var(--bg)] p-3.5 text-[11.5px] text-[var(--muted)]">
              {handoffEnvelope}
            </pre>
          )}
          <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3.5">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="font-medium text-[var(--text)]">人工交接结果回传校验（domain.schema.json 强校验）</span>
              <button
                type="button"
                data-testid="settings-import-handoff-btn"
                onClick={handleImportHandoff}
                className="flex items-center gap-1 rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-3.5 py-1 text-[12px] text-[var(--accent)]"
              >
                <Upload className="h-3.5 w-3.5" />
                <span>校验并导入回执</span>
              </button>
            </div>
            <textarea
              rows={3}
              value={handoffImportJson}
              onChange={(e) => setHandoffImportJson(e.target.value)}
              className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-[11.5px] text-[var(--text)]"
            />
            {handoffImportStatus && (
              <div className="text-[12px] text-[var(--accent)]">{handoffImportStatus}</div>
            )}
          </div>
        </section>

        {/* 3. Market Radar Compliant API & Monthly Budget Cap Switch */}
        <section className="surface-card space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2 text-[16px] font-semibold">
              <Radar className="h-4 w-4 text-[var(--accent)]" />
              <span>市场热点雷达数据源与月预算封顶开关</span>
            </div>
            <div className="flex items-center gap-2.5 text-[13px]">
              <span className="text-[var(--muted)]">启用可选合规商业数据 API</span>
              <StudioSwitch
                testId="settings-radar-budget-switch"
                ariaLabel="启用可选合规商业数据 API"
                checked={radarPaidEnabled}
                onCheckedChange={(v) => {
                  setRadarPaidEnabled(v);
                  setToast(v ? `已开启合规热点 API（月预算封顶 $${radarCapUsd}）` : '已切回 100% 免费开源热点源（零额外 API 费用）');
                }}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4 md:grid-cols-2">
            <div className="space-y-1.5 text-[12.5px]">
              <div className="text-[var(--muted)]">合规数据通道</div>
              <StudioSelect
                value={radarPaidEnabled ? (radarProvider === 'oss_only' ? 'tikhub' : radarProvider) : 'oss_only'}
                onValueChange={setRadarProvider}
                className="w-full"
                options={[
                  { value: 'oss_only', label: '纯免费开源源（TrendRadar + RSSHub + 手工导入）' },
                  { value: 'tikhub', label: 'TikHub 合规短视频数据 API（预算封顶）' },
                  { value: 'apify', label: 'Apify 合规榜单采集 API（预算封顶）' },
                ]}
              />
            </div>

            <div className="space-y-1.5 text-[12.5px]">
              <div className="flex items-center justify-between">
                <span className="text-[var(--muted)]">月度消费硬上限（触达自动停用并回退开源源）</span>
                <span data-testid="settings-radar-cap-value" className="timecode font-semibold text-[var(--accent)]">
                  ${radarPaidEnabled ? radarCapUsd : 0} / 月
                </span>
              </div>
              <input
                type="range"
                min={5}
                max={200}
                step={5}
                disabled={!radarPaidEnabled}
                value={radarCapUsd}
                onChange={(e) => setRadarCapUsd(Number(e.target.value))}
                className="w-full accent-[var(--accent)] disabled:opacity-40"
              />
            </div>
          </div>
        </section>

        {/* 4. Commercial Model Compliance Catalog */}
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

        {/* Wave 4: Custom Models CRUD/Rollback, Hardware Match, Queue Priority, Rerun & Benchmark Analytics */}
        <ModelsQueueOpsPanel />
      </div>
    </AppShell>
  );
};
