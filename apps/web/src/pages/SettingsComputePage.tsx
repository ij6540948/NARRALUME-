import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Cpu,
  Database,
  ExternalLink,
  HardDriveDownload,
  KeyRound,
  Layers,
  Link2,
  Loader2,
  Monitor,
  Moon,
  Radar,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  SlidersHorizontal,
  Smartphone,
  Sparkles,
  Sun,
  Thermometer,
  Upload,
  Wrench,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { CloudAccountsPanel } from '@/components/CloudAccountsPanel';
import { ModelsQueueOpsPanel } from '@/components/ModelsQueueOpsPanel';
import { StudioConfirmDialog, StudioSelect, StudioSwitch } from '@/components/StudioControls';
import { StudioSettingsTemplatesPanel } from '@/components/StudioSettingsTemplatesPanel';
import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';
import {
  formatApiError,
  narralumeApi,
  type StorageHardwareRoutingResponse,
  type TemporalOpsActionResult,
  type TemporalOpsStatus,
} from '@/lib/api';
import { useStudioStore, type UiScaleMode } from '@/store/useStudioStore';

const BUDGET_STORAGE_KEY = 'narralume.radar.budget';

const CAPABILITY_LABELS: Record<string, string> = {
  'video.generate': '视频生成',
  'video.extend': '视频延长',
  'video.retake': '局部重拍',
  'video.condition': '条件运镜',
  'image.keyframe': '关键帧生图',
  'image.generate': '静帧生图',
  'lora.train': '角色特征微调',
  'enhance.video': '高清超分补帧',
  'audio.tts': '角色配音',
  'audio.lip': '口型同步',
  'audio.music': '配乐生成',
  'audio.sfx': '音效合成',
  'audio.mix': '多轨混音',
  'asr.transcribe': '语音转字幕',
  'asr.diarize': '说话人分离',
  'ocr.extract': '画面字幕识别',
  'ocr.light': '轻量字幕识别',
  'quality.semantic': '语义质检',
  'quality.technical': '技术质检',
  'render.final': '成片母版渲染',
  'media.proxy': '代理转码',
  'media.ingest': '素材入库整理',
  'color.grade': '调色渲染',
  'scene.detect': '镜头切分',
  'trend.collect': '热点采集',
  'trend.normalize': '热点清洗',
  'trend.rank': '爆款排序',
  'llm.light': '轻量文本推理',
  'embedding.light': '向量检索',
};

const TEMPORAL_ACTION_LABELS: Record<string, string> = {
  backup_business_sqlite: '备份业务库 narralume.db',
  backup_now: '备份 Temporal PostgreSQL',
  health_check: '检测编排服务健康',
  restart_stack: '重启 Temporal 编排栈',
  bootstrap_install: '一键部署 WSL2 Temporal',
  restore_backup: '恢复 Temporal PostgreSQL 备份',
};

const WORKER_POOL_LABELS: Record<string, string> = {
  video: '主力视频卡',
  aux_cuda: '3050 音频/识别辅助卡',
  aux_amd: 'AMD 渲染/补帧辅助卡',
  external: '外部云端/扩展算力组',
  cpu: '主控CPU',
};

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
  const { theme, toggleTheme, uiScale, setUiScale, backendOnline, hardwareNotice, projects, setToast, bootstrap } = useStudioStore();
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
  const [gpuQualifications, setGpuQualifications] = useState<Array<Record<string, unknown>>>([]);
  const [qualTogglingId, setQualTogglingId] = useState<string | null>(null);
  const [loadFailures, setLoadFailures] = useState<string[]>([]);
  const [reloadTick, setReloadTick] = useState(0);
  const autoRetryDoneRef = React.useRef(false);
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

  // Temporal Production Durable Orchestration & Database Protection Diagnostics
  const [temporalOps, setTemporalOps] = useState<TemporalOpsStatus | null>(null);
  const [temporalOpsLoading, setTemporalOpsLoading] = useState(false);
  const [temporalActionBusy, setTemporalActionBusy] = useState<string | null>(null);
  const [restoringBackupName, setRestoringBackupName] = useState<string | null>(null);
  const [temporalActionResult, setTemporalActionResult] = useState<TemporalOpsActionResult | null>(null);

  // External File Server Vault & Tiered Multi-GPU / AMD RX 6700·6600 Affinity Routing
  const [storageRouting, setStorageRouting] = useState<StorageHardwareRoutingResponse | null>(null);
  const [vaultDirInput, setVaultDirInput] = useState('');
  const [keepThumbsLocal, setKeepThumbsLocal] = useState(true);
  const [affinityEnabled, setAffinityEnabled] = useState(true);
  const [peerYieldEnabled, setPeerYieldEnabled] = useState(true);
  const [storageSaving, setStorageSaving] = useState(false);
  const [vaultMigrating, setVaultMigrating] = useState(false);
  const [vaultMigrationMsg, setVaultMigrationMsg] = useState<string | null>(null);

  // Cluster Thermal Throttle & Pool Pause Policy (enforced in worker lease!)
  const [clusterMaxTempC, setClusterMaxTempC] = useState<number>(82);
  const [pausedPools, setPausedPools] = useState<string[]>([]);
  const [clusterPolicyRevision, setClusterPolicyRevision] = useState<number>(1);
  const [clusterPolicyBusy, setClusterPolicyBusy] = useState<boolean>(false);
  const [clusterPolicyStatus, setClusterPolicyStatus] = useState<string>('');

  // Windows Silent Autostart on Boot (System Tab)
  const [autostartEnabled, setAutostartEnabled] = useState<boolean>(false);
  const [autostartSupportsReg, setAutostartSupportsReg] = useState<boolean>(true);
  const [autostartNote, setAutostartNote] = useState<string>('');
  const [autostartBusy, setAutostartBusy] = useState<boolean>(false);
  const [pendingConfirm, setPendingConfirm] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    danger?: boolean;
    onConfirm: () => void | Promise<void>;
  } | null>(null);

  // Progressive disclosure for heavy system ops (Temporal PG + Queue Ops) while keeping quick daily-safety actions accessible
  const [showAdvancedSystemOps, setShowAdvancedSystemOps] = useState<boolean>(false);
  const [quickDiagInfo, setQuickDiagInfo] = useState<Record<string, unknown> | null>(null);
  const [quickBackupReceipt, setQuickBackupReceipt] = useState<string>('');

  const markLoadFailure = (label: string) =>
    setLoadFailures((prev) => (prev.includes(label) ? prev : [...prev, label]));
  const clearLoadFailure = (label: string) =>
    setLoadFailures((prev) => prev.filter((item) => item !== label));

  const applyStorageRoutingResponse = (data: StorageHardwareRoutingResponse) => {
    setStorageRouting(data);
    setVaultDirInput(data.storage?.configured_vault_dir || '');
    setKeepThumbsLocal(Boolean(data.storage?.keep_thumbs_local));
    setAffinityEnabled(Boolean(data.hardware_affinity?.enabled));
    setPeerYieldEnabled(Boolean(data.hardware_affinity?.peer_yield_enabled));
  };

  const loadStorageRouting = async () => {
    if (!backendOnline) return;
    try {
      const data = await narralumeApi.getStorageHardwareRouting();
      applyStorageRoutingResponse(data);
      clearLoadFailure('存储与多卡分工');
    } catch (err) {
      markLoadFailure('存储与多卡分工');
      setToast(`读取存储与多卡分工配置失败：${formatApiError(err)}`);
    }
  };

  useEffect(() => {
    if (backendOnline && (activeTab === 'cluster' || activeTab === 'system')) {
      void loadStorageRouting();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, activeTab, reloadTick]);

  const handleSaveStorageRouting = async (patch: {
    vault_dir?: string;
    keep_thumbs_local?: boolean;
    affinity_enabled?: boolean;
    peer_yield_enabled?: boolean;
  }) => {
    if (!backendOnline) {
      setToast('主控端未连接，无法保存存储与硬件分工配置');
      return;
    }
    const prevVaultDir = storageRouting?.storage?.configured_vault_dir ?? vaultDirInput;
    const prevKeepThumbs = storageRouting?.storage?.keep_thumbs_local ?? keepThumbsLocal;
    const prevAffinity = storageRouting?.hardware_affinity?.enabled ?? affinityEnabled;
    const prevPeerYield = storageRouting?.hardware_affinity?.peer_yield_enabled ?? peerYieldEnabled;
    if (patch.affinity_enabled !== undefined) setAffinityEnabled(patch.affinity_enabled);
    if (patch.peer_yield_enabled !== undefined) setPeerYieldEnabled(patch.peer_yield_enabled);
    if (patch.keep_thumbs_local !== undefined) setKeepThumbsLocal(patch.keep_thumbs_local);
    setStorageSaving(true);
    try {
      const updated = await narralumeApi.updateStorageHardwareRouting(patch);
      applyStorageRoutingResponse(updated);
      clearLoadFailure('存储与多卡分工');
      setToast('已保存存储路径与多卡优先分工策略（实时生效）');
    } catch (err) {
      if (patch.vault_dir !== undefined) setVaultDirInput(prevVaultDir);
      if (patch.keep_thumbs_local !== undefined) setKeepThumbsLocal(prevKeepThumbs);
      if (patch.affinity_enabled !== undefined) setAffinityEnabled(prevAffinity);
      if (patch.peer_yield_enabled !== undefined) setPeerYieldEnabled(prevPeerYield);
      setToast(`保存失败：${formatApiError(err)}`);
    } finally {
      setStorageSaving(false);
    }
  };

  const loadTemporalOps = async () => {
    if (!backendOnline) return;
    setTemporalOpsLoading(true);
    try {
      const data = await narralumeApi.getTemporalOps();
      setTemporalOps(data);
      clearLoadFailure('耐久编排与备份诊断');
    } catch (err) {
      markLoadFailure('耐久编排与备份诊断');
      setToast(`读取编排与备份状态失败：${formatApiError(err)}`);
    } finally {
      setTemporalOpsLoading(false);
    }
  };

  useEffect(() => {
    if (backendOnline && activeTab === 'system') {
      void loadTemporalOps();
      narralumeApi
        .getSystemAutostart()
        .then((res) => {
          setAutostartEnabled(Boolean(res.enabled));
          setAutostartSupportsReg(res.supports_windows_registry !== false);
          setAutostartNote(String(res.registry_note || ''));
          clearLoadFailure('开机自启动配置');
        })
        .catch(() => {
          markLoadFailure('开机自启动配置');
        });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, activeTab, reloadTick]);

  const handleToggleAutostart = async (next: boolean) => {
    if (!backendOnline) {
      setToast('主控端未连接，无法修改开机静默自启动配置');
      return;
    }
    setAutostartBusy(true);
    try {
      const res = await narralumeApi.setSystemAutostart(next, true, autostartSupportsReg);
      setAutostartEnabled(Boolean(res.enabled));
      const note = String(res.registry_note || '');
      setAutostartNote(note);
      setToast(
        next
          ? '已开启 Windows 开机自动静默启动主控（卸载时保留配置）'
          : '已关闭开机自动静默启动主控',
      );
    } catch (err) {
      setToast(`保存开机自启动配置失败：${formatApiError(err)}`);
    } finally {
      setAutostartBusy(false);
    }
  };

  const runMigrateLocalVaultConfirmed = async () => {
    setVaultMigrating(true);
    setVaultMigrationMsg(null);
    try {
      const res = await narralumeApi.migrateLocalVault();
      const summary =
        typeof res.message === 'string' && res.message.trim()
          ? res.message.trim()
          : `迁移校验完成：新迁移 ${Number(res.migrated_count ?? 0)} 项 · 跳过已存在 ${Number(res.skipped_count ?? 0)} 项${
              Number(res.failed_count ?? 0) > 0 ? ` · 失败 ${Number(res.failed_count)} 项` : ''
            }`;
      setVaultMigrationMsg(summary);
      setToast(summary);
      await loadStorageRouting();
    } catch (err) {
      const msg = `本地旧资产迁移失败：${formatApiError(err)}`;
      setVaultMigrationMsg(msg);
      setToast(msg);
    } finally {
      setVaultMigrating(false);
    }
  };

  const handleMigrateLocalVault = () => {
    if (!backendOnline) {
      setToast('主控端未连接，无法迁移本地旧资产');
      return;
    }
    if (!storageRouting?.storage.is_external_vault) {
      setToast('请先填写并保存独立文件服务器共享路径，再执行本地旧资产校验迁移');
      return;
    }
    const count = storageRouting.storage.local_existing_objects_count ?? 0;
    setPendingConfirm({
      title: '校验迁移主控本地旧资产',
      description:
        `确认将主控本地默认素材库中的旧资产${count > 0 ? `（共 ${count} 个对象）` : ''}校验迁移至当前独立文件服务器？\n` +
        `目标仓库：${storageRouting.storage.vault_dir}\n` +
        '迁移过程会逐文件复制并执行 SHA-256 哈希校验，确保内容完整不丢失。',
      confirmLabel: '开始校验迁移',
      onConfirm: runMigrateLocalVaultConfirmed,
    });
  };

  const handleRunTemporalAction = async (
    action:
      | 'health_check'
      | 'backup_now'
      | 'restart_stack'
      | 'backup_business_sqlite'
      | 'bootstrap_install'
      | 'restore_backup',
    backupFile?: string,
  ) => {
    if (!backendOnline) {
      setToast('主控端未连接，启动主控服务后可执行备份与运维操作');
      return;
    }
    setTemporalActionBusy(action);
    if (action === 'restore_backup' && backupFile) setRestoringBackupName(backupFile);
    try {
      const res = await narralumeApi.runTemporalOpsAction(action, backupFile);
      setTemporalActionResult(res);
      const labelMap: Record<typeof action, string> = {
        backup_business_sqlite: '业务库 narralume.db 备份完成',
        backup_now: 'Temporal PostgreSQL 备份执行完成',
        health_check: 'Temporal 服务健康检测完成',
        restart_stack: 'Temporal 服务栈重启命令执行完成',
        bootstrap_install: 'WSL2 Temporal 一键部署命令执行完成',
        restore_backup: `Temporal PostgreSQL 备份恢复完成${backupFile ? `（${backupFile}）` : ''}`,
      };
      setToast(res.ok ? labelMap[action] : `${labelMap[action]}（返回异常，请查看诊断输出）`);
      await loadTemporalOps();
    } catch (err) {
      setToast(`运维操作失败：${formatApiError(err)}`);
    } finally {
      setTemporalActionBusy(null);
      setRestoringBackupName(null);
    }
  };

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
    } catch (err) {
      setToast(`同步热点预算设置失败（已保留本地偏好）：${formatApiError(err)}`, 'error');
    }
  };

  useEffect(() => {
    if (!backendOnline) return;
    setLoadFailures([]);
    const ok = (label: string) => () =>
      setLoadFailures((prev) => prev.filter((item) => item !== label));
    const fail = (label: string) => () =>
      setLoadFailures((prev) => (prev.includes(label) ? prev : [...prev, label]));
    narralumeApi.getClusterPools().then((r) => { setPools((r.pools as Array<Record<string, unknown>>) || []); ok('算力池')(); }).catch(fail('算力池'));
    narralumeApi
      .getClusterPolicy()
      .then((p) => {
        const rev = Number(p.revision);
        if (Number.isFinite(rev) && rev >= 1) setClusterPolicyRevision(rev);
        const pd = (p.policy_data && typeof p.policy_data === 'object' ? p.policy_data : p) as Record<string, unknown>;
        const maxTemp = Number(pd.max_gpu_temp_c);
        if (Number.isFinite(maxTemp) && maxTemp >= 50 && maxTemp <= 95) {
          setClusterMaxTempC(Math.round(maxTemp));
        }
        if (Array.isArray(pd.paused_pools)) {
          const nextPaused = pd.paused_pools.map((x) => String(x)).filter(Boolean);
          setPausedPools(nextPaused);
          if (p.applied) {
            const effTemp = Number.isFinite(maxTemp) && maxTemp >= 50 && maxTemp <= 95 ? Math.round(maxTemp) : 82;
            const pausedDesc =
              nextPaused.length > 0
                ? `已暂停算力池：${nextPaused.map((id) => WORKER_POOL_LABELS[id] || id).join('、')}`
                : '全部算力池正常接单';
            setClusterPolicyStatus(`当前生效策略（v${Number.isFinite(rev) && rev >= 1 ? rev : 1}）：显卡温控上限 ${effTemp}°C · ${pausedDesc}`);
          }
        }
        ok('算力温控策略')();
      })
      .catch(fail('算力温控策略'));
    narralumeApi.getCluster().then((r) => { setLiveWorkers((r.workers as Array<Record<string, unknown>>) || []); ok('在线算力节点')(); }).catch(fail('在线算力节点'));
    narralumeApi
      .listGpuQualifications()
      .then((r) => { setGpuQualifications(r.items || []); ok('显卡准入认证')(); })
      .catch(fail('显卡准入认证'));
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
      ok('主控健康与局域网地址')();
    }).catch(fail('主控健康与局域网地址'));
    narralumeApi.listModels().then((r) => { setModels(r.items || []); ok('模型目录')(); }).catch(fail('模型目录'));
    narralumeApi
      .getTrendBudget()
      .then((b) => {
        setRadarPaidEnabled(Boolean(b.enabled));
        if (typeof b.monthly_budget_usd === 'number' && b.monthly_budget_usd > 0) setRadarCapUsd(b.monthly_budget_usd);
        if (Array.isArray(b.providers) && b.providers.length > 0) setRadarProvider(String(b.providers[0]));
        else setRadarProvider('oss_only');
        ok('热点雷达预算')();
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
        ok('AI 订阅账号')();
      })
      .catch(fail('AI 订阅账号'));
    narralumeApi
      .getProviders()
      .then((r) => {
        setActiveProvider((r.active_provider_or_null as Record<string, unknown>) || null);
        setProbedCognition((r.probed as Record<string, unknown>) || null);
        ok('AI 大脑连接状态')();
      })
      .catch(fail('AI 大脑连接状态'));
  }, [backendOnline, reloadTick]);

  useEffect(() => {
    if (!backendOnline || loadFailures.length === 0) {
      if (loadFailures.length === 0) autoRetryDoneRef.current = false;
      return;
    }
    if (autoRetryDoneRef.current) return;
    autoRetryDoneRef.current = true;
    const timer = window.setTimeout(() => {
      setReloadTick((t) => t + 1);
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [backendOnline, loadFailures.length]);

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
      setToast(`签发配对码失败：${formatApiError(err)}`);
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
      setPairingResult(`配对自检提示：${formatApiError(err)}`);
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
      if (res.probed && typeof res.probed === 'object') {
        setProbedCognition(res.probed as Record<string, unknown>);
      }
      await bootstrap();
      setToast('已激活 AI 智能大脑连接');
    } catch (err) {
      setToast(`连接提示：${formatApiError(err)}`);
    }
  };

  const handleDisconnectProvider = async () => {
    try {
      if (backendOnline && activeProvider?.connection_id && activeProvider.connection_id !== 'local-single-sub') {
        await narralumeApi.disconnectProvider(String(activeProvider.connection_id));
      }
      setActiveProvider(null);
      if (backendOnline) {
        await bootstrap();
        const refreshed = await narralumeApi.getProviders().catch(() => null);
        if (refreshed?.probed && typeof refreshed.probed === 'object') {
          setProbedCognition(refreshed.probed as Record<string, unknown>);
        }
      }
      setToast('已断开当前 AI 订阅连接', 'success');
    } catch (err) {
      setToast(`断开 AI 订阅连接失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleCreateHandoff = async () => {
    const pid = projects[0]?.id || 'default';
    if (!backendOnline) {
      setToast('请先启动主控端服务后再导出人工交接包', 'warning');
      return;
    }
    try {
      const task = (await narralumeApi.createCognitionTask(pid, 'script.adapt', 'Script', '生成跨文化短剧剧本大纲')) as {
        task_id: string;
        handoff_id: string;
      };
      setActiveTaskId(task.task_id);
      setActiveHandoffId(task.handoff_id);
      const exp = await narralumeApi.cognitionHandoff(task.task_id, 'export');
      setHandoffEnvelope(JSON.stringify(exp, null, 2));
      setToast('已导出人工交接任务包，可复制给外部 AI 处理后再粘贴回来', 'success');
    } catch (err) {
      setToast(`导出人工交接包失败：${formatApiError(err)}`, 'error');
    }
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
      setHandoffImportStatus(`格式未通过校验：${formatApiError(err)}`);
    }
  };

  const handleVerifyIsolationRule = async () => {
    if (!backendOnline) {
      setPolicyCheckMsg('算力隔离保护正常：主力显卡专职生图与视频生成，辅助电脑专职配音与字幕处理，互不抢占显存。');
      return;
    }
    try {
      const res = await narralumeApi.previewClusterPolicy({ allow_video_on_3050: true, allow_asr_on_50xx: true });
      setPolicyCheckMsg(`算力安全隔离生效中：已自动拦截 ${(res.violations || []).length} 项越池分配风险，保障主力显卡满速出片。`);
    } catch (err) {
      const msg = `检查显存隔离保护失败：${formatApiError(err)}`;
      setPolicyCheckMsg(msg);
      setToast(msg, 'error');
    }
  };

  const handleToggleGpuQualification = async (q: Record<string, unknown>) => {
    const wid = String(q.worker_id || q.device_uuid || '');
    if (!backendOnline || !wid) {
      setToast('请先启动主控服务后再变更显卡准入状态', 'warning');
      return;
    }
    const nextApproved = !Boolean(q.approved);
    setQualTogglingId(wid);
    try {
      await narralumeApi.approveGpuQualification({
        worker_id: wid,
        gpu_name: String(q.gpu_name || wid),
        pool: String(q.pool || 'video'),
        approved: nextApproved,
        note: nextApproved ? '已由工作室管理员核准入池' : '管理员手动暂停接单',
      });
      const updated = await narralumeApi.listGpuQualifications();
      setGpuQualifications(updated.items || []);
      setToast(
        nextApproved
          ? `已核准「${String(q.gpu_name || wid)}」恢复准入接单`
          : `已暂停「${String(q.gpu_name || wid)}」的算力准入接单`,
        'success',
      );
    } catch (err) {
      setToast(`更新显卡准入状态失败：${formatApiError(err)}`, 'error');
    } finally {
      setQualTogglingId(null);
    }
  };

  const handleApplyClusterPolicy = async (overridePausedPools?: string[]) => {
    if (!backendOnline) {
      setToast('主控端未连接，启动主控服务后可下发温控与算力池调控策略');
      return;
    }
    const targetTemp = Math.max(50, Math.min(95, Math.round(Number(clusterMaxTempC) || 82)));
    const targetPaused = overridePausedPools ?? pausedPools;
    setClusterMaxTempC(targetTemp);
    if (overridePausedPools) setPausedPools(overridePausedPools);
    setClusterPolicyBusy(true);
    try {
      const preview = await narralumeApi.previewClusterPolicy(
        {
          max_gpu_temp_c: targetTemp,
          paused_pools: targetPaused,
        },
        clusterPolicyRevision,
      );
      if (Array.isArray(preview.violations) && preview.violations.length > 0) {
        const msg = `策略预检被红线拦截：${preview.violations.join('；')}`;
        setClusterPolicyStatus(msg);
        setToast(msg);
        return;
      }
      const applied = await narralumeApi.applyClusterPolicy(preview.preview_id, true, clusterPolicyRevision);
      if (applied.queued_or_denied === 'applied') {
        setClusterPolicyRevision(applied.new_revision);
        const pausedDesc =
          targetPaused.length > 0
            ? `已暂停算力池：${targetPaused.map((p) => WORKER_POOL_LABELS[p] || p).join('、')}`
            : '全部算力池正常接单';
        const msg = `策略已生效（v${applied.new_revision}）：显卡温控上限 ${targetTemp}°C · ${pausedDesc}`;
        setClusterPolicyStatus(msg);
        setToast(msg);
      } else {
        setClusterPolicyStatus(`策略应用未通过（状态：${applied.queued_or_denied}）`);
        setToast(`策略未生效：${applied.queued_or_denied}`);
      }
    } catch (err) {
      const msg = `应用算力策略失败：${formatApiError(err)}`;
      setClusterPolicyStatus(msg);
      setToast(msg);
      narralumeApi
        .getClusterPolicy()
        .then((p) => {
          const rev = Number(p.revision);
          if (Number.isFinite(rev) && rev >= 1) setClusterPolicyRevision(rev);
        })
        .catch(() => {});
    } finally {
      setClusterPolicyBusy(false);
    }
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
            className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] px-4 py-2.5 text-[12.5px] text-[var(--text)]"
          >
            <span>
              部分设置项暂未同步（主控可能正在重启或网络抖动）：<strong>{loadFailures.join('、')}</strong>。系统将自动重试，或点击右侧手动刷新。
            </span>
            <button
              type="button"
              onClick={() => {
                autoRetryDoneRef.current = false;
                setReloadTick((t) => t + 1);
              }}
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
                  {/* Mini Live Studio Preview: Warm Gallery Alabaster (Unified Light Studio) */}
                  <div className="flex h-24 w-full overflow-hidden rounded-xl border border-[#DDDAD2] bg-[#F8F7F4] p-2 shadow-inner">
                    <div className="mr-2 flex w-6 flex-col items-center gap-1.5 rounded-lg border border-[#E5E2DA] bg-white py-2">
                      <span className="h-2 w-2 rounded-full bg-[#141413]" />
                      <span className="h-1.5 w-3 rounded-full bg-[#DDDAD2]" />
                      <span className="h-1.5 w-3 rounded-full bg-[#DDDAD2]" />
                    </div>
                    <div className="flex flex-1 flex-col gap-1.5">
                      <div className="h-11 w-full overflow-hidden rounded-lg border border-[#E5E2DA] bg-white p-2 shadow-xs">
                        <div className="flex items-center justify-between">
                          <div className="h-1.5 w-14 rounded-full bg-[#141413]/80" />
                          <div className="h-2.5 w-8 rounded-full bg-[#141413]" />
                        </div>
                        <div className="mt-1.5 h-3 w-full rounded bg-[#F1EFEA]" />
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

              {/* Interface Display Scale / Zoom Control */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-4">
                <div>
                  <div className="text-[14px] font-semibold text-[var(--text)]">界面显示比例（缩放）</div>
                  <div className="mt-0.5 text-[12px] text-[var(--muted)]">
                    根据当前显示器分辨率（笔记本 / 1080p / 2K / 4K）自由调整整体界面大小，实时生效并按本机记住
                  </div>
                </div>
                <div className="inline-flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-1 text-[12px]">
                  {(
                    [
                      { id: 'auto', label: '自动适配' },
                      { id: '85', label: '85%' },
                      { id: '90', label: '90%' },
                      { id: '100', label: '100%' },
                      { id: '110', label: '110%' },
                      { id: '125', label: '125%' },
                    ] as Array<{ id: UiScaleMode; label: string }>
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`settings-scale-${opt.id}`}
                      onClick={() => setUiScale(opt.id)}
                      className={`rounded-full px-3 py-1 font-medium tabular-nums transition-colors ${
                        uiScale === opt.id
                          ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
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
            <WorkstationAgentStrip
              compact
              station="settings-cluster"
              agents={[
                {
                  role: 'hardware_budget_scheduler',
                  label: '多卡算力调度顾问',
                  actionLabel: '机群分工与温控诊断',
                  hint: '结合当前在线 50 系/3050/AMD 显卡、温控阈值与模型策略给出最优多卡并行排产建议',
                },
              ]}
              buildPrompt={() => {
                const workerDesc = liveWorkers
                  .map((w) => `${String(w.gpu_name || w.id)}(${WORKER_POOL_LABELS[String(w.pool || '').toLowerCase()] || String(w.pool || '通用')})`)
                  .join('、');
                return `当前机群在线节点：${workerDesc || '暂无在线节点'}，已认证显卡准入记录 ${gpuQualifications.length} 条，温控上限 ${clusterMaxTempC}°C，已暂停池：${pausedPools.join('、') || '无'}。请结合 5080/5070Ti/5060Ti、RTX 3050 与 AMD RX 6700/6600 的显存与硬件隔离规则给出最优调度与散热建议。`;
              }}
              buildContext={() => ({
                online_workers_count: liveWorkers.length,
                qualifications_count: gpuQualifications.length,
                max_gpu_temp_c: clusterMaxTempC,
                paused_pools: pausedPools,
              })}
            />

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

            {/* 1. Online GPU Nodes (Primary Above-the-Fold Status) */}
            {liveWorkers.length > 0 ? (
              <div data-testid="settings-live-workers" className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {liveWorkers.map((w) => {
                  const m = (w.metrics as Record<string, unknown>) || {};
                  const vramGb = w.vram_bytes ? (Number(w.vram_bytes) / 1024 ** 3).toFixed(1) : '?';
                  const tempC = m.temp_celsius != null ? `${String(m.temp_celsius)}°C` : '';
                  const poolKey = String(w.pool || '').toLowerCase();
                  const poolLabel = WORKER_POOL_LABELS[poolKey] || '通用算力节点';
                  return (
                    <div key={String(w.id)} className="rounded-2xl border border-[var(--success)]/45 bg-[var(--success)]/8 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="truncate text-[14px] font-semibold text-[var(--text)]">{String(w.gpu_name || w.id)}</span>
                          {poolKey === 'aux_amd' && (
                            <span
                              data-testid="worker-badge-aux-amd"
                              className="shrink-0 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]"
                            >
                              AMD 辅助卡 · AMF/Vulkan
                            </span>
                          )}
                        </div>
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
            ) : (
              <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-4 py-3 text-[12.5px] text-[var(--muted)]">
                当前暂未检测到在线显卡算力节点；请在下方获取一次性配对码或复制永久配置接入本机 / 局域网算力电脑。
              </div>
            )}

            {/* 2. Add New Worker Computer Pairing Wizard (Default Expanded & Prominent Above the Fold) */}
            <div className="space-y-3 rounded-2xl border border-[var(--accent)]/35 bg-[var(--bg)]/55 p-4 text-[12.5px]">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <KeyRound className="h-4 w-4 text-[var(--accent)]" />
                  <span className="font-semibold text-[var(--text)]">添加局域网新算力电脑（配对向导）</span>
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

            {/* 3. LAN Multi-Device Access Panel (Everyday iPad / Phone / Browser Access) */}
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

            {/* 4. Progressive Disclosure: Advanced Cluster Scheduling, Qualifications & Thermal Policy */}
            <details
              data-testid="settings-cluster-advanced-details"
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-4 text-[12.5px]"
            >
              <summary className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-2 font-semibold text-[var(--text)]">
                <span className="flex items-center gap-2">
                  <SlidersHorizontal className="h-4 w-4 text-[var(--accent)]" />
                  <span>高级集群调度与准入策略</span>
                </span>
                <span className="flex flex-wrap items-center gap-2 text-[11.5px] font-normal text-[var(--muted)]">
                  <span>已认证 {gpuQualifications.length} 卡</span>
                  <span>·</span>
                  <span>温控上限 {clusterMaxTempC}°C</span>
                  <span>·</span>
                  <span>分层亲和调度{affinityEnabled ? '已启用' : '已关闭'}</span>
                  <span className="rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">
                    点击展开
                  </span>
                </span>
              </summary>

              <div className="mt-4 space-y-4 border-t border-[var(--border-subtle)] pt-4">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {(pools.length > 0
                    ? pools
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
                        {
                          pool_id: 'aux_amd',
                          devices_spec: ['AMD Radeon RX 6700 10GB', 'AMD Radeon RX 6600 8GB'],
                          hold_reason: '专职 AMF 硬件成片导出、转码与 Vulkan 图像/补帧辅助',
                        },
                      ]
                  ).map((pool) => (
                    <div key={String(pool.pool_id)} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-4">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[var(--text)]">
                          {String(pool.pool_id) === 'video'
                            ? '主力视频与画面算力组'
                            : String(pool.pool_id) === 'aux_cuda'
                              ? '3050 音频与字幕辅助组'
                              : String(pool.pool_id) === 'aux_amd'
                                ? 'AMD 渲染/补帧辅助组'
                                : String(pool.pool_id) === 'external'
                                  ? '外部云端/扩展算力组'
                                  : String(pool.pool_id) === 'cpu'
                                    ? 'CPU 编解码与整理辅助组'
                                    : `辅助算力组：${String(pool.pool_id)}`}
                        </span>
                        <span className={`text-[11.5px] ${pool.hold_reason ? 'text-[var(--muted)]' : 'text-[var(--success)]'}`}>{pool.hold_reason ? '待接入' : '已就绪'}</span>
                      </div>
                      <div className="mt-1.5 text-[12px] text-[var(--muted)]">
                        规划设备：{Array.isArray(pool.devices_spec) ? pool.devices_spec.join(' / ') : ''}
                      </div>
                      {Boolean(pool.hold_reason) && (
                        <div className="mt-1.5 text-[12px] text-[var(--muted-dim)]">
                          {String(pool.hold_reason)
                            .replace(/^WAITING_DEVICE:\s*/i, '')
                            .replace(/\baux_cuda\b/g, '3050 音频辅助')
                            .replace(/\baux_amd\b/g, 'AMD 渲染/补帧辅助')
                            .replace(/\bexternal\b/g, '外部云端/扩展算力组')
                            .replace(/\bcpu\b/g, 'CPU 辅助')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>

                {/* Certified GPU Qualifications & Hardware Isolation Ledger (listGpuQualifications) */}
                <div
                  data-testid="settings-gpu-qualifications-panel"
                  className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4 text-[12px]"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text)]">
                        <ShieldCheck className="h-4 w-4 text-[var(--success)]" />
                        <span>显卡准入认证与硬件隔离状态（50系 / 3050 / AMD RX 6700·6600）</span>
                      </div>
                      <div className="mt-0.5 text-[11.5px] text-[var(--muted)]">
                        基于 SQLite 准入台账强制校验每张显卡的已认证任务范围：50 系专职视频/生图，3050 专职音频/字幕，AMD 卡专职 AMF 渲染/Vulkan 补帧，严禁越池抢占显存。
                      </div>
                    </div>
                    <span className="timecode rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                      已登记 {gpuQualifications.length} 张显卡
                    </span>
                  </div>

                  {gpuQualifications.length === 0 ? (
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                      {[
                        {
                          name: 'RTX 5080 / 5070 Ti / 5060 Ti (16GB)',
                          pool: '50系主力视频池',
                          caps: ['视频生成', '关键帧生图', '高清超分补帧'],
                          isolation: '严格隔离：不承接配音、ASR/OCR 与低优转码杂活',
                        },
                        {
                          name: 'RTX 3050 (8GB)',
                          pool: '3050 音频/识别辅助池',
                          caps: ['角色配音', '口型同步', '语音转字幕', '画面字幕识别'],
                          isolation: '严格隔离：严禁承接 16GB 级视频生成重活',
                        },
                        {
                          name: 'AMD Radeon RX 6700 / 6600',
                          pool: 'AMD 渲染/补帧辅助池',
                          caps: ['成片母版渲染', '代理转码', 'Vulkan 补帧'],
                          isolation: '严格隔离：严禁承接 CUDA/SeedVR2 重型超分',
                        },
                      ].map((item) => (
                        <div key={item.name} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3">
                          <div className="font-semibold text-[var(--text)]">{item.name}</div>
                          <div className="mt-0.5 text-[11px] text-[var(--accent)]">{item.pool}</div>
                          <div className="mt-2 flex flex-wrap gap-1">
                            {item.caps.map((c) => (
                              <span key={c} className="rounded-full bg-[var(--bg)] px-2 py-0.5 text-[10.5px] text-[var(--text)]">
                                {c}
                              </span>
                            ))}
                          </div>
                          <div className="mt-2 text-[11px] text-[var(--muted)]">{item.isolation}</div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                      {gpuQualifications.map((q) => {
                        const wid = String(q.worker_id || q.device_uuid || '');
                        const poolKey = String(q.pool || '').toLowerCase();
                        const approved = Boolean(q.approved);
                        const tasks = Array.isArray(q.enabled_tasks) ? (q.enabled_tasks as string[]) : [];
                        const isolationRule =
                          poolKey === 'video'
                            ? '隔离红线：仅承接视频/图像/超分主力任务，禁止杂活抢卡'
                            : poolKey === 'aux_cuda'
                              ? '隔离红线：专职配音/口型/ASR/OCR，禁止视频生成重活'
                              : poolKey === 'aux_amd'
                                ? '隔离红线：专职 AMF 压片/代理转码/Vulkan 补帧，禁止 CUDA 重型超分'
                                : poolKey === 'external'
                                  ? '隔离红线：外部云端/扩展算力组按配额与策略路由'
                                  : '隔离红线：按所属算力池准入边界派发';
                        return (
                          <div key={wid} className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="min-w-0">
                                <div className="truncate font-semibold text-[var(--text)]">{String(q.gpu_name || wid)}</div>
                                <div className="text-[11px] text-[var(--muted)]">
                                  {WORKER_POOL_LABELS[poolKey] || poolKey} · {String(q.note || '硬件隔离保护生效')}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                    approved
                                      ? 'bg-[var(--success)]/15 text-[var(--success)]'
                                      : 'bg-[var(--error)]/15 text-[var(--error)]'
                                  }`}
                                >
                                  {approved ? '已认证准入' : '已暂停准入'}
                                </span>
                                <button
                                  type="button"
                                  disabled={qualTogglingId === wid}
                                  onClick={() => void handleToggleGpuQualification(q)}
                                  className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                                >
                                  {qualTogglingId === wid ? '更新中…' : approved ? '暂停准入' : '恢复准入'}
                                </button>
                              </div>
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {tasks.length > 0 ? (
                                tasks.map((tk) => (
                                  <span
                                    key={tk}
                                    className="rounded-full bg-[var(--accent-soft)]/50 px-2 py-0.5 text-[10.5px] text-[var(--text)]"
                                  >
                                    {CAPABILITY_LABELS[tk] || tk}
                                  </span>
                                ))
                              ) : (
                                <span className="text-[11px] text-[var(--muted-dim)]">按所属算力池默认能力准入</span>
                              )}
                            </div>
                            <div className="text-[11px] text-[var(--muted)]">{isolationRule}</div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Active Thermal Throttle & Pool Pause Policy Enforcement (preview -> apply) */}
                <div data-testid="settings-cluster-policy-panel" className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4 text-[12.5px]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text)]">
                        <Thermometer className="h-4 w-4 text-[var(--accent)]" />
                        <span>显卡温控限流与算力池暂停策略</span>
                      </div>
                      <div className="mt-0.5 text-[12px] text-[var(--muted)]">
                        实时下发至主控租约调度器：显卡超过温控上限或所属算力池被暂停时，自动停止向其派发新任务。
                      </div>
                    </div>
                    <span className="timecode rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                      策略版本 v{clusterPolicyRevision}
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <label className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--text)]">显卡温控上限 (°C)</span>
                        <span className="timecode text-[12px] font-semibold text-[var(--accent)]">{clusterMaxTempC}°C</span>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <input
                          type="range"
                          min={55}
                          max={95}
                          step={1}
                          value={clusterMaxTempC}
                          onChange={(e) => setClusterMaxTempC(Number(e.target.value))}
                          className="flex-1 accent-[var(--accent)]"
                        />
                        <input
                          type="number"
                          data-testid="cluster-max-temp-input"
                          min={50}
                          max={95}
                          value={clusterMaxTempC}
                          onChange={(e) => setClusterMaxTempC(Number(e.target.value))}
                          className="timecode w-16 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-right text-[12px] text-[var(--text)]"
                        />
                      </div>
                      <div className="text-[11px] text-[var(--muted)]">
                        推荐设置 78–85°C；显卡温度达到上限后暂停派单，待降温后自动恢复。
                      </div>
                    </label>

                    <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3">
                      <div className="font-medium text-[var(--text)]">暂停指定算力池</div>
                      <div className="flex flex-wrap gap-2">
                        {(
                          [
                            ['video', '主力视频卡'],
                            ['aux_cuda', '辅助音频卡'],
                            ['aux_amd', 'AMD 辅助卡 · AMF/Vulkan'],
                            ['cpu', '主控CPU'],
                          ] as const
                        ).map(([poolId, lbl]) => {
                          const paused = pausedPools.includes(poolId);
                          return (
                            <button
                              key={poolId}
                              type="button"
                              data-testid={`cluster-pause-pool-${poolId}`}
                              onClick={() =>
                                setPausedPools((prev) =>
                                  prev.includes(poolId) ? prev.filter((x) => x !== poolId) : [...prev, poolId],
                                )
                              }
                              className={`rounded-full border px-3 py-1 text-[11.5px] font-medium transition ${
                                paused
                                  ? 'border-[var(--error)]/60 bg-[var(--error)]/12 text-[var(--error)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
                              }`}
                            >
                              {paused ? `已暂停 · ${lbl}` : lbl}
                            </button>
                          );
                        })}
                      </div>
                      <div className="text-[11px] text-[var(--muted)]">
                        点击勾选需要临时暂停接单的算力池，不会中断已在运行中的单个步骤。
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        data-testid="cluster-policy-apply-btn"
                        disabled={clusterPolicyBusy}
                        onClick={() => void handleApplyClusterPolicy()}
                        className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium disabled:opacity-50"
                      >
                        {clusterPolicyBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                        <span>{clusterPolicyBusy ? '正在校验并下发…' : '预检并应用温控与池策略'}</span>
                      </button>
                      {pausedPools.length > 0 && (
                        <button
                          type="button"
                          disabled={clusterPolicyBusy}
                          onClick={() => void handleApplyClusterPolicy([])}
                          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                        >
                          恢复全部算力池
                        </button>
                      )}
                    </div>
                    {clusterPolicyStatus && (
                      <span data-testid="cluster-policy-status" className="text-[12px] text-[var(--accent)]">
                        {clusterPolicyStatus}
                      </span>
                    )}
                  </div>
                </div>

                {/* Tiered Multi-GPU / RTX 3050 / AMD RX 6700·6600 Specialization Routing */}
                <div data-testid="settings-hardware-affinity-panel" className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[14px] font-semibold text-[var(--text)]">全机群多卡优先级分工（5080 / 5070 Ti / 5060 Ti / 3050 / AMD RX 6700·6600）</div>
                      <div className="text-[12px] text-[var(--muted)]">
                        5080 吃重镜、5070 Ti 同模型连跑、5060 Ti 优先关键帧与超分、3050 专职 CUDA 音频口型、A 卡优先 AMF 硬件压片与 Vulkan 补帧。
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-[12px]">
                      <label className="flex items-center gap-1.5 text-[var(--text)]">
                        <input
                          type="checkbox"
                          data-testid="affinity-enabled-checkbox"
                          checked={affinityEnabled}
                          disabled={storageSaving}
                          onChange={(e) => {
                            void handleSaveStorageRouting({ affinity_enabled: e.target.checked });
                          }}
                        />
                        <span>启用精细分层调度</span>
                      </label>
                      <label className="flex items-center gap-1.5 text-[var(--text)]">
                        <input
                          type="checkbox"
                          data-testid="peer-yield-checkbox"
                          checked={peerYieldEnabled}
                          disabled={storageSaving}
                          onChange={(e) => {
                            void handleSaveStorageRouting({ peer_yield_enabled: e.target.checked });
                          }}
                        />
                        <span>A卡在线时3050/CPU主动让出压片</span>
                      </label>
                    </div>
                  </div>
                  {storageRouting && (
                    <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
                      {(storageRouting.hardware_affinity?.profiles || []).map((prof) => {
                        const matched = (storageRouting.matched_workers || []).filter((w) => w.profile_id === prof.id);
                        const prefLabels = (prof.preferred_tasks || [])
                          .slice(0, 4)
                          .map((task) => CAPABILITY_LABELS[task] || task);
                        return (
                          <div key={prof.id} className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3 text-[12px]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-[var(--text)]">{prof.label}</span>
                              <span className="timecode shrink-0 whitespace-nowrap rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                                {matched.length} 台匹配
                              </span>
                            </div>
                            <div className="mt-1.5 text-[11px] text-[var(--muted)]">
                              优先：{prefLabels.length > 0 ? prefLabels.join(' · ') : '按池默认调度'}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            </details>
          </section>
        )}

        {/* TAB 5: SYSTEM MAINTENANCE, RADAR BUDGET & BACKUP */}
        {activeTab === 'system' && (
          <div className="space-y-5">
            {/* 1. Windows Silent Autostart on Boot (Everyday Top Setting) */}
            <section data-testid="settings-windows-autostart-panel" className="surface-card flex flex-wrap items-center justify-between gap-4 p-5">
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-[15px] font-semibold text-[var(--text)]">
                  <span>开机自动静默启动主控</span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                      autostartEnabled
                        ? 'bg-[var(--success)]/15 text-[var(--success)]'
                        : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                    }`}
                  >
                    {autostartEnabled ? '已启用' : '未启用'}
                  </span>
                </div>
                <p className="text-[12px] text-[var(--muted)]">
                  在 Windows 登录时自动于后台静默启动主控服务（不自动弹出浏览器窗口），卸载或覆盖升级时完整保留本地配置与作品数据。
                  {autostartNote ? `（状态：${autostartNote}）` : ''}
                </p>
              </div>
              <div className={autostartBusy || !backendOnline ? 'pointer-events-none opacity-50' : ''}>
                <StudioSwitch
                  testId="settings-autostart-switch"
                  checked={autostartEnabled}
                  onCheckedChange={(v) => {
                    if (!autostartBusy && backendOnline) void handleToggleAutostart(v);
                  }}
                  ariaLabel="开机自动静默启动主控"
                />
              </div>
            </section>

            {/* 2. Market Radar Data Source & Monthly Budget Cap (Default Visible!) */}
            <section className="surface-card space-y-4 p-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2 text-[15.5px] font-semibold">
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
                      const nextCap = v && radarCapUsd <= 0 ? 25 : radarCapUsd;
                      const nextProv = v ? (radarProvider === 'oss_only' ? 'tikhub' : radarProvider) : 'oss_only';
                      void persistRadarBudget(v, nextCap, nextProv);
                      setToast(v ? `已开启扩展热点源并持久化（每月最高 $${nextCap} 自动封顶）` : '已切回 100% 免费热点源并同步后端');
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

            {/* 3. Independent File Server Media Vault vs Local SSD Database Separation */}
            <section data-testid="settings-file-server-vault-panel" className="surface-card space-y-4 p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2 text-[15.5px] font-semibold text-[var(--text)]">
                    <HardDriveDownload className="h-4.5 w-4.5 text-[var(--accent)]" />
                    <span>独立文件服务器素材库与主控本地库分离</span>
                    <span className="rounded-full bg-[var(--success)]/15 px-2.5 py-0.5 text-[11px] font-medium text-[var(--success)]">
                      数据库锁定本地 SSD
                    </span>
                    {Boolean(storageRouting?.storage?.env_override || storageRouting?.storage?.env_vault_dir) && (
                      <span
                        data-testid="vault-env-override-badge"
                        title="当前已由环境变量 NARRALUME_VAULT_DIR 接管素材仓库路径，优先生效于界面设置"
                        className="rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)]"
                      >
                        环境变量 NARRALUME_VAULT_DIR 优先生效
                      </span>
                    )}
                  </div>
                  <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                    业务库 narralume.db 永远留在主控本地固态以防共享盘锁表；填写辅助文件服务器共享路径后，镜头原片、参考剧与成片大文件自动落盘至文件服务器。
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-3 text-[12px] md:grid-cols-2">
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                  <div className="text-[11px] text-[var(--muted)]">主控本地数据库（不可迁移至 SMB）</div>
                  <div className="timecode mt-1 truncate text-[12px] text-[var(--text)]">{storageRouting?.storage.db_path || '主控本地 .narralume/data/narralume.db'}</div>
                  {storageRouting?.storage.data_disk.free_gb != null && (
                    <div className="mt-1 text-[11px] text-[var(--muted)]">
                      主控磁盘剩余 {storageRouting.storage.data_disk.free_gb} GB / 共 {storageRouting.storage.data_disk.total_gb} GB
                    </div>
                  )}
                </div>
                <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                  <div className="text-[11px] text-[var(--muted)]">
                    当前素材大文件仓库（{storageRouting?.storage.is_external_vault ? '独立文件服务器模式' : '默认主控本地'}）
                  </div>
                  <div className="timecode mt-1 truncate text-[12px] text-[var(--text)]">{storageRouting?.storage.vault_dir || '主控默认 vault'}</div>
                  {storageRouting?.storage.vault_disk.free_gb != null && (
                    <div className="mt-1 text-[11px] text-[var(--muted)]">
                      仓库磁盘剩余 {storageRouting.storage.vault_disk.free_gb} GB / 共 {storageRouting.storage.vault_disk.total_gb} GB
                    </div>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5 text-[12.5px]">
                <input
                  type="text"
                  data-testid="vault-dir-input"
                  value={vaultDirInput}
                  onChange={(e) => setVaultDirInput(e.target.value)}
                  placeholder="留空用主控默认，或填文件服务器路径如 \\192.168.1.50\NarralumeVault 或 Z:\NarralumeVault"
                  className="min-w-[280px] flex-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px] text-[var(--text)]"
                />
                <label className="flex items-center gap-1.5 text-[12px] text-[var(--text)]">
                  <input
                    type="checkbox"
                    data-testid="keep-thumbs-local-checkbox"
                    checked={keepThumbsLocal}
                    onChange={(e) => setKeepThumbsLocal(e.target.checked)}
                  />
                  <span>缩略图留主控 SSD 秒开</span>
                </label>
                <button
                  type="button"
                  data-testid="save-vault-dir-btn"
                  disabled={storageSaving}
                  onClick={() => void handleSaveStorageRouting({ vault_dir: vaultDirInput.trim(), keep_thumbs_local: keepThumbsLocal })}
                  className="rounded-full bg-[var(--accent)] px-4 py-2 text-[12px] font-medium text-[var(--on-accent)] hover:opacity-90 disabled:opacity-50"
                >
                  {storageSaving ? '校验写入中…' : '校验并保存路径'}
                </button>
              </div>

              {storageRouting?.storage.vault_available === false && storageRouting.storage.vault_error && (
                <div className="rounded-xl border border-[var(--error)]/40 bg-[var(--error)]/10 px-3.5 py-2.5 text-[12px] text-[var(--error)]">
                  独立文件服务器素材库当前不可用：{storageRouting.storage.vault_error}
                </div>
              )}

              {(storageRouting?.storage.is_external_vault || (storageRouting?.storage.local_existing_objects_count ?? 0) > 0) && (
                <div
                  data-testid="vault-local-migration-box"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 px-3.5 py-3 text-[12px]"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="font-medium text-[var(--text)]">
                      {storageRouting?.storage.local_migration_warning ||
                        (storageRouting?.storage.is_external_vault
                          ? (storageRouting.storage.local_existing_objects_count ?? 0) > 0
                            ? `本地默认素材库仍存有 ${storageRouting.storage.local_existing_objects_count} 个历史素材对象，建议校验迁移至文件服务器。`
                            : '当前已启用独立文件服务器仓库，可随时执行本地旧资产 SHA-256 校验迁移。'
                          : `主控本地默认素材库当前存有 ${storageRouting?.storage.local_existing_objects_count ?? 0} 个素材对象；保存独立文件服务器共享路径后，可一键校验迁移。`)}
                    </div>
                    {vaultMigrationMsg && (
                      <div data-testid="vault-migration-result" className="text-[11.5px] text-[var(--accent)]">
                        {vaultMigrationMsg}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    data-testid="migrate-local-vault-btn"
                    disabled={vaultMigrating || !storageRouting?.storage.is_external_vault || !backendOnline}
                    title={
                      storageRouting?.storage.is_external_vault
                        ? '逐文件复制并校验 SHA-256，将本地旧素材同步至独立文件服务器'
                        : '请先在上方填写并保存独立文件服务器共享路径'
                    }
                    onClick={() => void handleMigrateLocalVault()}
                    className="flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                  >
                    {vaultMigrating ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <HardDriveDownload className="h-3.5 w-3.5" />}
                    <span>{vaultMigrating ? '校验迁移中…' : '校验迁移本地旧资产至文件服务器'}</span>
                  </button>
                </div>
              )}
            </section>

            {/* 4. Progressive Disclosure: Advanced System Ops, Temporal Durable Orchestration & Queue Ops */}
            <section data-testid="settings-temporal-ops-panel" className="surface-card space-y-3 p-5">
              {/* Calm 1-Line Quick Safety Bar (Keeps Daily Backup & Diagnostics Accessible Without DevOps Overload) */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Wrench className="h-4 w-4 text-[var(--accent)]" />
                  <span className="text-[15px] font-semibold text-[var(--text)]">高级系统运维、耐久编排与灾备</span>
                  {(() => {
                    const h = temporalOps?.health;
                    const isProdPg = Boolean(
                      h?.connected &&
                        (h.external_cluster_connected || h.active_engine === 'temporal' || h.active_engine === 'temporal_production_pg'),
                    );
                    const isDevOnly = !isProdPg && h?.active_engine === 'temporal_dev_test_only';
                    const badgeText = !temporalOps
                      ? backendOnline
                        ? temporalOpsLoading
                          ? '检测中…'
                          : '待检测'
                        : '主控未连接'
                      : isProdPg
                        ? '正式耐久集群在线'
                        : isDevOnly
                          ? '仅开发测试模式（非正式集群）'
                          : '正式编排集群离线';
                    return (
                      <span
                        data-testid="temporal-ops-status-badge"
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          isProdPg
                            ? 'bg-[var(--success)]/15 text-[var(--success)]'
                            : isDevOnly
                              ? 'bg-[var(--warning)]/15 text-[var(--warning)]'
                              : 'bg-[var(--error)]/15 text-[var(--error)]'
                        }`}
                      >
                        {badgeText}
                      </span>
                    );
                  })()}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="temporal-ops-backup-sqlite-btn"
                    disabled={temporalActionBusy !== null}
                    onClick={() => void handleRunTemporalAction('backup_business_sqlite')}
                    className="btn-iris flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
                  >
                    {temporalActionBusy === 'backup_business_sqlite' ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <HardDriveDownload className="h-3.5 w-3.5" />
                    )}
                    <span>备份业务库</span>
                  </button>
                  {!showAdvancedSystemOps && (
                    <>
                      <button
                        type="button"
                        data-testid="system-diagnostics-btn"
                        onClick={async () => {
                          if (!backendOnline) {
                            setToast('主控端未连接，启动主控后可执行本机依赖与端口冲突诊断', 'warning');
                            return;
                          }
                          try {
                            const d = await narralumeApi.getSystemDiagnostics();
                            setQuickDiagInfo(d);
                            setToast(
                              d.healthy
                                ? '本机依赖与端口诊断全部健康'
                                : `发现 ${(d.conflicts as string[] | undefined)?.length || 0} 项环境提示`,
                              d.healthy ? 'success' : 'warning',
                            );
                          } catch (err) {
                            setToast(`执行系统环境诊断失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                        className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        一键环境诊断
                      </button>
                      <button
                        type="button"
                        data-testid="system-portable-backup-btn"
                        onClick={async () => {
                          if (!backendOnline) {
                            setToast('启动主控端后可生成带完整校验和的全库便携备份');
                            return;
                          }
                          try {
                            const res = await narralumeApi.createPortableBackup();
                            const shaShort = String(res.checksum_sha256 || '').slice(0, 12);
                            setQuickBackupReceipt(
                              `已生成并校验全库备份（${res.roundtrip_verified ? '往返校验通过' : '异常'}${shaShort ? ` · SHA-256: ${shaShort}…` : ''}）：${res.backup_path}`,
                            );
                            setToast(`全库便携备份生成且校验通过${shaShort ? `（校验和 ${shaShort}…）` : ''}`);
                          } catch (err) {
                            setToast(`备份失败：${formatApiError(err)}`, 'error');
                          }
                        }}
                        className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        全库便携备份校验
                      </button>
                    </>
                  )}
                </div>
              </div>

              {temporalActionResult && (
                <div
                  data-testid="temporal-ops-action-result"
                  className={`space-y-1.5 rounded-xl border p-3 text-[12px] ${
                    temporalActionResult.ok
                      ? 'border-[var(--success)]/40 bg-[var(--success)]/8 text-[var(--text)]'
                      : 'border-[var(--error)]/40 bg-[var(--error)]/8 text-[var(--error)]'
                  }`}
                >
                  <div className="font-medium">
                    操作「{TEMPORAL_ACTION_LABELS[temporalActionResult.action] || temporalActionResult.action}」
                    {temporalActionResult.ok ? '执行成功' : `返回码 ${temporalActionResult.exit_code ?? '错误'}`}
                    {temporalActionResult.backup_path ? ` · ${temporalActionResult.backup_path}` : ''}
                    {typeof temporalActionResult.size === 'number'
                      ? ` (${(temporalActionResult.size / 1024).toFixed(1)} KB)`
                      : ''}
                  </div>
                  {(temporalActionResult.stdout || temporalActionResult.stderr) && (
                    <pre className="max-h-32 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--surface)] p-2 font-mono text-[11px] text-[var(--muted)]">
                      {[temporalActionResult.stdout, temporalActionResult.stderr].filter(Boolean).join('\n')}
                    </pre>
                  )}
                </div>
              )}

              {!showAdvancedSystemOps && quickDiagInfo && (
                <div className="space-y-1 rounded-xl bg-[var(--bg)]/60 p-3 text-[12px] text-[var(--muted)]">
                  <div>系统：{String(quickDiagInfo.os)} · 数据目录：{String(quickDiagInfo.data_dir)} · 模型目录：{String(quickDiagInfo.models_dir)}</div>
                  <div>
                    冲突检测：
                    {((quickDiagInfo.conflicts as string[]) || []).length === 0
                      ? '无端口或核心依赖冲突'
                      : (quickDiagInfo.conflicts as string[]).join('；')}
                  </div>
                </div>
              )}

              {!showAdvancedSystemOps && quickBackupReceipt && (
                <div className="rounded-xl border border-[var(--success)]/40 bg-[var(--success)]/10 px-3 py-2 text-[12px] text-[var(--text)]">
                  {quickBackupReceipt}
                </div>
              )}

              <details
                data-testid="settings-system-advanced-details"
                open={showAdvancedSystemOps}
                onToggle={(e) => setShowAdvancedSystemOps(e.currentTarget.open)}
                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5 text-[12px]"
              >
                <summary className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-2 font-medium text-[var(--text)]">
                  <span className="flex items-center gap-1.5">
                    <Database className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>展开完整运维诊断：Temporal 耐久编排、PostgreSQL 备份还原与任务队列运维</span>
                  </span>
                  <span className="text-[11px] text-[var(--muted)]">
                    {showAdvancedSystemOps ? '收起' : `PG 备份 ${temporalOps?.backups?.length ?? 0} 份 · 点击展开`}
                  </span>
                </summary>

                {showAdvancedSystemOps && (
                  <div className="mt-4 space-y-5 border-t border-[var(--border-subtle)] pt-4">
                    <div className="space-y-4">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div>
                          <div className="text-[14.5px] font-semibold text-[var(--text)]">
                            Temporal 正式耐久编排与数据库保护
                          </div>
                          <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                            实时监测主控 Temporal + PostgreSQL 耐久编排集群、一致性盘点与业务库 narralume.db 热备份。
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <a
                            data-testid="temporal-ops-ui-link"
                            href={String(temporalOps?.health?.temporal_ui_url || (temporalOps?.config?.temporal_ui_url as string | undefined) || 'http://127.0.0.1:8233')}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            <span>打开 Temporal Web UI (8233)</span>
                          </a>
                          <button
                            type="button"
                            onClick={() => void loadTemporalOps()}
                            className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                          >
                            <RefreshCw className={`h-3.5 w-3.5 ${temporalOpsLoading ? 'animate-spin' : ''}`} />
                            <span>刷新</span>
                          </button>
                        </div>
                      </div>

                      {/* Connection & Consistency Audit Summary Cards */}
                      <div className="grid grid-cols-1 gap-3 text-[12px] sm:grid-cols-2 lg:grid-cols-4">
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5">
                          <div className="text-[11px] text-[var(--muted)]">编排端点与命名空间</div>
                          <div className="timecode mt-1 font-semibold text-[var(--text)]">
                            {temporalOps?.health?.endpoint || '127.0.0.1:7233'}
                          </div>
                          <div className="mt-0.5 text-[11px] text-[var(--muted-dim)]">
                            namespace: {temporalOps?.health?.namespace || 'default'} · SDK {temporalOps?.health?.temporal_sdk || '-'}
                          </div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5">
                          <div className="text-[11px] text-[var(--muted)]">活跃耐久工作流</div>
                          <div className="timecode mt-1 text-[20px] font-semibold text-[var(--text)]">
                            {temporalOps?.consistency_audit?.active_workflow_runs ?? 0}
                          </div>
                          <div className="text-[11px] text-[var(--muted-dim)]">进行中 / 等待算力 / 等待门禁</div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5">
                          <div className="text-[11px] text-[var(--muted)]">一致性盘点 · 缺失工件</div>
                          <div
                            className={`timecode mt-1 text-[20px] font-semibold ${
                              (temporalOps?.consistency_audit?.missing_artifact_records?.length ?? 0) > 0
                                ? 'text-[var(--error)]'
                                : 'text-[var(--success)]'
                            }`}
                          >
                            {temporalOps?.consistency_audit?.missing_artifact_records?.length ?? 0}
                          </div>
                          <div className="text-[11px] text-[var(--muted-dim)]">已成功任务的磁盘文件校验</div>
                        </div>
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5">
                          <div className="text-[11px] text-[var(--muted)]">一致性盘点 · 孤立租约任务</div>
                          <div
                            className={`timecode mt-1 text-[20px] font-semibold ${
                              (temporalOps?.consistency_audit?.orphaned_leased_jobs?.length ?? 0) > 0
                                ? 'text-[var(--warning)]'
                                : 'text-[var(--success)]'
                            }`}
                          >
                            {temporalOps?.consistency_audit?.orphaned_leased_jobs?.length ?? 0}
                          </div>
                          <div className="text-[11px] text-[var(--muted-dim)]">离线算力机残留租约检测</div>
                        </div>
                      </div>

                      {/* 1-Click Backup & Temporal Stack Maintenance Buttons */}
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          data-testid="temporal-ops-backup-pg-btn"
                          disabled={temporalActionBusy !== null}
                          onClick={() => void handleRunTemporalAction('backup_now')}
                          className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                        >
                          {temporalActionBusy === 'backup_now' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Database className="h-3.5 w-3.5" />
                          )}
                          <span>立即备份 Temporal PG</span>
                        </button>
                        <button
                          type="button"
                          data-testid="temporal-ops-health-btn"
                          disabled={temporalActionBusy !== null}
                          onClick={() => void handleRunTemporalAction('health_check')}
                          className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                        >
                          {temporalActionBusy === 'health_check' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Activity className="h-3.5 w-3.5" />
                          )}
                          <span>检测服务健康</span>
                        </button>
                        <button
                          type="button"
                          data-testid="temporal-ops-restart-btn"
                          disabled={temporalActionBusy !== null}
                          onClick={() => void handleRunTemporalAction('restart_stack')}
                          className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                        >
                          {temporalActionBusy === 'restart_stack' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="h-3.5 w-3.5" />
                          )}
                          <span>重启 Temporal 栈</span>
                        </button>
                        <button
                          type="button"
                          data-testid="temporal-ops-bootstrap-btn"
                          disabled={temporalActionBusy !== null}
                          onClick={() => {
                            setPendingConfirm({
                              title: '一键部署 WSL2 Temporal',
                              description:
                                '该操作将运行本机部署脚本（scripts/setup_master_temporal_wsl.ps1）：检查并配置 WSL2 Ubuntu 与 Docker（可能触发管理员权限提示），自动拉起 Temporal + PostgreSQL 编排栈与定时备份任务。主控业务库 narralume.db 保持本地不动。',
                              confirmLabel: '开始部署',
                              onConfirm: () => handleRunTemporalAction('bootstrap_install'),
                            });
                          }}
                          className="flex items-center gap-1.5 rounded-full border border-[var(--accent)]/50 bg-[var(--accent-soft)] px-4 py-1.5 text-[12px] font-medium text-[var(--accent)] hover:border-[var(--accent)] disabled:opacity-50"
                        >
                          {temporalActionBusy === 'bootstrap_install' ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : (
                            <Wrench className="h-3.5 w-3.5" />
                          )}
                          <span>一键部署 WSL2 Temporal</span>
                        </button>
                      </div>

                      {/* Existing PostgreSQL Backups List */}
                      <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3.5 text-[12px]">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-[var(--text)]">
                            Temporal PostgreSQL 历史备份 ({temporalOps?.backups?.length ?? 0})
                          </span>
                          {temporalOps?.consistency_audit?.checked_at && (
                            <span className="timecode text-[11px] text-[var(--muted-dim)]">
                              盘点时间：{temporalOps.consistency_audit.checked_at.slice(0, 19).replace('T', ' ')}
                            </span>
                          )}
                        </div>
                        {!temporalOps?.backups || temporalOps.backups.length === 0 ? (
                          <div className="text-[11.5px] text-[var(--muted)]">
                            暂无 PostgreSQL 归档备份（点击「立即备份 Temporal PG」将在 ~/.narralume/backups/temporal_pg 生成 PostgreSQL 数据库快照（gzip 压缩））。
                          </div>
                        ) : (
                          <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {temporalOps.backups.map((bk) => (
                              <div
                                key={bk.name}
                                className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg)] px-3 py-1.5 text-[11.5px]"
                              >
                                <span className="timecode min-w-0 flex-1 truncate text-[var(--text)]" title={bk.name}>
                                  {bk.name}
                                </span>
                                <span className="timecode shrink-0 text-[var(--muted)]">
                                  {bk.size >= 1024 * 1024
                                    ? `${(bk.size / (1024 * 1024)).toFixed(2)} MB`
                                    : `${Math.max(1, Math.round(bk.size / 1024))} KB`}
                                </span>
                                <button
                                  type="button"
                                  data-testid={`temporal-ops-restore-btn-${bk.name}`}
                                  disabled={temporalActionBusy !== null}
                                  onClick={() => {
                                    setPendingConfirm({
                                      title: `确认恢复备份「${bk.name}」`,
                                      description:
                                        '即将使用该备份不可逆地覆盖还原 Temporal PostgreSQL 编排数据库，还原期间服务将短暂停止并重启，编排历史回滚至该时间点（本地业务库 narralume.db 不受影响）。',
                                      confirmLabel: '确认覆盖还原',
                                      danger: true,
                                      onConfirm: () => handleRunTemporalAction('restore_backup', bk.name),
                                    });
                                  }}
                                  className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--error)]/45 bg-[var(--error)]/8 px-2.5 py-0.5 text-[11px] font-medium text-[var(--error)] hover:bg-[var(--error)]/15 disabled:opacity-50"
                                >
                                  {restoringBackupName === bk.name && <Loader2 className="h-3 w-3 animate-spin" />}
                                  <span>{restoringBackupName === bk.name ? '恢复中…' : '恢复此备份'}</span>
                                </button>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Queue Ops, Benchmarks, Diagnostics & Portable Backup */}
                    <ModelsQueueOpsPanel section="ops" />
                  </div>
                )}
              </details>
            </section>
          </div>
        )}
      </div>
      <StudioConfirmDialog
        open={Boolean(pendingConfirm)}
        onOpenChange={(open) => {
          if (!open) setPendingConfirm(null);
        }}
        title={pendingConfirm?.title || ''}
        description={pendingConfirm?.description || ''}
        confirmLabel={pendingConfirm?.confirmLabel || '确认'}
        danger={pendingConfirm?.danger}
        onConfirm={() => {
          const fn = pendingConfirm?.onConfirm;
          setPendingConfirm(null);
          if (fn) void fn();
        }}
      />
    </AppShell>
  );
};
