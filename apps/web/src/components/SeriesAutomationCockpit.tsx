import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Cpu,
  Download,
  ExternalLink,
  FileUp,
  Layers,
  ListOrdered,
  Loader2,
  Lock,
  Pause,
  Play,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  XCircle,
} from 'lucide-react';

import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';

import {
  formatApiError,
  narralumeApi,
  type AutomationRecipeItem,
  type AutomationStrategiesCatalog,
  type SeriesAutomationStatus,
  type SeriesContinuityEntry,
  type SeriesImpactScopeResult,
  type StudioProductionQueueItem,
} from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

interface SeriesRecordLite {
  id: string;
  title: string;
  logline?: string;
  genre?: string;
}

interface SeriesAutomationCockpitProps {
  initialView?: 'series' | 'queue';
  currentProjectId?: string;
}

type CockpitTab = 'launch' | 'script' | 'continuity' | 'queue';

const PROGRESSIVE_STAGES: Array<{
  id: 'concepts' | 'series_bible' | 'series_outline' | 'episode_script';
  step: string;
  label: string;
  desc: string;
}> = [
  { id: 'concepts', step: '01', label: '故事方向', desc: '验证核心冲突、强钩子卖点与受众定位' },
  { id: 'series_bible', step: '02', label: '剧集圣经', desc: '固化世界观、视觉影调与全剧角色卡' },
  { id: 'series_outline', step: '03', label: '分集大纲', desc: '编排全剧集数结构与每集结尾悬念' },
  { id: 'episode_script', step: '04', label: '单集剧本', desc: '输出可执行分场对白剧本用于直接排产' },
];

const ENTITY_TYPES = [
  { id: 'character_state', label: '角色状态' },
  { id: 'costume', label: '服装外观' },
  { id: 'prop_state', label: '关键道具' },
  { id: 'scene_state', label: '场景环境' },
  { id: 'plot_debt', label: '剧情伏笔/债' },
  { id: 'foreshadow', label: '视觉伏笔' },
  { id: 'episode_summary', label: '分集前情' },
  { id: 'lock', label: '保护锁' },
];

const EP_STATE_LABEL: Record<string, string> = {
  SUCCEEDED: '已完成',
  NEEDS_REVIEW: '待复核',
  RUNNING: '生产中',
  DISPATCHING: '派发中',
  WAITING_DEVICE: '等待算力机',
  WAITING_AI_BRAIN: '等待 AI 大脑',
  WAITING_AI_QUOTA: '等待 AI 配额',
  WAITING_AI_HANDOFF: '等待人工/AI 交接',
  WAITING_APPROVAL: '待人工审批',
  WAITING_GATE: '待确认样片放量',
  WAITING_DISK_HEADROOM: '等待磁盘空间',
  WAITING_THERMAL_COOLDOWN: '显卡温控冷却',
  WAITING_RESOURCES: '等待算力资源',
  WAITING_MANUAL: '已暂停',
  PAUSED: '已暂停',
  FAILED: '失败',
  PARTIAL_FAILED: '部分失败',
  PARTIAL_COMPLETED: '部分完成',
  DEGRADED_PREVIEW: '降级预览',
  CANCELLED: '已取消',
  CANCELED: '已取消',
  DRAFT: '待排产',
  IDLE: '待命',
  QUEUED: '排队中',
  COMPLETED: '已完成',
};

const QUALITY_TIER_FALLBACK_LABEL: Record<string, string> = {
  efficiency_draft_then_upscale: '效率优先（草稿+超分）',
  balanced_standard: '均衡商用（标准480p）',
  cinematic_premium: '精品优先（多候选择优）',
};

const DELIVERY_MODE_FALLBACK_LABEL: Record<string, string> = {
  single_master: '单版本母版',
  multi_language_localize: '多语种本土化包',
  multi_variant_matrix: '多变体矩阵',
};

const VERIFICATION_GATE_FALLBACK_LABEL: Record<string, string> = {
  none_unattended: '已授权无人值守',
  outline_and_cast: '大纲与定妆试音确认',
  key_hook_shots: '关键钩子镜头确认',
  first_episode_pilot: '首集样片确认放量',
  three_episode_pilot: '前 3 集样片确认',
  custom_episode_gate: '自定义指定集数卡点确认',
};

const SCHEDULING_STRATEGY_FALLBACK_LABEL: Record<string, string> = {
  current_ep_model_affinity: '当前集优先 + 同模型聚批',
  cross_ep_model_affinity: '跨集同模型聚批',
  dynamic_multi_series: '多集与多剧动态任务供给',
};

const JOB_KIND_LABELS: Record<string, string> = {
  'video.generate': '视频生成',
  'video.extend': '视频延长',
  'video.retake': '局部重拍',
  'video.condition': '条件运镜',
  'image.keyframe': '关键帧生图',
  'image.generate': '静帧生图',
  'enhance.video': '高清超分补帧',
  'lora.train': '角色特征微调',
  'audio.tts': '角色配音',
  'audio.lip': '口型同步',
  'audio.music': '配乐生成',
  'audio.sfx': '音效合成',
  'audio.mix': '多轨混音',
  'asr.transcribe': '语音转字幕',
  'asr.diarize': '说话人分离',
  'ocr.extract': '画面字幕识别',
  'render.final': '成片母版渲染',
  'media.proxy': '代理转码',
  'media.ingest': '素材入库',
  'color.grade': '调色渲染',
  'scene.detect': '镜头切分',
  'quality.technical': '技术质检',
  'quality.semantic': '语义质检',
};

const JOB_STATE_LABELS: Record<string, string> = {
  queued: '排队中',
  leased: '已派发',
  running: '生成中',
  succeeded: '已完成',
  failed: '失败',
  canceled: '已取消',
  cancelled: '已取消',
  waiting_device: '等待算力机',
  paused: '已暂停',
};

const WORKER_POOL_LABELS: Record<string, string> = {
  video: '主力视频卡',
  aux_cuda: '辅助音频卡',
  aux_amd: '辅助A卡',
  cpu: '主控CPU',
};

const PLAN_STAGE_STATUS_LABELS: Record<string, string> = {
  COMPLETED_BY_AI: 'AI 已生成',
  WAITING_AI_BRAIN: '等待 AI 接入',
  LOCKED: '已锁定',
  ERROR: '执行异常',
  READY: '就绪',
};

const DEFAULT_AUTH_RECEIPT_LABEL = '制片负责人已确认授权';

function humanizeSeriesCopy(raw: string): string {
  return String(raw || '')
    .replace(/（默认待实测验证）|\(默认待实测验证\)/g, '（推荐默认）')
    .replace(/全剧本地\s*L1\s*\+\s*rea-video\s*视觉预扫描\s*\+\s*弹性\s*L3\s*逐镜深析/g, '全剧智能切镜 + 视觉预检 + 逐镜深度解析')
    .replace(/L1\s*\+\s*rea-video/g, '智能切镜 + 视觉预检')
    .replace(/rea-video\s*视觉预扫描/g, '智能视觉预检')
    .replace(/rea-video/gi, '视觉预检引擎')
    .replace(/复用\s*Hypit\s*共享槽位/g, '复用共享镜头片段')
    .replace(/Hypit\s*共享槽位/g, '共享镜头片段')
    .replace(/\s*\(T2I→I2V\)/g, '')
    .replace(/T2I→I2V/g, '定妆首帧后生成动态视频')
    .replace(/\s*\(T2V\)/g, '')
    .replace(/\s*\(FL2V\)/g, '')
    .replace(/\bstudio_owner_approved\b/g, DEFAULT_AUTH_RECEIPT_LABEL);
}

function formatAuthReceiptDisplay(raw: string): string {
  const s = String(raw || '').trim();
  if (!s || s === 'studio_owner_approved' || s === 'studio_queue_approved') {
    return DEFAULT_AUTH_RECEIPT_LABEL;
  }
  return s;
}

export const SeriesAutomationCockpit: React.FC<SeriesAutomationCockpitProps> = ({
  initialView = 'series',
  currentProjectId,
}) => {
  const navigate = useNavigate();
  const { backendOnline, projects, setToast } = useStudioStore();

  const [activeTab, setActiveTab] = useState<CockpitTab>(initialView === 'queue' ? 'queue' : 'launch');
  const [seriesList, setSeriesList] = useState<SeriesRecordLite[]>([]);
  const [selectedSeriesId, setSelectedSeriesId] = useState<string>('');
  const [showNewSeriesForm, setShowNewSeriesForm] = useState(false);
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSeriesLogline, setNewSeriesLogline] = useState('');
  const [newSeriesGenre, setNewSeriesGenre] = useState('short_drama');

  // Strategies catalog & recipe selection
  const [catalog, setCatalog] = useState<AutomationStrategiesCatalog | null>(null);
  const [selectedRecipeId, setSelectedRecipeId] = useState<string>('existing_script_direct');
  const [showAdvancedStrategy, setShowAdvancedStrategy] = useState(false);
  const [qualityTier, setQualityTier] = useState<string>('efficiency_draft_then_upscale');
  const [deliveryMode, setDeliveryMode] = useState<string>('single_master');
  const [verificationGate, setVerificationGate] = useState<string>('outline_and_cast');
  const [customGateEpisode, setCustomGateEpisode] = useState<number>(3);
  const [schedulingStrategy, setSchedulingStrategy] = useState<string>('current_ep_model_affinity');
  const [generationMode, setGenerationMode] = useState<string>('auto_by_model');
  const [epFrom, setEpFrom] = useState<string>('');
  const [epTo, setEpTo] = useState<string>('');
  const [authReceipt, setAuthReceipt] = useState<string>(DEFAULT_AUTH_RECEIPT_LABEL);
  const [budgetMinutes, setBudgetMinutes] = useState<number>(180);
  const [inlineError, setInlineError] = useState<string | null>(null);

  // Live Series Automation Status
  const [seriesStatus, setSeriesStatus] = useState<SeriesAutomationStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState<string | null>(null);

  // Script Importer & 4-stage Progressive Planner
  const [scriptFile, setScriptFile] = useState<File | null>(null);
  const scriptFileInputRef = useRef<HTMLInputElement | null>(null);
  const [scriptRawText, setScriptRawText] = useState('');
  const [scriptTargetEps, setScriptTargetEps] = useState<string>('');
  const [preserveVerbatim, setPreserveVerbatim] = useState(true);
  const [createEpProjects, setCreateEpProjects] = useState(true);
  const [ingestResult, setIngestResult] = useState<Record<string, unknown> | null>(null);

  const [planMarket, setPlanMarket] = useState('CN');
  const [planTargetEps, setPlanTargetEps] = useState<number>(12);
  const [planSourceText, setPlanSourceText] = useState('');
  const [planFeedback, setPlanFeedback] = useState('');
  const [planStageResults, setPlanStageResults] = useState<Record<string, Record<string, unknown>>>({});
  const [activePlanStage, setActivePlanStage] = useState<string>('concepts');

  // Continuity Ledger & Impact Scope
  const [continuityItems, setContinuityItems] = useState<SeriesContinuityEntry[]>([]);
  const [contFilterEp, setContFilterEp] = useState<string>('');
  const [contIncludeDrafts, setContIncludeDrafts] = useState(true);
  const [casConflictMsg, setCasConflictMsg] = useState<string | null>(null);
  const [casLockedRetryAvailable, setCasLockedRetryAvailable] = useState(false);
  const [editingEntry, setEditingEntry] = useState<SeriesContinuityEntry | null>(null);
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [editingExpectedVersion, setEditingExpectedVersion] = useState<number | null>(null);
  const [contEntityType, setContEntityType] = useState('character_state');
  const [contEntityId, setContEntityId] = useState('');
  const [contStateKind, setContStateKind] = useState('attribute');
  const [contFromEp, setContFromEp] = useState<number>(1);
  const [contToEp, setContToEp] = useState<string>('');
  const [contSceneId, setContSceneId] = useState('');
  const [contShotId, setContShotId] = useState('');
  const [contNote, setContNote] = useState('');
  const [contLocked, setContLocked] = useState(false);

  const [impactProjectId, setImpactProjectId] = useState<string>('');
  const [impactInputs, setImpactInputs] = useState<string>('script');
  const [impactPreview, setImpactPreview] = useState<SeriesImpactScopeResult | null>(null);

  // Multi-Series Production Queue
  const [queueItems, setQueueItems] = useState<StudioProductionQueueItem[]>([]);
  const [queueTargetType, setQueueTargetType] = useState<'series' | 'project'>('series');
  const [queueTargetId, setQueueTargetId] = useState<string>('');
  const [queuePriority, setQueuePriority] = useState<number>(50);
  const [queueReceipt, setQueueReceipt] = useState<string>(DEFAULT_AUTH_RECEIPT_LABEL);
  const [queueLaunchRelay, setQueueLaunchRelay] = useState<boolean>(true);

  useEffect(() => {
    setActiveTab(initialView === 'queue' ? 'queue' : 'launch');
  }, [initialView]);

  const applyRecipeDefaults = useCallback((recipe: AutomationRecipeItem) => {
    setSelectedRecipeId(recipe.id);
    if (recipe.default_quality_tier) setQualityTier(recipe.default_quality_tier);
    if (recipe.default_delivery_mode) setDeliveryMode(recipe.default_delivery_mode);
    if (recipe.default_verification_gate) setVerificationGate(recipe.default_verification_gate);
    if (recipe.default_generation_mode) setGenerationMode(recipe.default_generation_mode);
  }, []);

  const loadInitialCatalogAndSeries = useCallback(async () => {
    if (!backendOnline) return;
    const errs: string[] = [];
    const [serRes, catRes, qRes] = await Promise.all([
      narralumeApi.listSeries().catch((err) => {
        errs.push(`剧集列表：${formatApiError(err)}`);
        return { items: [] };
      }),
      narralumeApi.getAutomationStrategies().catch((err) => {
        errs.push(`商业配方目录：${formatApiError(err)}`);
        return null;
      }),
      narralumeApi.listStudioProductionQueue().catch((err) => {
        errs.push(`接力排产队列：${formatApiError(err)}`);
        return { items: [] };
      }),
    ]);
    if (errs.length > 0) {
      setInlineError(`加载整剧驾驶舱数据遇到问题：${errs.join('；')}`);
    } else {
      setInlineError(null);
    }
    const list = (serRes.items || []).map((s) => ({
      id: String(s.id || ''),
      title: String(s.title || '未命名剧集'),
      logline: typeof s.logline === 'string' ? s.logline : '',
      genre: typeof s.genre === 'string' ? s.genre : '',
    }));
    setSeriesList(list);
    setSelectedSeriesId((prev) => (prev && list.some((x) => x.id === prev) ? prev : list[0]?.id || ''));
    if (catRes) {
      setCatalog(catRes);
      const firstRec = catRes.commercial_recipes?.[0];
      if (firstRec) {
        setSelectedRecipeId((prev) => prev || firstRec.id);
      }
      const defSched = String(catRes.dynamic_admission?.default_scheduling_strategy || '');
      if (defSched) setSchedulingStrategy(defSched);
    }
    setQueueItems(qRes.items || []);
  }, [backendOnline]);

  useEffect(() => {
    void loadInitialCatalogAndSeries();
  }, [loadInitialCatalogAndSeries]);

  // P1-4: Keep queueTargetId strictly aligned with queueTargetType (never assign a Project ID when type === 'series')
  useEffect(() => {
    if (queueTargetType === 'series') {
      setQueueTargetId((prev) => (prev && seriesList.some((s) => s.id === prev) ? prev : seriesList[0]?.id || ''));
    } else {
      setQueueTargetId((prev) =>
        prev && projects.some((p) => p.id === prev) ? prev : currentProjectId || projects[0]?.id || '',
      );
    }
  }, [queueTargetType, seriesList, projects, currentProjectId]);

  // P1-5: Reset series-scoped state whenever selectedSeriesId changes
  useEffect(() => {
    setImpactPreview(null);
    setIngestResult(null);
    setPlanStageResults({});
    setEditingEntry(null);
    setEditingEntryId(null);
    setEditingExpectedVersion(null);
    setCasConflictMsg(null);
    setCasLockedRetryAvailable(false);
  }, [selectedSeriesId]);

  const refreshSeriesStatus = useCallback(
    async (sid = selectedSeriesId) => {
      if (!backendOnline || !sid) {
        setSeriesStatus(null);
        setImpactProjectId('');
        return;
      }
      setStatusLoading(true);
      try {
        const st = await narralumeApi.getSeriesAutomationStatus(sid);
        setSeriesStatus(st);
        const eps = st.episodes || [];
        setImpactProjectId((prev) =>
          prev && eps.some((ep) => ep.project_id === prev) ? prev : eps[0]?.project_id || '',
        );
      } catch (err) {
        setSeriesStatus(null);
        setImpactProjectId('');
        setInlineError(`读取剧集生产矩阵失败：${formatApiError(err)}`);
      } finally {
        setStatusLoading(false);
      }
    },
    [backendOnline, selectedSeriesId],
  );

  const refreshContinuity = useCallback(
    async (sid = selectedSeriesId) => {
      if (!backendOnline || !sid) {
        setContinuityItems([]);
        return;
      }
      try {
        const epNum = contFilterEp.trim() ? Number(contFilterEp) : undefined;
        const res = await narralumeApi.listSeriesContinuity(sid, {
          episode_number: epNum && !Number.isNaN(epNum) ? epNum : undefined,
          include_drafts: contIncludeDrafts,
        });
        setContinuityItems(res.items || []);
      } catch (err) {
        setContinuityItems([]);
        setInlineError(`加载动态连续性台账失败：${formatApiError(err)}`);
      }
    },
    [backendOnline, selectedSeriesId, contFilterEp, contIncludeDrafts],
  );

  const refreshQueue = useCallback(async () => {
    if (!backendOnline) return;
    try {
      const res = await narralumeApi.listStudioProductionQueue();
      setQueueItems(res.items || []);
    } catch (err) {
      setInlineError(`刷新多剧目接力队列失败：${formatApiError(err)}`);
    }
  }, [backendOnline]);

  useEffect(() => {
    if (!selectedSeriesId || !backendOnline) return;
    void refreshSeriesStatus(selectedSeriesId);
    if (activeTab === 'continuity') {
      void refreshContinuity(selectedSeriesId);
    }
  }, [selectedSeriesId, backendOnline, activeTab, refreshSeriesStatus, refreshContinuity]);

  // Poll live series status every 5s when visible and running/waiting
  useEffect(() => {
    if (!backendOnline || !selectedSeriesId || activeTab !== 'launch') return;
    const activeState = String(seriesStatus?.state || '').toUpperCase();
    const shouldPoll =
      activeState === 'RUNNING' ||
      activeState === 'DISPATCHING' ||
      activeState.startsWith('WAITING') ||
      (seriesStatus?.counts?.running ?? 0) > 0;
    if (!shouldPoll) return;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void refreshSeriesStatus(selectedSeriesId);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [backendOnline, selectedSeriesId, activeTab, seriesStatus?.state, seriesStatus?.counts?.running, refreshSeriesStatus]);

  const buildCurrentStrategyPayload = (): Record<string, unknown> => ({
    recipe_id: selectedRecipeId,
    quality_tier: qualityTier,
    delivery_mode: deliveryMode,
    verification_gate: verificationGate,
    ...(verificationGate === 'custom_episode_gate' ? { custom_gate_episode: Math.max(1, customGateEpisode) } : {}),
    scheduling_strategy: schedulingStrategy,
    generation_mode: generationMode,
  });

  const handleCreateSeries = async () => {
    if (!newSeriesTitle.trim()) {
      setToast('请填写新剧集名称');
      return;
    }
    if (!backendOnline) {
      setToast('启动主控端服务后可创建剧集系列');
      return;
    }
    setActionBusy('create_series');
    try {
      const created = await narralumeApi.createSeries({
        title: newSeriesTitle.trim(),
        logline: newSeriesLogline.trim() || `${newSeriesTitle.trim()} 系列连续量产项目`,
        genre: newSeriesGenre,
      });
      const newId = String(created.id || '');
      setNewSeriesTitle('');
      setNewSeriesLogline('');
      setShowNewSeriesForm(false);
      await loadInitialCatalogAndSeries();
      if (newId) {
        setSelectedSeriesId(newId);
        if (queueTargetType === 'series') setQueueTargetId(newId);
      }
      setToast(`已创建剧集系列《${String(created.title || newSeriesTitle)}》`, 'success');
      setInlineError(null);
    } catch (err) {
      const msg = `创建剧集失败：${formatApiError(err)}`;
      setInlineError(msg);
      setToast(msg, 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleDeleteCurrentSeries = async () => {
    if (!selectedSeriesId) {
      setToast('请先选择需要删除的剧集系列', 'warning');
      return;
    }
    if (!backendOnline) {
      setToast('请先启动主控服务后再删除剧集系列', 'warning');
      return;
    }
    const current = seriesList.find((s) => s.id === selectedSeriesId);
    const title = current?.title || selectedSeriesId;
    if (
      typeof window !== 'undefined' &&
      !window.confirm(`确认删除剧集系列《${title}》吗？\n删除后该系列及其排产队列配置将从驾驶舱移除，已导出的素材文件不受影响。`)
    ) {
      return;
    }
    setActionBusy('delete_series');
    setInlineError(null);
    try {
      await narralumeApi.deleteSeries(selectedSeriesId);
      setSeriesStatus(null);
      setSelectedSeriesId('');
      await loadInitialCatalogAndSeries();
      setToast(`已删除剧集系列《${title}》`, 'success');
    } catch (err) {
      const msg = `删除剧集系列失败：${formatApiError(err)}`;
      setInlineError(msg);
      setToast(msg, 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleQuickEnqueueCurrentSeries = async () => {
    if (!backendOnline) {
      const msg = '请先启动主控服务后再将剧集加入多剧目接力队列';
      setInlineError(msg);
      setToast(msg, 'warning');
      return;
    }
    const targetId = selectedSeriesId || seriesList[0]?.id || '';
    if (!targetId) {
      const msg = '请先新建或选择一个剧集系列，再加入多剧目接力队列';
      setInlineError(msg);
      setToast(msg, 'warning');
      setShowNewSeriesForm(true);
      return;
    }
    const targetTitle = seriesList.find((s) => s.id === targetId)?.title || targetId;
    setQueueTargetType('series');
    setQueueTargetId(targetId);
    setActionBusy('quick_enqueue');
    setInlineError(null);
    try {
      const res = await narralumeApi.enqueueStudioProductionQueue({
        target_type: 'series',
        target_id: targetId,
        title: targetTitle,
        priority: queuePriority,
        authorization_receipt: authReceipt.trim() || DEFAULT_AUTH_RECEIPT_LABEL,
        strategy: buildCurrentStrategyPayload(),
        budget_cap: { max_gpu_minutes: budgetMinutes, max_gpu_seconds: budgetMinutes * 60 },
        launch_relay_now: true,
      });
      await refreshQueue();
      setActiveTab('queue');
      setToast(
        res.relay_started
          ? `已将《${targetTitle}》加入多剧目接力队列并启动编排`
          : `已将《${targetTitle}》加入多剧目接力队列（状态：${EP_STATE_LABEL[res.state] || res.state}）`,
        'success',
      );
    } catch (err) {
      const msg = `加入多剧目接力队列失败：${formatApiError(err)}`;
      setInlineError(msg);
      setToast(msg, 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleStartSeriesAutomation = async () => {
    if (!selectedSeriesId || !backendOnline) {
      const msg = '请先选择或创建一个剧集系列并确保主控在线';
      setInlineError(msg);
      setToast(msg, 'warning');
      return;
    }
    setActionBusy('start_series');
    setInlineError(null);
    try {
      const res = await narralumeApi.startSeriesAutomation(selectedSeriesId, {
        episode_from: epFrom.trim() ? Number(epFrom) : null,
        episode_to: epTo.trim() ? Number(epTo) : null,
        strategy: buildCurrentStrategyPayload(),
        budget_cap: { max_gpu_minutes: budgetMinutes, max_gpu_seconds: budgetMinutes * 60 },
        authorization_receipt: authReceipt.trim() || DEFAULT_AUTH_RECEIPT_LABEL,
        priority: 100,
      });
      setToast(`已启动整剧连续量产（覆盖 ${res.project_count} 集）`, 'success');
      await Promise.all([refreshSeriesStatus(selectedSeriesId), refreshQueue()]);
    } catch (err) {
      const msg = `启动整剧量产失败：${formatApiError(err)}`;
      setInlineError(msg);
      setToast(msg, 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleControlSeries = async (action: 'pause' | 'resume' | 'cancel' | 'approve_pilot') => {
    if (!selectedSeriesId || !backendOnline) return;
    setActionBusy(`ctrl_${action}`);
    try {
      const res = await narralumeApi.controlSeriesAutomation(selectedSeriesId, action);
      const labels: Record<typeof action, string> = {
        pause: '已向整剧编排发送暂停指令',
        resume: '已向整剧编排发送继续执行指令',
        approve_pilot: '已批准样片放量，后续剧集将按调度策略自动推进',
        cancel: '已发送安全取消指令，已完成剧集与锁定镜头受保护',
      };
      if (res.ok) {
        setToast(labels[action]);
      } else {
        setToast('控制指令未能送达当前整剧编排（工作流可能已结束或编排服务未在线），请刷新状态确认');
      }
      await Promise.all([refreshSeriesStatus(selectedSeriesId), refreshQueue()]);
    } catch (err) {
      setToast(`发送整剧控制指令失败：${formatApiError(err)}`);
    } finally {
      setActionBusy(null);
    }
  };

  const handleIngestScript = async () => {
    if (!selectedSeriesId || !backendOnline) {
      setToast('请先选择目标剧集系列');
      return;
    }
    if (!scriptFile && !scriptRawText.trim()) {
      setToast('请上传剧本文档（.docx / .pdf / .fountain / .fdx / .txt）或在下方粘贴文本');
      return;
    }
    setActionBusy('ingest_script');
    try {
      const fd = new FormData();
      if (scriptFile) fd.append('file', scriptFile);
      if (scriptRawText.trim()) fd.append('raw_text', scriptRawText);
      if (scriptTargetEps.trim()) fd.append('target_episodes', scriptTargetEps.trim());
      fd.append('create_episode_projects', String(createEpProjects));
      fd.append('preserve_original_verbatim', String(preserveVerbatim));
      const res = await narralumeApi.ingestSeriesScript(selectedSeriesId, fd);
      setIngestResult(res);
      setToast(`剧本导入完成：识别 ${String(res.episode_count ?? 0)} 集，角色 ${Array.isArray(res.characters) ? res.characters.length : 0} 位`);
      await Promise.all([
        refreshSeriesStatus(selectedSeriesId),
        createEpProjects ? useStudioStore.getState().bootstrap() : Promise.resolve(),
      ]);
    } catch (err) {
      setToast(`剧本导入提示：${formatApiError(err)}`);
    } finally {
      setActionBusy(null);
    }
  };

  const handleRunProgressiveStage = async (
    stage: 'concepts' | 'series_bible' | 'series_outline' | 'episode_script',
  ) => {
    if (!selectedSeriesId || !backendOnline) {
      setToast('请先选择剧集系列并连接主控服务');
      return;
    }
    setActivePlanStage(stage);
    setActionBusy(`plan_${stage}`);
    try {
      const res = await narralumeApi.runSeriesProgressivePlan(selectedSeriesId, {
        stage,
        market: planMarket,
        source_text: planSourceText.trim(),
        target_episodes: planTargetEps,
        user_feedback: planFeedback.trim(),
      });
      setPlanStageResults((prev) => ({ ...prev, [stage]: res }));
      const stUpper = String(res.status || '').toUpperCase();
      const stageLabel = PROGRESSIVE_STAGES.find((s) => s.id === stage)?.label || stage;
      const isLocked = stUpper === 'LOCKED' || Boolean(res.locked);
      const waitingAi =
        stUpper === 'WAITING_AI_BRAIN' ||
        Boolean(res.is_template_draft) ||
        Boolean(res.waiting_ai_brain);
      if (isLocked) {
        setToast(String(res.message || `阶段「${stageLabel}」已锁定，禁止自动覆盖`));
      } else if (waitingAi) {
        setToast('当前未连接外接 AI 大脑：已诚实标示等待 AI 接入状态，可复制提示词给外部 AI');
      } else {
        setToast(`阶段「${stageLabel}」策划完成`);
      }
    } catch (err) {
      const errMsg = formatApiError(err);
      setPlanStageResults((prev) => ({
        ...prev,
        [stage]: { status: 'ERROR', message: errMsg },
      }));
      setToast(`渐进策划提示：${errMsg}`);
    } finally {
      setActionBusy(null);
    }
  };

  const handleSaveContinuityEntry = async (forceUnlockOverride = false) => {
    if (!selectedSeriesId || !backendOnline) return;
    if (!contEntityId.trim()) {
      setToast('请填写实体名称（如：林夏 / 怀表 / 第1集主场景）');
      return;
    }
    setActionBusy('save_continuity');
    setCasConflictMsg(null);
    setCasLockedRetryAvailable(false);
    try {
      await narralumeApi.upsertSeriesContinuity(selectedSeriesId, {
        entry_id: editingEntryId || undefined,
        expected_version: editingEntryId ? editingExpectedVersion : undefined,
        entity_type: contEntityType,
        entity_id: contEntityId.trim(),
        state_kind: contStateKind.trim() || 'attribute',
        effective_from_ep: Math.max(1, contFromEp),
        effective_to_ep: contToEp.trim() ? Number(contToEp) : null,
        effective_from_scene_id: contSceneId.trim() || null,
        effective_from_shot_id: contShotId.trim() || null,
        effective_order_index: editingEntry ? editingEntry.effective_order_index : undefined,
        draft_state: editingEntry ? editingEntry.draft_state : undefined,
        status: editingEntry ? editingEntry.status : undefined,
        source_origin: editingEntry ? editingEntry.source_origin : undefined,
        asset_version_ref: editingEntry ? editingEntry.asset_version_ref : undefined,
        locked: contLocked,
        payload: {
          ...(editingEntry?.payload || {}),
          note: contNote.trim() || `${contEntityId.trim()} 连续性设定`,
        },
        force_unlock: forceUnlockOverride,
      });
      setEditingEntry(null);
      setEditingEntryId(null);
      setEditingExpectedVersion(null);
      setContEntityId('');
      setContSceneId('');
      setContShotId('');
      setContNote('');
      setContLocked(false);
      setToast('已保存连续性台账版本更新');
      await Promise.all([refreshContinuity(selectedSeriesId), refreshSeriesStatus(selectedSeriesId)]);
    } catch (err) {
      const errDetail = formatApiError(err);
      if (errDetail.includes('409') || errDetail.includes('version_conflict') || (err instanceof Error && err.message.includes('HTTP 409'))) {
        setCasConflictMsg(`版本冲突（已拒绝静默覆盖）：${errDetail}。请先刷新最新台账再提交。`);
      } else if (errDetail.includes('423') || errDetail.includes('entity_locked') || (err instanceof Error && err.message.includes('HTTP 423'))) {
        setCasConflictMsg(`该条目当前处于保护锁状态：${errDetail}。如需修改，请先解锁或点击下方确认解锁覆盖。`);
        setCasLockedRetryAvailable(Boolean(editingEntryId));
      } else {
        setToast(`写入连续性台账失败：${errDetail}`, 'error');
      }
    } finally {
      setActionBusy(null);
    }
  };

  const handleToggleContinuityLock = async (entry: SeriesContinuityEntry) => {
    if (!selectedSeriesId || !backendOnline) return;
    setActionBusy(`lock_${entry.id}`);
    setCasConflictMsg(null);
    setCasLockedRetryAvailable(false);
    try {
      await narralumeApi.upsertSeriesContinuity(selectedSeriesId, {
        entry_id: entry.id,
        expected_version: entry.version,
        entity_type: entry.entity_type,
        entity_id: entry.entity_id,
        state_kind: entry.state_kind,
        effective_from_ep: entry.effective_from_ep,
        effective_to_ep: entry.effective_to_ep,
        effective_from_scene_id: entry.effective_from_scene_id,
        effective_from_shot_id: entry.effective_from_shot_id,
        effective_order_index: entry.effective_order_index,
        draft_state: entry.draft_state,
        status: entry.status,
        source_origin: entry.source_origin,
        asset_version_ref: entry.asset_version_ref,
        locked: !entry.locked,
        force_unlock: entry.locked,
        payload: entry.payload,
      });
      setToast(entry.locked ? `已解锁连续性条目「${entry.entity_id}」` : `已锁定连续性条目「${entry.entity_id}」（禁止自动覆盖）`);
      await refreshContinuity(selectedSeriesId);
    } catch (err) {
      const errDetail = formatApiError(err);
      if (errDetail.includes('409') || errDetail.includes('version_conflict') || (err instanceof Error && err.message.includes('HTTP 409'))) {
        setCasConflictMsg(`版本冲突：${errDetail}。请重新读取最新版后再试。`);
      } else if (errDetail.includes('423') || errDetail.includes('entity_locked') || (err instanceof Error && err.message.includes('HTTP 423'))) {
        setCasConflictMsg(`保护锁拦截：${errDetail}`);
      } else {
        setToast(`切换锁定状态失败：${errDetail}`, 'error');
      }
    } finally {
      setActionBusy(null);
    }
  };

  const handlePreviewImpact = async () => {
    if (!selectedSeriesId || !impactProjectId || !backendOnline) {
      setToast('请先选择需要预演影响范围的分集工程');
      return;
    }
    setActionBusy('impact_scope');
    try {
      const tokens = impactInputs
        .split(/[,，;\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await narralumeApi.previewSeriesImpactScope(selectedSeriesId, {
        project_id: impactProjectId,
        changed_inputs: tokens.length ? tokens : ['script'],
      });
      setImpactPreview(res);
    } catch (err) {
      setToast(`影响范围预演失败：${formatApiError(err)}`);
    } finally {
      setActionBusy(null);
    }
  };

  const handleEnqueueQueueItem = async () => {
    if (!backendOnline) {
      setToast('启动主控端服务后可加入多剧目接力排产队列');
      return;
    }
    const tid = queueTargetId;
    const validTarget =
      queueTargetType === 'series'
        ? Boolean(tid && seriesList.some((s) => s.id === tid))
        : Boolean(tid && projects.some((p) => p.id === tid));
    if (!validTarget) {
      setToast(queueTargetType === 'series' ? '请先创建或选择有效的剧集系列' : '请先选择有效的单集工程');
      return;
    }
    const labelTitle =
      queueTargetType === 'series'
        ? seriesList.find((s) => s.id === tid)?.title || tid
        : projects.find((p) => p.id === tid)?.title || tid;
    setActionBusy('enqueue_queue');
    try {
      const res = await narralumeApi.enqueueStudioProductionQueue({
        target_type: queueTargetType,
        target_id: tid,
        title: labelTitle,
        priority: queuePriority,
        authorization_receipt: queueReceipt.trim() || DEFAULT_AUTH_RECEIPT_LABEL,
        strategy: buildCurrentStrategyPayload(),
        budget_cap: { max_gpu_minutes: budgetMinutes, max_gpu_seconds: budgetMinutes * 60 },
        launch_relay_now: queueLaunchRelay,
      });
      setInlineError(null);
      setToast(
        res.relay_started
          ? `已入队《${labelTitle}》并立即启动多剧目自动接力编排`
          : `已将《${labelTitle}》加入多剧目授权排产队列（状态：${EP_STATE_LABEL[res.state] || res.state}）`,
        'success',
      );
      await refreshQueue();
    } catch (err) {
      const msg = `加入排产队列失败：${formatApiError(err)}`;
      setInlineError(msg);
      setToast(msg, 'error');
    } finally {
      setActionBusy(null);
    }
  };

  const handleCancelQueueItem = async (itemId: string) => {
    if (!backendOnline) return;
    setActionBusy(`cancel_q_${itemId}`);
    try {
      await narralumeApi.cancelStudioProductionQueueItem(itemId);
      setToast('已取消该多剧目排产项并发送安全停止指令');
      await refreshQueue();
    } catch (err) {
      setToast(`取消排产项失败：${formatApiError(err)}`);
    } finally {
      setActionBusy(null);
    }
  };

  const resolveQualityTierLabel = (id: string) =>
    humanizeSeriesCopy(catalog?.quality_tiers?.find((o) => o.id === id)?.label || QUALITY_TIER_FALLBACK_LABEL[id] || id);
  const resolveDeliveryModeLabel = (id: string) =>
    humanizeSeriesCopy(catalog?.delivery_modes?.find((o) => o.id === id)?.label || DELIVERY_MODE_FALLBACK_LABEL[id] || id);
  const resolveVerificationGateLabel = (id: string) => {
    if (id === 'custom_episode_gate') return `第 ${customGateEpisode} 集后暂停人工核验`;
    return humanizeSeriesCopy(catalog?.verification_gates?.find((o) => o.id === id)?.label || VERIFICATION_GATE_FALLBACK_LABEL[id] || id);
  };
  const resolveSchedulingStrategyLabel = (id: string) =>
    humanizeSeriesCopy(catalog?.scheduling_strategies?.find((o) => o.id === id)?.label || SCHEDULING_STRATEGY_FALLBACK_LABEL[id] || id);
  const resolveJobKindLabel = (kind: string) => JOB_KIND_LABELS[kind] || kind;
  const resolveJobStateLabel = (state: string) =>
    JOB_STATE_LABELS[state.toLowerCase()] || EP_STATE_LABEL[state.toUpperCase()] || state;

  const seriesWorkflowState = String(seriesStatus?.state || '').toUpperCase();
  const canControlSeries = Boolean(
    selectedSeriesId &&
      seriesStatus?.temporal_workflow_id &&
      !['SUCCEEDED', 'COMPLETED', 'CANCELLED', 'CANCELED'].includes(seriesWorkflowState),
  );

  const recipes = catalog?.commercial_recipes || [];
  const activeStageRes = planStageResults[activePlanStage];
  const activeStageStatusUpper = String(activeStageRes?.status || '').toUpperCase();
  const activeStageWaitingAi = Boolean(
    activeStageRes &&
      (activeStageStatusUpper === 'WAITING_AI_BRAIN' ||
        activeStageRes.is_template_draft ||
        activeStageRes.waiting_ai_brain),
  );

  return (
    <div data-testid="series-automation-cockpit" className="space-y-5">
      {/* Top Series Selector + Cockpit Sub-Navigation */}
      <section className="surface-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2 text-[15.5px] font-semibold text-[var(--text)]">
              <Clapperboard className="h-4.5 w-4.5 text-[var(--accent)]" />
              <span>整剧连续量产与多剧目编排驾驶舱</span>
            </div>
            <div className="flex items-center gap-2">
              <select
                data-testid="series-cockpit-select"
                value={selectedSeriesId}
                onChange={(e) => setSelectedSeriesId(e.target.value)}
                className="min-w-[200px] rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--text)]"
              >
                {seriesList.length === 0 ? (
                  <option value="">暂无剧集系列（点击右侧新建）</option>
                ) : (
                  seriesList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))
                )}
              </select>
              <button
                type="button"
                data-testid="series-cockpit-new-btn"
                onClick={() => setShowNewSeriesForm((v) => !v)}
                className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建系列</span>
              </button>
              <button
                type="button"
                data-testid="series-cockpit-delete-btn"
                disabled={!selectedSeriesId || actionBusy !== null}
                title={
                  !selectedSeriesId
                    ? '请先在左侧选择一个剧集系列'
                    : actionBusy !== null
                      ? '当前有操作执行中，请稍候'
                      : '删除当前选中的剧集系列（已导出文件不受影响）'
                }
                onClick={() => void handleDeleteCurrentSeries()}
                className="flex items-center gap-1 rounded-full border border-[var(--error)]/45 bg-[var(--surface)] px-3 py-1.5 text-[12px] font-medium text-[var(--error)] hover:bg-[var(--error)]/10 disabled:border-[var(--border)] disabled:text-[var(--muted)] disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{actionBusy === 'delete_series' ? '删除中…' : '删除当前系列'}</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-1 text-[12px]">
            {(
              [
                { id: 'launch', label: '配方与剧集矩阵', icon: Layers },
                { id: 'script', label: '剧本导入与四阶策划', icon: BookOpen },
                { id: 'continuity', label: '动态连续性台账', icon: ShieldCheck },
                { id: 'queue', label: `多剧目接力队列 (${queueItems.length})`, icon: ListOrdered },
              ] as const
            ).map((t) => {
              const Icon = t.icon;
              const isAct = activeTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  data-testid={`series-tab-${t.id}`}
                  onClick={() => setActiveTab(t.id)}
                  className={`flex items-center gap-1.5 rounded-full px-3.5 py-1 font-medium transition ${
                    isAct ? 'btn-iris' : 'text-[var(--muted)] hover:text-[var(--text)]'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {showNewSeriesForm && (
          <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 p-3.5 text-[12px] md:grid-cols-[1fr_1.4fr_150px_auto]">
            <input
              type="text"
              data-testid="series-new-title-input"
              value={newSeriesTitle}
              onChange={(e) => setNewSeriesTitle(e.target.value)}
              placeholder="输入剧集名称（如：霓虹海岸 24 集短剧）"
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[var(--text)]"
            />
            <input
              type="text"
              value={newSeriesLogline}
              onChange={(e) => setNewSeriesLogline(e.target.value)}
              placeholder="一句话核心梗概（可选）"
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[var(--text)]"
            />
            <select
              value={newSeriesGenre}
              onChange={(e) => setNewSeriesGenre(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
            >
              <option value="short_drama">都市悬疑短剧</option>
              <option value="scifi_cinema">科幻电影短片</option>
              <option value="commercial_brand">商业品牌系列</option>
              <option value="overseas_remake">出海翻拍/译制</option>
            </select>
            <button
              type="button"
              data-testid="series-create-submit-btn"
              disabled={actionBusy === 'create_series'}
              title={actionBusy === 'create_series' ? '正在创建新剧集系列…' : '创建剧集系列并立即进入'}
              onClick={() => void handleCreateSeries()}
              className="btn-iris rounded-full px-4 py-1.5 font-medium disabled:opacity-50"
            >
              {actionBusy === 'create_series' ? '创建中…' : '创建并进入'}
            </button>
          </div>
        )}

        {inlineError && (
          <div
            role="alert"
            data-testid="series-cockpit-inline-error"
            className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--error)]/45 bg-[var(--error)]/10 px-3.5 py-2 text-[12px] text-[var(--error)]"
          >
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{inlineError}</span>
            </div>
            <button
              type="button"
              onClick={() => setInlineError(null)}
              className="shrink-0 text-[11.5px] underline hover:opacity-80"
            >
              关闭提示
            </button>
          </div>
        )}
      </section>

      <WorkstationAgentStrip
        compact
        station="series-cockpit"
        seriesId={selectedSeriesId || undefined}
        projectId={currentProjectId}
        agents={[
          { role: 'story_bible_architect', label: '连载架构师', actionLabel: '世界观与连载规划', hint: '梳理整部剧集的世界观规则、伏笔线与分集节奏结构' },
          { role: 'scriptwriter', label: '首席编剧', actionLabel: '分集剧本优化', hint: '打磨分集冲突钩子、对白质感与跨集人物连贯性' },
          { role: 'hardware_budget_scheduler', label: '多卡调度顾问', actionLabel: '排产与预算评估', hint: '结合当前多显卡算力与预算上限给出最优整剧排产策略' },
        ]}
        buildPrompt={(role) => {
          const curSeries = seriesList.find((s) => s.id === selectedSeriesId);
          const sTitle = curSeries?.title || '新建连载剧集';
          const sLogline = curSeries?.logline || planSourceText || sTitle;
          if (role === 'hardware_budget_scheduler') {
            return `请为连载剧集《${sTitle}》（当前 ${seriesStatus?.counts?.total ?? planTargetEps} 集，画质档位 ${resolveQualityTierLabel(qualityTier)}，单批算力预算 ${budgetMinutes} 分钟，门禁 ${resolveVerificationGateLabel(verificationGate)}）给出最优多卡并行排产与成本优化方案。`;
          }
          if (role === 'scriptwriter') {
            return `请为剧集《${sTitle}》（梗概：${sLogline}，目标 ${planTargetEps} 集，发行市场 ${planMarket}）给出前 3 集核心钩子与分场台词节奏建议。`;
          }
          return `请为连载剧集《${sTitle}》（梗概：${sLogline}，目标 ${planTargetEps} 集）梳理世界观硬规则、跨集人物变化与主要伏笔设计。`;
        }}
        buildContext={() => ({
          series_id: selectedSeriesId || null,
          episodes_count: seriesStatus?.counts?.total ?? planTargetEps,
          quality_tier: qualityTier,
          verification_gate: verificationGate,
          budget_minutes: budgetMinutes,
        })}
        onApplyResult={(role, data) => {
          if (role === 'story_bible_architect' || role === 'scriptwriter') {
            setPlanFeedback((prev) => (prev.trim() ? `${prev.trim()}\n${data.summary}` : data.summary));
            setActiveTab('script');
          }
        }}
        applyLabel="带入策划指令"
      />

      {/* TAB 1: 5 COMMERCIAL RECIPES + LIVE TRANSPARENT SERIES EPISODE MATRIX */}
      {activeTab === 'launch' && (
        <div className="space-y-5">
          {/* 5 Commercial Recipes Selector (Zero cramped parameter wall) */}
          <section data-testid="series-recipes-section" className="surface-card space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[15.5px] font-semibold text-[var(--text)]">选择商业生产配方（5 种开箱即用方案）</div>
                <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                  直接选定最贴合当前项目的商业模板；画质档位、交付模式、确认门禁与 6 卡调度策略均已解耦，可按需展开微调。
                </p>
              </div>
              <button
                type="button"
                data-testid="series-toggle-advanced-strategy-btn"
                onClick={() => setShowAdvancedStrategy((v) => !v)}
                className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
              >
                {showAdvancedStrategy ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                <span>进阶阶段与 6 卡调度设置</span>
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-5">
              {(recipes.length > 0
                ? recipes
                : [
                    {
                      id: 'existing_script_direct',
                      label: '已有剧本整剧直产',
                      tagline: '完整保留原文、人物、对白与分场，不魔改故事，直接进入连续排产',
                      default_scope: 'full_series',
                      default_source: 'complete_script',
                      default_script_strategy: 'complete_script_first',
                      default_generation_mode: 'auto_by_model',
                      default_verification_gate: 'outline_and_cast',
                      default_quality_tier: 'efficiency_draft_then_upscale',
                      default_delivery_mode: 'single_master',
                    },
                  ]
              ).map((rec) => {
                const active = selectedRecipeId === rec.id;
                return (
                  <button
                    key={rec.id}
                    type="button"
                    data-testid={`series-recipe-${rec.id}`}
                    onClick={() => applyRecipeDefaults(rec)}
                    className={`flex flex-col justify-between gap-2.5 rounded-2xl border p-3.5 text-left transition-all ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]/60 ring-1 ring-[var(--accent)]/35'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)]/55 hover:border-[var(--border)]'
                    }`}
                  >
                    <div>
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-[13px] font-semibold text-[var(--text)]">{rec.label}</span>
                        {active && (
                          <span className="shrink-0 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-medium text-[var(--on-accent)]">
                            已选
                          </span>
                        )}
                      </div>
                      <p className="mt-1.5 text-[11.5px] leading-relaxed text-[var(--muted)]">{humanizeSeriesCopy(rec.tagline)}</p>
                    </div>
                    <div className="flex flex-wrap gap-1 pt-1 text-[10px] text-[var(--muted-dim)]">
                      <span className="rounded bg-[var(--surface)] px-1.5 py-0.5">
                        {resolveQualityTierLabel(rec.default_quality_tier)}
                      </span>
                      <span className="rounded bg-[var(--surface)] px-1.5 py-0.5">
                        {resolveDeliveryModeLabel(rec.default_delivery_mode)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Expandable Decoupled Progressive Controls */}
            {showAdvancedStrategy && (
              <div
                data-testid="series-advanced-strategy-panel"
                className="grid grid-cols-1 gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-4 text-[12px] md:grid-cols-3"
              >
                <label className="space-y-1">
                  <span className="font-medium text-[var(--muted)]">画质与成本档位</span>
                  <select
                    value={qualityTier}
                    onChange={(e) => setQualityTier(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
                  >
                    {(catalog?.quality_tiers || [
                      { id: 'efficiency_draft_then_upscale', label: '效率优先（极速草稿 + 过检超分）' },
                      { id: 'balanced_standard', label: '均衡商用（标准 480p + 按需精修）' },
                      { id: 'cinematic_premium', label: '精品优先（多候选择优 + 专业混音母版）' },
                    ]).map((opt) => (
                      <option key={opt.id} value={opt.id}>{humanizeSeriesCopy(opt.label)}</option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-[var(--muted)]">成片交付模式</span>
                  <select
                    value={deliveryMode}
                    onChange={(e) => setDeliveryMode(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
                  >
                    {(catalog?.delivery_modes || [
                      { id: 'single_master', label: '标准单版本母版交付' },
                      { id: 'multi_language_localize', label: '多语种本土化交付包' },
                      { id: 'multi_variant_matrix', label: '多钩子 / 多画幅变体矩阵' },
                    ]).map((opt) => (
                      <option key={opt.id} value={opt.id}>{humanizeSeriesCopy(opt.label)}</option>
                    ))}
                  </select>
                </label>

                <div className="space-y-2">
                  <label className="block space-y-1">
                    <span className="font-medium text-[var(--muted)]">人工确认门禁</span>
                    <select
                      value={verificationGate}
                      onChange={(e) => setVerificationGate(e.target.value)}
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
                    >
                      {(catalog?.verification_gates || [
                        { id: 'none_unattended', label: '已授权无人值守（保留自动质检/预算/锁保护）' },
                        { id: 'outline_and_cast', label: '大纲 + 人物定妆与试音确认' },
                        { id: 'first_episode_pilot', label: '首集样片确认后自动放量' },
                        { id: 'three_episode_pilot', label: '前 3 集样片确认' },
                        { id: 'custom_episode_gate', label: '自定义指定集数卡点确认' },
                      ]).map((opt) => (
                        <option key={opt.id} value={opt.id}>{humanizeSeriesCopy(opt.label)}</option>
                      ))}
                    </select>
                  </label>
                  {verificationGate === 'custom_episode_gate' && (
                    <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--accent)]/45 bg-[var(--accent-soft)]/35 px-2.5 py-1.5">
                      <span className="font-medium text-[var(--text)]">第 N 集后暂停人工核验（如 5）</span>
                      <input
                        type="number"
                        min={1}
                        max={200}
                        data-testid="series-custom-gate-episode-input"
                        value={customGateEpisode}
                        onChange={(e) => setCustomGateEpisode(Math.max(1, Number(e.target.value) || 1))}
                        className="timecode w-20 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-right text-[var(--text)]"
                      />
                    </label>
                  )}
                </div>

                <label className="space-y-1">
                  <span className="font-medium text-[var(--muted)]">6 卡机群调度策略</span>
                  <select
                    value={schedulingStrategy}
                    onChange={(e) => setSchedulingStrategy(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
                  >
                    {(catalog?.scheduling_strategies || [
                      { id: 'current_ep_model_affinity', label: '当前集优先 + 同模型亲和聚批（推荐默认）' },
                      { id: 'cross_ep_model_affinity', label: '跨集同模型聚批 + 交付优先' },
                      { id: 'dynamic_multi_series', label: '多集与多剧动态任务供给' },
                    ]).map((opt) => (
                      <option key={opt.id} value={opt.id}>{humanizeSeriesCopy(opt.label)}</option>
                    ))}
                  </select>
                </label>

                <label className="space-y-1">
                  <span className="font-medium text-[var(--muted)]">画面生成路径</span>
                  <select
                    value={generationMode}
                    onChange={(e) => setGenerationMode(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
                  >
                    {(catalog?.workflow_generation_modes || [
                      { id: 'auto_by_model', label: '按所选主力模型自动匹配最优路径（推荐）' },
                      { id: 't2i_then_i2v', label: '定妆首帧审定 → 图生视频' },
                      { id: 'native_t2v', label: '原生文生视频直出' },
                      { id: 'audio_lipsync_only', label: '纯译制配音、口型与字幕（不重生成画面）' },
                    ]).map((opt) => (
                      <option key={opt.id} value={opt.id}>{humanizeSeriesCopy(opt.label)}</option>
                    ))}
                  </select>
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="font-medium text-[var(--muted)]">起始集（可选）</span>
                    <input
                      type="number"
                      min={1}
                      value={epFrom}
                      onChange={(e) => setEpFrom(e.target.value)}
                      placeholder="第 1 集"
                      className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="font-medium text-[var(--muted)]">结束集（可选）</span>
                    <input
                      type="number"
                      min={1}
                      value={epTo}
                      onChange={(e) => setEpTo(e.target.value)}
                      placeholder="全部"
                      className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
                    />
                  </label>
                </div>

                <label className="space-y-1">
                  <span className="font-medium text-[var(--muted)]">授权排产回执</span>
                  <input
                    type="text"
                    value={authReceipt}
                    onChange={(e) => setAuthReceipt(e.target.value)}
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
                  />
                </label>

                <label className="space-y-1 md:col-span-2">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-[var(--muted)]">单批算力预算封顶</span>
                    <span className="timecode font-semibold text-[var(--text)]">{budgetMinutes} 分钟</span>
                  </div>
                  <input
                    type="range"
                    min={30}
                    max={720}
                    step={30}
                    value={budgetMinutes}
                    onChange={(e) => setBudgetMinutes(Number(e.target.value))}
                    className="w-full accent-[var(--accent)]"
                  />
                </label>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-4 py-3 text-[12px]">
              <div className="flex flex-wrap items-center gap-2 text-[var(--muted)]">
                <span>
                  当前配置：
                  <strong className="text-[var(--text)]">
                    {recipes.find((r) => r.id === selectedRecipeId)?.label || selectedRecipeId}
                  </strong>
                  {' · '}
                  门禁 <span className="text-[var(--text)]">{resolveVerificationGateLabel(verificationGate)}</span> · 调度{' '}
                  <span className="text-[var(--text)]">{resolveSchedulingStrategyLabel(schedulingStrategy)}</span>
                </span>
                {verificationGate === 'custom_episode_gate' && !showAdvancedStrategy && (
                  <label className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/45 bg-[var(--surface)] px-2.5 py-0.5 text-[11.5px] text-[var(--text)]">
                    <span>第</span>
                    <input
                      type="number"
                      min={1}
                      max={200}
                      value={customGateEpisode}
                      onChange={(e) => setCustomGateEpisode(Math.max(1, Number(e.target.value) || 1))}
                      className="timecode w-12 rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-center text-[var(--text)]"
                    />
                    <span>集后暂停人工核验</span>
                  </label>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  data-testid="series-quick-enqueue-btn"
                  disabled={actionBusy !== null}
                  title={
                    actionBusy !== null
                      ? '当前有排产操作执行中，请稍候'
                      : selectedSeriesId
                        ? '将当前剧集直接加入多剧目自动接力队列并跳转查看'
                        : '请先新建或选择一个剧集系列'
                  }
                  onClick={() => void handleQuickEnqueueCurrentSeries()}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-4 py-1.5 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                >
                  {actionBusy === 'quick_enqueue' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                  <span>{actionBusy === 'quick_enqueue' ? '正在入队…' : '加入多剧目接力队列'}</span>
                </button>
                <button
                  type="button"
                  data-testid="series-start-automation-btn"
                  disabled={!selectedSeriesId || actionBusy !== null}
                  onClick={() => void handleStartSeriesAutomation()}
                  title={
                    !selectedSeriesId
                      ? '请先在顶部新建或选择一个剧集系列'
                      : actionBusy !== null
                        ? '当前有操作正在执行，请稍候'
                        : '由耐久编排引擎持续驱动，断电重启自动续跑'
                  }
                  className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[12.5px] font-semibold disabled:opacity-50"
                >
                  {actionBusy === 'start_series' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
                  <span>启动整剧连续量产</span>
                </button>
              </div>
            </div>
          </section>

          {/* Live Transparent Series Episode Matrix */}
          <section data-testid="series-episode-matrix" className="surface-card space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] pb-3.5">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[15.5px] font-semibold text-[var(--text)]">
                    实时整剧剧集生产矩阵 {seriesStatus ? `· ${seriesStatus.title}` : ''}
                  </span>
                  {seriesStatus && (
                    <span
                      data-testid="series-workflow-state-badge"
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                        seriesStatus.state === 'RUNNING'
                          ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                          : seriesStatus.state === 'COMPLETED' || seriesStatus.state === 'SUCCEEDED'
                            ? 'bg-[var(--success)]/18 text-[var(--success)]'
                            : seriesStatus.state.startsWith('WAITING') || seriesStatus.state === 'PAUSED'
                              ? 'bg-[var(--warning)]/18 text-[var(--warning)]'
                              : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                      }`}
                    >
                      {EP_STATE_LABEL[seriesStatus.state] || seriesStatus.state}
                    </span>
                  )}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-3 text-[11.5px] text-[var(--muted)]">
                  {seriesStatus ? (
                    <>
                      <span className="timecode">
                        共 {seriesStatus.counts.total} 集 · 完成 {seriesStatus.counts.succeeded} · 生产中{' '}
                        {seriesStatus.counts.running} · 等待 {seriesStatus.counts.waiting} · 失败 {seriesStatus.counts.failed}
                      </span>
                      <span>· 连续性台账 {seriesStatus.continuity_entries_count} 条</span>
                      {seriesStatus.temporal_workflow_id && (
                        <span
                          className="text-[var(--muted-dim)]"
                          title={`编排任务标识：${seriesStatus.temporal_workflow_id}`}
                        >
                          · 已接入耐久编排
                        </span>
                      )}
                    </>
                  ) : (
                    <span>请选择或新建剧集系列，导入剧本后即可在此实时监控全部剧集与 GPU 分配。</span>
                  )}
                </div>
              </div>

              {/* Real Temporal Signal Controls */}
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="series-ctrl-pause-btn"
                  disabled={!canControlSeries || actionBusy !== null}
                  title={!canControlSeries ? '请先启动整剧连续量产后，再发送暂停指令' : '安全暂停整剧编排并保留已完成进度'}
                  onClick={() => void handleControlSeries('pause')}
                  className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-45"
                >
                  <Pause className="h-3 w-3" />
                  <span>暂停</span>
                </button>
                <button
                  type="button"
                  data-testid="series-ctrl-resume-btn"
                  disabled={!canControlSeries || actionBusy !== null}
                  title={!canControlSeries ? '当前无正在运行或暂停中的整剧编排任务' : '继续执行整剧连续量产'}
                  onClick={() => void handleControlSeries('resume')}
                  className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-45"
                >
                  <Play className="h-3 w-3" />
                  <span>继续执行</span>
                </button>
                <button
                  type="button"
                  data-testid="series-ctrl-approve-pilot-btn"
                  disabled={!canControlSeries || actionBusy !== null}
                  title={!canControlSeries ? '请先启动整剧连续量产并在样片卡点暂停后点击放量' : '批准当前样片，自动放量推进后续剧集'}
                  onClick={() => void handleControlSeries('approve_pilot')}
                  className="btn-iris flex items-center gap-1 rounded-full px-3.5 py-1 text-[11.5px] font-medium disabled:opacity-45"
                >
                  <CheckCircle2 className="h-3 w-3" />
                  <span>批准样片放量</span>
                </button>
                <button
                  type="button"
                  data-testid="series-ctrl-cancel-btn"
                  disabled={!canControlSeries || actionBusy !== null}
                  title={!canControlSeries ? '当前无进行中的整剧编排任务可取消' : '安全中止整剧编排，已完成剧集与锁定镜头受保护'}
                  onClick={() => void handleControlSeries('cancel')}
                  className="flex items-center gap-1 rounded-full border border-[var(--error)]/45 px-3 py-1 text-[11.5px] text-[var(--error)] hover:bg-[var(--error)]/10 disabled:opacity-45"
                >
                  <XCircle className="h-3 w-3" />
                  <span>取消</span>
                </button>
                <button
                  type="button"
                  onClick={() => void refreshSeriesStatus(selectedSeriesId)}
                  className="flex h-7 w-7 items-center justify-center rounded-full border border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]"
                  title="刷新剧集矩阵状态"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${statusLoading ? 'animate-spin' : ''}`} />
                </button>
              </div>
            </div>

            {/* Online Workers Strip */}
            {seriesStatus && seriesStatus.online_workers.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                <span className="flex items-center gap-1 text-[var(--muted)]">
                  <Cpu className="h-3.5 w-3.5" /> 在线 GPU 节点：
                </span>
                {seriesStatus.online_workers.map((w) => (
                  <span
                    key={w.id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-2.5 py-0.5 text-[var(--text)]"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-[var(--success)]" />
                    <span className="font-medium">{w.gpu_name || w.id}</span>
                    <span className="text-[var(--muted-dim)]">({WORKER_POOL_LABELS[String(w.pool || '').toLowerCase()] || w.pool})</span>
                  </span>
                ))}
              </div>
            )}

            {/* Episode Matrix Grid */}
            {!seriesStatus || seriesStatus.episodes.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/45 p-8 text-center text-[12.5px] text-[var(--muted)]">
                当前系列下暂无分集工程。请切换到「剧本导入与四阶策划」导入 .docx / .pdf / .fountain / .fdx / .txt 多集剧本自动拆集，或先创建单集工程。
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {seriesStatus.episodes.map((ep) => {
                  const stLbl = EP_STATE_LABEL[ep.state] || ep.state;
                  const isOk = ep.state === 'SUCCEEDED' || ep.state === 'NEEDS_REVIEW';
                  const isRun = ep.state === 'RUNNING' || ep.state === 'DISPATCHING';
                  const isFail = ep.state === 'FAILED' || ep.state === 'PARTIAL_FAILED';
                  return (
                    <div
                      key={ep.project_id}
                      data-testid={`series-ep-card-${ep.episode_number}`}
                      className="flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5 text-[12px]"
                    >
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <span className="timecode shrink-0 rounded bg-[var(--surface-raised)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--text)]">
                              EP {String(ep.episode_number).padStart(2, '0')}
                            </span>
                            <span className="truncate font-semibold text-[var(--text)]">{ep.title}</span>
                          </div>
                          <div className="flex shrink-0 items-center gap-1">
                            {ep.locked && (
                              <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-medium text-[var(--text)]">
                                <Lock className="h-2.5 w-2.5" /> 已锁
                              </span>
                            )}
                            <span
                              className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                                isOk
                                  ? 'bg-[var(--success)]/15 text-[var(--success)]'
                                  : isRun
                                    ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                                    : isFail
                                      ? 'bg-[var(--error)]/15 text-[var(--error)]'
                                      : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                              }`}
                            >
                              {stLbl}
                            </span>
                          </div>
                        </div>

                        {ep.active_jobs.length > 0 ? (
                          <div className="space-y-1 rounded-lg bg-[var(--surface)] p-2 text-[11px]">
                            {ep.active_jobs.slice(0, 3).map((jb) => (
                              <div key={jb.job_id} className="flex items-center justify-between gap-2 text-[var(--muted)]">
                                <span className="truncate text-[var(--text)]" title={jb.job_id}>
                                  {resolveJobKindLabel(jb.kind)} · {jb.worker_id ? `算力节点 ${jb.worker_id.slice(0, 8)}` : '排队等待算力卡'}
                                </span>
                                <span className="timecode shrink-0">
                                  {typeof jb.progress === 'number' ? `${Math.round(jb.progress * 100)}%` : resolveJobStateLabel(jb.state)}
                                </span>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <div className="text-[11px] text-[var(--muted-dim)]">
                            {ep.run_id ? `最近批次：${ep.run_id.slice(0, 10)}` : '尚未启动生产批次'}
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2">
                        <button
                          type="button"
                          onClick={() => navigate(`/projects/${ep.project_id}/auto`)}
                          className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--text)] hover:underline"
                        >
                          <span>进入单集工作台</span>
                          <ExternalLink className="h-3 w-3" />
                        </button>
                        {ep.download_url && (
                          <a
                            href={ep.download_url}
                            download={`${ep.project_id}_ep${ep.episode_number}.mp4`}
                            className="flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                          >
                            <Download className="h-3 w-3" />
                            <span>母版 MP4</span>
                          </a>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 2: MULTI-EPISODE SCRIPT DOCUMENT IMPORTER + 4-STAGE PROGRESSIVE PLANNER */}
      {activeTab === 'script' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
          {/* Left: Verbatim Multi-Episode Script Importer */}
          <section data-testid="series-script-importer" className="surface-card space-y-4 p-5">
            <div>
              <div className="flex items-center gap-2 text-[15.5px] font-semibold text-[var(--text)]">
                <FileUp className="h-4 w-4 text-[var(--accent)]" />
                <span>多集剧本文档无损导入</span>
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                支持 .docx / .pdf / .fountain / .fdx / .txt / .md / .epub，开启原文保留后绝不魔改你的台词与分场，扫描版 PDF 将诚实提示需先 OCR。
              </p>
            </div>

            <div className="space-y-3 text-[12px]">
              <div className="space-y-1.5">
                <label className="flex cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/55 p-4 text-center transition hover:border-[var(--accent)]">
                  <FileUp className="h-5 w-5 text-[var(--muted)]" />
                  <span className="font-medium text-[var(--text)]">
                    {scriptFile ? `已选文件：${scriptFile.name}` : '点击选择剧本文档 (.docx / .pdf / .fountain / .fdx / .txt)'}
                  </span>
                  <input
                    ref={scriptFileInputRef}
                    type="file"
                    accept=".docx,.pdf,.fountain,.fdx,.txt,.md,.epub,.json"
                    className="hidden"
                    onChange={(e) => setScriptFile(e.target.files?.[0] || null)}
                  />
                </label>
                {scriptFile && (
                  <div className="flex items-center justify-between rounded-lg bg-[var(--surface-raised)]/70 px-3 py-1.5 text-[11.5px]">
                    <span className="truncate text-[var(--muted)]">当前将优先解析文件：{scriptFile.name}</span>
                    <button
                      type="button"
                      data-testid="series-clear-script-file-btn"
                      onClick={() => {
                        setScriptFile(null);
                        if (scriptFileInputRef.current) scriptFileInputRef.current.value = '';
                      }}
                      className="shrink-0 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      清除已选文件
                    </button>
                  </div>
                )}
              </div>

              <textarea
                rows={5}
                data-testid="series-script-raw-input"
                value={scriptRawText}
                onChange={(e) => setScriptRawText(e.target.value)}
                placeholder="或直接粘贴完整多集剧本 / 小说章节文本（例如：第1集 霓虹重逢 … 第2集 失踪的钥匙 …）"
                className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[12.5px] text-[var(--text)]"
              />

              <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text)]">
                    <input
                      type="checkbox"
                      data-testid="series-script-verbatim-toggle"
                      checked={preserveVerbatim}
                      onChange={(e) => setPreserveVerbatim(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>严格保留原文与对白不改写</span>
                  </label>
                  <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text)]">
                    <input
                      type="checkbox"
                      checked={createEpProjects}
                      onChange={(e) => setCreateEpProjects(e.target.checked)}
                      className="accent-[var(--accent)]"
                    />
                    <span>自动拆建各分集工程</span>
                  </label>
                </div>
                <label className="flex items-center gap-1.5 text-[var(--muted)]">
                  <span>目标集数</span>
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={scriptTargetEps}
                    onChange={(e) => setScriptTargetEps(e.target.value)}
                    placeholder="自动"
                    className="timecode w-16 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-right text-[var(--text)]"
                  />
                </label>
              </div>

              <button
                type="button"
                data-testid="series-ingest-script-btn"
                disabled={!selectedSeriesId || actionBusy !== null}
                title={!selectedSeriesId ? '请先在顶部新建或选择一个剧集系列' : actionBusy !== null ? '当前有操作执行中，请稍候' : '导入并自动拆分多集工程'}
                onClick={() => void handleIngestScript()}
                className="btn-iris flex w-full items-center justify-center gap-1.5 rounded-full py-2 text-[12.5px] font-semibold disabled:opacity-50"
              >
                {actionBusy === 'ingest_script' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FileUp className="h-3.5 w-3.5" />}
                <span>导入剧本并自动生成分集</span>
              </button>

              {ingestResult && (
                <div
                  data-testid="series-ingest-result"
                  className="space-y-1.5 rounded-xl border border-[var(--success)]/40 bg-[var(--success)]/10 p-3 text-[12px]"
                >
                  <div className="font-semibold text-[var(--text)]">
                    导入成功：识别 {String(ingestResult.episode_count ?? 0)} 集 · 提取角色{' '}
                    {Array.isArray(ingestResult.characters) ? (ingestResult.characters as string[]).join('、') || '无' : '无'}
                  </div>
                  <div className="text-[11px] text-[var(--muted)]">
                    已同步分集工程 {Array.isArray(ingestResult.episodes_created_or_updated) ? ingestResult.episodes_created_or_updated.length : 0} 个，可切回「配方与剧集矩阵」立即排产。
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* Right: 4-Stage Progressive Planner */}
          <section data-testid="series-progressive-planner" className="surface-card space-y-4 p-5">
            <div>
              <div className="flex items-center gap-2 text-[15.5px] font-semibold text-[var(--text)]">
                <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                <span>四阶渐进式低成本剧集策划</span>
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                按「故事方向 → 剧集圣经 → 分集大纲 → 单集剧本」逐阶定稿，避免一次性跑歪返工；若外接 AI 大脑离线将诚实呈现等待 AI 接入状态。
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {PROGRESSIVE_STAGES.map((st) => {
                const done = Boolean(planStageResults[st.id]);
                const active = activePlanStage === st.id;
                return (
                  <button
                    key={st.id}
                    type="button"
                    data-testid={`series-plan-stage-${st.id}`}
                    disabled={!selectedSeriesId || actionBusy !== null}
                    title={!selectedSeriesId ? '请先在顶部新建或选择一个剧集系列' : actionBusy !== null ? '当前有策划操作正在执行，请稍候' : st.desc}
                    onClick={() => void handleRunProgressiveStage(st.id)}
                    className={`rounded-xl border p-2.5 text-left transition ${
                      active
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]/55'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)]/60 hover:border-[var(--border)]'
                    }`}
                  >
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="timecode font-semibold text-[var(--accent)]">{st.step}</span>
                      {actionBusy === `plan_${st.id}` ? (
                        <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />
                      ) : done ? (
                        <CheckCircle2 className="h-3 w-3 text-[var(--success)]" />
                      ) : null}
                    </div>
                    <div className="mt-1 text-[12.5px] font-semibold text-[var(--text)]">{st.label}</div>
                    <div className="mt-0.5 line-clamp-2 text-[10.5px] text-[var(--muted)]">{st.desc}</div>
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-2 gap-2.5 text-[12px]">
              <label className="space-y-1">
                <span className="text-[var(--muted)]">目标发行市场</span>
                <select
                  value={planMarket}
                  onChange={(e) => setPlanMarket(e.target.value)}
                  className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                >
                  <option value="CN">中文国内市场 (CN)</option>
                  <option value="US">北美英语市场 (US)</option>
                  <option value="JP">日本市场 (JP)</option>
                  <option value="KR">韩国市场 (KR)</option>
                  <option value="EU">欧洲市场 (EU)</option>
                  <option value="SEA">东南亚市场 (SEA)</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="text-[var(--muted)]">规划总集数</span>
                <input
                  type="number"
                  min={1}
                  max={200}
                  value={planTargetEps}
                  onChange={(e) => setPlanTargetEps(Math.max(1, Number(e.target.value) || 12))}
                  className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                />
              </label>
            </div>

            <textarea
              rows={2}
              value={planSourceText}
              onChange={(e) => setPlanSourceText(e.target.value)}
              placeholder="输入核心故事创意、小说梗概或本阶段补充素材…"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[12px] text-[var(--text)]"
            />
            <input
              type="text"
              value={planFeedback}
              onChange={(e) => setPlanFeedback(e.target.value)}
              placeholder="本轮修改指令（可选，例如：加强第 1 集前 3 秒反转、人物性格更冷峻）"
              className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--text)]"
            />

            {activeStageRes && (
              <div
                data-testid="series-plan-stage-output"
                className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3.5 text-[12px]"
              >
                {activeStageWaitingAi && (
                  <div
                    data-testid="series-plan-waiting-ai-banner"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--warning)]/45 bg-[var(--warning)]/12 px-3 py-2 text-[11.5px] text-[var(--text)]"
                  >
                    <div className="flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-[var(--warning)]" />
                      <span>
                        <strong>等待 AI 大脑接入</strong>：当前未连接在线 AI 大脑，以下仅展示诚实骨架草稿或待接管提示，绝不伪装为 AI 生成。
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => navigate('/settings?tab=ai')}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium hover:border-[var(--accent)]"
                    >
                      去连接 AI 大脑 →
                    </button>
                  </div>
                )}
                {activeStageStatusUpper === 'ERROR' && typeof activeStageRes.message === 'string' && (
                  <div
                    data-testid="series-plan-error-banner"
                    className="flex items-center gap-1.5 rounded-lg border border-[var(--error)]/45 bg-[var(--error)]/10 px-3 py-2 text-[11.5px] text-[var(--error)]"
                  >
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>{activeStageRes.message}</span>
                  </div>
                )}
                {activeStageStatusUpper === 'LOCKED' && typeof activeStageRes.message === 'string' && (
                  <div
                    data-testid="series-plan-locked-banner"
                    className="flex items-center gap-1.5 rounded-lg border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-3 py-2 text-[11.5px] text-[var(--text)]"
                  >
                    <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                    <span>{activeStageRes.message}</span>
                  </div>
                )}
                <div className="flex items-center justify-between text-[11.5px] text-[var(--muted)]">
                  <span>
                    阶段：{PROGRESSIVE_STAGES.find((s) => s.id === activePlanStage)?.label || activePlanStage}
                  </span>
                  <span className="timecode">
                    {PLAN_STAGE_STATUS_LABELS[activeStageStatusUpper] ||
                      EP_STATE_LABEL[activeStageStatusUpper] ||
                      String(activeStageRes.status || '就绪')}
                  </span>
                </div>
                {typeof activeStageRes.handoff_prompt === 'string' && activeStageRes.handoff_prompt.trim() && (
                  <details className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] p-2.5 text-[11px]">
                    <summary className="flex cursor-pointer items-center justify-between font-medium text-[var(--text)]">
                      <span>展开可复制给外部网页 AI 的标准编剧交接提示词</span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.preventDefault();
                          navigator.clipboard?.writeText(String(activeStageRes.handoff_prompt || '')).catch(() => {});
                          setToast('已复制该阶段标准编剧交接提示词');
                        }}
                        className="rounded-full border border-[var(--border)] px-2 py-0.5 text-[10.5px] hover:border-[var(--accent)]"
                      >
                        复制提示词
                      </button>
                    </summary>
                    <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap font-mono text-[10.5px] text-[var(--muted)]">
                      {String(activeStageRes.handoff_prompt)}
                    </pre>
                  </details>
                )}
                {activeStageRes.data !== undefined && (
                  <pre className="max-h-56 overflow-auto whitespace-pre-wrap rounded-lg bg-[var(--surface)] p-2.5 font-mono text-[11px] leading-relaxed text-[var(--text)]">
                    {JSON.stringify(activeStageRes.data, null, 2)}
                  </pre>
                )}
              </div>
            )}
          </section>
        </div>
      )}

      {/* TAB 3: ATOMIC DYNAMIC CONTINUITY LEDGER (CAS) + IMPACT SCOPE PREVIEW */}
      {activeTab === 'continuity' && (
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-[1.35fr_1fr]">
          <section data-testid="series-continuity-ledger" className="surface-card space-y-4 p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="text-[15.5px] font-semibold text-[var(--text)]">动态连续性台账（防冲突版本保护）</div>
                <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                  同时追踪跨集（第 X–Y 集）与集内（场次 / 镜头）角色外貌、服装、伤痕道具与伏笔状态；每次写入均带版本号防并发静默覆盖。
                </p>
              </div>
              <div className="flex items-center gap-2 text-[11.5px]">
                <input
                  type="number"
                  min={1}
                  value={contFilterEp}
                  onChange={(e) => setContFilterEp(e.target.value)}
                  placeholder="按集号筛选"
                  className="timecode w-24 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[var(--text)]"
                />
                <label className="flex cursor-pointer items-center gap-1 text-[var(--muted)]">
                  <input
                    type="checkbox"
                    checked={contIncludeDrafts}
                    onChange={(e) => setContIncludeDrafts(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>含草稿</span>
                </label>
                <button
                  type="button"
                  onClick={() => void refreshContinuity(selectedSeriesId)}
                  className="rounded-full border border-[var(--border)] px-2.5 py-1 hover:border-[var(--accent)]"
                >
                  刷新
                </button>
              </div>
            </div>

            {casConflictMsg && (
              <div
                data-testid="continuity-cas-conflict-banner"
                className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--error)]/45 bg-[var(--error)]/10 px-3.5 py-2.5 text-[12px] text-[var(--error)]"
              >
                <span>{casConflictMsg}</span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {casLockedRetryAvailable && editingEntryId && (
                    <button
                      type="button"
                      data-testid="continuity-force-unlock-confirm-btn"
                      disabled={actionBusy !== null}
                      title={actionBusy !== null ? '当前有操作执行中，请稍候' : '强制解锁并保存当前连续性修改'}
                      onClick={() => void handleSaveContinuityEntry(true)}
                      className="rounded-full bg-[var(--error)] px-3 py-0.5 text-[11px] font-medium text-white disabled:opacity-50"
                    >
                      确认解锁并覆盖保存
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setCasConflictMsg(null);
                      setCasLockedRetryAvailable(false);
                      setEditingEntry(null);
                      setEditingEntryId(null);
                      setEditingExpectedVersion(null);
                      void refreshContinuity(selectedSeriesId);
                    }}
                    className="rounded-full border border-[var(--error)]/45 bg-[var(--surface)] px-3 py-0.5 text-[11px] font-medium"
                  >
                    重新读取最新版
                  </button>
                </div>
              </div>
            )}

            {continuityItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/45 p-8 text-center text-[12.5px] text-[var(--muted)]">
                当前系列尚无连续性台账记录。可在右侧手动添加角色/服装/道具/伏笔设定，或随分集完成自动写入。
              </div>
            ) : (
              <div className="space-y-2">
                {continuityItems.map((entry) => {
                  const noteStr = String(
                    entry.payload?.note || entry.payload?.summary || JSON.stringify(entry.payload || {}),
                  );
                  return (
                    <div
                      key={entry.id}
                      data-testid={`continuity-entry-${entry.id}`}
                      className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[12px]"
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text)]">
                            {ENTITY_TYPES.find((t) => t.id === entry.entity_type)?.label || entry.entity_type}
                          </span>
                          <span className="font-semibold text-[var(--text)]">{entry.entity_id}</span>
                          <span className="timecode rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--text)]">
                            v{entry.version}
                          </span>
                          <span className="timecode text-[11px] text-[var(--muted)]">
                            第 {entry.effective_from_ep} 集{entry.effective_to_ep ? `–${entry.effective_to_ep} 集` : '起'}
                          </span>
                          {entry.effective_from_scene_id && (
                            <span className="rounded border border-[var(--border-subtle)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                              场 {entry.effective_from_scene_id}
                            </span>
                          )}
                          {entry.effective_from_shot_id && (
                            <span className="rounded border border-[var(--border-subtle)] bg-[var(--surface)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                              镜 {entry.effective_from_shot_id}
                            </span>
                          )}
                        </div>
                        <div className="line-clamp-2 text-[11.5px] text-[var(--muted)]">{noteStr}</div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingEntry(entry);
                            setEditingEntryId(entry.id);
                            setEditingExpectedVersion(entry.version);
                            setContEntityType(entry.entity_type);
                            setContEntityId(entry.entity_id);
                            setContStateKind(entry.state_kind);
                            setContFromEp(entry.effective_from_ep);
                            setContToEp(entry.effective_to_ep ? String(entry.effective_to_ep) : '');
                            setContSceneId(entry.effective_from_scene_id || '');
                            setContShotId(entry.effective_from_shot_id || '');
                            setContNote(String(entry.payload?.note || entry.payload?.summary || ''));
                            setContLocked(entry.locked);
                            setCasConflictMsg(null);
                            setCasLockedRetryAvailable(false);
                          }}
                          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          data-testid={`continuity-lock-btn-${entry.id}`}
                          disabled={actionBusy !== null}
                          title={actionBusy !== null ? '当前有操作执行中，请稍候' : entry.locked ? '点击解除保护锁' : '锁定后自动流程将无法覆盖本条设定'}
                          onClick={() => void handleToggleContinuityLock(entry)}
                          className={`flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-medium ${
                            entry.locked
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                              : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {entry.locked ? <Lock className="h-3 w-3" /> : <Unlock className="h-3 w-3" />}
                          <span>{entry.locked ? '已锁定' : '锁定'}</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <div className="space-y-5">
            {/* Create / Edit Continuity Entry Form */}
            <section className="surface-card space-y-3 p-5 text-[12px]">
              <div className="flex items-center justify-between">
                <div className="text-[14.5px] font-semibold text-[var(--text)]">
                  {editingEntryId ? `编辑条目（基于第 ${editingExpectedVersion} 版）` : '新增连续性条目'}
                </div>
                {editingEntryId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingEntry(null);
                      setEditingEntryId(null);
                      setEditingExpectedVersion(null);
                      setCasLockedRetryAvailable(false);
                    }}
                    className="text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
                  >
                    取消编辑
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <select
                  value={contEntityType}
                  onChange={(e) => setContEntityType(e.target.value)}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                >
                  {ENTITY_TYPES.map((t) => (
                    <option key={t.id} value={t.id}>{t.label}</option>
                  ))}
                </select>
                <input
                  type="text"
                  data-testid="continuity-entity-id-input"
                  value={contEntityId}
                  onChange={(e) => setContEntityId(e.target.value)}
                  placeholder="实体名（如：林夏 / 怀表）"
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                />
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--muted)]">生效起始集</span>
                  <input
                    type="number"
                    min={1}
                    value={contFromEp}
                    onChange={(e) => setContFromEp(Math.max(1, Number(e.target.value) || 1))}
                    className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-[11px] text-[var(--muted)]">生效结束集（留空永久）</span>
                  <input
                    type="number"
                    min={1}
                    value={contToEp}
                    onChange={(e) => setContToEp(e.target.value)}
                    placeholder="持续生效"
                    className="timecode w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                  />
                </label>
                <input
                  type="text"
                  value={contSceneId}
                  onChange={(e) => setContSceneId(e.target.value)}
                  placeholder="集内起始场次编号（可选）"
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                />
                <input
                  type="text"
                  value={contShotId}
                  onChange={(e) => setContShotId(e.target.value)}
                  placeholder="集内起始镜头编号（可选）"
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                />
              </div>

              <textarea
                rows={2}
                data-testid="continuity-note-input"
                value={contNote}
                onChange={(e) => setContNote(e.target.value)}
                placeholder="填写状态详情（如：左手腕佩戴银色旧怀表，第 4 集雨夜起风衣换为深灰羊绒大衣）"
                className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] p-2.5 text-[var(--text)]"
              />

              <div className="flex items-center justify-between">
                <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text)]">
                  <input
                    type="checkbox"
                    checked={contLocked}
                    onChange={(e) => setContLocked(e.target.checked)}
                    className="accent-[var(--accent)]"
                  />
                  <span>写入后立即锁定（禁止自动流程覆盖）</span>
                </label>
                <button
                  type="button"
                  data-testid="continuity-save-btn"
                  disabled={!selectedSeriesId || actionBusy !== null}
                  title={!selectedSeriesId ? '请先选择目标剧集系列' : actionBusy !== null ? '当前有操作执行中，请稍候' : '写入连续性台账'}
                  onClick={() => void handleSaveContinuityEntry(false)}
                  className="btn-iris rounded-full px-4 py-1.5 font-medium disabled:opacity-50"
                >
                  {editingEntryId ? '保存版本更新' : '写入台账'}
                </button>
              </div>
            </section>

            {/* Impact Scope Preview */}
            <section className="surface-card space-y-3 p-5 text-[12px]">
              <div className="text-[14.5px] font-semibold text-[var(--text)]">修改影响范围预演（保护锁定镜头）</div>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <select
                  value={impactProjectId}
                  onChange={(e) => setImpactProjectId(e.target.value)}
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                >
                  <option value="">选择分集工程…</option>
                  {(seriesStatus?.episodes || []).map((ep) => (
                    <option key={ep.project_id} value={ep.project_id}>
                      第 {ep.episode_number} 集 · {ep.title}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={impactInputs}
                  onChange={(e) => setImpactInputs(e.target.value)}
                  placeholder="变更项：script / style / character:林夏"
                  className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[var(--text)]"
                />
              </div>
              <button
                type="button"
                disabled={!selectedSeriesId || !impactProjectId || actionBusy !== null}
                title={
                  !selectedSeriesId
                    ? '请先选择目标剧集系列'
                    : !impactProjectId
                      ? '当前系列下尚无分集工程可供预演，请先导入剧本拆集'
                      : '预演修改后受影响的镜头与跳过锁定保护范围'
                }
                onClick={() => void handlePreviewImpact()}
                className="w-full rounded-full border border-[var(--border)] bg-[var(--surface-raised)] py-1.5 font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-45"
              >
                预演受影响镜头与跳过锁定项
              </button>
              {impactPreview && (
                <div className="space-y-1 rounded-xl bg-[var(--bg)]/65 p-3 text-[11.5px] text-[var(--muted)]">
                  <div>需重拍视频镜头：{impactPreview.video_shot_ids.length} 镜 · 需重配音频：{impactPreview.audio_shot_ids.length} 镜</div>
                  <div className="text-[var(--success)]">
                    已锁定自动跳过保护：{impactPreview.skipped_locked_shot_ids.length} 镜
                  </div>
                  <div>涉及流水线阶段：{impactPreview.affected_steps.join(' / ')}</div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}

      {/* TAB 4: MULTI-SERIES AUTHORIZED PRODUCTION QUEUE */}
      {activeTab === 'queue' && (
        <section data-testid="studio-production-queue-panel" className="surface-card space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2 text-[15.5px] font-semibold text-[var(--text)]">
                <ListOrdered className="h-4.5 w-4.5 text-[var(--accent)]" />
                <span>多剧目授权接力队列</span>
              </div>
              <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                将多个已获授权的剧集或工程按优先级排入接力队列，6 张主力显卡完成当前剧集后自动无缝接力下一部。
              </p>
            </div>
            <button
              type="button"
              onClick={() => void refreshQueue()}
              className="flex items-center gap-1 rounded-full border border-[var(--border)] px-3 py-1 text-[12px] text-[var(--text)] hover:border-[var(--accent)]"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>刷新队列</span>
            </button>
          </div>

          {/* Enqueue Bar */}
          <div className="grid grid-cols-1 gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3.5 text-[12px] md:grid-cols-[130px_1.3fr_110px_1fr_auto]">
            <select
              value={queueTargetType}
              onChange={(e) => {
                const nextType = e.target.value as 'series' | 'project';
                setQueueTargetType(nextType);
                setQueueTargetId(nextType === 'series' ? selectedSeriesId || seriesList[0]?.id || '' : currentProjectId || projects[0]?.id || '');
              }}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
            >
              <option value="series">整部剧集</option>
              <option value="project">单集工程</option>
            </select>

            <select
              data-testid="queue-target-select"
              value={queueTargetId}
              onChange={(e) => setQueueTargetId(e.target.value)}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
            >
              {queueTargetType === 'series' ? (
                seriesList.length > 0 ? (
                  seriesList.map((s) => (
                    <option key={s.id} value={s.id}>{s.title}</option>
                  ))
                ) : (
                  <option value="">请先创建剧集系列…</option>
                )
              ) : projects.length > 0 ? (
                projects.map((p) => (
                  <option key={p.id} value={p.id}>{p.title}</option>
                ))
              ) : (
                <option value="">暂无可用单集工程…</option>
              )}
            </select>

            <input
              type="number"
              min={1}
              max={999}
              value={queuePriority}
              onChange={(e) => setQueuePriority(Math.max(1, Number(e.target.value) || 50))}
              title="数值越小优先级越高"
              placeholder="优先级"
              className="timecode rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
            />

            <input
              type="text"
              value={queueReceipt}
              onChange={(e) => setQueueReceipt(e.target.value)}
              placeholder="授权确认说明（如：制片负责人已确认授权）"
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--text)]"
            />

            <button
              type="button"
              data-testid="queue-enqueue-launch-btn"
              disabled={actionBusy !== null || !queueTargetId}
              title={!queueTargetId ? '请先在左侧选择要排产的剧集或单集工程' : actionBusy !== null ? '当前有操作执行中，请稍候' : '加入多剧目接力排产队列'}
              onClick={() => void handleEnqueueQueueItem()}
              className="btn-iris flex items-center justify-center gap-1.5 rounded-full px-4 py-1.5 font-semibold disabled:opacity-50"
            >
              {actionBusy === 'enqueue_queue' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}
              <span>{queueLaunchRelay ? '入队并启动接力' : '加入排产队列'}</span>
            </button>
          </div>

          <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--muted)]">
            <input
              type="checkbox"
              checked={queueLaunchRelay}
              onChange={(e) => setQueueLaunchRelay(e.target.checked)}
              className="accent-[var(--accent)]"
            />
            <span>入队后立即启动多剧目自动接力编排（按优先级数值从小到大依次执行）</span>
          </label>

          {/* Queue List */}
          {queueItems.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/45 p-8 text-center text-[12.5px] text-[var(--muted)]">
              当前暂无多剧目接力排产项。选择上方剧集并点击「入队并启动接力」即可开始连续自动量产。
            </div>
          ) : (
            <div className="space-y-2">
              {queueItems.map((item) => {
                const stUp = String(item.state || '').toUpperCase();
                const cancelled = stUp === 'CANCELLED' || stUp === 'CANCELED';
                const running = stUp === 'RUNNING';
                const done = stUp === 'COMPLETED' || stUp === 'SUCCEEDED';
                const failed = stUp === 'FAILED' || stUp === 'PARTIAL_FAILED';
                return (
                  <div
                    key={item.id}
                    data-testid={`queue-item-${item.id}`}
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-4 py-3 text-[12px]"
                  >
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="timecode rounded bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--text)]">
                          P{item.priority}
                        </span>
                        <span className="font-semibold text-[var(--text)]">{item.title}</span>
                        <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-0.5 text-[10px] text-[var(--muted)]">
                          {item.target_type === 'series' ? '整部剧' : item.target_type === 'viral_batch' ? '爆款批次' : '单集工程'}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            running
                              ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                              : done
                                ? 'bg-[var(--success)]/15 text-[var(--success)]'
                                : failed
                                  ? 'bg-[var(--error)]/15 text-[var(--error)]'
                                  : cancelled
                                    ? 'bg-[var(--surface-raised)] text-[var(--muted-dim)]'
                                    : 'bg-[var(--warning)]/15 text-[var(--warning)]'
                          }`}
                        >
                          {EP_STATE_LABEL[stUp] || item.state}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--muted)]">
                        <span>授权确认：{formatAuthReceiptDisplay(item.authorization_receipt)}</span>
                        {item.temporal_workflow_id && (
                          <span className="text-[var(--muted-dim)]" title={`编排任务标识：${item.temporal_workflow_id}`}>
                            已接入耐久编排
                          </span>
                        )}
                        {item.last_error && <span className="text-[var(--error)]">错误：{item.last_error}</span>}
                      </div>
                    </div>

                    {!cancelled && !done && !failed && (
                      <button
                        type="button"
                        data-testid={`queue-cancel-btn-${item.id}`}
                        disabled={actionBusy !== null}
                        title={actionBusy !== null ? '当前有操作执行中，请稍候' : '安全取消该排产队列项'}
                        onClick={() => void handleCancelQueueItem(item.id)}
                        className="flex shrink-0 items-center gap-1 rounded-full border border-[var(--error)]/45 px-3 py-1 text-[11.5px] text-[var(--error)] hover:bg-[var(--error)]/10 disabled:opacity-45"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        <span>取消排产</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
};
