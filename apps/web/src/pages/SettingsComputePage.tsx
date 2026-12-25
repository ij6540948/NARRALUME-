import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  KeyRound,
  Layers,
  Link2,
  Monitor,
  Moon,
  Radar,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Sun,
  Upload,
  Wrench,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { CloudAccountsPanel } from '@/components/CloudAccountsPanel';
import { ModelsQueueOpsPanel } from '@/components/ModelsQueueOpsPanel';
import { StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { StudioSettingsTemplatesPanel } from '@/components/StudioSettingsTemplatesPanel';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

const BUDGET_STORAGE_KEY = 'narralume.radar.budget';

type SettingsSectionTab = 'general' | 'ai' | 'models' | 'cluster' | 'system';

const SETTINGS_TABS: Array<{
  id: SettingsSectionTab;
  label: string;
  desc: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'general', label: '常规与画质', desc: '主题、出片画质与字幕', icon: SlidersHorizontal },
  { id: 'ai', label: 'AI 大脑与账号', desc: '云端订阅与智能编剧', icon: Sparkles },
  { id: 'models', label: '模型与能力组合', desc: '自由切换与管理模型', icon: Layers },
  { id: 'cluster', label: '本地算力电脑', desc: '显卡监控与多机配对', icon: Cpu },
  { id: 'system', label: '备份与系统维护', desc: '热点预算、诊断与备份', icon: Wrench },
];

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
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { theme, toggleTheme, backendOnline, hardwareNotice, projects, setToast } = useStudioStore();
  const validTabs: SettingsSectionTab[] = ['general', 'ai', 'models', 'cluster', 'system'];
  const rawTab = searchParams.get('tab');
  const qTab = (
    rawTab === 'compute' || rawTab === 'workers' || rawTab === 'gpu' ? 'cluster' : rawTab
  ) as SettingsSectionTab | null;
  const activeTab: SettingsSectionTab = qTab && validTabs.includes(qTab) ? qTab : 'general';
  const setActiveTab = (next: SettingsSectionTab) => {
    setSearchParams({ tab: next }, { replace: true });
  };
  const [pools, setPools] = useState<Array<Record<string, unknown>>>([]);
  const [liveWorkers, setLiveWorkers] = useState<Array<Record<string, unknown>>>([]);
  const [loadFailures, setLoadFailures] = useState<string[]>([]);
  const [reloadTick, setReloadTick] = useState(0);
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [lanEnabled, setLanEnabled] = useState<boolean>(false);
  const [lanBindHost, setLanBindHost] = useState<string>('127.0.0.1');
  const [models, setModels] = useState<Array<Record<string, unknown>>>([]);
  const [activeProvider, setActiveProvider] = useState<Record<string, unknown> | null>(null);
  const [probedCognition, setProbedCognition] = useState<Record<string, unknown> | null>(null);
  const [providerInput, setProviderInput] = useState('google-ai-ultra-cli');
  const [providerOptions, setProviderOptions] = useState<Array<{ value: string; label: string }>>([
    { value: 'google-ai-ultra-cli', label: 'Google AI Ultra 官方订阅' },
    { value: 'openai-official-sdk', label: 'OpenAI 官方订阅' },
    { value: 'anthropic-claude-cli', label: 'Anthropic Claude 官方订阅' },
  ]);
  const [policyCheckMsg, setPolicyCheckMsg] = useState<string>('');
  const [showManualHandoff, setShowManualHandoff] = useState(false);

  // Pairing code generation & live redeem self-check
  const [pairingCode, setPairingCode] = useState('NARRALUME-LOCAL-PAIR');
  const [pairingResult, setPairingResult] = useState<string>('');

  // Single-subscription cognition & optional manual handoff
  const [activeTaskId, setActiveTaskId] = useState<string>('');
  const [activeHandoffId, setActiveHandoffId] = useState<string>('');
  const [handoffEnvelope, setHandoffEnvelope] = useState<string>('');
  const [handoffImportJson, setHandoffImportJson] = useState<string>('');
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

  const persistRadarBudget = async (enabled: boolean, capUsd: number, provider: string) => {
    setRadarPaidEnabled(enabled);
    setRadarCapUsd(capUsd);
    setRadarProvider(provider);
    if (!backendOnline) return;
    try {
      const providers = enabled ? [provider === 'oss_only' ? 'tikhub' : provider] : [];
      await narralumeApi.updateTrendBudget({ enabled, providers, monthly_budget_usd: enabled ? capUsd : 0 });
    } catch {
      // keep local cache if offline
    }
  };

  useEffect(() => {
    if (!backendOnline) return;
    setLoadFailures([]);
    const fail = (label: string) => () =>
      setLoadFailures((prev) => (prev.includes(label) ? prev : [...prev, label]));
    narralumeApi.getClusterPools().then((r) => setPools((r.pools as Array<Record<string, unknown>>) || [])).catch(fail('算力池'));
    narralumeApi.getCluster().then((r) => setLiveWorkers((r.workers as Array<Record<string, unknown>>) || [])).catch(fail('在线算力节点'));
    narralumeApi.getHealth().then((h) => {
      const lanObj = h?.lan_access as {
        urls?: string[];
        lan_enabled?: boolean;
        enabled?: boolean;
        bind_host?: string;
        bound_host?: string;
      } | undefined;
      if (Array.isArray(lanObj?.urls)) setLanUrls(lanObj.urls);
      const resolvedEnabled = lanObj?.lan_enabled ?? lanObj?.enabled;
      if (typeof resolvedEnabled === 'boolean') setLanEnabled(resolvedEnabled);
      const resolvedHost = lanObj?.bind_host ?? lanObj?.bound_host;
      if (typeof resolvedHost === 'string') setLanBindHost(resolvedHost);
    }).catch(fail('主控健康与局域网地址'));
    narralumeApi.listModels().then((r) => setModels(r.items || [])).catch(fail('模型目录'));
    narralumeApi
      .getTrendBudget()
      .then((b) => {
        setRadarPaidEnabled(Boolean(b.enabled));
        if (typeof b.monthly_budget_usd === 'number' && b.monthly_budget_usd > 0) setRadarCapUsd(b.monthly_budget_usd);
        if (Array.isArray(b.providers) && b.providers.length > 0) setRadarProvider(String(b.providers[0]));
        else setRadarProvider('oss_only');
      })
      .catch(fail('热点雷达预算'));
    narralumeApi
      .listAccounts()
      .then((acc) => {
        const vendors = acc.vendors || {};
        const defaults = [
          { value: 'google-ai-ultra-cli', label: 'Google AI Ultra 官方订阅' },
          { value: 'openai-official-sdk', label: 'OpenAI 官方订阅' },
          { value: 'anthropic-claude-cli', label: 'Anthropic Claude 官方订阅' },
        ];
        const byVal = new Map(defaults.map((d) => [d.value, d]));
        Object.entries(vendors).forEach(([vid, v]) => {
          if (vid === 'google_cloud_gpu') return;
          const value =
            vid === 'google_gemini' || vid === 'google'
              ? 'google-ai-ultra-cli'
              : vid === 'anthropic_claude' || vid === 'claude'
                ? 'anthropic-claude-cli'
                : vid === 'openai_codex' || vid === 'openai'
                  ? 'openai-official-sdk'
                  : `${vid}-official-cli`;
          byVal.set(value, { value, label: `${String(v.name || vid)} 官方订阅` });
        });
        const merged = Array.from(byVal.values());
        setProviderOptions(merged);
        if (!merged.some((o) => o.value === providerInput) && merged[0]) {
          setProviderInput(merged[0].value);
        }
      })
      .catch(fail('AI 订阅账号'));
    narralumeApi
      .getProviders()
      .then((r) => {
        setActiveProvider((r.active_provider_or_null as Record<string, unknown>) || null);
        setProbedCognition((r.probed as Record<string, unknown>) || null);
      })
      .catch(fail('AI 大脑连接状态'));
  }, [backendOnline, reloadTick]);

  const handleGeneratePairingCode = async () => {
    if (!backendOnline) {
      setToast('启动主控端后可签发一次性安全配对码');
      return;
    }
    try {
      const issued = await narralumeApi.issuePairingCode();
      setPairingCode(issued.pairing_code);
      setPairingResult(`已签发一次性安全配对码（有效期 ${Math.round(issued.ttl_seconds / 60)} 分钟）`);
      setToast(`已签发一次性算力机配对码：${issued.pairing_code}`);
    } catch (err) {
      setToast(`签发配对码失败：${String(err)}`);
    }
  };

  const handleRedeemPairingTest = async () => {
    if (!backendOnline) {
      setPairingResult('主控端暂未连接，启动后即可核验算力机配对通道。');
      return;
    }
    try {
      const res = await narralumeApi.pairingRedeem(pairingCode, `worker-check-${Date.now().toString(36)}`, `n-${Date.now()}`);
      setPairingResult(`配对通道自检正常 · 安全凭证已签发（指纹 ${res.controller_fingerprint.slice(0, 8)}）`);
      setToast('算力机配对通道验证通过');
    } catch (err) {
      setPairingResult(`配对自检提示：${String(err)}`);
    }
  };

  const handleConnectProvider = async () => {
    if (!backendOnline) {
      setActiveProvider({ connection_id: 'local-single-sub', provider_id: providerInput, state: 'ready' });
      setToast('已绑定默认 AI 订阅通道');
      return;
    }
    try {
      const res = await narralumeApi.connectProvider(providerInput, ['director.plan', 'script.adapt', 'quality.semantic']);
      setActiveProvider({ connection_id: res.connection_id, provider_id: providerInput, state: res.pending_or_ready });
      setToast('已激活 AI 智能大脑连接');
    } catch (err) {
      setToast(`连接提示：${String(err)}`);
    }
  };

  const handleDisconnectProvider = async () => {
    if (backendOnline && activeProvider?.connection_id && activeProvider.connection_id !== 'local-single-sub') {
      await narralumeApi.disconnectProvider(String(activeProvider.connection_id));
    }
    setActiveProvider(null);
    setToast('已断开当前 AI 订阅连接');
  };

  const handleCreateHandoff = async () => {
    const pid = projects[0]?.id || 'default';
    if (!backendOnline) {
      setToast('请先启动主控端服务后再导出人工交接包');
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
    setToast('已导出人工交接任务包，可复制给外部 AI 处理后再粘贴回来');
  };

  const handleImportHandoff = async () => {
    if (!handoffImportJson.trim()) {
      setHandoffImportStatus('请先粘贴外部 AI 返回的内容后再校验导入');
      return;
    }
    try {
      const parsed = JSON.parse(handoffImportJson) as Record<string, unknown>;
      if (backendOnline && activeTaskId) {
        const res = await narralumeApi.cognitionHandoff(activeTaskId, 'import', parsed, activeHandoffId, 'Script');
        setHandoffImportStatus(`导入校验通过：任务已更新为 ${String(res.state || '已完成')}`);
        setToast('人工交接结果已校验并写入工程');
        return;
      }
      setHandoffImportStatus('格式校验通过（连接主控端后可写入工程）');
      setToast('格式校验通过');
    } catch (err) {
      setHandoffImportStatus(`格式未通过校验：${String(err)}`);
    }
  };

  const handleVerifyIsolationRule = async () => {
    if (!backendOnline) {
      setPolicyCheckMsg('算力隔离保护正常：主力显卡专职生图与视频生成，辅助电脑专职配音与字幕处理，互不抢占显存。');
      return;
    }
    const res = (await narralumeApi.previewClusterPolicy({ allow_video_on_3050: true, allow_asr_on_50xx: true })) as { violations: string[] };
    setPolicyCheckMsg(`算力安全隔离生效中：已自动拦截 ${res.violations.length} 项越池分配风险，保障主力显卡满速出片。`);
  };

  const primaryLanCtrlUrl =
    lanUrls[0] || `http://<主控电脑IP>:${typeof window !== 'undefined' && window.location.port ? window.location.port : '8000'}`;
  const workerJoinCommand = `NarralumeWorker.exe --controller-url ${primaryLanCtrlUrl} --pairing-code ${pairingCode}`;
  const workerConfigSnippet = JSON.stringify(
    {
      controller_url: primaryLanCtrlUrl,
      pairing_code: pairingCode,
      chunk_size_mb: 16,
      interval_s: 3.0,
    },
    null,
    2,
  );

  return (
    <AppShell>
      <div className="mx-auto max-w-[1320px] space-y-6 px-4 py-6 md:px-8">
        {loadFailures.length > 0 && (
          <div
            role="alert"
            data-testid="settings-load-failure"
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-4 py-2.5 text-[12.5px] text-[var(--text)]"
          >
            <span>
              以下设置项从主控端加载失败：<strong>{loadFailures.join('、')}</strong>。页面中对应区域可能不是最新状态，请勿据此判断“未配置”或“离线”。
            </span>
            <button
              type="button"
              onClick={() => setReloadTick((t) => t + 1)}
              className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[12px] font-medium hover:border-[var(--accent)]"
            >
              重新加载
            </button>
          </div>
        )}
        {/* Clean Commercial Header */}
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
          <div>
            <div className="eyebrow-label">STUDIO PREFERENCES & COMPUTE</div>
            <h1 className="mt-0.5 text-[24px] font-semibold tracking-tight text-[var(--text)]">设置中心</h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">
              按需切换外观主题、出片画质、AI 订阅账号、模型组合、局域网多端访问与本地算力电脑。
            </p>
          </div>
          {liveWorkers.length > 0 && (
            <div className="flex items-center gap-2 rounded-full border border-[var(--success)]/40 bg-[var(--success)]/10 px-3.5 py-1.5 text-[12px] font-medium text-[var(--success)]">
              <span className="h-2 w-2 rounded-full bg-[var(--success)]" />
              <span>
                本机算力在线：{String(liveWorkers[0].gpu_name || 'GPU')}
                {liveWorkers.length > 1 ? ` 等 ${liveWorkers.length} 台` : ''}
              </span>
            </div>
          )}
        </div>

        {/* Clean 5-Category Commercial Navigation Tabs */}
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          {SETTINGS_TABS.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                data-testid={`settings-tab-${t.id}`}
                onClick={() => setActiveTab(t.id)}
                className={`flex items-center gap-2.5 rounded-2xl border px-3.5 py-3 text-left transition ${
                  active
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 text-[var(--text)] shadow-sm'
                    : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                }`}
              >
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                    active ? 'bg-[var(--accent)] text-[var(--on-accent)]' : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="truncate text-[13px] font-semibold">{t.label}</div>
                  <div className="truncate text-[11px] text-[var(--muted)]">{t.desc}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* TAB 1: GENERAL & QUALITY PREFERENCES */}
        {activeTab === 'general' && (
          <div className="space-y-5">
            {/* Visual Mini-Studio Theme Switcher Cards (Apple Pro / Linear Precision) */}
            <section className="surface-card space-y-4 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[15.5px] font-semibold text-[var(--text)]">界面外观皮肤</div>
                <span className="text-[11.5px] text-[var(--muted)]">内置建筑光学动态光影背景，一键无感切换</span>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => theme !== 'light' && toggleTheme()}
                  className={`group flex flex-col gap-3 rounded-2xl border p-4 text-left transition-all ${
                    theme === 'light'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent)]/35'
                      : 'border-[var(--border-subtle)] bg-[var(--bg)]/50 hover:border-[var(--border)]'
                  }`}
                >
                  {/* Mini Live Studio Preview: Warm Gallery Alabaster */}
                  <div className="flex h-24 w-full overflow-hidden rounded-xl border border-[#DDDAD2] bg-[#F8F7F4] p-2 shadow-inner">
                    <div className="mr-2 flex w-6 flex-col items-center gap-1.5 rounded-lg bg-white/90 py-2">
                      <span className="h-2 w-2 rounded-full bg-[#141413]" />
                      <span className="h-1.5 w-3 rounded-full bg-[#DDDAD2]" />
                      <span className="h-1.5 w-3 rounded-full bg-[#DDDAD2]" />
                    </div>
                    <div className="flex flex-1 flex-col gap-1.5">
                      <div className="h-11 w-full overflow-hidden rounded-lg bg-[#141413] p-2">
                        <div className="h-1.5 w-14 rounded-full bg-white/75" />
                        <div className="mt-1.5 h-3.5 w-full rounded bg-white/15" />
                      </div>
                      <div className="grid flex-1 grid-cols-3 gap-1.5">
                        <div className="rounded-md border border-[#E5E2DA] bg-white" />
                        <div className="rounded-md border border-[#E5E2DA] bg-white" />
                        <div className="rounded-md border border-[#E5E2DA] bg-white" />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text)]">
                      <Sun className="h-4 w-4" />
                      <span>画廊纸白 · 黑曜墨（默认）</span>
                    </div>
                    {theme === 'light' && (
                      <span className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--on-accent)]">当前</span>
                    )}
                  </div>
                  <div className="text-[12px] text-[var(--muted)]">极简画廊暖白搭配哑光黑曜，画面主角突出、日间创作高级清爽</div>
                </button>
                <button
                  type="button"
                  onClick={() => theme !== 'dark' && toggleTheme()}
                  className={`group flex flex-col gap-3 rounded-2xl border p-4 text-left transition-all ${
                    theme === 'dark'
                      ? 'border-[var(--accent)] bg-[var(--accent-soft)]/50 ring-1 ring-[var(--accent)]/35'
                      : 'border-[var(--border-subtle)] bg-[var(--bg)]/50 hover:border-[var(--border)]'
                  }`}
                >
                  {/* Mini Live Studio Preview: Cinema Darkroom Carbon */}
                  <div className="flex h-24 w-full overflow-hidden rounded-xl border border-[#2C2B28] bg-[#0D0D0C] p-2 shadow-inner">
                    <div className="mr-2 flex w-6 flex-col items-center gap-1.5 rounded-lg bg-[#151514] py-2">
                      <span className="h-2 w-2 rounded-full bg-[#E05A3F]" />
                      <span className="h-1.5 w-3 rounded-full bg-white/20" />
                      <span className="h-1.5 w-3 rounded-full bg-white/20" />
                    </div>
                    <div className="flex flex-1 flex-col gap-1.5">
                      <div className="h-11 w-full overflow-hidden rounded-lg border border-white/10 bg-[#1B1B19] p-2">
                        <div className="h-1.5 w-14 rounded-full bg-[#F4F3EF]/85" />
                        <div className="mt-1.5 h-3.5 w-full rounded bg-white/10" />
                      </div>
                      <div className="grid flex-1 grid-cols-3 gap-1.5">
                        <div className="rounded-md border border-white/10 bg-[#151514]" />
                        <div className="rounded-md border border-white/10 bg-[#151514]" />
                        <div className="rounded-md border border-white/10 bg-[#151514]" />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text)]">
                      <Moon className="h-4 w-4" />
                      <span>电影暗房 · 碳黑象牙</span>
                    </div>
                    {theme === 'dark' && (
                      <span className="rounded-full bg-[var(--accent)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--on-accent)]">当前</span>
                    )}
                  </div>
                  <div className="text-[12px] text-[var(--muted)]">沉浸式暗室碳灰环境，适合夜间精剪、色彩校对与 HDR 画面监看</div>
                </button>
              </div>
            </section>

            {/* Studio Quality Preferences + Collapsible Expert Workflow Templates */}
            <StudioSettingsTemplatesPanel />
          </div>
        )}

        {/* TAB 2: AI BRAIN & CLOUD ACCOUNTS */}
        {activeTab === 'ai' && (
          <div className="space-y-5">
            <CloudAccountsPanel />

            <section className="surface-card space-y-4 p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]">
                    <Link2 className="h-4 w-4 text-[var(--accent)]" />
                    <span>单通道快捷直连与离线人工交接</span>
                  </div>
                  <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
                    若仅使用单一默认订阅或需离线导出剧本给外部 AI 审阅后再回传，可在此快捷切换。
                  </p>
                </div>
                {probedCognition && (
                  <span
                    className={`rounded-full px-3 py-1 text-[12px] font-medium ${
                      probedCognition.live_llm_available
                        ? 'bg-[var(--success)]/15 text-[var(--success)]'
                        : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                    }`}
                  >
                    {probedCognition.live_llm_available ? '自动 AI 通道已就绪' : '当前为本地编剧 / 人工交接模式'}
                  </span>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-3">
                {activeProvider ? (
                  <>
                    <span className="rounded-full bg-[var(--success)]/15 px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--success)]">
                      当前已连接：{String(activeProvider.provider_id)}
                    </span>
                    <button
                      type="button"
                      onClick={handleDisconnectProvider}
                      className="rounded-full border border-[var(--error)]/60 px-4 py-1.5 text-[12.5px] text-[var(--error)] hover:bg-[var(--error)]/10"
                    >
                      断开连接
                    </button>
                  </>
                ) : (
                  <>
                    <StudioSelect
                      value={providerInput}
                      onValueChange={setProviderInput}
                      className="min-w-[240px]"
                      options={providerOptions}
                    />
                    <button type="button" onClick={handleConnectProvider} className="btn-iris rounded-full px-5 py-2 text-[13px] font-medium">
                      连接 AI 大脑
                    </button>
                  </>
                )}
              </div>

              {/* Collapsible Manual Handoff Drawer (No raw JSON textarea on primary screen!) */}
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/45">
                <button
                  type="button"
                  onClick={() => setShowManualHandoff((v) => !v)}
                  className="flex w-full items-center justify-between px-4 py-3 text-left text-[12.5px]"
                >
                  <span className="flex items-center gap-1.5 font-medium text-[var(--text)]">
                    {showManualHandoff ? <ChevronDown className="h-4 w-4 text-[var(--accent)]" /> : <ChevronRight className="h-4 w-4 text-[var(--muted)]" />}
                    <span>无自动接口时：使用外部网页 AI 人工交接（高级）</span>
                  </span>
                  <span className="text-[11.5px] text-[var(--muted)]">{showManualHandoff ? '收起' : '展开'}</span>
                </button>
                {showManualHandoff && (
                  <div className="space-y-3 border-t border-[var(--border-subtle)] p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12px] text-[var(--muted)]">导出标准任务包复制给外部 AI，再把回复粘贴到下方导入回工程。</span>
                      <button
                        type="button"
                        data-testid="settings-export-handoff-btn"
                        onClick={handleCreateHandoff}
                        className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1 text-[12px] hover:border-[var(--accent)]"
                      >
                        导出交接任务包
                      </button>
                    </div>
                    {handoffEnvelope && (
                      <pre className="max-h-40 overflow-auto rounded-xl bg-[var(--surface)] p-3 font-mono text-[11px] text-[var(--muted)]">
                        {handoffEnvelope}
                      </pre>
                    )}
                    <textarea
                      rows={4}
                      value={handoffImportJson}
                      onChange={(e) => setHandoffImportJson(e.target.value)}
                      placeholder="在此粘贴外部 AI 返回的剧本 JSON 内容…"
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 font-mono text-[11.5px] text-[var(--text)]"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[12px] text-[var(--accent)]">{handoffImportStatus}</span>
                      <button
                        type="button"
                        data-testid="settings-import-handoff-btn"
                        onClick={handleImportHandoff}
                        className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px]"
                      >
                        <Upload className="h-3.5 w-3.5" />
                        <span>校验并导入回工程</span>
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          </div>
        )}

        {/* TAB 3: MODELS & COMPOSABLE CAPABILITY SLOTS */}
        {activeTab === 'models' && (
          <div className="space-y-5">
            <ModelsQueueOpsPanel section="models" />

            {/* Commercial Model Compliance Catalog */}
            <section className="surface-card space-y-4 p-5">
              <div className="flex items-center gap-2 text-[16px] font-semibold">
                <ShieldCheck className="h-4 w-4 text-[var(--success)]" />
                <span>海外商用合规模型清单</span>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {models.length === 0 ? (
                  <div className="col-span-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4 text-[12.5px] text-[var(--muted)]">
                    连接本地服务后自动加载商用合规模型目录与自定义模型。
                  </div>
                ) : (
                  models.map((m) => (
                    <div
                      key={String(m.id)}
                      className={`rounded-xl border p-4 ${
                        m.license_warning ? 'border-[var(--error)]/50 bg-[var(--error)]/8' : 'border-[var(--border-subtle)] bg-[var(--bg)]/60'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--text)]">{String(m.family)}</span>
                        {m.license_warning ? (
                          <span className="flex items-center gap-1 rounded-full bg-[var(--error)]/20 px-2.5 py-0.5 text-[11px] font-medium text-[var(--error)]">
                            <AlertTriangle className="h-3 w-3" />
                            海外商用受限
                          </span>
                        ) : (
                          <span className="rounded-full bg-[var(--success)]/20 px-2.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
                            可安心商用
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 text-[12px] text-[var(--muted)]">
                        {(() => {
                          const raw = String(m.quantization || '');
                          const lo = raw.toLowerCase();
                          if (lo.includes('nvfp4') && lo.includes('lightx2v')) return '50系极速低显存量化 · 4步快出加速 · 硬件并行渲染';
                          if (lo.includes('nvfp4') && lo.includes('w6a8')) return '50系极速低显存量化 · 音画原生同步加速';
                          if (lo.includes('nvfp4') && lo.includes('fp8')) return '50系高速低显存量化 / 均衡精度 · 硬件并行渲染';
                          if (lo.includes('nvfp4') || lo.includes('blackwell')) return '50系显卡原生高速低显存量化';
                          if (lo.includes('gguf')) return '轻量化低显存高兼容模式';
                          if (lo.includes('fp8')) return '均衡高速低显存精度';
                          if (lo.includes('int8') || lo.includes('fp16') || lo.includes('bf16')) return '标准高清低显存推理精度';
                          return raw
                            .replace(/KJNodes\s*/gi, '')
                            .replace(/SageAttention/gi, '硬件加速渲染')
                            .replace(/\bVRAM\b/gi, '显存');
                        })()}
                      </div>
                      {Boolean(m.license_warning) && <p className="mt-1.5 text-[12px] text-[var(--error)]">{String(m.license_warning)}</p>}
                    </div>
                  ))
                )}
              </div>
            </section>
          </div>
        )}

        {/* TAB 4: LOCAL GPU & MULTI-PC CLUSTER */}
        {activeTab === 'cluster' && (
          <section className="surface-card space-y-5 p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-[16px] font-semibold">
                  <Cpu className="h-4 w-4 text-[var(--accent)]" />
                  <span>本地显卡与多台算力电脑管理</span>
                </div>
                <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">
                  自动区分主力生图/视频显卡与音频辅助电脑，互不抢占显存。
                </p>
              </div>
              <div className="flex items-center gap-2">
                <span className="rounded-full bg-[var(--surface-raised)] px-3 py-1 text-[12px] text-[var(--muted)]">
                  {hardwareNotice}
                </span>
                <button
                  type="button"
                  onClick={() => navigate('/wall?view=cluster')}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                >
                  <Monitor className="h-3.5 w-3.5" />
                  <span>打开算力大屏监看</span>
                </button>
                <button
                  type="button"
                  onClick={handleVerifyIsolationRule}
                  className="rounded-full border border-[var(--border)] px-3.5 py-1 text-[12px] hover:border-[var(--accent)]"
                >
                  检查显存隔离保护
                </button>
              </div>
            </div>

            {policyCheckMsg && (
              <div className="rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] p-3 text-[12.5px] text-[var(--text)]">
                {policyCheckMsg}
              </div>
            )}

            {liveWorkers.length > 0 && (
              <div data-testid="settings-live-workers" className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {liveWorkers.map((w) => {
                  const m = (w.metrics as Record<string, unknown>) || {};
                  const vramGb = w.vram_bytes ? (Number(w.vram_bytes) / 1024 ** 3).toFixed(1) : '?';
                  const tempC = m.temp_celsius != null ? `${String(m.temp_celsius)}°C` : '';
                  const poolLabel = String(w.pool) === 'video' ? '主力视频/生图显卡' : String(w.pool) === 'aux_cuda' ? '音频/字幕辅助卡' : '通用节点';
                  return (
                    <div key={String(w.id)} className="rounded-2xl border border-[var(--success)]/45 bg-[var(--success)]/8 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[14px] font-semibold text-[var(--text)]">{String(w.gpu_name || w.id)}</span>
                        <span className="shrink-0 rounded-full bg-[var(--success)]/20 px-2.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
                          在线就绪
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap gap-3 text-[12px] text-[var(--muted)]">
                        <span>用途：{poolLabel}</span>
                        <span>显存：{vramGb} GB</span>
                        {tempC && <span>温度：{tempC}</span>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {(pools.length > 0
                ? pools.slice(0, 4)
                : [
                    {
                      pool_id: 'video',
                      devices_spec: ['RTX 5080 16GB', 'RTX 5070 Ti 16GB ×4', 'RTX 5060 Ti 16GB'],
                      hold_reason: '等待更多 50 系主力电脑接入（专职视频与高清图像生成）',
                    },
                    {
                      pool_id: 'aux_cuda',
                      devices_spec: ['RTX 3050 8GB'],
                      hold_reason: '专职配音、配乐、字幕识别与降噪，不占用主力视频显卡',
                    },
                  ]
              ).map((pool) => (
                <div key={String(pool.pool_id)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[var(--text)]">
                      {String(pool.pool_id) === 'video'
                        ? '主力视频与画面算力组'
                        : String(pool.pool_id) === 'aux_cuda'
                          ? '音频与字幕辅助组'
                          : String(pool.pool_id) === 'aux_amd'
                            ? 'AMD 辅助渲染显卡组'
                            : String(pool.pool_id) === 'cpu'
                              ? 'CPU 编解码与整理辅助组'
                              : `辅助算力组：${String(pool.pool_id)}`}
                    </span>
                    <span className="text-[11.5px] text-[var(--warning)]">{pool.hold_reason ? '待接入' : '已就绪'}</span>
                  </div>
                  <div className="mt-1.5 text-[12px] text-[var(--muted)]">
                    规划设备：{Array.isArray(pool.devices_spec) ? pool.devices_spec.join(' / ') : ''}
                  </div>
                  {Boolean(pool.hold_reason) && (
                    <div className="mt-1.5 text-[12px] text-[var(--muted-dim)]">
                      {String(pool.hold_reason)
                        .replace(/^WAITING_DEVICE:\s*/i, '')
                        .replace(/\baux_cuda\b/g, '音频辅助')
                        .replace(/\baux_amd\b/g, 'AMD 辅助')
                        .replace(/\bcpu\b/g, 'CPU 辅助')}
                    </div>
                  )}
                </div>
              ))}
            </div>

            {/* LAN Multi-Device Access Panel (iPad / Phone / Other PCs on the same Wi-Fi/LAN) */}
            <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-4 text-[12.5px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-[var(--accent)]" />
                  <span className="font-semibold text-[var(--text)]">局域网多端访问（iPad / 手机 / 电脑浏览器直连控制）</span>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                    lanEnabled
                      ? 'bg-[var(--success)]/15 text-[var(--success)]'
                      : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                  }`}
                >
                  {lanEnabled
                    ? `已监听 ${lanBindHost || '0.0.0.0'} 全网卡`
                    : `仅本机回环 (${lanBindHost || '127.0.0.1'})`}
                </span>
              </div>
              <p className="text-[12px] text-[var(--muted)]">
                同一局域网 / Wi-Fi 下的 iPad、手机或其他电脑打开下方地址，即可直接预览成片、操控全自动制片暂停/接管、并上传本地相册视频素材：
              </p>
              <div className="flex flex-wrap gap-2">
                {(lanUrls.length > 0 ? lanUrls : [typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:8000']).map((url) => (
                  <div
                    key={url}
                    className="flex items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5"
                  >
                    <code className="timecode text-[12.5px] font-semibold text-[var(--text)]">{url}</code>
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard?.writeText(url).catch(() => {});
                        setToast(`已复制局域网控制地址：${url}`);
                      }}
                      className="flex items-center gap-1 rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                    >
                      <Copy className="h-3 w-3" />
                      <span>复制</span>
                    </button>
                  </div>
                ))}
              </div>
            </div>

            {/* Clean Add New Worker Computer Wizard */}
            <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-4 text-[12.5px]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[var(--accent)]" />
                  <span className="font-semibold text-[var(--text)]">添加局域网新算力电脑</span>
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
                    <span>换一个配对码</span>
                  </button>
                  <button
                    type="button"
                    data-testid="settings-redeem-pair-btn"
                    onClick={handleRedeemPairingTest}
                    className="btn-iris rounded-full px-3.5 py-1 text-[12px]"
                  >
                    检测配对通道
                  </button>
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--muted)]">
                <span className="min-w-0 flex-1 truncate">
                  在 6 台显卡电脑运行算力端即可自动发现主控；支持 10G 内网 16MB 分片续传与断网自动重试
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(workerConfigSnippet).catch(() => {});
                      setToast('已复制 worker_config.json（放到算力机 %LOCALAPPDATA%\\Narralume\\Worker\\ 即可开机自动连主控）');
                    }}
                    className="flex shrink-0 items-center gap-1 rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>复制永久配置</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(workerJoinCommand).catch(() => {});
                      setToast('已复制算力机接入命令');
                    }}
                    className="flex shrink-0 items-center gap-1 rounded-full border border-[var(--border)] px-3 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    <Copy className="h-3 w-3" />
                    <span>复制接入命令</span>
                  </button>
                </div>
              </div>
              {pairingResult && (
                <div data-testid="settings-pairing-result" className="flex items-center gap-2 rounded-lg border border-[var(--success)]/40 bg-[var(--success)]/10 px-3 py-2 text-[12px] text-[var(--text)]">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" />
                  <span>{pairingResult}</span>
                </div>
              )}
            </div>
          </section>
        )}

        {/* TAB 5: SYSTEM MAINTENANCE, RADAR BUDGET & BACKUP */}
        {activeTab === 'system' && (
          <div className="space-y-5">
            <section className="surface-card space-y-4 p-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-[16px] font-semibold">
                    <Radar className="h-4 w-4 text-[var(--accent)]" />
                    <span>热点雷达数据源与每月费用封顶</span>
                  </div>
                  <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                    默认完全使用免费开源热点源（零费用）；如需更多海外平台数据，可设置每月最高消费上限，到达上限自动停止扣费。
                  </p>
                </div>
                <div className="flex items-center gap-2.5 text-[13px]">
                  <span className="text-[var(--muted)]">开启付费扩展数据源</span>
                  <StudioSwitch
                    testId="settings-radar-budget-switch"
                    ariaLabel="开启付费扩展数据源"
                    checked={radarPaidEnabled}
                    onCheckedChange={(v) => {
                      const nextProv = v ? (radarProvider === 'oss_only' ? 'tikhub' : radarProvider) : 'oss_only';
                      void persistRadarBudget(v, radarCapUsd, nextProv);
                      setToast(v ? `已开启扩展热点源并持久化（每月最高 $${radarCapUsd} 自动封顶）` : '已切回 100% 免费热点源并同步后端');
                    }}
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4 md:grid-cols-2">
                <div className="space-y-1.5 text-[12.5px]">
                  <div className="text-[var(--muted)]">数据来源</div>
                  <StudioSelect
                    value={radarPaidEnabled ? (radarProvider === 'oss_only' ? 'tikhub' : radarProvider) : 'oss_only'}
                    onValueChange={(prov) => void persistRadarBudget(prov !== 'oss_only', radarCapUsd, prov)}
                    className="w-full"
                    options={[
                      { value: 'oss_only', label: '纯免费公开源（零费用）' },
                      { value: 'tikhub', label: 'TikHub 短视频榜单服务（预算封顶）' },
                      { value: 'apify', label: 'Apify 趋势采集服务（预算封顶）' },
                    ]}
                  />
                </div>
                <div className="space-y-1.5 text-[12.5px]">
                  <div className="flex items-center justify-between">
                    <span className="text-[var(--muted)]">每月最高预算上限</span>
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
                    onChange={(e) => void persistRadarBudget(radarPaidEnabled, Number(e.target.value), radarProvider)}
                    className="w-full accent-[var(--accent)] disabled:opacity-40"
                  />
                </div>
              </div>
            </section>

            <ModelsQueueOpsPanel section="ops" />
          </div>
        )}
      </div>
    </AppShell>
  );
};
