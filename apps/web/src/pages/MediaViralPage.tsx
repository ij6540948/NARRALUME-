import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  BarChart3,
  Bookmark,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  FolderOpen,
  FolderPlus,
  Globe2,
  Import,
  Layers,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  ShieldOff,
  Sparkles,
  SplitSquareHorizontal,
  TrendingUp,
  Wand2,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { AssetLibraryPanel, type LibraryAsset } from '@/components/AssetLibraryPanel';
import { ReferencePackPanel } from '@/components/ReferencePackPanel';
import { StudioSelect, StudioTooltip } from '@/components/StudioControls';
import {
  formatFriendlyAssetName,
  VisualAssetPicker,
  type VisualPickerAsset,
} from '@/components/VisualAssetPicker';
import { WorkstationAgentStrip } from '@/components/WorkstationAgentStrip';
import { LongToShortsPanel } from '@/components/viral/LongToShortsPanel';
import { ViralBreakdownLogsheet } from '@/components/viral/ViralBreakdownLogsheet';
import { PublishMonitorPanel } from '@/components/viral/PublishMonitorPanel';
import {
  ViralBatchRunPanel,
  ViralBeatMapperCard,
  type ReferencePackOption,
} from '@/components/viral/ViralBeatMapperAndMatrix';
import {
  formatApiError,
  narralumeApi,
  type AnalysisCoverageReport,
  type ReferenceBreakdownProfileKey,
} from '@/lib/api';
import { formatFriendlyJobError, sanitizeRawEnumText } from '@/lib/friendlyErrors';
import { useStudioStore } from '@/store/useStudioStore';

const SWAP_JOB_ACTIVE_STATES = new Set(['queued', 'leased', 'running', 'waiting_device', 'retry_wait', 'pending']);

const SWAP_JOB_STATE_LABELS: Record<string, string> = {
  queued: '排队等待算力中',
  leased: '算力机已认领',
  running: '正在渲染替换画面',
  waiting_device: '等待算力机 / 模型就绪',
  retry_wait: '重试等待中',
  pending: '排队中',
  succeeded: '已完成替换渲染',
  completed: '已完成替换渲染',
  failed: '执行未完成',
  canceled: '已取消',
  cancelled: '已取消',
};

async function pollJobById(jobId: string): Promise<Record<string, unknown> | null> {
  const apiMaybe = narralumeApi as typeof narralumeApi & {
    getJob?: (id: string) => Promise<Record<string, unknown>>;
  };
  if (typeof apiMaybe.getJob === 'function') {
    return await apiMaybe.getJob(jobId);
  }
  const res = await fetch(`/api/v1/jobs/${encodeURIComponent(jobId)}`, {
    credentials: 'same-origin',
    headers: { 'X-Narralume-Csrf': '1' },
  });
  if (!res.ok) return null;
  return (await res.json()) as Record<string, unknown>;
}

export interface MediaViralPageProps {
  zoneMode?: 'assets' | 'viral';
}

const LEGACY_VIRAL_TABS = new Set(['radar', 'breakdown', 'adapt', 'monitor', 'shorts']);
const DEEP_RECONSTRUCT_AXES: Array<{ id: string; label: string }> = [
  { id: 'world_setting', label: '世界观舞台' },
  { id: 'character_archetypes', label: '人物身份与缺陷' },
  { id: 'core_conflict_and_motif', label: '核心冲突与道具' },
  { id: 'twist_mechanism', label: '意想不到的新反转' },
  { id: 'cultural_transcreation', label: '本土文化语境' },
  { id: 'visual_audio_grammar', label: '镜头与声画语法' },
];
const GOAL_PROFILE_META: Record<ReferenceBreakdownProfileKey, { shortLabel: string; label: string; desc: string }> = {
  structure_study: {
    shortLabel: '结构节奏研究',
    label: '爆款结构研究（切镜 + 视觉预检 + 钩子精析）',
    desc: '全量本地切镜与音画提取 + 智能视觉预检 + 钩子/转折关键镜语义分析',
  },
  pure_dubbing_localize: {
    shortLabel: '纯译制本地化',
    label: '纯译制与海外本土化（跳过视觉重制）',
    desc: '聚焦对白语音转写、画面字幕识别与口型节拍，跳过重型视觉翻拍分析',
  },
  authorized_full_remake: {
    shortLabel: '全镜精准翻拍',
    label: '授权精准翻拍（全量预检 + 逐镜深度解析）',
    desc: '全量智能视觉预检 + 逐镜深度语义与按需深化，绝不静默降级抽样',
  },
};

function formatCleanRefAssetTitle(a: { original_name?: string; mime?: string; id?: string }): string {
  const friendly = formatFriendlyAssetName(a);
  if (/^(?:wfd|wf|prun|run|job|plan|art|ref)\s+[0-9a-f]{4,}/i.test(friendly)) {
    const tag = friendly.replace(/^[a-z]+\s+/i, '').slice(0, 4).toUpperCase();
    return `视频参考素材 #${tag}`;
  }
  return friendly;
}

export const MediaViralPage: React.FC<MediaViralPageProps> = ({ zoneMode = 'assets' }) => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    projects,
    activeProjectId,
    aiBrainReady,
    backendOnline,
    viralCampaign,
    setViralCampaign,
    createProjectFromPrompt,
    bootstrap,
    selectProject,
    setToast,
  } = useStudioStore();
  const rawTab = searchParams.get('tab');
  const rawView = searchParams.get('view') || rawTab;
  const isLegacyViralRedirect = zoneMode === 'assets' && Boolean(rawTab && LEGACY_VIRAL_TABS.has(rawTab));
  const validAssetsTabs = ['assets', 'packs'] as const;
  const validViralTabs = ['radar', 'breakdown', 'adapt', 'monitor', 'shorts'] as const;
  const normalizedAssetsTab = (rawTab === 'refs' ? 'packs' : rawTab) as (typeof validAssetsTabs)[number] | null;
  const normalizedViralTab = rawView as (typeof validViralTabs)[number] | null;
  const tab: 'assets' | 'packs' | 'radar' | 'breakdown' | 'adapt' | 'monitor' | 'shorts' =
    zoneMode === 'viral'
      ? normalizedViralTab && validViralTabs.includes(normalizedViralTab)
        ? normalizedViralTab
        : 'radar'
      : normalizedAssetsTab && validAssetsTabs.includes(normalizedAssetsTab)
        ? normalizedAssetsTab
        : 'assets';
  const setTab = (next: 'assets' | 'packs' | 'radar' | 'breakdown' | 'adapt' | 'monitor' | 'shorts') => {
    if (zoneMode === 'viral') {
      if (next === 'assets' || next === 'packs') {
        navigate(`/media?tab=${next}`, { replace: true });
        return;
      }
      setSearchParams({ view: next }, { replace: true });
      return;
    }
    if (LEGACY_VIRAL_TABS.has(next)) {
      navigate(`/viral?view=${next}`, { replace: true });
      return;
    }
    setSearchParams({ tab: next }, { replace: true });
  };
  const [uploadedAssets, setUploadedAssets] = useState<Array<Record<string, unknown>>>([]);
  const [libraryAssets, setLibraryAssets] = useState<LibraryAsset[]>([]);
  const [pendingPackAsset, setPendingPackAsset] = useState<LibraryAsset | null>(null);
  const [trendTitle, setTrendTitle] = useState('');
  const [trendViews, setTrendViews] = useState('');
  const [trendSourceFilter, setTrendSourceFilter] = useState<'all' | 'video' | 'search' | 'saved'>('all');
  const [trendSort, setTrendSort] = useState<'recent' | 'views_desc' | 'likes_desc'>('recent');
  const [trendRange, setTrendRange] = useState<'' | '24h' | '7d' | '30d'>('');
  const [radarBusy, setRadarBusy] = useState(false);
  const [showManualTrend, setShowManualTrend] = useState(false);
  const [collectorNiches, setCollectorNiches] = useState<
    Array<{ id: string; label: string; description: string; preferred_platforms: string[]; category: string }>
  >([
    { id: 'short_drama', label: '短剧 · 悬疑反转', description: '聚焦强钩子悬疑短剧、高反转微短剧与情绪张力爆款', preferred_platforms: ['YouTube', 'Bilibili影视', 'Vimeo精选'], category: 'short_drama' },
    { id: 'ai_scifi_anime', label: 'AI 漫剧 · 科幻动画', description: '聚焦 AI 电影、赛博末日科幻短片与动画爆款视觉', preferred_platforms: ['YouTube', 'Bilibili影视', 'Vimeo精选'], category: 'drama_cinema' },
    { id: 'cinema_short', label: '电影感短片 · 预告', description: '聚焦院线预告片、获奖导演短片与运镜调色参考', preferred_platforms: ['Vimeo精选', 'YouTube', 'Bilibili影视'], category: 'cinema_short' },
    { id: 'commercial_ad', label: '商业广告 · 爆款种草', description: '聚焦高质感产品广告片、品牌大片与海外带货创意', preferred_platforms: ['YouTube', 'Vimeo精选', 'Bilibili'], category: 'commercial_ad' },
    { id: 'documentary_story', label: '人文故事 · 治愈科普', description: '聚焦微型纪录片、视觉科普与治愈叙事', preferred_platforms: ['YouTube', 'Bilibili', 'Vimeo精选'], category: 'documentary' },
    { id: 'all_video', label: '全部影视视频榜', description: '汇总公开影视与短片热门榜（不含无关新闻）', preferred_platforms: ['YouTube', 'Bilibili影视', 'Bilibili', 'Vimeo精选'], category: 'video_trending' },
  ]);
  const [collectNiche, setCollectNiche] = useState<string>('short_drama');
  const [collectKeywords, setCollectKeywords] = useState<string>('');
  const [collectPlatforms, setCollectPlatforms] = useState<string[]>(['YouTube', 'Bilibili影视', 'Vimeo精选']);
  const [collectIncludeNews, setCollectIncludeNews] = useState<boolean>(false);
  const [collectMinViews, setCollectMinViews] = useState<number>(0);
  const [collectDurationBand, setCollectDurationBand] = useState<'any' | 'short' | 'drama' | 'mid'>('any');
  const [collectExcludeNoise, setCollectExcludeNoise] = useState<boolean>(true);
  const [collectExcludeCustom, setCollectExcludeCustom] = useState<string>('');
  const [previewRows, setPreviewRows] = useState<Array<Record<string, unknown>>>([]);
  const [previewSelectedIdx, setPreviewSelectedIdx] = useState<number[]>([]);
  const [lastFilterReport, setLastFilterReport] = useState<{ kept: number; dropped: number; noiseDropped: number } | null>(null);
  const [trendAnalytics, setTrendAnalytics] = useState<Record<string, unknown> | null>(null);
  const [candidates, setCandidates] = useState<Array<Record<string, unknown>>>([]);
  const [cohortSummary, setCohortSummary] = useState<Record<string, unknown> | null>(null);
  const [topicSuggestions, setTopicSuggestions] = useState<Array<Record<string, unknown>>>([]);
  const [refId, setRefId] = useState<string | null>(() => viralCampaign.refId || null);
  const [analyzedRefIds, setAnalyzedRefIds] = useState<string[]>(() => (viralCampaign.refId ? [viralCampaign.refId] : []));
  const [refRevision, setRefRevision] = useState(1);
  const [analysisData, setAnalysisData] = useState<Record<string, unknown> | null>(null);
  const [recipeTraits, setRecipeTraits] = useState<Array<Record<string, unknown>>>([]);
  const [recipeConflicts, setRecipeConflicts] = useState<string[]>([]);
  const [refKeyframeUrl, setRefKeyframeUrl] = useState<string | null>(null);
  const [videoMd, setVideoMd] = useState<string>('');
  const [refUrl, setRefUrl] = useState(() => searchParams.get('refUrl') || '');
  const [refPermission, setRefPermission] = useState<'owned' | 'licensed' | 'public_reference_abstract_only'>('owned');
  const [autoDownloadUrl, setAutoDownloadUrl] = useState(true);
  const [breakdownBusy, setBreakdownBusy] = useState(false);
  const [selectedRefAssetId, setSelectedRefAssetId] = useState<string>(() => searchParams.get('assetId') || '');
  const [syncFrame, setSyncFrame] = useState(0);
  const [recipeId, setRecipeId] = useState<string | null>(() => viralCampaign.recipeId || null);
  const [adaptationId, setAdaptationId] = useState<string | null>(() => viralCampaign.adaptationId || null);
  const [adpRevision, setAdpRevision] = useState<number>(1);
  const [adpQaState, setAdpQaState] = useState<string>('');
  const [savingScript, setSavingScript] = useState(false);
  const [referencePacks, setReferencePacks] = useState<ReferencePackOption[]>([]);
  const [targetMarket, setTargetMarket] = useState(() => viralCampaign.targetMarket || 'US');
  const [targetLang, setTargetLang] = useState(() => viralCampaign.targetLang || 'en-US');
  const [adaptedScript, setAdaptedScript] = useState<Record<string, unknown> | null>(null);
  const [editLogline, setEditLogline] = useState('');
  const [similarityReport, setSimilarityReport] = useState<Record<string, unknown> | null>(null);
  const [variants, setVariants] = useState<Array<Record<string, unknown>>>([]);
  const [selectedVariantIds, setSelectedVariantIds] = useState<string[]>([]);
  const [prodRunId, setProdRunId] = useState<string | null>(() => viralCampaign.prodRunId || null);
  const [prodRunState, setProdRunState] = useState<string>('');
  const [selectedSourceProjectId, setSelectedSourceProjectId] = useState<string>(() => {
    const fromQuery = searchParams.get('projectId') || '';
    if (fromQuery) return fromQuery;
    if (activeProjectId && activeProjectId !== 'workspace-default') return activeProjectId;
    return viralCampaign.projectId || '';
  });
  const [boundProjectAssetCount, setBoundProjectAssetCount] = useState<number>(0);
  const [assetsRefreshing, setAssetsRefreshing] = useState<boolean>(false);
  const lastSyncedGlobalProjectRef = useRef<string>(activeProjectId || '');
  const [adaptMode, setAdaptMode] = useState<
    'structure_borrow' | 'theme_swap' | 'deep_rewrite' | 'localize' | 'multi_ref_fusion' | 'creative_upgrade'
  >('localize');
  const [adaptAudience, setAdaptAudience] = useState('18-35 短剧与影视核心观众');
  const [adaptGoal, setAdaptGoal] = useState<'completion_rate' | 'hook_3s' | 'conversion' | 'brand_story'>('completion_rate');
  const [adaptAspect, setAdaptAspect] = useState<'9:16' | '16:9' | '1:1'>('9:16');
  const [adaptSeconds, setAdaptSeconds] = useState<number>(60);
  const [adaptConstraints, setAdaptConstraints] = useState<string[]>([
    '多语种原生配音与口型同步',
    '双语硬字幕烧录',
    '文化背景与人名地名本地化',
  ]);
  const [adaptBudgetMin, setAdaptBudgetMin] = useState<number>(30);
  const [enforceHardBudget, setEnforceHardBudget] = useState<boolean>(true);
  const [adaptAlternatives, setAdaptAlternatives] = useState<Array<{ variant?: string; hook?: string }>>([]);
  const [adaptScenesDraft, setAdaptScenesDraft] = useState<Array<Record<string, unknown>>>([]);
  const [selectedHooks, setSelectedHooks] = useState<string[]>(['视觉悬念开场', '人物台词冲突']);
  const [selectedEndings, setSelectedEndings] = useState<string[]>(['留白反转', '下集预告']);
  const [selectedMatrixLangs, setSelectedMatrixLangs] = useState<string[]>([]);
  const [feedbackPlatform, setFeedbackPlatform] = useState<'TikTok' | 'Shorts' | 'Reels' | '抖音'>('TikTok');
  const [feedbackVariantId, setFeedbackVariantId] = useState<string>('v001');
  const [feedbackRetention3s, setFeedbackRetention3s] = useState<string>('');
  const [feedbackCompletion, setFeedbackCompletion] = useState<string>('');
  const [topWinningFactors, setTopWinningFactors] = useState<Array<{ factor: string; avg_views: number; count: number }>>([]);
  const [adaptBusy, setAdaptBusy] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [feedbackViews, setFeedbackViews] = useState('');
  const [feedbackReceipt, setFeedbackReceipt] = useState<string | null>(null);

  // v3.0 M4 Viral Zone controls: L1-L3 depth, goal profile, incremental deepen, foreshadow backfill, revoke auth, aux sync & series ingest
  const [breakdownProfile, setBreakdownProfile] = useState<ReferenceBreakdownProfileKey>('structure_study');
  const [viralOpsBusy, setViralOpsBusy] = useState<string | null>(null);
  const [viralOpsNotice, setViralOpsNotice] = useState<{ kind: 'ok' | 'warn' | 'err'; text: string } | null>(null);
  const [showForeshadowPanel, setShowForeshadowPanel] = useState(false);
  const [foreshadowQuery, setForeshadowQuery] = useState('');
  const [foreshadowResult, setForeshadowResult] = useState<Record<string, unknown> | null>(null);
  const [showSeriesIngestPanel, setShowSeriesIngestPanel] = useState(false);
  const [seriesIngestTitle, setSeriesIngestTitle] = useState('');
  const [seriesIngestPermission, setSeriesIngestPermission] = useState<'owned' | 'licensed'>('owned');
  const [seriesIngestUrls, setSeriesIngestUrls] = useState('');
  const [seriesIngestAssetIds, setSeriesIngestAssetIds] = useState<string[]>([]);
  const [seriesIngestAllowPlaylist, setSeriesIngestAllowPlaylist] = useState(true);
  const [seriesIngestMaxEps, setSeriesIngestMaxEps] = useState(24);
  const [seriesAggregateResult, setSeriesAggregateResult] = useState<Record<string, unknown> | null>(null);
  const [complianceBusy, setComplianceBusy] = useState(false);
  const [complianceResult, setComplianceResult] = useState<{
    role: string;
    subject: string;
    verdict: string;
    findings: Array<Record<string, string>>;
  } | null>(null);

  // Wave 4 Deep Reconstruction Brief, Anti-Reskin & Scene Rewrite / Promote state
  const [userStoryBrief, setUserStoryBrief] = useState(() => searchParams.get('brief') || '');
  const [newThemeOrProduct, setNewThemeOrProduct] = useState(() => (searchParams.get('brief') || '').slice(0, 60));
  const [newWorldSetting, setNewWorldSetting] = useState('');
  const [newCharactersHint, setNewCharactersHint] = useState('');
  const [reconstructAxes, setReconstructAxes] = useState<string[]>(() =>
    DEEP_RECONSTRUCT_AXES.map((a) => a.id),
  );
  const [autoRewriteOnReskin, setAutoRewriteOnReskin] = useState<boolean>(true);
  const [worldBible, setWorldBible] = useState<Record<string, unknown> | null>(null);
  const [reconstructionMatrix, setReconstructionMatrix] = useState<Record<string, unknown> | null>(null);
  const [adaptedCharacters, setAdaptedCharacters] = useState<Array<Record<string, unknown>>>([]);
  const [antiReskinAudit, setAntiReskinAudit] = useState<Record<string, unknown> | null>(null);
  const [autoRewritten, setAutoRewritten] = useState<boolean>(false);
  const [rewritingSceneIdx, setRewritingSceneIdx] = useState<number | null>(null);
  const [promotingMode, setPromotingMode] = useState<string | null>(null);

  // Wave 4 Element-Swap Remake state (preserve motion/camera, swap character/product/scene with consent)
  const [showElementSwapPanel, setShowElementSwapPanel] = useState(false);
  const elementSwapSectionRef = useRef<HTMLElement | null>(null);
  const [deepeningShotId, setDeepeningShotId] = useState<string | null>(null);
  const [swapTarget, setSwapTarget] = useState<'character' | 'product' | 'scene'>('character');
  const [swapTargetAssetId, setSwapTargetAssetId] = useState('');
  const [swapPrompt, setSwapPrompt] = useState('');
  const [swapAuthorized, setSwapAuthorized] = useState(false);
  const [swapConsentHolder, setSwapConsentHolder] = useState('');
  const [swapVariant, setSwapVariant] = useState<'wan_animate2' | 'wan21_scail2'>('wan_animate2');
  const [swapBusy, setSwapBusy] = useState(false);
  const [swapReceipt, setSwapReceipt] = useState<{
    job_id: string;
    state: string;
    workflow_file: string;
    consent_recorded: boolean;
    progress?: number | null;
    wait_reason?: string | null;
    error_message?: string | null;
    output_asset_id?: string | null;
    output_preview_url?: string | null;
  } | null>(null);

  const resolvedActiveGlobalId =
    activeProjectId && activeProjectId !== 'workspace-default' ? activeProjectId : '';
  const pid =
    (selectedSourceProjectId && projects.some((p) => p.id === selectedSourceProjectId)
      ? selectedSourceProjectId
      : '') ||
    (resolvedActiveGlobalId && projects.some((p) => p.id === resolvedActiveGlobalId)
      ? resolvedActiveGlobalId
      : '') ||
    selectedSourceProjectId ||
    resolvedActiveGlobalId ||
    projects[0]?.id ||
    'coast-light';
  const sourceProject = projects.find((p) => p.id === pid) || projects[0];

  const handleBindProjectChange = useCallback(
    (nextProjectId: string) => {
      if (!nextProjectId) return;
      lastSyncedGlobalProjectRef.current = nextProjectId;
      setSelectedSourceProjectId(nextProjectId);
      setViralCampaign({ projectId: nextProjectId });
      void selectProject(nextProjectId);
    },
    [selectProject, setViralCampaign],
  );

  // Sync incoming Home composer & OOUX cross-page handoff params (`refUrl`, `brief`, `assetId`, `swapPackId`, `swapTarget`, `swapAssetId`)
  useEffect(() => {
    const qRefUrl = (searchParams.get('refUrl') || '').trim();
    const qBrief = (searchParams.get('brief') || '').trim();
    const qAssetId = (searchParams.get('assetId') || '').trim();
    const qSwapPackId = (searchParams.get('swapPackId') || '').trim();
    const qSwapTarget = (searchParams.get('swapTarget') || '').trim();
    const qSwapAssetId = (searchParams.get('swapAssetId') || '').trim();
    if (qRefUrl) setRefUrl(qRefUrl);
    if (qBrief) {
      setUserStoryBrief(qBrief);
      setNewThemeOrProduct((prev) => prev || qBrief.slice(0, 60));
    }
    if (qAssetId) setSelectedRefAssetId(qAssetId);
    if (qSwapPackId || qSwapTarget || qSwapAssetId) {
      const normalizedTarget: 'character' | 'product' | 'scene' =
        qSwapTarget === 'product' || qSwapTarget === 'scene' ? qSwapTarget : 'character';
      setSwapTarget(normalizedTarget);
      if (qSwapAssetId) {
        setSwapTargetAssetId(qSwapAssetId);
      } else if (qSwapPackId) {
        const matchedPack = referencePacks.find((pk) => pk.id === qSwapPackId);
        const fallbackAid = matchedPack?.ref_asset_ids?.[0];
        if (fallbackAid) setSwapTargetAssetId(fallbackAid);
      }
      setShowElementSwapPanel(true);
      window.setTimeout(() => {
        elementSwapSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 120);
    }
  }, [searchParams, referencePacks]);

  // Sync global activeProjectId -> selectedSourceProjectId so jumping from any specific project into /viral?view=shorts|breakdown|adapt never silently falls back to projects[0]
  useEffect(() => {
    const queryPid = searchParams.get('projectId');
    if (queryPid && queryPid !== selectedSourceProjectId) {
      setSelectedSourceProjectId(queryPid);
      if (queryPid !== activeProjectId) {
        void selectProject(queryPid);
      }
      return;
    }
    if (resolvedActiveGlobalId) {
      const globalChanged = resolvedActiveGlobalId !== lastSyncedGlobalProjectRef.current;
      const currentMissingOrPlaceholder =
        !selectedSourceProjectId ||
        selectedSourceProjectId === 'workspace-default' ||
        (projects.length > 0 && !projects.some((p) => p.id === selectedSourceProjectId));
      if (globalChanged || currentMissingOrPlaceholder) {
        lastSyncedGlobalProjectRef.current = resolvedActiveGlobalId;
        if (selectedSourceProjectId !== resolvedActiveGlobalId) {
          setSelectedSourceProjectId(resolvedActiveGlobalId);
        }
      }
    } else if (viralCampaign.projectId && !selectedSourceProjectId) {
      setSelectedSourceProjectId(viralCampaign.projectId);
    }
    if (viralCampaign.targetMarket && viralCampaign.targetMarket !== targetMarket) {
      setTargetMarket(viralCampaign.targetMarket);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, resolvedActiveGlobalId, projects, searchParams, viralCampaign.projectId, viralCampaign.targetMarket]);

  // Persist active viral campaign across tab switches & cross-page jumps
  useEffect(() => {
    setViralCampaign({
      refId: refId || '',
      recipeId: recipeId || '',
      adaptationId: adaptationId || '',
      prodRunId: prodRunId || '',
      projectId: pid || '',
      targetMarket,
      targetLang,
    });
  }, [refId, recipeId, adaptationId, prodRunId, pid, targetMarket, targetLang, setViralCampaign]);

  // Hydrate persisted viralCampaign.adaptationId from server on mount/refresh
  useEffect(() => {
    if (!backendOnline || !adaptationId || adaptedScript) return;
    let alive = true;
    narralumeApi
      .getAdaptation(adaptationId)
      .then((raw) => {
        if (!alive || !raw || typeof raw !== 'object') return;
        const rec = raw as Record<string, unknown>;
        const scObj = (rec.script as Record<string, unknown> | undefined) || undefined;
        if (typeof rec.revision === 'number') setAdpRevision(rec.revision);
        if (typeof rec.QA_state === 'string' || typeof rec.qa_state === 'string') {
          setAdpQaState(String(rec.QA_state || rec.qa_state || ''));
        }
        if (scObj) {
          setAdaptedScript(scObj);
          setEditLogline(String(scObj.logline || ''));
          if (Array.isArray(scObj.scenes)) {
            setAdaptScenesDraft(scObj.scenes as Array<Record<string, unknown>>);
          }
        }
        if (Array.isArray(rec.alternatives)) {
          setAdaptAlternatives(rec.alternatives as Array<{ variant?: string; hook?: string }>);
        }
        if (rec.originality_similarity && typeof rec.originality_similarity === 'object') {
          setSimilarityReport(rec.originality_similarity as Record<string, unknown>);
        }
        const wb = (rec.world_bible || scObj?.world_bible) as Record<string, unknown> | undefined;
        if (wb) setWorldBible(wb);
        const rm = (rec.reconstruction_matrix || scObj?.reconstruction_matrix) as Record<string, unknown> | undefined;
        if (rm) setReconstructionMatrix(rm);
        const chars = Array.isArray(rec.characters)
          ? rec.characters
          : Array.isArray(scObj?.characters)
            ? (scObj.characters as Array<Record<string, unknown>>)
            : null;
        if (chars) setAdaptedCharacters(chars as Array<Record<string, unknown>>);
        if (rec.anti_reskin_audit && typeof rec.anti_reskin_audit === 'object') {
          setAntiReskinAudit(rec.anti_reskin_audit as Record<string, unknown>);
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [backendOnline, adaptationId, adaptedScript]);

  // Lightweight polling for Element-Swap Remake job so UI never freezes on stale `queued` state
  useEffect(() => {
    if (!backendOnline || !swapReceipt?.job_id) return;
    const stateLow = String(swapReceipt.state || '').toLowerCase();
    if (!SWAP_JOB_ACTIVE_STATES.has(stateLow)) return;
    let cancelled = false;
    const pollOnce = async () => {
      try {
        const job = await pollJobById(swapReceipt.job_id);
        if (cancelled || !job) return;
        const nextState = String(job.state || swapReceipt.state || 'queued');
        const nextWait = typeof job.wait_reason === 'string' && job.wait_reason.trim() ? job.wait_reason.trim() : null;
        const outputsArr = Array.isArray(job.outputs) ? job.outputs : [];
        const outputsObj = (job.outputs && typeof job.outputs === 'object' && !Array.isArray(job.outputs)
          ? job.outputs
          : {}) as Record<string, unknown>;
        const events = Array.isArray(job.events) ? (job.events as Array<Record<string, unknown>>) : [];
        const lastEvt = events.length > 0 ? events[events.length - 1] : null;
        const rawErr =
          nextWait ||
          String(
            outputsObj.error ||
              outputsObj.detail ||
              outputsObj.message ||
              lastEvt?.error ||
              lastEvt?.detail ||
              lastEvt?.message ||
              '',
          ).trim() ||
          null;
        const firstArrOut = outputsArr[0];
        const arrAssetId =
          typeof firstArrOut === 'string' && firstArrOut.trim()
            ? firstArrOut.trim()
            : firstArrOut && typeof firstArrOut === 'object'
              ? String((firstArrOut as Record<string, unknown>).asset_id || (firstArrOut as Record<string, unknown>).id || '').trim() || null
              : null;
        const outAssetId =
          arrAssetId ||
          (typeof outputsObj.asset_id === 'string' && outputsObj.asset_id.trim() ? outputsObj.asset_id.trim() : null) ||
          (typeof outputsObj.output_asset_id === 'string' && outputsObj.output_asset_id.trim() ? outputsObj.output_asset_id.trim() : null) ||
          (typeof job.output_asset_id === 'string' && job.output_asset_id.trim() ? job.output_asset_id.trim() : null);
        const outPreview =
          (typeof outputsObj.preview_url === 'string' && outputsObj.preview_url.trim() ? outputsObj.preview_url.trim() : null) ||
          (outAssetId ? `/api/v1/assets/${encodeURIComponent(outAssetId)}/content` : null);
        const prog = typeof job.progress === 'number' ? job.progress : null;
        setSwapReceipt((prev) =>
          prev && prev.job_id === swapReceipt.job_id
            ? {
                ...prev,
                state: nextState,
                progress: prog,
                wait_reason: nextWait,
                error_message: rawErr,
                output_asset_id: outAssetId,
                output_preview_url: outPreview,
              }
            : prev,
        );
      } catch {
        // non-fatal polling miss, next tick retries
      }
    };
    const immediateTimer = window.setTimeout(() => void pollOnce(), 900);
    const interval = window.setInterval(() => void pollOnce(), 2500);
    return () => {
      cancelled = true;
      window.clearTimeout(immediateTimer);
      window.clearInterval(interval);
    };
  }, [backendOnline, swapReceipt?.job_id, swapReceipt?.state]);

  useEffect(() => {
    const qAsset = searchParams.get('assetId');
    if (qAsset) {
      setSelectedRefAssetId(qAsset);
      setRefKeyframeUrl(`/api/v1/assets/${qAsset}/content`);
    }
  }, [searchParams]);

  // Ensure bound project's assets & reference packs load immediately (bound project assets prioritized first)
  useEffect(() => {
    if (isLegacyViralRedirect || !backendOnline) return;
    let cancelled = false;
    setAssetsRefreshing(true);
    const hasSpecificPid = Boolean(pid && pid !== 'workspace-default' && pid !== 'coast-light');
    Promise.all([
      hasSpecificPid
        ? narralumeApi.listAssets(pid).catch(() => ({ items: [] as Array<Record<string, unknown>> }))
        : Promise.resolve({ items: [] as Array<Record<string, unknown>> }),
      narralumeApi.listAssets(),
    ])
      .then(([projRes, allRes]) => {
        if (cancelled) return;
        const projItems = (projRes.items || []) as Array<Record<string, unknown>>;
        const allItems = (allRes.items || []) as Array<Record<string, unknown>>;
        setBoundProjectAssetCount(projItems.length);
        const seen = new Set<string>();
        const merged: Array<Record<string, unknown>> = [];
        for (const item of [...projItems, ...allItems]) {
          const aid = String(item.id || '');
          if (aid && !seen.has(aid)) {
            seen.add(aid);
            merged.push(item);
          }
        }
        setUploadedAssets(merged);
        setLibraryAssets(merged as unknown as LibraryAsset[]);
      })
      .catch((err) => {
        if (!cancelled) setToast(`加载素材清单失败：${formatApiError(err)}`, 'warning');
      })
      .finally(() => {
        if (!cancelled) setAssetsRefreshing(false);
      });
    narralumeApi
      .listReferencePacks(pid)
      .then((res) => {
        if (cancelled) return;
        const packs = (res.items || []).map((x) => ({
          id: String(x.id || ''),
          name: String(x.name || '未命名参考包'),
          pack_type: String(x.pack_type || 'character'),
          ref_asset_ids: Array.isArray(x.ref_asset_ids) ? (x.ref_asset_ids as string[]) : [],
        }));
        setReferencePacks(packs);
      })
      .catch((err) => {
        if (!cancelled) setToast(`加载参考资产包失败：${formatApiError(err)}`, 'warning');
      });
    return () => {
      cancelled = true;
    };
  }, [isLegacyViralRedirect, backendOnline, pid, setToast]);

  // P1-9: Hydrate full reference analysis (shots / media_observed / video_md / revision) from backend
  const hydrateReferenceAnalysis = useCallback(
    async (targetRefId: string) => {
      if (!backendOnline || !targetRefId) return;
      try {
        const full = await narralumeApi.getReferenceAnalysis(targetRefId);
        if (full && typeof full === 'object') {
          setAnalysisData(full);
          if (typeof full.video_md === 'string') setVideoMd(full.video_md);
          if (typeof full.revision === 'number') setRefRevision(full.revision);
          const shotsArr = Array.isArray(full.shots)
            ? (full.shots as Array<{ keyframe_asset_ids?: string[] }>)
            : [];
          const kfId = shotsArr[0]?.keyframe_asset_ids?.[0];
          if (kfId) setRefKeyframeUrl(`/api/v1/assets/${kfId}/content`);
        }
      } catch {
        // reference may not have completed analysis yet
      }
    },
    [backendOnline],
  );

  useEffect(() => {
    if (isLegacyViralRedirect) return;
    if (refId && !analysisData && backendOnline) {
      void hydrateReferenceAnalysis(refId);
    }
  }, [isLegacyViralRedirect, refId, analysisData, backendOnline, hydrateReferenceAnalysis]);

  // Auto-load existing real trend candidates, cohorts, collector presets & deep cross-platform analytics
  useEffect(() => {
    if (isLegacyViralRedirect || !backendOnline || tab !== 'radar') return;
    let cancelled = false;
    void Promise.allSettled([
      narralumeApi.listTrendCandidates(targetMarket, { sort: trendSort, date_range: trendRange || undefined }),
      narralumeApi.getTrendCohorts(targetMarket),
      narralumeApi.getTrendAnalytics('views'),
      narralumeApi.getTrendCollectorOptions(),
    ]).then(([listRes, cohortsRes, analyticsRes, optsRes]) => {
      if (cancelled) return;
      if (listRes.status === 'fulfilled') {
        setCandidates(((listRes.value as Record<string, unknown>)?.items as Array<Record<string, unknown>>) || []);
      }
      if (cohortsRes.status === 'fulfilled' && cohortsRes.value) setCohortSummary(cohortsRes.value);
      if (analyticsRes.status === 'fulfilled' && analyticsRes.value) setTrendAnalytics(analyticsRes.value);
      if (optsRes.status === 'fulfilled' && optsRes.value && Array.isArray(optsRes.value.niches) && optsRes.value.niches.length > 0) {
        setCollectorNiches(optsRes.value.niches);
      }
      const failed = [listRes, cohortsRes, analyticsRes, optsRes].filter(
        (r): r is PromiseRejectedResult => r.status === 'rejected',
      );
      if (failed.length > 0) {
        setToast(`热点雷达部分数据加载失败：${formatApiError(failed[0].reason)}`, 'warning');
      }
    });
    return () => {
      cancelled = true;
    };
  }, [backendOnline, isLegacyViralRedirect, tab, targetMarket, trendSort, trendRange, setToast]);

  const buildCollectOptions = (previewOnly: boolean) => {
    const durMap: Record<'any' | 'short' | 'drama' | 'mid', { min: number; max: number }> = {
      any: { min: 0, max: 0 },
      short: { min: 0, max: 65 },
      drama: { min: 60, max: 360 },
      mid: { min: 300, max: 1500 },
    };
    const d = durMap[collectDurationBand];
    const customExcl = collectExcludeCustom
      .split(/[,，;；\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const activePlats = collectIncludeNews
      ? Array.from(new Set([...collectPlatforms, 'GoogleTrends']))
      : collectPlatforms.filter((p) => p !== 'GoogleTrends');
    return {
      niche: collectNiche,
      keywords: collectKeywords.trim(),
      platforms: activePlats,
      include_news_search: collectIncludeNews,
      min_views: collectMinViews,
      min_duration_s: d.min,
      max_duration_s: d.max,
      exclude_keywords: customExcl,
      exclude_noise: collectExcludeNoise,
      preview_only: previewOnly,
    };
  };

  const handleCollectLiveTrends = async (previewOnly = false) => {
    if (!backendOnline) {
      setToast('请先启动主控端服务后再进行定向采集');
      return;
    }
    if (radarBusy) return;
    if (collectPlatforms.length === 0 && !collectIncludeNews) {
      setToast('请至少勾选一个采集平台（例如 YouTube 爆款视频 或 B站影视榜）');
      return;
    }
    setRadarBusy(true);
    try {
      const opts = buildCollectOptions(previewOnly);
      const res = await narralumeApi.collectLiveTrends(targetMarket, 16, opts);
      const droppedTotal = Number(res.filtered_out_count || 0);
      const noiseDropped = Number((res.dropped_summary || {}).noise || 0);
      setLastFilterReport({ kept: res.collected_count, dropped: droppedTotal, noiseDropped });

      if (previewOnly) {
        const rows = (res.preview_rows || []) as Array<Record<string, unknown>>;
        setPreviewRows(rows);
        setPreviewSelectedIdx(rows.map((_, i) => i));
        setToast(
          rows.length > 0
            ? `已筛出 ${rows.length} 条精准视频候选（已过滤 ${droppedTotal} 条），请勾选收录`
            : `按当前严格条件暂未匹配到视频（已过滤 ${droppedTotal} 条），可放宽播放量或时长门槛重试`,
        );
        return;
      }

      setPreviewRows([]);
      setPreviewSelectedIdx([]);
      const [list, cohorts, analyticsRes] = await Promise.all([
        narralumeApi.listTrendCandidates(targetMarket, { sort: trendSort, date_range: trendRange || undefined }),
        narralumeApi.getTrendCohorts(targetMarket),
        narralumeApi.getTrendAnalytics('views').catch((aErr) => {
          setToast(`热点列表已更新，但多平台趋势摘要刷新失败：${formatApiError(aErr)}`, 'warning');
          return null;
        }),
      ]);
      setCandidates((list.items as Array<Record<string, unknown>>) || []);
      setCohortSummary(cohorts);
      if (analyticsRes) setTrendAnalytics(analyticsRes);
      setToast(
        `精准采集完成：已收录 ${res.collected_count} 条影视/短剧爆款` +
          (droppedTotal > 0 ? `（已自动屏蔽 ${droppedTotal} 条无关新闻与不达标项）` : ''),
      );
    } catch (err) {
      setToast(`定向采集提示：${formatApiError(err)}`);
    } finally {
      setRadarBusy(false);
    }
  };

  const handleCommitSelectedPreview = async () => {
    if (!backendOnline || previewSelectedIdx.length === 0) return;
    setRadarBusy(true);
    try {
      const picked = previewSelectedIdx.map((idx) => previewRows[idx]).filter(Boolean);
      const imp = (await narralumeApi.importTrends({
        source_id: `curated_preview:${collectNiche}`,
        market: targetMarket,
        rows: picked,
      })) as { import_id: string };
      await narralumeApi.commitTrendImport(imp.import_id);
      const [list, cohorts, analyticsRes] = await Promise.all([
        narralumeApi.listTrendCandidates(targetMarket, { sort: trendSort, date_range: trendRange || undefined }),
        narralumeApi.getTrendCohorts(targetMarket),
        narralumeApi.getTrendAnalytics('views').catch((aErr) => {
          setToast(`热点列表已更新，但多平台趋势摘要刷新失败：${formatApiError(aErr)}`, 'warning');
          return null;
        }),
      ]);
      setCandidates((list.items as Array<Record<string, unknown>>) || []);
      setCohortSummary(cohorts);
      if (analyticsRes) setTrendAnalytics(analyticsRes);
      setPreviewRows([]);
      setPreviewSelectedIdx([]);
      setToast(`已精准收录你勾选的 ${picked.length} 条爆款样本到雷达库`);
    } catch (err) {
      setToast(`收录勾选样本失败：${formatApiError(err)}`);
    } finally {
      setRadarBusy(false);
    }
  };

  const handleCleanupHistoricalNoise = async () => {
    if (!backendOnline || radarBusy) return;
    setRadarBusy(true);
    try {
      const customExcl = collectExcludeCustom
        .split(/[,，;；\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await narralumeApi.cleanupTrendNoise({
        market: targetMarket,
        extra_exclude_keywords: customExcl,
        remove_google_news: true,
      });
      const [list, cohorts] = await Promise.all([
        narralumeApi.listTrendCandidates(targetMarket, { sort: trendSort, date_range: trendRange || undefined }),
        narralumeApi.getTrendCohorts(targetMarket),
      ]);
      setCandidates((list.items as Array<Record<string, unknown>>) || []);
      setCohortSummary(cohorts);
      setToast(
        res.cleaned_count > 0
          ? `已一键清理 ${res.cleaned_count} 条无关新闻/体育政治历史条目`
          : '当前地区雷达库已非常干净，未发现无关新闻噪声',
      );
    } catch (err) {
      setToast(`清理无关条目失败：${formatApiError(err)}`);
    } finally {
      setRadarBusy(false);
    }
  };

  const handleCreateProjectFromTrend = async (cand: Record<string, unknown>) => {
    const title = String(cand.title || '热点灵感短片');
    const prov = (cand.provenance as Record<string, unknown> | undefined) || {};
    const summary = String(prov.summary || '').trim();
    const prompt = summary
      ? `基于热点主题《${title}》进行原创影视短片创作。参考背景：${summary}`
      : `基于热点主题《${title}》打造高完播率原创短片，突出前 3 秒视觉悬念与人物冲突`;
    try {
      const created = await createProjectFromPrompt(prompt, 'guided');
      setToast(`已用热点《${title.slice(0, 18)}》立项，正在进入引导制片`, 'success');
      navigate(`/projects/${created.id}/guided`);
    } catch (err) {
      setToast(`热点立项失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleRunAiComplianceVerify = async () => {
    if (!backendOnline) {
      setToast('请先启动主控服务后再执行 AI 合规深度复审', 'warning');
      return;
    }
    setComplianceBusy(true);
    try {
      const res = await narralumeApi.verifyCognition(pid, 'adaptation', {
        project_title: sourceProject?.title || '',
        target_market: targetMarket,
        target_language: targetLang,
        adapt_mode: adaptMode,
        logline: editLogline || String((adaptedScript as Record<string, unknown> | null)?.logline || ''),
        scenes: adaptScenesDraft,
        originality_similarity: similarityReport || {},
      });
      setComplianceResult(res);
      const vUpper = String(res.verdict || '').toUpperCase();
      setToast(
        vUpper === 'PASS'
          ? 'AI 合规深度复审通过：叙事原创度与平台合规未见红线风险'
          : vUpper === 'BLOCK'
            ? 'AI 合规深度复审拦截：存在高风险项，请先修改再投产'
            : vUpper === 'DEFERRED_NO_LIVE_AI'
              ? '基础规则合规检查已通过；接入在线 AI 大脑后可解锁深度语义复审'
              : 'AI 合规深度复审完成，请查看下方风险提示项',
        vUpper === 'BLOCK' ? 'error' : vUpper === 'PASS' ? 'success' : 'warning',
      );
    } catch (err) {
      setToast(`AI 合规深度复审失败：${formatApiError(err)}`, 'error');
    } finally {
      setComplianceBusy(false);
    }
  };

  const handleSendTrendToBreakdown = (cand: Record<string, unknown>) => {
    const prov = (cand.provenance as Record<string, unknown> | undefined) || {};
    const url = String(prov.source_receipt || '').trim();
    if (url) {
      setRefUrl(url);
      setSelectedRefAssetId('');
      setRefKeyframeUrl(null);
    }
    setTab('breakdown');
    setToast('已将热点原片链接带入逐镜拆解工作台');
  };

  const handleImportTrend = async () => {
    const parsedTrendViews = trendViews.trim() !== '' && !Number.isNaN(Number(trendViews)) ? Number(trendViews) : undefined;
    const row = {
      platform: 'YouTube/Shorts',
      source_receipt: `authorized_import_${Date.now()}`,
      title: trendTitle.trim() || '3秒悬念开场短剧结构样本',
      market: targetMarket,
      language: targetLang,
      category: 'short_drama',
      metrics: parsedTrendViews !== undefined ? { views: parsedTrendViews } : {},
    };
    if (backendOnline) {
      try {
        const imp = (await narralumeApi.importTrends({ source_id: 'creator_authorized_csv', market: targetMarket, rows: [row] })) as { import_id: string };
        await narralumeApi.commitTrendImport(imp.import_id);
        const [list, cohorts] = await Promise.all([
          narralumeApi.listTrendCandidates(targetMarket, { sort: trendSort, date_range: trendRange || undefined }),
          narralumeApi.getTrendCohorts(targetMarket),
        ]);
        setCandidates((list.items as Array<Record<string, unknown>>) || []);
        setCohortSummary(cohorts);
        setTrendTitle('');
        setToast('已导入趋势样本并完成同题材组爆款统计');
        return;
      } catch (err) {
        setToast(`导入趋势样本失败：${formatApiError(err)}`);
        return;
      }
    }
    setCandidates((prev) => [{ id: `tr-${Date.now()}`, ...row }, ...prev]);
    setTrendTitle('');
    setToast('已记录授权导入样本（未知字段严格保持为空）');
  };

  const handleBulkImportTrendsFile = async (file: File) => {
    try {
      const txt = await file.text();
      const rows: Array<Record<string, unknown>> = [];
      if (file.name.toLowerCase().endsWith('.json')) {
        const parsed = JSON.parse(txt);
        const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.items) ? parsed.items : [];
        for (const it of arr) {
          if (it && typeof it === 'object') {
            rows.push({
              platform: String(it.platform || 'ExportImport'),
              source_receipt: String(it.source_receipt || it.url || `file_import_${file.name}_${Date.now()}`),
              title: String(it.title || it.desc || '导入热点样本').slice(0, 240),
              market: String(it.market || targetMarket),
              language: String(it.language || targetLang),
              category: String(it.category || 'short_drama'),
              metrics: typeof it.metrics === 'object' && it.metrics ? it.metrics : { views: Number(it.views || 0) || null, likes: Number(it.likes || 0) || null },
            });
          }
        }
      } else {
        const lines = txt.split(/\r?\n/).filter((l) => l.trim());
        const headers = (lines[0] || '').split(',').map((h) => h.trim().toLowerCase());
        for (const line of lines.slice(1, 201)) {
          const cols = line.split(',').map((c) => c.trim().replace(/^"|"$/g, ''));
          const rec: Record<string, string> = {};
          headers.forEach((h, i) => { rec[h] = cols[i] || ''; });
          const title = rec.title || rec['标题'] || cols[0] || '';
          if (!title) continue;
          rows.push({
            platform: rec.platform || rec['平台'] || 'CSVImport',
            source_receipt: rec.url || rec.source_receipt || rec['链接'] || `csv_${file.name}_${Date.now()}`,
            title: title.slice(0, 240),
            market: rec.market || targetMarket,
            language: rec.language || targetLang,
            category: rec.category || 'short_drama',
            metrics: { views: Number(rec.views || rec['播放量'] || 0) || null, likes: Number(rec.likes || rec['点赞数'] || 0) || null },
          });
        }
      }
      if (!rows.length) {
        setToast('未从文件中解析出有效热点行（支持 CSV/JSON 含 title/platform/views/url 列）');
        return;
      }
      const imp = (await narralumeApi.importTrends({ source_id: `file_import:${file.name}`, market: targetMarket, rows })) as { import_id: string };
      await narralumeApi.commitTrendImport(imp.import_id);
      const [list, cohorts, analyticsRes] = await Promise.all([
        narralumeApi.listTrendCandidates(targetMarket, { sort: trendSort, date_range: trendRange || undefined }),
        narralumeApi.getTrendCohorts(targetMarket),
        narralumeApi.getTrendAnalytics('views').catch((aErr) => {
          setToast(`热点列表已更新，但多平台趋势摘要刷新失败：${formatApiError(aErr)}`, 'warning');
          return null;
        }),
      ]);
      setCandidates((list.items as Array<Record<string, unknown>>) || []);
      setCohortSummary(cohorts);
      if (analyticsRes) setTrendAnalytics(analyticsRes);
      setToast(`已批量导入 ${rows.length} 条平台数据并完成同题材组校准`);
    } catch (err) {
      setToast(`批量导入解析失败：${formatApiError(err)}`);
    }
  };

  const handleAnalyzeReference = async () => {
    const pickedVideo = selectedRefAssetId
      ? uploadedAssets.find((u) => String(u.id) === selectedRefAssetId)
      : undefined;
    if (!refUrl.trim() && !pickedVideo) {
      setToast('请先点选或上传一段参考视频，或粘贴视频链接后再开始逐镜拆解');
      return;
    }
    if (backendOnline) {
      setBreakdownBusy(true);
      try {
        const meta: Record<string, unknown> = pickedVideo
          ? { asset_id: String(pickedVideo.id), title: String(pickedVideo.original_name || 'uploaded_ref'), url: refUrl.trim() || undefined }
          : { url: refUrl.trim(), auto_download: autoDownloadUrl && refPermission !== 'public_reference_abstract_only' };
        const ref = await narralumeApi.createReference({
          project_id: pid,
          permission: pickedVideo ? 'owned' : refPermission,
          source_asset_id_or_metadata: meta,
        });
        const reqTracks =
          breakdownProfile === 'pure_dubbing_localize'
            ? ['audio', 'asr', 'ocr']
            : ['shots', 'audio', 'semantics', 'asr', 'ocr'];
        const anl = (await narralumeApi.analyzeReference(ref.reference_id, reqTracks, {
          goal_profile: breakdownProfile,
        })) as {
          video_md?: string;
          staged_results?: Record<string, unknown>;
          aux_jobs?: Record<string, string>;
          analysis_coverage?: AnalysisCoverageReport;
        };
        // P1-10 & P1-8: Commit refId / analyzedRefIds / refRevision ONLY after analyzeReference succeeds
        const nextAnalyzed = Array.from(new Set([...analyzedRefIds, ref.reference_id]));
        setRefId(ref.reference_id);
        setAnalyzedRefIds(nextAnalyzed);
        if (ref.source_asset_id) {
          setSelectedRefAssetId(ref.source_asset_id);
        }
        setVideoMd(anl.video_md || '');
        const staged: Record<string, unknown> | null = anl.staged_results
          ? {
              ...anl.staged_results,
              ...(anl.analysis_coverage ? { analysis_coverage: anl.analysis_coverage } : {}),
            }
          : null;
        setRefRevision(typeof staged?.revision === 'number' ? staged.revision : 1);
        setAnalysisData(staged);
        const shotsArr = Array.isArray(staged?.shots) ? (staged.shots as Array<{ keyframe_asset_ids?: string[] }>) : [];
        const kfId = shotsArr[0]?.keyframe_asset_ids?.[0];
        if (kfId) setRefKeyframeUrl(`/api/v1/assets/${kfId}/content`);
        else if (ref.source_asset_id) setRefKeyframeUrl(`/api/v1/assets/${ref.source_asset_id}/content`);
        else if (pickedVideo) setRefKeyframeUrl(`/api/v1/assets/${String(pickedVideo.id)}/content`);
        const pendingAux = Object.keys(anl.aux_jobs || {});
        const rec = await narralumeApi.createRecipe(pid, nextAnalyzed);
        setRecipeId(rec.recipe_id);
        setRecipeTraits(rec.traits || []);
        setRecipeConflicts(rec.conflicts || []);
        setToast(
          ref.download_notice
            ? `已提炼骨架配方（链接下载提示：${ref.download_notice}）`
            : pendingAux.length > 0
              ? `已完成逐镜拆解（共 ${shotsArr.length} 镜）并生成初版配方；${pendingAux.join('/')} 正在辅助机异步提取中，完成后点击改编将自动读取最新对白与字幕`
              : nextAnalyzed.length > 1
                ? `已融合 ${nextAnalyzed.length} 条参考视频结构并生成原创创作配方`
                : `已完成逐镜拆解（共 ${shotsArr.length} 镜）并提炼出原创节奏配方`,
        );
        return;
      } catch (err) {
        setToast(`参考拆解提示：${formatApiError(err)}`);
        return;
      } finally {
        setBreakdownBusy(false);
      }
    }
    setRecipeId(`rec-${Date.now().toString(36)}`);
    setVideoMd(
      `# 原创叙事结构拆解\n- 镜 01 (00:00–00:03)：强悬念冷调开场建立冲突\n- 镜 02 (00:03–00:09)：中景动态跟拍推进人物目标\n- 镜 03 (00:09–00:14)：特写情绪定格与声画留白`,
    );
    setToast('已生成原创叙事配方');
  };

  const handleRefShotCommand = async (cmd: 'split' | 'merge' | 'annotate', payload: Record<string, unknown>) => {
    if (!refId || !backendOnline) return;
    try {
      const res = await narralumeApi.referenceAnalysisCommand(refId, cmd, refRevision, payload);
      setRefRevision(res.revision);
      if (res.analysis) setAnalysisData(res.analysis);
      const rec = await narralumeApi.createRecipe(pid, analyzedRefIds.length ? analyzedRefIds : [refId]);
      setRecipeId(rec.recipe_id);
      setRecipeTraits(rec.traits || []);
      setRecipeConflicts(rec.conflicts || []);
      setToast(
        cmd === 'split'
          ? `已拆分指定镜头边界并更新配方（v${res.revision}）`
          : cmd === 'merge'
            ? `已合并相邻镜头并更新配方（v${res.revision}）`
            : `已更新镜头节拍标签（v${res.revision}）`,
      );
    } catch (err) {
      setToast(`镜头微调提示：${formatApiError(err)}`);
    }
  };

  const handleFuseReferences = async () => {
    if (analyzedRefIds.length < 2 || !backendOnline) return;
    try {
      const rec = await narralumeApi.createRecipe(pid, analyzedRefIds);
      setRecipeId(rec.recipe_id);
      setRecipeTraits(rec.traits || []);
      setRecipeConflicts(rec.conflicts || []);
      setAdaptMode('multi_ref_fusion');
      setToast(`已融合 ${analyzedRefIds.length} 条参考视频结构并切换至多参考融合模式`);
    } catch (err) {
      setToast(`多参考融合失败：${formatApiError(err)}`);
    }
  };

  // Resolve current playhead shot_id for incremental L3 deepening
  const analyzedShotsList = Array.isArray(analysisData?.shots)
    ? (analysisData.shots as Array<{ shot_id?: string; start_tick?: number; end_tick?: number }>)
    : [];
  const activePlayheadShot =
    analyzedShotsList.find(
      (s) => syncFrame >= Number(s.start_tick || 0) && syncFrame <= Number(s.end_tick || 0),
    ) || analyzedShotsList[0];

  const coverageInfo = (() => {
    if (!analysisData) {
      return {
        tier: 'UNANALYZED',
        label: '尚未拆解',
        reaExecuted: false,
        vlmSummary: '',
        detail: '选择拆解目标并执行拆解后显示真实镜头解析覆盖度',
      };
    }
    const rawCov = analysisData.analysis_coverage as AnalysisCoverageReport | string | undefined;
    const covObj = rawCov && typeof rawCov === 'object' ? rawCov : null;
    const covStr = typeof rawCov === 'string' ? rawCov : String(covObj?.coverage_level || '');
    const mediaObs = Boolean(analysisData.media_observed);
    const reaExec = Boolean(
      analysisData.rea_video_executed || analysisData.visual_prescan_executed || covObj?.l2_visual_prescan_complete,
    );
    const semStatus = String(analysisData.semantics_status || '');
    const vlmAnalyzedCount = covObj?.vlm_analyzed_shot_ids?.length ?? 0;
    const totalCovShots = covObj?.total_shots ?? analyzedShotsList.length;
    const vlmSummary =
      covObj && totalCovShots > 0
        ? `已深析 ${vlmAnalyzedCount}/${totalCovShots} 镜`
        : '';
    if (!mediaObs) {
      return {
        tier: 'ABSTRACT',
        label: '抽象骨架（无本地视频）',
        reaExecuted: reaExec,
        vlmSummary: '',
        detail: '未观测本地视频帧，严禁伪造实测切镜',
      };
    }
    if (covStr === 'L3_full_shot_deep' || covStr.toUpperCase().startsWith('L3') || semStatus === 'COMPLETE') {
      return {
        tier: 'L3',
        label: `全镜深度语义${vlmSummary ? ` · ${vlmSummary}` : ''}`,
        reaExecuted: reaExec,
        vlmSummary,
        detail: `全镜深度语义分析已完成 · 已实测 ${totalCovShots} 镜`,
      };
    }
    if (covStr === 'L2_dubbing_audio_only') {
      return {
        tier: 'L2',
        label: '纯译制音画与字幕模式',
        reaExecuted: reaExec,
        vlmSummary,
        detail: '聚焦对白转写、画面字幕识别与口型节拍，已按配置跳过视觉重制语义',
      };
    }
    if (covStr.toUpperCase().startsWith('L2') || reaExec || semStatus === 'PARTIAL') {
      return {
        tier: 'L2',
        label: `关键镜节奏拆解${vlmSummary ? ` · ${vlmSummary}` : ''}`,
        reaExecuted: reaExec,
        vlmSummary,
        detail: `已实测 ${totalCovShots} 镜${reaExec ? ' · 智能视觉预检已完成' : ''}，可随时对当前镜头执行深度语义深化`,
      };
    }
    return {
      tier: 'L1',
      label: `基础切镜与音画 (${totalCovShots} 镜)`,
      reaExecuted: reaExec,
      vlmSummary,
      detail: `已完成本地结构切镜与音画基础分析（共 ${totalCovShots} 镜）`,
    };
  })();

  const handleDeepenCurrentShotL3 = async (overrideShotId?: string) => {
    if (!refId || !backendOnline) {
      setToast('请先完成至少一次参考视频拆解后再执行当前镜头深度深化', 'warning');
      return;
    }
    const targetShotId = overrideShotId || (activePlayheadShot?.shot_id ? String(activePlayheadShot.shot_id) : '');
    setViralOpsBusy('deepen');
    setDeepeningShotId(targetShotId || 'current');
    setViralOpsNotice(null);
    try {
      const targetShotIds = targetShotId ? [targetShotId] : [];
      const res = await narralumeApi.deepenReferenceShots(refId, {
        shot_ids: targetShotIds,
        goal_profile: breakdownProfile,
        run_visual_prescan: breakdownProfile !== 'pure_dubbing_localize',
        only_unindexed: false,
      });
      if (typeof res.revision === 'number') setRefRevision(res.revision);
      const updated = (res.staged_results || res.analysis) as Record<string, unknown> | undefined;
      if (updated && typeof updated === 'object') {
        setAnalysisData({
          ...updated,
          ...(res.analysis_coverage ? { analysis_coverage: res.analysis_coverage } : {}),
        });
      } else {
        if (res.analysis_coverage) {
          setAnalysisData((prev) => ({
            ...(prev || {}),
            analysis_coverage: res.analysis_coverage,
            visual_prescan_executed: Boolean(res.visual_prescan_executed ?? prev?.visual_prescan_executed),
          }));
        }
        await hydrateReferenceAnalysis(refId);
      }
      const newly = Array.isArray(res.newly_analyzed_shot_ids) ? (res.newly_analyzed_shot_ids as string[]) : [];
      const failedB = Array.isArray(res.failed_batches) ? res.failed_batches.length : 0;
      const msg =
        newly.length > 0
          ? `镜头深度语义深化完成：新增深析镜头 ${newly.join(', ')}（保留原有切镜结果）`
          : failedB > 0
            ? `镜头深度语义分析未获得在线视觉 AI 响应（失败批次 ${failedB}），请先在「设置 → AI 大脑」连接视觉模型`
            : `已刷新目标镜头 ${targetShotIds.join(', ') || '当前片段'} 的深度语义覆盖状态`;
      setViralOpsNotice({ kind: failedB > 0 && newly.length === 0 ? 'warn' : 'ok', text: msg });
      setToast(msg, failedB > 0 && newly.length === 0 ? 'warning' : 'success');
    } catch (err) {
      const m = formatApiError(err);
      setViralOpsNotice({ kind: 'err', text: `镜头深度深化失败：${m}` });
      setToast(`镜头深度深化失败：${m}`, 'error');
    } finally {
      setViralOpsBusy(null);
      setDeepeningShotId(null);
    }
  };

  const handleElementSwapForShot = (
    shotIndex: number,
    shot: { shot_id: string; start_tick: number; end_tick: number; role?: string; note?: string },
  ) => {
    setSyncFrame(Number(shot.start_tick || 0));
    setShowElementSwapPanel(true);
    setSwapPrompt((prev) =>
      prev.trim()
        ? prev
        : `针对第 ${shotIndex + 1} 镜（${shot.shot_id}）完整保留原片动作与运镜节奏，自然替换目标主体并匹配场景光影`,
    );
    window.setTimeout(() => {
      elementSwapSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
  };

  const handleBackfillForeshadow = async () => {
    const ids = analyzedRefIds.length > 0 ? analyzedRefIds : refId ? [refId] : [];
    if (ids.length === 0 || !backendOnline) {
      setToast('请先拆解或导入参考剧集后再执行跨集视觉伏笔回查');
      return;
    }
    const keywords = foreshadowQuery
      .split(/[,，;；、\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (keywords.length === 0) {
      setToast('请输入至少一个需跨集回查的视觉伏笔/道具/角色关键词');
      return;
    }
    setViralOpsBusy('foreshadow');
    setViralOpsNotice(null);
    try {
      const res = await narralumeApi.backfillReferenceForeshadow({
        reference_ids: ids,
        project_id: pid,
        clue_keywords: keywords,
        auto_deepen: true,
        goal_profile: breakdownProfile,
      });
      setForeshadowResult(res);
      // P1-8: Sync refRevision and analysis_coverage from res.deepened for active refId
      const deepenedArr = Array.isArray(res.deepened)
        ? (res.deepened as Array<Record<string, unknown>>)
        : [];
      const matchedDeep = refId
        ? deepenedArr.find((d) => String(d.reference_id || '') === refId)
        : undefined;
      if (matchedDeep) {
        if (typeof matchedDeep.revision === 'number') {
          setRefRevision(matchedDeep.revision);
        }
        if (matchedDeep.analysis_coverage) {
          setAnalysisData((prev) => ({
            ...(prev || {}),
            ...(typeof matchedDeep.revision === 'number' ? { revision: matchedDeep.revision } : {}),
            analysis_coverage: matchedDeep.analysis_coverage,
            visual_prescan_executed: Boolean(
              matchedDeep.visual_prescan_executed ?? prev?.visual_prescan_executed,
            ),
          }));
        }
        if (refId) {
          await hydrateReferenceAnalysis(refId);
        }
      }
      const count = Number(res.matched_count ?? (Array.isArray(res.targets) ? res.targets.length : 0));
      const deepenedCnt = deepenedArr.length;
      const msg = `跨集视觉伏笔回查完成：关键词「${keywords.join(' / ')}」命中 ${count} 个前序镜头（自动深化 ${deepenedCnt} 集）`;
      setViralOpsNotice({ kind: 'ok', text: msg });
      setToast(msg);
    } catch (err) {
      const m = formatApiError(err);
      setViralOpsNotice({ kind: 'err', text: `跨集伏笔回查失败：${m}` });
      setToast(`跨集伏笔回查失败：${m}`);
    } finally {
      setViralOpsBusy(null);
    }
  };

  const handleRevokeReferenceAuthorization = async () => {
    if (!refId || !backendOnline) {
      setToast('当前没有可撤回授权的活动参考素材');
      return;
    }
    if (
      typeof window !== 'undefined' &&
      !window.confirm('确认撤回当前参考视频的授权吗？撤回后将阻断后续下载、拆解与翻拍派发（既有历史项目不受影响）。')
    ) {
      return;
    }
    setViralOpsBusy('revoke');
    setViralOpsNotice(null);
    try {
      const res = await narralumeApi.revokeReferenceAuthorization(refId, {
        reason: 'creator_revoked_from_viral_studio',
      });
      const revokedId = refId;
      setAnalyzedRefIds((prev) => prev.filter((id) => id !== revokedId));
      setRefId(null);
      setRefRevision(1);
      setAnalysisData(null);
      setVideoMd('');
      setRefKeyframeUrl(null);
      setRecipeId(null);
      setRecipeTraits([]);
      setRecipeConflicts([]);
      setAdaptationId(null);
      setAdpRevision(1);
      setAdpQaState('');
      setAdaptedScript(null);
      setAdaptScenesDraft([]);
      setAdaptAlternatives([]);
      setSimilarityReport(null);
      setWorldBible(null);
      setReconstructionMatrix(null);
      setAdaptedCharacters([]);
      setAntiReskinAudit(null);
      setAutoRewritten(false);
      setSwapReceipt(null);
      setSeriesAggregateResult(null);
      setForeshadowResult(null);
      const msg = `已撤回参考 ${revokedId.slice(0, 8)} 授权（后续下载/拆解/翻拍派发已阻断${res.historical_projects_preserved ? '，既有合法历史项目完整保留' : ''}）`;
      setViralOpsNotice({ kind: 'warn', text: msg });
      setToast(msg);
    } catch (err) {
      const m = formatApiError(err);
      setViralOpsNotice({ kind: 'err', text: `撤回授权失败：${m}` });
      setToast(`撤回授权失败：${m}`);
    } finally {
      setViralOpsBusy(null);
    }
  };

  const handleSyncRecipeAuxResults = async () => {
    if (!recipeId || !backendOnline) {
      setToast('请先生成配方后再同步异步配音/字幕结果');
      return;
    }
    setViralOpsBusy('sync_aux');
    setViralOpsNotice(null);
    try {
      const res = await narralumeApi.syncRecipeAuxResults(recipeId);
      const added = Number(res.synced_traits_added || 0);
      const dlgs = Number(res.aux_dialogue_count || 0);
      const updatedRec = await narralumeApi.getRecipe(recipeId).catch((rErr) => {
        setToast(`辅助结果已同步，但重新读取配方特征失败：${formatApiError(rErr)}`, 'warning');
        return null;
      });
      if (updatedRec && Array.isArray(updatedRec.traits)) {
        setRecipeTraits(updatedRec.traits as Array<Record<string, unknown>>);
      }
      const msg =
        added > 0
          ? `已同步异步 ASR/OCR 结果到配方：新增 ${added} 条特征（累计提取 ${dlgs} 条对白/字幕）`
          : `配方已与最新辅助机结果同步（当前观测到 ${dlgs} 条对白/字幕，无新增待写入项）`;
      setViralOpsNotice({ kind: 'ok', text: msg });
      setToast(msg);
    } catch (err) {
      const m = formatApiError(err);
      setViralOpsNotice({ kind: 'err', text: `同步异步结果失败：${m}` });
      setToast(`同步异步结果失败：${m}`);
    } finally {
      setViralOpsBusy(null);
    }
  };

  const handleIngestViralSeries = async () => {
    if (!backendOnline) {
      setToast('启动主控端后可导入多集授权参考剧集');
      return;
    }
    const urls = seriesIngestUrls
      .split(/\r?\n/)
      .map((u) => u.trim())
      .filter(Boolean);
    if (urls.length === 0 && seriesIngestAssetIds.length === 0) {
      setToast('请输入至少一条已授权的剧集/播放列表链接，或勾选本地多集视频资产');
      return;
    }
    setViralOpsBusy('series_ingest');
    setViralOpsNotice(null);
    try {
      const res = await narralumeApi.ingestViralSeriesReferences({
        project_id: pid,
        series_title: seriesIngestTitle.trim() || `${sourceProject?.title || '整剧'}授权参考`,
        urls,
        asset_ids: seriesIngestAssetIds,
        permission: seriesIngestPermission,
        goal_profile: breakdownProfile,
        allow_playlist: seriesIngestAllowPlaylist,
        max_episodes: seriesIngestMaxEps,
        auto_analyze: true,
      });
      const newIds = Array.isArray(res.reference_ids) ? (res.reference_ids as string[]) : [];
      if (newIds.length > 0) {
        const merged = Array.from(new Set([...analyzedRefIds, ...newIds]));
        setAnalyzedRefIds(merged);
        const activeRefId = refId || newIds[0];
        if (!refId) setRefId(newIds[0]);
        await hydrateReferenceAnalysis(activeRefId);
      }
      if (typeof res.recipe_id === 'string' && res.recipe_id) {
        setRecipeId(res.recipe_id);
      }
      if (res.aggregate && typeof res.aggregate === 'object') {
        setSeriesAggregateResult(res.aggregate as Record<string, unknown>);
      }
      const ingestedCount = Number(res.ingested_count ?? newIds.length ?? 0);
      const msg = `整剧授权参考导入完成：已接入 ${ingestedCount} 集（授权级别：${seriesIngestPermission === 'owned' ? '自有版权' : '明确授权'}）`;
      setViralOpsNotice({ kind: 'ok', text: msg });
      setToast(msg);
    } catch (err) {
      const m = formatApiError(err);
      setViralOpsNotice({ kind: 'err', text: `整剧授权参考导入失败：${m}` });
      setToast(`整剧授权参考导入失败：${m}`);
    } finally {
      setViralOpsBusy(null);
    }
  };

  const handleAggregateSeriesReferences = async () => {
    const ids = analyzedRefIds.length > 0 ? analyzedRefIds : refId ? [refId] : [];
    if (ids.length === 0 || !backendOnline) {
      setToast('请先拆解或导入至少一集参考视频后再执行整剧聚合');
      return;
    }
    setViralOpsBusy('series_aggregate');
    setViralOpsNotice(null);
    try {
      const res = await narralumeApi.aggregateSeriesReferences({
        project_id: pid,
        reference_ids: ids,
        series_title: seriesIngestTitle.trim() || `${sourceProject?.title || '多集'}参考拆解`,
        goal_profile: breakdownProfile,
      });
      setSeriesAggregateResult(res);
      const msg = `整剧跨集结构聚合完成：共 ${String(res.episode_count ?? ids.length)} 集 · 实测 ${String(res.total_shots_observed ?? 0)} 镜 · 对白 ${String(res.dialogue_lines_extracted ?? 0)} 句`;
      setViralOpsNotice({ kind: 'ok', text: msg });
      setToast(msg);
    } catch (err) {
      const m = formatApiError(err);
      setViralOpsNotice({ kind: 'err', text: `整剧跨集聚合失败：${m}` });
      setToast(`整剧跨集聚合失败：${m}`);
    } finally {
      setViralOpsBusy(null);
    }
  };

  const handleDispatchElementSwap = async () => {
    if (!backendOnline) {
      setToast('请先启动主控端服务后再派发元素替换式复刻', 'warning');
      return;
    }
    if (!refId) {
      setToast('请先在下方导入并完成至少一次参考视频拆解后再执行元素替换', 'warning');
      return;
    }
    if (!swapTargetAssetId) {
      setToast('请先选择或上传要替换进去的新人物 / 商品 / 场景参考图', 'warning');
      return;
    }
    if (!swapAuthorized || !swapConsentHolder.trim()) {
      setToast('请先勾选合法商用授权确认并填写授权主体/备注后再提交', 'warning');
      return;
    }
    setSwapBusy(true);
    setSwapReceipt(null);
    try {
      const res = await narralumeApi.dispatchElementSwapRemake(refId, {
        project_id: pid,
        swap_target: swapTarget,
        target_asset_id: swapTargetAssetId,
        prompt: swapPrompt.trim() || undefined,
        portrait_brand_authorized: swapAuthorized,
        consent_holder: swapConsentHolder.trim(),
        workflow_variant: swapVariant,
      });
      setSwapReceipt({
        ...res,
        progress: null,
        wait_reason: null,
        error_message: null,
        output_asset_id: null,
        output_preview_url: null,
      });
      const initLabel = SWAP_JOB_STATE_LABELS[String(res.state || '').toLowerCase()] || '排队等待算力中';
      setToast(`已提交元素替换式复刻任务（编号 ${res.job_id.slice(0, 8)} · ${initLabel}）`, 'success');
    } catch (err) {
      setToast(`元素替换式复刻派发失败：${formatFriendlyJobError(formatApiError(err))}`, 'error');
    } finally {
      setSwapBusy(false);
    }
  };

  const buildAdaptationPayload = () => ({
    target_market: targetMarket,
    language: targetLang,
    audience: adaptAudience.trim() || '18-35 短剧与影视核心观众',
    goal: adaptGoal,
    mode: adaptMode,
    constraints: adaptConstraints,
    aspect: adaptAspect,
    seconds: adaptSeconds,
    ...(userStoryBrief.trim() ? { user_story_brief: userStoryBrief.trim() } : {}),
    ...(newThemeOrProduct.trim() ? { new_theme_or_product: newThemeOrProduct.trim() } : {}),
    ...(newWorldSetting.trim() ? { new_world_setting: newWorldSetting.trim() } : {}),
    ...(newCharactersHint.trim() ? { new_characters_hint: newCharactersHint.trim() } : {}),
    reconstruct_axes: reconstructAxes,
    auto_rewrite_on_reskin: autoRewriteOnReskin,
  });

  const applyAdaptationResponse = (adp: Awaited<ReturnType<typeof narralumeApi.adaptRecipe>>) => {
    const scObj = (adp.script as Record<string, unknown> | undefined) || undefined;
    setAdaptationId(adp.adaptation_id);
    setAdpRevision(1);
    setAdpQaState(adp.QA_state || '');
    setAdaptedScript(scObj || null);
    setEditLogline(String(scObj?.logline || ''));
    setAdaptScenesDraft(
      Array.isArray(scObj?.scenes) ? (scObj.scenes as Array<Record<string, unknown>>) : [],
    );
    setAdaptAlternatives(
      Array.isArray(adp.alternatives) ? (adp.alternatives as Array<{ variant?: string; hook?: string }>) : [],
    );
    setSimilarityReport(adp.originality_similarity || null);
    setWorldBible(
      (adp.world_bible as Record<string, unknown> | undefined) ||
        (scObj?.world_bible as Record<string, unknown> | undefined) ||
        null,
    );
    setReconstructionMatrix(
      (adp.reconstruction_matrix as Record<string, unknown> | undefined) ||
        (scObj?.reconstruction_matrix as Record<string, unknown> | undefined) ||
        null,
    );
    setAdaptedCharacters(
      Array.isArray(adp.characters)
        ? adp.characters
        : Array.isArray(scObj?.characters)
          ? (scObj.characters as Array<Record<string, unknown>>)
          : [],
    );
    setAntiReskinAudit((adp.anti_reskin_audit as Record<string, unknown> | undefined) || null);
    setAutoRewritten(Boolean(adp.auto_rewritten));
  };

  // Stage A: Generate full localized original script + 6-axis deep reconstruction + anti-reskin check
  const handleGenerateAdaptationScript = async () => {
    if (adaptBusy) return;
    if (backendOnline) {
      setAdaptBusy(true);
      try {
        let rid = recipeId;
        if (!rid) {
          const ref = await narralumeApi.createReference({
            project_id: pid,
            permission: 'owned',
            source_asset_id_or_metadata: {
              title: sourceProject?.title || '原创蓝本工程',
              prompt: sourceProject?.prompt || '短剧原创故事节奏结构',
            },
          });
          await narralumeApi.analyzeReference(ref.reference_id);
          const rec = await narralumeApi.createRecipe(pid, [ref.reference_id]);
          rid = rec.recipe_id;
          setRecipeId(rid);
        }
        const adp = await narralumeApi.adaptRecipe(rid, buildAdaptationPayload());
        applyAdaptationResponse(adp);
        if (adp.QA_state === 'SIMILARITY_WARNING_REQUIRES_REWRITE' || adp.QA_state === 'BLOCKED_SIMILARITY') {
          setToast(
            aiBrainReady
              ? '原创查重拦截：当前改编与参考相似度偏高，请先在下方微调故事主线或使用「AI 深度重写本场」并保存复检后再批准投产'
              : '原创查重拦截：当前改编与参考相似度偏高，请先在下方微调故事主线或使用「按指令改写本场（离线直存）」并保存复检后再批准投产',
          );
        } else if (adp.auto_rewritten) {
          setToast(`已自动完成二轮深度重构并通过 ${targetMarket} (${targetLang}) 反换名洗稿与原创查重`);
        } else {
          setToast(`已生成 ${targetMarket} (${targetLang}) 全新原创剧本并完成反换名洗稿查重，请审阅后开拍或批量投产`);
        }
        return;
      } catch (err) {
        setToast(`生成本土化剧本提示：${formatApiError(err)}`);
        return;
      } finally {
        setAdaptBusy(false);
      }
    }
    setAdaptedScript({
      logline: `[${targetMarket}/${targetLang}] ${newThemeOrProduct.trim() || sourceProject?.title || '原创短剧'} 深度重构原创版`,
      cta: '关注追更下一集',
      scenes: [
        { scene_id: 'sc-01', purpose: '0-3s 强冲突开场钩子', dialogue: ['这封寄自十年前的信，为什么写着你的名字？'], estimated_seconds: Math.round(adaptSeconds / 3) },
        { scene_id: 'sc-02', purpose: '中段反转与情感推进', dialogue: ['如果今晚潮水退去前找不到钥匙，真相就会彻底消失。'], estimated_seconds: Math.round(adaptSeconds / 3) },
        { scene_id: 'sc-03', purpose: '高潮定格与留白引导', dialogue: ['灯塔突然亮了——可里面根本没有人。'], estimated_seconds: Math.round(adaptSeconds / 3) },
      ],
    });
    setEditLogline(`[${targetMarket}/${targetLang}] ${newThemeOrProduct.trim() || sourceProject?.title || '原创短剧'} 深度重构原创版`);
    setAdaptScenesDraft([
      { scene_id: 'sc-01', purpose: '0-3s 强冲突开场钩子', dialogue: ['这封寄自十年前的信，为什么写着你的名字？'], estimated_seconds: Math.round(adaptSeconds / 3) },
      { scene_id: 'sc-02', purpose: '中段反转与情感推进', dialogue: ['如果今晚潮水退去前找不到钥匙，真相就会彻底消失。'], estimated_seconds: Math.round(adaptSeconds / 3) },
      { scene_id: 'sc-03', purpose: '高潮定格与留白引导', dialogue: ['灯塔突然亮了——可里面根本没有人。'], estimated_seconds: Math.round(adaptSeconds / 3) },
    ]);
    setAdaptAlternatives([
      { variant: 'A', hook: '视觉悬念冷开场：特写镜头直入异常线索' },
      { variant: 'B', hook: '台词冲突开场：人物正面质问引爆悬念' },
    ]);
    setToast('已生成跨市场本土化剧本草案');
  };

  const handleRewriteAdaptationScene = async (sceneIdx: number, instruction: string) => {
    if (!adaptationId || !backendOnline || rewritingSceneIdx !== null) return;
    const trimmed = instruction.trim();
    if (!trimmed) return;
    setRewritingSceneIdx(sceneIdx);
    try {
      const res = await narralumeApi.rewriteAdaptationScene(adaptationId, {
        scene_index: sceneIdx,
        instruction: trimmed,
        preserve_beat_role: true,
      });
      setAdpRevision(res.revision);
      setAdpQaState(res.QA_state || '');
      if (res.originality_similarity) setSimilarityReport(res.originality_similarity);
      const nextReskin =
        res.anti_reskin_audit ||
        ((res.originality_similarity?.dimensions as Record<string, unknown> | undefined)?.anti_reskin as
          | Record<string, unknown>
          | undefined);
      if (nextReskin) setAntiReskinAudit(nextReskin);
      if (res.script) {
        setAdaptedScript(res.script);
        if (Array.isArray(res.script.scenes)) {
          setAdaptScenesDraft(res.script.scenes as Array<Record<string, unknown>>);
        } else if (res.scene) {
          setAdaptScenesDraft((prev) =>
            prev.map((item, idx) => (idx === sceneIdx ? { ...item, ...res.scene } : item)),
          );
        }
      } else if (res.scene) {
        setAdaptScenesDraft((prev) =>
          prev.map((item, idx) => (idx === sceneIdx ? { ...item, ...res.scene } : item)),
        );
      }
      setToast(
        aiBrainReady
          ? `已完成第 ${sceneIdx + 1} 场 AI 深度重写并刷新原创查重（v${res.revision}）`
          : `已按指令改写并直存第 ${sceneIdx + 1} 场，并刷新原创查重（v${res.revision}）`,
        'success',
      );
    } catch (err) {
      setToast(`第 ${sceneIdx + 1} 场深度重写失败：${formatApiError(err)}`, 'error');
    } finally {
      setRewritingSceneIdx(null);
    }
  };

  const handlePromoteAdaptationToProject = async (mode: 'guided' | 'auto' | 'assisted' | 'manual') => {
    if (!adaptationId || !backendOnline || promotingMode) return;
    setPromotingMode(mode);
    try {
      if (adaptScenesDraft.length > 0) {
        try {
          const saved = await narralumeApi.patchAdaptation(adaptationId, {
            logline: editLogline,
            scenes: adaptScenesDraft,
          });
          setAdpRevision(saved.revision);
          setAdpQaState(saved.qa_state || '');
          if (saved.originality_similarity) setSimilarityReport(saved.originality_similarity);
          const savedReskin =
            saved.anti_reskin_audit ||
            ((saved.originality_similarity?.dimensions as Record<string, unknown> | undefined)?.anti_reskin as
              | Record<string, unknown>
              | undefined);
          if (savedReskin) setAntiReskinAudit(savedReskin);
        } catch {
          // proceed with server's persisted revision if patch is skipped
        }
      }
      const scriptTitle = String(
        (adaptedScript as Record<string, unknown> | null)?.title || newThemeOrProduct.trim() || '',
      ).trim();
      const res = await narralumeApi.promoteAdaptationToProject(adaptationId, {
        target_mode: mode,
        ...(scriptTitle ? { title: scriptTitle } : {}),
      });
      await bootstrap();
      await selectProject(res.project_id);
      setToast(
        `已转成独立影视工程《${res.title}》（${res.characters_created} 位角色 · ${res.shots_created} 个镜头）`,
        'success',
      );
      navigate(res.route || `/projects/${res.project_id}/${mode}`);
    } catch (err) {
      setToast(`转成独立影视工程失败：${formatApiError(err)}`, 'error');
    } finally {
      setPromotingMode(null);
    }
  };

  const handleSaveAllAdaptationEdits = async () => {
    if (!adaptationId || !backendOnline || savingScript) return;
    setSavingScript(true);
    try {
      const res = await narralumeApi.patchAdaptation(adaptationId, {
        logline: editLogline,
        scenes: adaptScenesDraft,
      });
      setAdpRevision(res.revision);
      setAdpQaState(res.qa_state || '');
      if (res.originality_similarity) setSimilarityReport(res.originality_similarity);
      const patchedReskin =
        res.anti_reskin_audit ||
        ((res.originality_similarity?.dimensions as Record<string, unknown> | undefined)?.anti_reskin as
          | Record<string, unknown>
          | undefined);
      if (patchedReskin) setAntiReskinAudit(patchedReskin);
      setAdaptedScript(res.script || adaptedScript);
      setToast(`已保存全部逐镜修改（修订 v${res.revision}）并实时完成原创度复检`);
    } catch (err) {
      setToast(`保存修改失败：${formatApiError(err)}`);
    } finally {
      setSavingScript(false);
    }
  };

  // Stage B: Approve reviewed adaptation script & dispatch deduplicated batch production variants
  const handleRunAdaptAndBatch = async () => {
    if (batchBusy) return;
    const hooks = selectedHooks.length > 0 ? selectedHooks : ['视觉悬念开场'];
    const endings = selectedEndings.length > 0 ? selectedEndings : ['留白反转'];
    const langs = selectedMatrixLangs.length > 0 ? selectedMatrixLangs : [targetLang];
    const qty = Math.max(1, Math.min(24, hooks.length * endings.length * langs.length));
    if (backendOnline) {
      setBatchBusy(true);
      try {
        let adpId = adaptationId;
        let liveRev = adpRevision;
        if (!adpId) {
          let rid = recipeId;
          if (!rid) {
            const ref = await narralumeApi.createReference({
              project_id: pid,
              permission: 'owned',
              source_asset_id_or_metadata: { title: sourceProject?.title || '原创蓝本工程', prompt: sourceProject?.prompt || '短剧原创结构' },
            });
            await narralumeApi.analyzeReference(ref.reference_id);
            const rec = await narralumeApi.createRecipe(pid, [ref.reference_id]);
            rid = rec.recipe_id;
            setRecipeId(rid);
            setRecipeTraits(rec.traits || []);
          }
          const adp = await narralumeApi.adaptRecipe(rid, buildAdaptationPayload());
          adpId = adp.adaptation_id;
          liveRev = 1;
          applyAdaptationResponse(adp);
        } else if (adaptScenesDraft.length > 0) {
          // Persist latest inline edits before approval so zero edits are lost and revision matches
          const saved = await narralumeApi.patchAdaptation(adpId, { logline: editLogline, scenes: adaptScenesDraft });
          liveRev = saved.revision;
          setAdpRevision(saved.revision);
          setAdpQaState(saved.qa_state || '');
          if (saved.originality_similarity) setSimilarityReport(saved.originality_similarity);
          const savedReskin =
            saved.anti_reskin_audit ||
            ((saved.originality_similarity?.dimensions as Record<string, unknown> | undefined)?.anti_reskin as
              | Record<string, unknown>
              | undefined);
          if (savedReskin) setAntiReskinAudit(savedReskin);
        }
        const appv = await narralumeApi.approveAdaptation(adpId, liveRev);
        const variantFactors: Record<string, unknown[]> = { hook: hooks, ending: endings };
        if (langs.length > 1 || langs[0] !== targetLang) variantFactors.language = langs;
        const prev = await narralumeApi.previewProduction({
          workflow_draft_id: appv.workflow_draft_id,
          project_id: pid,
          variant_factors: variantFactors,
          quantity: qty,
          budget: {
            max_generation_seconds: Math.max(120, adaptBudgetMin * 60),
            enforce_hard_budget: enforceHardBudget,
            require_aux_audio: adaptConstraints.includes('多语种原生配音与口型同步'),
          },
        });
        setVariants(prev.variants || []);
        if (prev.variants?.[0]?.variant_id) setFeedbackVariantId(String(prev.variants[0].variant_id));
        const run = await narralumeApi.startProductionRun(prev.plan_id);
        setProdRunId(run.run_id);
        setProdRunState(String(run.state || 'RUNNING'));
        setToast(`已批准剧本并展开 ${prev.variants.length} 组批量变体生产计划（批次 ${run.run_id.slice(0, 8)}）`);
        return;
      } catch (err) {
        setToast(`批量变体投产提示：${formatApiError(err)}`);
        return;
      } finally {
        setBatchBusy(false);
      }
    }
    setVariants(
      hooks.flatMap((h, hi) =>
        endings.map((e, ei) => ({
          variant_id: `v00${hi * endings.length + ei + 1}`,
          assignments: { hook: h, ending: e },
        })),
      ),
    );
    setProdRunId(`prun-${Date.now().toString(36)}`);
    setProdRunState('RUNNING');
    setToast(`已生成 ${qty} 组跨市场原创变体矩阵`);
  };

  const handleBatchRunCmd = async (cmd: 'pause' | 'resume' | 'retry' | 'cancel') => {
    if (!prodRunId || !backendOnline) return;
    try {
      const res = await narralumeApi.productionRunCommand(prodRunId, cmd);
      setProdRunState(res.state);
      setToast(`批次指令 ${cmd} 已生效（状态：${res.state}，影响 ${res.affected_jobs} 个镜头作业）`);
    } catch (err) {
      setToast(`批次控制失败：${formatApiError(err)}`);
    }
  };

  const handleOpenVariantInNle = async (vid: string) => {
    if (!prodRunId || !backendOnline) return;
    try {
      const res = await narralumeApi.openVariantInNle(prodRunId, vid);
      await bootstrap();
      await selectProject(res.project_id);
      setToast(`已将变体 ${vid}（${res.clips_loaded} 个镜头）载入统一 NLE 时间线`);
      navigate(res.nle_route);
    } catch (err) {
      setToast(`载入时间线失败：${formatApiError(err)}`);
    }
  };

  const handleSubmitFeedback = async () => {
    if (!prodRunId) {
      setToast('请先在左侧点击「批准剧本并展开批量生产计划」后再执行回流绑定');
      return;
    }
    const hasViews = feedbackViews.trim() !== '' && !Number.isNaN(Number(feedbackViews)) && Number(feedbackViews) >= 0;
    const viewsNum = hasViews ? Number(feedbackViews) : undefined;
    const ret3Num = feedbackRetention3s.trim() !== '' && !Number.isNaN(Number(feedbackRetention3s)) ? Number(feedbackRetention3s) : undefined;
    const compNum = feedbackCompletion.trim() !== '' && !Number.isNaN(Number(feedbackCompletion)) ? Number(feedbackCompletion) : undefined;
    const metricSnapshot: Record<string, unknown> = {
      ...(viewsNum !== undefined ? { views: viewsNum } : {}),
      ...(ret3Num !== undefined ? { retention_3s_pct: ret3Num } : {}),
      ...(compNum !== undefined ? { completion_rate_pct: compNum } : {}),
    };
    const receiptParts = [
      viewsNum !== undefined ? `24h 播放 ${viewsNum.toLocaleString()}` : '播放量待补录',
      ret3Num !== undefined ? `3s留存 ${ret3Num}%` : null,
      compNum !== undefined ? `完播 ${compNum}%` : null,
    ].filter(Boolean);
    if (backendOnline) {
      try {
        const res = await narralumeApi.postFeedback(prodRunId, {
          publication_id: `pub-${feedbackPlatform.toLowerCase()}-${Date.now()}`,
          artifact_id: `art-${prodRunId}-${feedbackVariantId}`,
          variant_id: feedbackVariantId,
          actual_metric_snapshot: metricSnapshot,
          source: `${feedbackPlatform}_studio_export`,
        });
        setFeedbackReceipt(`已回流绑定至变体 ${feedbackVariantId} · ${receiptParts.join(' · ')}`);
        const recLookup = String(res.updated_recipe_id || recipeId || '');
        if (recLookup) {
          const recObj = await narralumeApi.getRecipe(recLookup).catch((rErr) => {
            setToast(`回流已写入，但刷新胜率因子排行失败：${formatApiError(rErr)}`, 'warning');
            return null;
          });
          const fl = ((recObj?.provenance as Record<string, unknown> | undefined)?.feedback_learning as Record<string, unknown> | undefined);
          if (Array.isArray(fl?.top_performing_factors)) {
            setTopWinningFactors(fl.top_performing_factors as Array<{ factor: string; avg_views: number; count: number }>);
          }
        }
        setToast('已回流真实表现并刷新配方胜率因子排行');
        return;
      } catch (err) {
        setToast(`回流绑定失败：${formatApiError(err)}`);
        return;
      }
    }
    setFeedbackReceipt(`离线记录：变体 ${feedbackVariantId} · ${receiptParts.join(' · ')}`);
    setToast('已记录真实发布回流观测快照');
  };

  const tabMeta: Record<typeof tab, { title: string; subtitle: string }> = {
    assets: { title: '本地素材库', subtitle: '集中管理上传的视频、分镜画面与音频资产，支持一键加入参考包或拖入时间线。' },
    packs: { title: '参考资产包', subtitle: '绑定多角度人物、道具、场景与画风图集，确保全剧跨镜头视觉一致不漂移。' },
    radar: { title: '全球热点趋势雷达', subtitle: '实时追踪各地区公开爆款风向，按题材分群提炼高完播率选题灵感。' },
    breakdown: { title: '爆款双片逐镜拆解', subtitle: '同步对照参考视频与原创分镜，只提炼景别与情绪节拍，绝不照搬原画面与台词。' },
    adapt: { title: '跨市场本土化与批量量产', subtitle: '选定蓝本与目标发行地区，自动文化改写、四维原创查重并共享中段镜头批量出片。' },
    monitor: { title: '全网发布浏览量与观看率监察', subtitle: '持续监控已发布至 YouTube / Shorts / 抖音 / TikTok / B站 / Reels 的真实播放量、小时增速、3秒留存与完播率。' },
    shorts: { title: '长片智能切短', subtitle: '自动识别长视频高光片段，坚持整句边界不断句并智能追踪人脸转为 9:16 独立短视频工程。' },
  };

  const sanitizedRecipeTraits = useMemo(
    () =>
      recipeTraits.map((item) => ({
        ...item,
        ...(typeof item.trait === 'string' ? { trait: sanitizeRawEnumText(item.trait) } : {}),
        ...(typeof item.summary === 'string' ? { summary: sanitizeRawEnumText(item.summary) } : {}),
        ...(typeof item.note === 'string' ? { note: sanitizeRawEnumText(item.note) } : {}),
      })),
    [recipeTraits],
  );
  const sanitizedRecipeConflicts = useMemo(
    () => recipeConflicts.map((c) => sanitizeRawEnumText(c)),
    [recipeConflicts],
  );
  const sanitizedVideoMd = useMemo(() => sanitizeRawEnumText(videoMd), [videoMd]);

  const projectSelectOptions = useMemo(() => {
    if (projects.length === 0) {
      return [{ value: pid || 'coast-light', label: '蓝本工程：当前空白工程' }];
    }
    const base = projects.map((p) => ({
      value: p.id,
      label: `蓝本工程：${p.title}（${(p.shots || []).length} 镜 · ${String(p.settings?.aspect || '16:9')}）`,
    }));
    if (pid && !projects.some((p) => p.id === pid)) {
      return [{ value: pid, label: `蓝本工程：${sourceProject?.title || pid}` }, ...base];
    }
    return base;
  }, [projects, pid, sourceProject?.title]);

  if (isLegacyViralRedirect && rawTab) {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.delete('tab');
    nextParams.set('view', rawTab);
    return <Navigate to={`/viral?${nextParams.toString()}`} replace />;
  }

  const videoLibraryAssets = libraryAssets.filter((a) => String(a.mime || '').startsWith('video/'));

  const resolvedSelectPid = projectSelectOptions.some((o) => o.value === pid)
    ? pid
    : projectSelectOptions[0]?.value || 'coast-light';

  const innerContent = (
      <div className={zoneMode === 'viral' ? 'space-y-3.5' : 'mx-auto max-w-[1380px] space-y-6 px-4 py-6 md:px-8'}>
        {/* Slim Frameless Project Strip for Breakdown & Shorts only (Adapt unifies it directly in its Top Studio Bar) */}
        {zoneMode === 'viral' && (tab === 'breakdown' || (tab === 'shorts' && projects.length > 0)) && (
          <div
            data-testid="viral-bound-project-bar"
            className="flex flex-wrap items-center justify-between gap-2 text-[12px]"
          >
            {projects.length > 0 ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" />
                <StudioSelect
                  testId="viral-bound-project-select"
                  ariaLabel="当前绑定工程"
                  value={resolvedSelectPid}
                  onValueChange={handleBindProjectChange}
                  options={projectSelectOptions}
                  className="h-8 min-w-[200px] max-w-[320px] rounded-lg border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1 text-[12px] [&>span:first-child]:truncate"
                />
                <span className="inline-flex items-center gap-1.5 text-[11.5px] text-[var(--muted)]">
                  {assetsRefreshing && <Loader2 className="h-3 w-3 animate-spin text-[var(--accent)]" />}
                  <span>
                    素材 {boundProjectAssetCount} · 视频 {videoLibraryAssets.length} · 参考包 {referencePacks.length}
                  </span>
                </span>
                {sourceProject && (
                  <button
                    type="button"
                    onClick={() => navigate(`/projects/${sourceProject.id}/${sourceProject.active_mode || 'guided'}`)}
                    className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[11.5px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                  >
                    <span>返回工程</span>
                    <ArrowRight className="h-3 w-3" />
                  </button>
                )}
              </div>
            ) : (
              <div />
            )}
            {tab === 'breakdown' && (
              <WorkstationAgentStrip
                compact
                station="viral-breakdown"
                projectId={pid}
                className="border-[var(--border-subtle)]/80 bg-[var(--surface)]/60"
                agents={[
                  {
                    role: 'viral_breakdown',
                    label: '爆款拆解分析师',
                    actionLabel: 'AI 镜头钩子归因',
                    hint: '逆向剖析当前参考视频的黄金 3 秒钩子、情绪反转点与景别节奏规律',
                  },
                  {
                    role: 'recipe_synthesizer',
                    label: '配方合成仲裁官',
                    actionLabel: '多参考配方融合建议',
                    hint: '从多部参考拆解中抽取共性胜率骨架，化解节奏冲突并给出可迁移创作规则',
                  },
                ]}
                buildPrompt={(role) => {
                  if (role === 'recipe_synthesizer') {
                    return `当前已拆解 ${analyzedRefIds.length} 条参考视频（当前拆解模式：${GOAL_PROFILE_META[breakdownProfile].shortLabel}，已提取特征 ${recipeTraits.length} 项，冲突 ${recipeConflicts.length} 项）。请帮助汇总可迁移的原创结构配方，并解决风格/节奏冲突。`;
                  }
                  return `请对当前参考视频拆解结果（已实测 ${analyzedShotsList.length} 镜，覆盖度：${coverageInfo.label}，链接/来源：${refUrl || selectedRefAssetId || '本地参考视频'}）进行黄金 3 秒钩子、节奏卡点与景别情绪归因。`;
                }}
                buildContext={() => ({
                  ref_id: refId,
                  analyzed_count: analyzedRefIds.length,
                  shots_count: analyzedShotsList.length,
                  goal_profile: breakdownProfile,
                })}
              />
            )}
          </div>
        )}
        {zoneMode === 'assets' && (
          <div className="space-y-2 border-b border-[var(--border-subtle)] pb-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-[19px] font-semibold tracking-tight text-[var(--text)]">创作对象库</h1>
                <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-1 text-[12px] shadow-2xs">
                  {[
                    { id: 'packs', label: '角色 · 道具 · 场景', icon: Layers },
                    { id: 'assets', label: '全部图片与视听素材', icon: Film },
                  ].map((t) => {
                    const Icon = t.icon;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        data-testid={`media-tab-${t.id}`}
                        onClick={() => setTab(t.id as 'assets' | 'packs')}
                        className={`flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1 font-medium transition-colors duration-150 ${
                          tab === t.id
                            ? 'bg-[var(--accent)] text-[var(--on-accent)] shadow-xs'
                            : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                        }`}
                      >
                        <Icon className="h-3.5 w-3.5" />
                        <span>{t.label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
              <button
                type="button"
                data-testid="assets-goto-viral-btn"
                onClick={() => navigate('/viral')}
                className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[12px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)]"
              >
                <SplitSquareHorizontal className="h-3.5 w-3.5 text-[var(--muted)]" />
                <span>爆款复刻</span>
                <ArrowRight className="h-3.5 w-3.5 text-[var(--muted)]" />
              </button>
            </div>
            <p className="text-[12px] text-[var(--muted)]">
              点选任意角色、道具、场景或音视频素材，右侧自动展开专属操控台（锁脸 / 服装 / 声线 / 表情 / 原地精修）
            </p>
          </div>
        )}

        {tab === 'assets' && (
          <AssetLibraryPanel
            projectId={pid}
            onAssetsLoaded={(items) => {
              setLibraryAssets(items);
              setUploadedAssets(items as unknown as Array<Record<string, unknown>>);
            }}
            onAddToRefPack={(asset) => {
              setPendingPackAsset(asset);
              setTab('packs');
            }}
          />
        )}

        {tab === 'packs' && (
          <ReferencePackPanel
            projectId={pid}
            availableAssets={libraryAssets}
            pendingAsset={pendingPackAsset}
            onClearPendingAsset={() => setPendingPackAsset(null)}
            onAssetUploaded={(created) => {
              setLibraryAssets((prev) => [created, ...prev.filter((x) => x.id !== created.id)]);
              setUploadedAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
            }}
          />
        )}

        {tab === 'radar' && (() => {
          const formatCompactNum = (n: number) => {
            if (n >= 100000000) return `${(n / 100000000).toFixed(1)}亿`;
            if (n >= 10000) return `${(n / 10000).toFixed(1)}万`;
            if (n >= 1000) return `${(n / 1000).toFixed(1)}K`;
            return n.toLocaleString();
          };
          const formatDur = (sec: number) => {
            const m = Math.floor(sec / 60);
            const s = Math.floor(sec % 60);
            return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
          };
          const confidenceLabel = (raw: unknown, activeMetric: unknown) => {
            const c = String(raw || '');
            const mTxt = activeMetric === 'search_interest' ? '搜索热度同题材组' : '视频播放同题材组';
            if (c === 'observed_cohort') return `样本充足 · 已完成${mTxt}校准`;
            if (c === 'small_sample') return `样本偏少 · 建议切换多地区补充参考`;
            if (c === 'no_valid_metric') return `已收录实时榜单（部分来源未公开播放量）`;
            return '等待拉取实时热点样本';
          };
          const categoryLabel = (raw: string) => {
            const map: Record<string, string> = {
              video_trending: '热门视频',
              drama_cinema: '剧集影视',
              cinema_trailer: '院线预告',
              cinema_short: '导演短片',
              trending_topic: '全网热搜',
              short_drama: '短剧题材',
            };
            return map[raw] || raw || '综合';
          };

          const filteredCandidates = candidates.filter((c) => {
            const plat = String(c.platform || '');
            const metrics = (c.metrics as Record<string, unknown> | undefined) || {};
            const hasVideoMetric = typeof metrics.views === 'number' && metrics.views > 0;
            const isVideoSource = ['Bilibili', 'YouTube', 'Vimeo精选', 'TikTok/TikHub'].includes(plat) || hasVideoMetric;
            if (trendSourceFilter === 'video') return isVideoSource;
            if (trendSourceFilter === 'search') return plat === 'GoogleTrends';
            if (trendSourceFilter === 'saved') return String(c.disposition || '') === 'saved';
            return true;
          });

          const videoCount = candidates.filter((c) => {
            const plat = String(c.platform || '');
            const metrics = (c.metrics as Record<string, unknown> | undefined) || {};
            return ['Bilibili', 'YouTube', 'Vimeo精选', 'TikTok/TikHub'].includes(plat) || (typeof metrics.views === 'number' && metrics.views > 0);
          }).length;
          const searchCount = candidates.filter((c) => String(c.platform || '') === 'GoogleTrends').length;
          const savedCount = candidates.filter((c) => String(c.disposition || '') === 'saved').length;
          const marketDisplayName: Record<string, string> = { CN: '国内', US: '北美', EU: '欧洲', JP: '日本', KR: '韩国', SEA: '东南亚' };

          return (
            <div className="space-y-3.5">
              {/* Compact Single-Row Radar Top Bar — 16:9 Viral Video Card Wall Leads Above the Fold */}
              <div className="surface-card space-y-2.5 p-3.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="flex items-center gap-1.5">
                    <TrendingUp className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                    <select
                      aria-label="题材赛道快选"
                      value={collectNiche}
                      onChange={(e) => setCollectNiche(e.target.value)}
                      className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] font-medium text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    >
                      {collectorNiches.map((n) => (
                        <option key={n.id} value={n.id}>
                          {n.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="relative min-w-[200px] flex-1">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" />
                    <input
                      type="text"
                      data-testid="radar-keywords-input"
                      value={collectKeywords}
                      onChange={(e) => setCollectKeywords(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !radarBusy) {
                          e.preventDefault();
                          void handleCollectLiveTrends(false);
                        }
                      }}
                      placeholder="关键词搜索（如：悬疑短剧、科幻短片），留空按当前赛道采集…"
                      className="w-full rounded-full border border-[var(--border)] bg-[var(--bg)] py-1.5 pl-8 pr-3 text-[12.5px] text-[var(--text)] outline-none focus:border-[var(--accent)]"
                    />
                  </div>
                  <button
                    type="button"
                    data-testid="radar-collect-btn"
                    disabled={radarBusy}
                    onClick={() => handleCollectLiveTrends(false)}
                    className="btn-iris flex shrink-0 items-center gap-1.5 rounded-full px-4 py-1.5 text-[12.5px] font-medium disabled:opacity-60"
                  >
                    {radarBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Import className="h-3.5 w-3.5" />}
                    <span>{radarBusy ? '采集中…' : '立即采集爆款'}</span>
                  </button>
                  <button
                    type="button"
                    data-testid="radar-preview-collect-btn"
                    disabled={radarBusy}
                    onClick={() => handleCollectLiveTrends(true)}
                    className="flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 py-1.5 text-[12px] font-medium text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-60"
                  >
                    {radarBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Eye className="h-3.5 w-3.5" />}
                    <span>预览挑选</span>
                  </button>
                  {searchCount > 0 && (
                    <button
                      type="button"
                      data-testid="radar-cleanup-noise-btn"
                      disabled={radarBusy}
                      onClick={handleCleanupHistoricalNoise}
                      className="flex shrink-0 items-center gap-1 rounded-full border border-[var(--warning)]/50 bg-[var(--warning)]/10 px-3 py-1.5 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--warning)] disabled:opacity-50"
                    >
                      <span>清理新闻 ({searchCount})</span>
                    </button>
                  )}
                  <WorkstationAgentStrip
                    compact
                    station="viral-radar"
                    projectId={pid}
                    className="border-[var(--border-subtle)]/80 bg-[var(--bg)]/60"
                    agents={[
                      {
                        role: 'trend_analyst',
                        label: '全球热点商业分析师',
                        actionLabel: 'AI 爆款归因与选题策划',
                        hint: '基于当前地区榜单与播放高低分位对照，提炼高完播爆款规律与原创选题立项建议',
                      },
                    ]}
                    buildPrompt={() => {
                      const topTitles = candidates
                        .slice(0, 8)
                        .map((c) => `《${String(c.title || '')}》(${String(c.platform || '')})`)
                        .join('、');
                      return `目标市场：${marketDisplayName[targetMarket] || targetMarket}（${targetMarket}），当前赛道：${collectNiche}，已收录 ${candidates.length} 条样本（代表条目：${topTitles || '暂未抓取'}）。请提炼当前爆款共同胜出模式，并给出 3 个可直接开拍的原创短剧/短片选题。`;
                    }}
                    buildContext={() => ({
                      market: targetMarket,
                      niche: collectNiche,
                      candidates_count: candidates.length,
                    })}
                  />
                </div>

                {/* Collapsible Advanced Criteria & Deep Analytics (Default Closed so Cards Appear First Screen!) */}
                <details className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 px-3.5 py-2 text-[12px]">
                  <summary className="flex cursor-pointer select-none flex-wrap items-center justify-between gap-2 text-[var(--muted)] hover:text-[var(--text)]">
                    <span className="flex items-center gap-1.5 font-medium text-[var(--text)]">
                      <Settings2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                      <span>展开高级采集条件 / 数据分析</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--muted)]">
                      <span>平台 {collectPlatforms.length} 个</span>
                      <span>·</span>
                      <span>
                        已分析 {String(cohortSummary?.denominator || candidates.length)} 条样本
                      </span>
                      <span>·</span>
                      <span>跨平台趋势 / 高低分位 / CSV 导入</span>
                    </span>
                  </summary>

                  <div className="mt-3 space-y-3 border-t border-[var(--border-subtle)] pt-3">
                    {/* Targeted Collection Criteria Panel */}
                    <div data-testid="radar-targeted-criteria" className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/70 p-3 text-[12px]">
                      {/* Row 1: Niche Presets */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="shrink-0 font-medium text-[var(--text)]">题材赛道：</span>
                        {collectorNiches.map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            data-testid={`radar-niche-${n.id}`}
                            title={n.description}
                            onClick={() => setCollectNiche(n.id)}
                            className={`rounded-full border px-3 py-1 transition ${
                              collectNiche === n.id
                                ? 'border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                            }`}
                          >
                            {n.label}
                          </button>
                        ))}
                      </div>

                      {/* Row 2: Platforms + Import/Manual Tools */}
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="shrink-0 font-medium text-[var(--text)]">采集平台：</span>
                          {[
                            { id: 'YouTube', label: 'YouTube 爆款视频' },
                            { id: 'Bilibili影视', label: 'B站影视榜' },
                            { id: 'Bilibili', label: 'B站全站热门' },
                            { id: 'Vimeo精选', label: 'Vimeo 导演短片' },
                          ].map((pl) => {
                            const on = collectPlatforms.includes(pl.id);
                            return (
                              <button
                                key={pl.id}
                                type="button"
                                onClick={() =>
                                  setCollectPlatforms((prev) => (prev.includes(pl.id) ? prev.filter((x) => x !== pl.id) : [...prev, pl.id]))
                                }
                                className={`rounded-full border px-2.5 py-1 text-[11.5px] transition ${
                                  on
                                    ? 'border-[var(--accent)]/60 bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)]'
                                }`}
                              >
                                {on ? '✓ ' : '+ '}
                                {pl.label}
                              </button>
                            );
                          })}
                          <label className="ml-1 flex cursor-pointer items-center gap-1 text-[11px] text-[var(--muted)]" title="默认关闭，防止体育/政治/综合新闻混入爆款视频库">
                            <input
                              type="checkbox"
                              checked={collectIncludeNews}
                              onChange={(e) => setCollectIncludeNews(e.target.checked)}
                              className="accent-[var(--accent)]"
                            />
                            <span>含 Google 综合热搜</span>
                          </label>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          <label className="flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]">
                            <Import className="h-3 w-3" />
                            <span>导入 CSV/JSON</span>
                            <input
                              type="file"
                              accept=".csv,.json"
                              className="hidden"
                              onChange={(e) => {
                                const f = e.target.files?.[0];
                                if (f) void handleBulkImportTrendsFile(f);
                                e.currentTarget.value = '';
                              }}
                            />
                          </label>
                          <button
                            type="button"
                            onClick={() => setShowManualTrend((v) => !v)}
                            className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                          >
                            <Plus className="h-3 w-3" />
                            <span>手动录入</span>
                          </button>
                        </div>
                      </div>

                      {/* Row 3: Views threshold + Duration + Noise filter */}
                      <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] pt-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="flex items-center gap-1.5">
                            <span className="text-[var(--muted)]">最低播放量：</span>
                            <select
                              data-testid="radar-min-views-select"
                              value={collectMinViews}
                              onChange={(e) => setCollectMinViews(Number(e.target.value))}
                              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11.5px] text-[var(--text)]"
                            >
                              <option value={0}>不限</option>
                              <option value={10000}>≥ 1 万播放</option>
                              <option value={100000}>≥ 10 万播放</option>
                              <option value={500000}>≥ 50 万播放</option>
                              <option value={1000000}>≥ 100 万爆款</option>
                            </select>
                          </label>
                          <label className="flex items-center gap-1.5">
                            <span className="text-[var(--muted)]">视频时长：</span>
                            <select
                              data-testid="radar-duration-select"
                              value={collectDurationBand}
                              onChange={(e) => setCollectDurationBand(e.target.value as 'any' | 'short' | 'drama' | 'mid')}
                              className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11.5px] text-[var(--text)]"
                            >
                              <option value="any">不限时长</option>
                              <option value="short">≤ 1 分钟（Shorts/短视频）</option>
                              <option value="drama">1 ~ 6 分钟（短剧/预告片）</option>
                              <option value="mid">5 ~ 25 分钟（中视频/微电影）</option>
                            </select>
                          </label>
                          <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--text)]">
                            <input
                              type="checkbox"
                              checked={collectExcludeNoise}
                              onChange={(e) => setCollectExcludeNoise(e.target.checked)}
                              className="accent-[var(--accent)]"
                            />
                            <span>自动屏蔽无关新闻/体育/政治</span>
                          </label>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span className="text-[11.5px] text-[var(--muted)]">追加屏蔽词：</span>
                          <input
                            type="text"
                            value={collectExcludeCustom}
                            onChange={(e) => setCollectExcludeCustom(e.target.value)}
                            placeholder="如：解说, 直播回放, 测评"
                            className="w-44 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] text-[var(--text)]"
                          />
                        </div>
                      </div>

                      {showManualTrend && (
                        <div className="grid grid-cols-1 gap-2.5 border-t border-[var(--border-subtle)] pt-2.5 md:grid-cols-[1fr_180px_auto]">
                          <input
                            type="text"
                            value={trendTitle}
                            onChange={(e) => setTrendTitle(e.target.value)}
                            placeholder="手动记一条你看到的爆款标题或题材（如：雨夜 3 秒反转悬疑短剧）"
                            className="rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[12.5px]"
                          />
                          <input
                            type="number"
                            value={trendViews}
                            onChange={(e) => setTrendViews(e.target.value)}
                            placeholder="参考播放量（可选）"
                            className="timecode rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-1.5 text-[12.5px]"
                          />
                          <button
                            type="button"
                            onClick={handleImportTrend}
                            className="btn-iris rounded-xl px-4 py-1.5 text-[12px] font-medium"
                          >
                            录入并分析
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Honest Cohort Analytics Bar + 3-Col Trend Analytics + AI Strategic Brief */}
                    {cohortSummary && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-raised)]/70 px-3.5 py-2 text-[12px]">
                        <div className="flex flex-wrap items-center gap-2 text-[var(--muted)]">
                          <span className="font-medium text-[var(--text)]">
                            已分析 {String(cohortSummary.denominator || candidates.length)} 条样本
                          </span>
                          <span>·</span>
                          <span>{confidenceLabel(cohortSummary.confidence, cohortSummary.active_metric)}</span>
                        </div>
                        <button
                          type="button"
                          data-testid="radar-topic-suggest-btn"
                          onClick={async () => {
                            if (!backendOnline) {
                              setToast('主控服务未连接，无法提炼选题建议', 'warning');
                              return;
                            }
                            try {
                              const s = await narralumeApi.getTopicSuggestions(targetMarket);
                              setTopicSuggestions(s.suggestions || []);
                              setToast(
                                s.suggestions.length
                                  ? `已基于 ${s.evidence_count} 条实测样本提炼选题建议`
                                  : s.notice || '当前样本不足，请先采集更多爆款视频',
                                s.suggestions.length ? 'success' : 'warning',
                              );
                            } catch (err) {
                              setToast(`提炼高潜选题失败：${formatApiError(err)}`, 'error');
                            }
                          }}
                          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          提炼高潜选题方向
                        </button>
                      </div>
                    )}

                    {trendAnalytics && (() => {
                      const spreadList = (trendAnalytics.cross_platform_spread ?? trendAnalytics.cross_platform_topics) as Array<Record<string, unknown>> | undefined;
                      const contrast = (trendAnalytics.hit_vs_flop_contrast as Record<string, unknown> | undefined) || {};
                      const backtest = ((trendAnalytics.prediction_backtest ?? trendAnalytics.feedback_backtest) as Record<string, unknown> | undefined) || {};
                      const contrastText =
                        contrast.status === 'COMPUTED'
                          ? `爆款均值 ${Number(contrast.hits_mean || 0).toLocaleString()} vs 尾部 ${Number(contrast.flops_mean || 0).toLocaleString()}（${contrast.hit_to_flop_ratio}×）`
                          : String(contrast.reason || contrast.summary || '至少需 4 条含真实指标样本生成高低分位对照');
                      const btCount = Number(backtest.observations_used ?? backtest.total_feedback_records ?? backtest.sample_count ?? 0);
                      const aiBrief =
                        trendAnalytics.ai_strategic_brief && typeof trendAnalytics.ai_strategic_brief === 'object'
                          ? (trendAnalytics.ai_strategic_brief as Record<string, unknown>)
                          : null;
                      const aiWinningPatterns = Array.isArray(aiBrief?.winning_patterns) ? aiBrief.winning_patterns : [];
                      const aiDramaPitches = Array.isArray(aiBrief?.next_drama_pitches) ? aiBrief.next_drama_pitches : [];
                      const aiSummaryText = typeof aiBrief?.summary === 'string' ? aiBrief.summary.trim() : '';
                      const aiRouteSource = String(trendAnalytics.ai_route_source || '');
                      return (
                        <div className="space-y-3">
                          <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3 text-[11.5px] sm:grid-cols-3">
                            <div>
                              <div className="text-[var(--muted)]">跨平台爆款扩散</div>
                              <div className="mt-0.5 font-semibold text-[var(--text)]">
                                {Array.isArray(spreadList) && spreadList.length > 0
                                  ? `监测到 ${spreadList.length} 个跨端扩散题材`
                                  : '正在积累跨平台样本'}
                              </div>
                            </div>
                            <div>
                              <div className="text-[var(--muted)]">爆款 vs 平庸对照组</div>
                              <div className="mt-0.5 font-semibold text-[var(--text)]">{contrastText}</div>
                            </div>
                            <div>
                              <div className="text-[var(--muted)]">历史回流校验样本</div>
                              <div className="mt-0.5 font-semibold text-[var(--text)]">
                                {btCount} 条真实发布回流
                                {backtest.pearson_correlation != null ? ` · 相关性 r=${backtest.pearson_correlation}` : ''}
                              </div>
                            </div>
                          </div>

                          {aiBrief && (
                            <div
                              data-testid="radar-ai-strategic-brief"
                              className="space-y-2.5 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/25 p-3.5 text-[12px]"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
                                  <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                                  <span>AI 热点商业分析师战略简报</span>
                                </div>
                                {aiRouteSource && (
                                  <span className="rounded-full bg-[var(--surface)] px-2.5 py-0.5 text-[10.5px] text-[var(--muted)]">
                                    {aiRouteSource === 'local_statistical_only' ? '本地统计分析' : `在线 AI 驱动 · ${aiRouteSource}`}
                                  </span>
                                )}
                              </div>
                              {aiSummaryText && <p className="leading-relaxed text-[var(--text)]">{aiSummaryText}</p>}
                              {aiWinningPatterns.length > 0 && (
                                <div className="space-y-1">
                                  <div className="text-[11px] font-medium text-[var(--muted)]">高胜率爆款规律</div>
                                  <ul className="list-disc space-y-1 pl-4 text-[11.5px] text-[var(--text)]">
                                    {aiWinningPatterns.slice(0, 5).map((pat, pIdx) => {
                                      const txt =
                                        typeof pat === 'string'
                                          ? pat
                                          : typeof pat === 'object' && pat
                                            ? String(
                                                (pat as Record<string, unknown>).pattern ||
                                                  (pat as Record<string, unknown>).title ||
                                                  (pat as Record<string, unknown>).summary ||
                                                  (pat as Record<string, unknown>).description ||
                                                  JSON.stringify(pat),
                                              )
                                            : String(pat);
                                      return <li key={pIdx}>{txt}</li>;
                                    })}
                                  </ul>
                                </div>
                              )}
                              {aiDramaPitches.length > 0 && (
                                <div className="space-y-1.5">
                                  <div className="text-[11px] font-medium text-[var(--muted)]">推荐立即开拍的原创选题</div>
                                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
                                    {aiDramaPitches.slice(0, 4).map((pitch, pIdx) => {
                                      const pObj = typeof pitch === 'object' && pitch ? (pitch as Record<string, unknown>) : null;
                                      const pTitle = pObj
                                        ? String(pObj.title || pObj.name || pObj.pitch || `爆款选题 #${pIdx + 1}`)
                                        : String(pitch).slice(0, 36);
                                      const pDesc = pObj
                                        ? String(pObj.logline || pObj.hook || pObj.reason || pObj.summary || '')
                                        : String(pitch);
                                      return (
                                        <div
                                          key={pIdx}
                                          className="flex flex-col justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] p-2.5"
                                        >
                                          <div>
                                            <div className="font-semibold text-[var(--text)]">{pTitle}</div>
                                            {pDesc && pDesc !== pTitle && (
                                              <p className="mt-0.5 text-[11px] leading-snug text-[var(--muted)]">{pDesc}</p>
                                            )}
                                          </div>
                                          <div className="flex justify-end">
                                            <button
                                              type="button"
                                              onClick={async () => {
                                                try {
                                                  const created = await createProjectFromPrompt(
                                                    `基于 AI 热点战略选题《${pTitle}》（${targetMarket}市场）创作高完播原创短剧：${pDesc}`,
                                                    'guided',
                                                  );
                                                  setToast(`已用战略选题《${pTitle.slice(0, 16)}》立项`, 'success');
                                                  navigate(`/projects/${created.id}/guided`);
                                                } catch (err) {
                                                  setToast(`战略选题立项失败：${formatApiError(err)}`, 'error');
                                                }
                                              }}
                                              className="btn-iris rounded-full px-3 py-0.5 text-[11px] font-medium"
                                            >
                                              一键立项
                                            </button>
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })()}
                  </div>
                </details>

                {lastFilterReport && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg)]/70 px-3 py-1.5 text-[11.5px] text-[var(--muted)]">
                    <span>
                      本次定向筛选结果：命中 <strong className="text-[var(--text)]">{lastFilterReport.kept}</strong> 条精准视频 · 自动过滤{' '}
                      <strong className="text-[var(--text)]">{lastFilterReport.dropped}</strong> 条不匹配项
                      {lastFilterReport.noiseDropped > 0 ? `（含 ${lastFilterReport.noiseDropped} 条无关新闻/体育政治噪声）` : ''}
                    </span>
                    <button type="button" onClick={() => setLastFilterReport(null)} className="text-[11px] hover:text-[var(--text)]">
                      关闭提示
                    </button>
                  </div>
                )}

                {/* Preview-Before-Save Curated Picker */}
                {previewRows.length > 0 && (
                  <div data-testid="radar-preview-picker" className="space-y-3 rounded-2xl border border-[var(--accent)]/45 bg-[var(--accent-soft)]/20 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-[13.5px] font-semibold text-[var(--text)]">
                          待收录爆款预览（已勾选 {previewSelectedIdx.length} / {previewRows.length} 条）
                        </div>
                        <p className="text-[11.5px] text-[var(--muted)]">
                          先亲眼挑出真正符合工作室风格的参考视频，未勾选的条目不会进入雷达库。
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                        <button
                          type="button"
                          onClick={() =>
                            setPreviewSelectedIdx(
                              previewSelectedIdx.length === previewRows.length ? [] : previewRows.map((_, i) => i),
                            )
                          }
                          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          {previewSelectedIdx.length === previewRows.length ? '全部取消' : '全选'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setPreviewRows([]);
                            setPreviewSelectedIdx([]);
                          }}
                          className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[var(--muted)] hover:text-[var(--text)]"
                        >
                          放弃本次预览
                        </button>
                        <button
                          type="button"
                          data-testid="radar-commit-preview-btn"
                          disabled={radarBusy || previewSelectedIdx.length === 0}
                          title={
                            previewSelectedIdx.length === 0
                              ? '请先在下方至少勾选 1 条待收录视频'
                              : radarBusy
                                ? '正在入库处理中，请稍候'
                                : '将已勾选的爆款视频收录到热点雷达库'
                          }
                          onClick={handleCommitSelectedPreview}
                          className="btn-iris rounded-full px-4 py-1.5 font-medium disabled:opacity-50"
                        >
                          收录所选 {previewSelectedIdx.length} 条
                        </button>
                      </div>
                    </div>

                    <div className="grid max-h-[360px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 md:grid-cols-2 lg:grid-cols-3">
                      {previewRows.map((row, idx) => {
                        const checked = previewSelectedIdx.includes(idx);
                        const metrics = (row.metrics as Record<string, unknown> | undefined) || {};
                        const views = typeof metrics.views === 'number' ? metrics.views : null;
                        const dur = typeof row.duration_s === 'number' ? row.duration_s : null;
                        const thumb = String(row.thumbnail_url || '');
                        return (
                          <div
                            key={`${String(row.source_id || idx)}-${idx}`}
                            role="button"
                            tabIndex={0}
                            onClick={() =>
                              setPreviewSelectedIdx((prev) => (prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx]))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                setPreviewSelectedIdx((prev) => (prev.includes(idx) ? prev.filter((x) => x !== idx) : [...prev, idx]));
                              }
                            }}
                            className={`flex cursor-pointer gap-2.5 rounded-xl border p-2.5 text-left transition ${
                              checked
                                ? 'border-[var(--accent)] bg-[var(--surface)] shadow-xs'
                                : 'border-[var(--border-subtle)] bg-[var(--surface)]/60 opacity-65 hover:opacity-100'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {}}
                              className="mt-1 shrink-0 accent-[var(--accent)]"
                            />
                            {thumb && (
                              <img
                                src={thumb}
                                alt={String(row.title || '')}
                                className="h-14 w-24 shrink-0 rounded-lg object-cover bg-black/20"
                              />
                            )}
                            <div className="min-w-0 flex-1">
                              <div className="line-clamp-2 text-[12px] font-medium leading-snug text-[var(--text)]">
                                {String(row.title || '')}
                              </div>
                              <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--muted)]">
                                <span className="rounded bg-[var(--bg)] px-1.5 py-0.5 text-[var(--text)]">{String(row.platform || '')}</span>
                                {views !== null && <span className="timecode">{formatCompactNum(views)} 播放</span>}
                                {dur !== null && dur > 0 && <span className="timecode">{formatDur(dur)}</span>}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {topicSuggestions.length > 0 && (
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                    {topicSuggestions.map((ts, idx) => (
                      <div key={idx} className="flex flex-col justify-between gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 p-3 text-[12px]">
                        <div>
                          <div className="font-semibold text-[var(--text)]">
                            推荐题材：{categoryLabel(String(ts.category))}（实测样本 {String(ts.sample_count)} 条）
                          </div>
                          <p className="mt-1 text-[11.5px] text-[var(--muted)]">{String(ts.attribution_reason)}</p>
                        </div>
                        <div className="flex items-center justify-end">
                          <button
                            type="button"
                            onClick={async () => {
                              const catLbl = categoryLabel(String(ts.category));
                              const prompt = `围绕高潜选题「${catLbl}」（${targetMarket}市场）创作一部高完播原创短片：${String(ts.attribution_reason || '')}`;
                              try {
                                const created = await createProjectFromPrompt(prompt, 'guided');
                                setToast(`已用选题「${catLbl}」快速立项，正在进入引导制片`, 'success');
                                navigate(`/projects/${created.id}/guided`);
                              } catch (err) {
                                setToast(`选题立项失败：${formatApiError(err)}`, 'error');
                              }
                            }}
                            className="btn-iris flex items-center gap-1 rounded-full px-3 py-1 text-[11.5px] font-medium"
                          >
                            <Clapperboard className="h-3 w-3" />
                            <span>立即立项拍片</span>
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* Slim Market + Sort + Source Filter Strip Directly Above Video Wall */}
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5 text-[11.5px]">
                  <div className="flex flex-wrap items-center gap-1">
                    {[
                      ['CN', '国内'],
                      ['US', '北美'],
                      ['EU', '欧洲'],
                      ['JP', '日本'],
                      ['KR', '韩国'],
                      ['SEA', '东南亚'],
                    ].map(([code, lbl]) => (
                      <button
                        key={code}
                        type="button"
                        data-testid={`radar-market-${code}`}
                        onClick={() => setTargetMarket(code)}
                        className={`rounded-full border px-2.5 py-0.5 font-medium transition ${
                          targetMarket === code
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <select
                      value={trendSort}
                      onChange={(e) => setTrendSort(e.target.value as 'recent' | 'views_desc' | 'likes_desc')}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11.5px] text-[var(--text)]"
                    >
                      <option value="recent">最新收录</option>
                      <option value="views_desc">播放最高</option>
                      <option value="likes_desc">点赞最高</option>
                    </select>
                    <select
                      value={trendRange}
                      onChange={(e) => setTrendRange(e.target.value as '' | '24h' | '7d' | '30d')}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11.5px] text-[var(--text)]"
                    >
                      <option value="">全部时间</option>
                      <option value="24h">近 24 小时</option>
                      <option value="7d">近 7 天</option>
                      <option value="30d">近 30 天</option>
                    </select>
                    <div className="flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-0.5 text-[11px]">
                      {(
                        [
                          { id: 'all', label: `全部 ${candidates.length}` },
                          { id: 'video', label: `视频 ${videoCount}` },
                          { id: 'search', label: `热搜 ${searchCount}` },
                          { id: 'saved', label: `收藏 ${savedCount}` },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setTrendSourceFilter(f.id)}
                          className={`rounded-full px-2 py-0.5 font-medium transition ${
                            trendSourceFilter === f.id
                              ? 'bg-[var(--surface)] text-[var(--text)] shadow-2xs'
                              : 'text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {f.label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </div>

              {/* Visual Cinema Trend Cards Grid */}
              {filteredCandidates.length === 0 ? (
                <div className="surface-card flex flex-col items-center justify-center gap-3 p-12 text-center">
                  <BarChart3 className="h-8 w-8 text-[var(--muted)]" />
                  <div className="text-[15px] font-semibold text-[var(--text)]">当前地区暂无热点样本</div>
                  <p className="max-w-md text-[12.5px] text-[var(--muted)]">
                    点击上方「先预览挑选」或「按条件精准采集」，按赛道与播放量门槛抓取公开热门视频，并支持一键立项拍片或带入逐镜拆解。
                  </p>
                  <button
                    type="button"
                    disabled={radarBusy}
                    onClick={() => handleCollectLiveTrends(true)}
                    className="btn-iris mt-1 rounded-full px-5 py-2 text-[12.5px] font-medium"
                  >
                    按当前赛道预览 {marketDisplayName[targetMarket] || targetMarket} 爆款视频
                  </button>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                  {filteredCandidates.map((c) => {
                    const cid = String(c.id);
                    const metrics = (c.metrics as Record<string, unknown> | undefined) || {};
                    const prov = (c.provenance as Record<string, unknown> | undefined) || {};
                    const thumb = typeof prov.thumbnail_url === 'string' && prov.thumbnail_url.trim() ? prov.thumbnail_url.trim() : null;
                    const summary = typeof prov.summary === 'string' ? prov.summary.trim() : '';
                    const author = typeof prov.author === 'string' ? prov.author.trim() : '';
                    const hotTag = typeof prov.hot_tag === 'string' ? prov.hot_tag.trim() : '';
                    const durationS = typeof prov.duration_s === 'number' && prov.duration_s > 0 ? prov.duration_s : null;
                    const receiptUrl = typeof prov.source_receipt === 'string' && prov.source_receipt.startsWith('http') ? prov.source_receipt : null;
                    const viewsVal = typeof metrics.views === 'number' && metrics.views > 0 ? metrics.views : null;
                    const likesVal = typeof metrics.likes === 'number' && metrics.likes > 0 ? metrics.likes : null;
                    const searchVal = typeof metrics.search_interest === 'number' && metrics.search_interest > 0 ? metrics.search_interest : null;
                    const searchLabel = typeof metrics.approx_traffic_label === 'string' && metrics.approx_traffic_label ? metrics.approx_traffic_label : null;
                    const isSaved = String(c.disposition || '') === 'saved';

                    const primaryMetricText = viewsVal
                      ? `播放 ${formatCompactNum(viewsVal)}`
                      : searchVal
                        ? `搜索 ${searchLabel || `${formatCompactNum(searchVal)}+`}`
                        : durationS
                          ? `精选短片 ${formatDur(durationS)}`
                          : '实时上榜';

                    return (
                      <article
                        key={cid}
                        data-testid="radar-trend-card"
                        className="surface-card group flex flex-col overflow-hidden transition-all hover:-translate-y-0.5 hover:shadow-xl"
                      >
                        {/* 16:9 Visual Cover Thumbnail with Real Metric & Platform Badges */}
                        <div className="relative aspect-[16/9] w-full overflow-hidden bg-[#141413]">
                          {thumb ? (
                            <img
                              src={thumb}
                              alt={String(c.title)}
                              referrerPolicy="no-referrer"
                              loading="lazy"
                              className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-[1.04]"
                              onError={(e) => {
                                (e.currentTarget as HTMLImageElement).style.display = 'none';
                              }}
                            />
                          ) : (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-gradient-to-br from-[#1C1C1B] to-[#0E0E0D] text-white/40">
                              <Film className="h-6 w-6" />
                              <span className="text-[11px]">{String(c.platform)} · {String(c.market)}</span>
                            </div>
                          )}
                          <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-black/10 to-black/25" />

                          {/* Top badges */}
                          <div className="absolute inset-x-3 top-2.5 flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5">
                              <span className="rounded-full bg-black/68 px-2.5 py-0.5 text-[10.5px] font-semibold text-white backdrop-blur-md">
                                {String(c.platform)}
                              </span>
                              <span className="rounded-full bg-white/18 px-2 py-0.5 text-[10.5px] text-white/95 backdrop-blur-md">
                                {categoryLabel(String(c.category || ''))}
                              </span>
                            </div>
                            <span className="timecode rounded-full bg-black/75 px-2.5 py-0.5 text-[11px] font-semibold text-white backdrop-blur-md">
                              {primaryMetricText}
                            </span>
                          </div>

                          {/* Bottom-left hot tag / likes / duration */}
                          <div className="absolute inset-x-3 bottom-2.5 flex items-center justify-between gap-2 text-[11px] text-white/90">
                            <div className="flex items-center gap-1.5">
                              {hotTag && (
                                <span className="rounded-full bg-[var(--cinema-mark)] px-2 py-0.5 text-[10px] font-semibold text-white">
                                  {hotTag}
                                </span>
                              )}
                              {likesVal && (
                                <span className="timecode rounded-full bg-black/60 px-2 py-0.5 text-[10.5px] backdrop-blur-sm">
                                  赞 {formatCompactNum(likesVal)}
                                </span>
                              )}
                            </div>
                            {durationS && !primaryMetricText.startsWith('精选短片') && (
                              <span className="timecode rounded bg-black/70 px-1.5 py-0.5 text-[10.5px]">
                                {formatDur(durationS)}
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Card Editorial Body */}
                        <div className="flex flex-1 flex-col justify-between p-4">
                          <div>
                            <h3 className="line-clamp-2 text-[14.5px] font-semibold leading-snug text-[var(--text)]" title={String(c.title)}>
                              {String(c.title)}
                            </h3>
                            <p className="mt-1.5 line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">
                              {summary || '公开渠道实时收录的热点题材，点击下方按钮可直接提炼 3 秒开场钩子并启动原创制片。'}
                            </p>
                            {author && (
                              <div className="mt-2 truncate text-[11px] text-[var(--muted-dim)]">
                                来源 / 作者：{author} · {String(c.market)}
                              </div>
                            )}
                          </div>

                          {/* Actionable Creator Bar */}
                          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)] pt-3">
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                data-testid={`radar-create-btn-${cid}`}
                                onClick={() => void handleCreateProjectFromTrend(c)}
                                className="btn-iris flex items-center gap-1 rounded-full px-3 py-1 text-[11.5px] font-medium"
                              >
                                <Clapperboard className="h-3 w-3" />
                                <span>立项拍片</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => handleSendTrendToBreakdown(c)}
                                className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                              >
                                去拆解
                              </button>
                            </div>

                            <div className="flex items-center gap-1">
                              {receiptUrl && (
                                <a
                                  href={receiptUrl}
                                  target="_blank"
                                  rel="noreferrer"
                                  title="查看原始视频或报道"
                                  className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                                >
                                  <ExternalLink className="h-3.5 w-3.5" />
                                </a>
                              )}
                              <button
                                type="button"
                                title="记录一条当前指标增长快照"
                                onClick={async () => {
                                  if (!backendOnline) {
                                    setToast('请先启动主控服务后再记录热点增长快照', 'warning');
                                    return;
                                  }
                                  try {
                                    await narralumeApi.createTrendSnapshot(cid, metrics, 'creator_radar_snapshot');
                                    setToast('已为该爆款追加最新指标快照用于增速对比', 'success');
                                  } catch (err) {
                                    setToast(`记录增长快照失败：${formatApiError(err)}`, 'error');
                                  }
                                }}
                                className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                              >
                                快照
                              </button>
                              <button
                                type="button"
                                title={isSaved ? '已收藏' : '收藏到灵感池'}
                                onClick={async () => {
                                  try {
                                    if (backendOnline) {
                                      await narralumeApi.setCandidateDisposition(cid, 'save');
                                    }
                                    setCandidates((prev) => prev.map((x) => (String(x.id) === cid ? { ...x, disposition: 'saved' } : x)));
                                    setToast('已收藏该热点用于后续原创改编', 'success');
                                  } catch (err) {
                                    setToast(`收藏热点失败：${formatApiError(err)}`, 'error');
                                  }
                                }}
                                className={`flex h-7 w-7 items-center justify-center rounded-full transition ${
                                  isSaved
                                    ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                                    : 'text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                                }`}
                              >
                                <Bookmark className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                title="屏蔽此无关热点"
                                onClick={async () => {
                                  try {
                                    if (backendOnline) {
                                      await narralumeApi.setCandidateDisposition(cid, 'exclude');
                                    }
                                    setCandidates((prev) => prev.filter((x) => String(x.id) !== cid));
                                    setToast('已屏蔽该条热点', 'success');
                                  } catch (err) {
                                    setToast(`屏蔽热点失败：${formatApiError(err)}`, 'error');
                                  }
                                }}
                                className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--error)]/10 hover:text-[var(--error)]"
                              >
                                <EyeOff className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })()}

        {tab === 'breakdown' && (
          <div className="space-y-4">
            {/* Primary Hero Above the Fold: Dual-Video Sync Breakdown & OOUX Shot Logsheet */}
            <ViralBreakdownLogsheet
              projectId={pid}
              libraryAssets={libraryAssets}
              selectedRefAssetId={selectedRefAssetId}
              refKeyframeUrl={refKeyframeUrl}
              sourcePreviewUrl={sourceProject?.shots?.[0]?.preview_url || sourceProject?.cover_url}
              refUrl={refUrl}
              refPermission={refPermission}
              autoDownloadUrl={autoDownloadUrl}
              syncFrame={syncFrame}
              refId={refId}
              analyzedRefIds={analyzedRefIds}
              refRevision={refRevision}
              analysisData={analysisData}
              recipeTraits={sanitizedRecipeTraits}
              recipeConflicts={sanitizedRecipeConflicts}
              videoMd={sanitizedVideoMd}
              busy={breakdownBusy}
              deepeningShotId={deepeningShotId}
              onSelectRefAsset={(id) => {
                setSelectedRefAssetId(id);
                if (id) setRefKeyframeUrl(`/api/v1/assets/${id}/content`);
              }}
              onAssetUploaded={(created: VisualPickerAsset) => {
                const lib = created as unknown as LibraryAsset;
                setLibraryAssets((prev) => [lib, ...prev.filter((x) => x.id !== lib.id)]);
                setUploadedAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                setSelectedRefAssetId(created.id);
                setRefKeyframeUrl(`/api/v1/assets/${created.id}/content`);
              }}
              onRefUrlChange={setRefUrl}
              onPermissionChange={setRefPermission}
              onAutoDownloadChange={setAutoDownloadUrl}
              onSyncFrameChange={setSyncFrame}
              onAnalyze={handleAnalyzeReference}
              onShotCommand={handleRefShotCommand}
              onFuseReferences={handleFuseReferences}
              onProceedAdapt={() => setTab('adapt')}
              onDeepenShot={(_idx, shot) => void handleDeepenCurrentShotL3(shot.shot_id)}
              onElementSwapShot={(idx, shot) => handleElementSwapForShot(idx, shot)}
            />

            {/* Compact Breakdown Governance Toolbar (Moved Below Logsheet) */}
            <section
              data-testid="viral-breakdown-governance-bar"
              className="surface-card space-y-2.5 p-3.5 text-[12px]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    data-testid="viral-analysis-coverage-badge"
                    title={coverageInfo.detail}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                      coverageInfo.tier === 'L3'
                        ? 'border-[var(--success)]/45 bg-[var(--success)]/12 text-[var(--success)]'
                        : coverageInfo.tier === 'L2'
                          ? 'border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--text)]'
                          : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)]'
                    }`}
                  >
                    <span
                      className={`h-1.5 w-1.5 rounded-full ${
                        coverageInfo.tier === 'L3'
                          ? 'bg-[var(--success)]'
                          : coverageInfo.tier === 'L2'
                            ? 'bg-[var(--accent)]'
                            : 'bg-[var(--muted-dim)]'
                      }`}
                    />
                    <span>覆盖：{coverageInfo.label}</span>
                  </span>
                  {coverageInfo.reaExecuted && (
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                      视觉预检完成
                    </span>
                  )}
                  <select
                    aria-label="拆解目标"
                    data-testid="viral-goal-profile-select"
                    title={GOAL_PROFILE_META[breakdownProfile].desc}
                    value={breakdownProfile}
                    onChange={(e) => setBreakdownProfile(e.target.value as ReferenceBreakdownProfileKey)}
                    className="rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--text)]"
                  >
                    {(Object.keys(GOAL_PROFILE_META) as ReferenceBreakdownProfileKey[]).map((key) => (
                      <option key={key} value={key}>
                        {GOAL_PROFILE_META[key].label}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    data-testid="viral-deepen-shot-btn"
                    disabled={!refId || viralOpsBusy !== null}
                    onClick={() => void handleDeepenCurrentShotL3()}
                    title={
                      !refId
                        ? '请先在上方导入并完成至少一次参考视频拆解后再深化单镜语义'
                        : viralOpsBusy !== null
                          ? '当前拆解任务进行中，请稍候'
                          : activePlayheadShot?.shot_id
                            ? `对当前镜头（${activePlayheadShot.shot_id}）补充深度视觉语义解析`
                            : '深化当前镜头深度视觉语义'
                    }
                    className="btn-iris flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium disabled:opacity-45"
                  >
                    {viralOpsBusy === 'deepen' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                    <span>深化当前镜</span>
                  </button>
                  <button
                    type="button"
                    data-testid="viral-backfill-foreshadow-btn"
                    disabled={(analyzedRefIds.length === 0 && !refId) || viralOpsBusy !== null}
                    title={
                      analyzedRefIds.length === 0 && !refId
                        ? '请先拆解或导入参考视频后再执行跨集视觉伏笔回查'
                        : viralOpsBusy !== null
                          ? '当前有拆解操作进行中，请稍候'
                          : '按关键词在前序已拆解镜头中检索道具与视觉伏笔'
                    }
                    onClick={() => setShowForeshadowPanel((v) => !v)}
                    className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-45"
                  >
                    <Search className="h-3 w-3" />
                    <span>伏笔回查</span>
                  </button>
                  <button
                    type="button"
                    data-testid="viral-sync-aux-btn"
                    disabled={!recipeId || viralOpsBusy !== null}
                    title={
                      !recipeId
                        ? '完成视频拆解并生成配方后，可一键同步异步语音/字幕识别结果'
                        : viralOpsBusy !== null
                          ? '当前操作执行中，请稍候'
                          : '将辅助算力机完成的对白转写与字幕提取结果同步写入配方'
                    }
                    onClick={() => void handleSyncRecipeAuxResults()}
                    className="flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-45"
                  >
                    {viralOpsBusy === 'sync_aux' ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                    <span>同步配音/字幕</span>
                  </button>
                  <button
                    type="button"
                    data-testid="viral-series-ingest-toggle-btn"
                    onClick={() => setShowSeriesIngestPanel((v) => !v)}
                    className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                  >
                    {showSeriesIngestPanel ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                    <FolderPlus className="h-3 w-3" />
                    <span>整剧导入 ({analyzedRefIds.length})</span>
                  </button>
                  <button
                    type="button"
                    data-testid="viral-revoke-auth-btn"
                    disabled={!refId || viralOpsBusy !== null}
                    title={
                      !refId
                        ? '当前尚无已导入的活动参考视频可撤回授权'
                        : viralOpsBusy !== null
                          ? '当前操作执行中，请稍候'
                          : '撤回该参考素材授权并阻断后续拆解与翻拍派发'
                    }
                    onClick={() => void handleRevokeReferenceAuthorization()}
                    className="flex items-center gap-1 rounded-full border border-[var(--error)]/55 bg-[var(--error)]/12 px-2.5 py-1 text-[11px] font-medium text-[var(--error)] hover:bg-[var(--error)]/20 disabled:border-[var(--border)] disabled:bg-[var(--surface-raised)] disabled:text-[var(--muted)] disabled:opacity-75"
                  >
                    {viralOpsBusy === 'revoke' ? <Loader2 className="h-3 w-3 animate-spin" /> : <ShieldOff className="h-3 w-3" />}
                    <span>撤回授权</span>
                  </button>
                </div>
              </div>

              {viralOpsNotice && (
                <div
                  data-testid="viral-ops-notice"
                  className={`rounded-xl border px-3 py-2 text-[11.5px] ${
                    viralOpsNotice.kind === 'err'
                      ? 'border-[var(--error)]/45 bg-[var(--error)]/10 text-[var(--error)]'
                      : viralOpsNotice.kind === 'warn'
                        ? 'border-[var(--warning)]/45 bg-[var(--warning)]/10 text-[var(--text)]'
                        : 'border-[var(--success)]/40 bg-[var(--success)]/10 text-[var(--text)]'
                  }`}
                >
                  {viralOpsNotice.text}
                </div>
              )}

              {/* Collapsible Cross-Episode Visual Foreshadow Backfill */}
              {showForeshadowPanel && (
                <div
                  data-testid="viral-foreshadow-panel"
                  className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={foreshadowQuery}
                      onChange={(e) => setForeshadowQuery(e.target.value)}
                      placeholder="输入需跨集回查的视觉伏笔/道具/线索（如：红色雨伞、怀表裂痕、灯塔密码）…"
                      className="min-w-[220px] flex-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                    />
                    <button
                      type="button"
                      disabled={viralOpsBusy !== null}
                      onClick={() => void handleBackfillForeshadow()}
                      className="btn-iris flex items-center gap-1 rounded-full px-4 py-1.5 text-[11.5px] font-medium disabled:opacity-50"
                    >
                      {viralOpsBusy === 'foreshadow' ? <Loader2 className="h-3 w-3 animate-spin" /> : <Search className="h-3 w-3" />}
                      <span>立即回查前面集数</span>
                    </button>
                  </div>
                  {foreshadowResult && (
                    <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] p-2.5 text-[11.5px] text-[var(--muted)]">
                      {Array.isArray(foreshadowResult.targets) && foreshadowResult.targets.length > 0 ? (
                        <ul className="space-y-1">
                          {(foreshadowResult.targets as Array<Record<string, unknown>>).slice(0, 8).map((t, i) => (
                            <li key={i} className="text-[var(--text)]">
                              • 参考 {String(t.reference_id || '').slice(0, 8)} · 镜头 {String(t.shot_id || '-')}：命中{' '}
                              {Array.isArray(t.matched_keywords) ? (t.matched_keywords as string[]).join('、') : '线索'}
                              {Array.isArray(t.matched_sources) && t.matched_sources.length > 0
                                ? `（来源：${(t.matched_sources as string[]).join('/')}）`
                                : ''}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <span>已完成跨集视觉线索索引回查，未在前序已拆解镜头中命中对应关键词。</span>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Collapsible Multi-Episode Authorized Reference Series Ingest & Aggregate Panel */}
              {showSeriesIngestPanel && (
                <div
                  data-testid="viral-series-ingest-panel"
                  className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="text-[13px] font-semibold text-[var(--text)]">多集授权参考剧集批量导入与跨集聚合</div>
                      <div className="text-[11px] text-[var(--muted)]">
                        仅限自有版权或明确商业授权素材，支持整季播放列表或本地多集视频批量接入并按 {GOAL_PROFILE_META[breakdownProfile].shortLabel} 拆解。
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid="viral-series-aggregate-btn"
                      disabled={(analyzedRefIds.length === 0 && !refId) || viralOpsBusy !== null}
                      title={
                        analyzedRefIds.length === 0 && !refId
                          ? '请先批量导入或拆解至少一集参考视频后再执行整剧聚合'
                          : viralOpsBusy !== null
                            ? '当前操作进行中，请稍候'
                            : '汇总多集参考视频的跨集节奏与叙事骨架'
                      }
                      onClick={() => void handleAggregateSeriesReferences()}
                      className="rounded-full border border-[var(--accent)] bg-[var(--accent-soft)] px-3.5 py-1 text-[11.5px] font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-45"
                    >
                      {viralOpsBusy === 'series_aggregate' ? '正在聚合整剧…' : '聚合整剧跨集结构'}
                    </button>
                  </div>

                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                    <input
                      type="text"
                      value={seriesIngestTitle}
                      onChange={(e) => setSeriesIngestTitle(e.target.value)}
                      placeholder="参考剧集名称（如：都市悬疑短剧参考 S01）"
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                    />
                    <select
                      value={seriesIngestPermission}
                      onChange={(e) => setSeriesIngestPermission(e.target.value as 'owned' | 'licensed')}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                    >
                      <option value="owned">自有版权</option>
                      <option value="licensed">明确商业授权</option>
                    </select>
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[11.5px]">
                      <label className="flex cursor-pointer items-center gap-1.5 text-[var(--text)]">
                        <input
                          type="checkbox"
                          checked={seriesIngestAllowPlaylist}
                          onChange={(e) => setSeriesIngestAllowPlaylist(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        <span>解析合集列表</span>
                      </label>
                      <label className="flex items-center gap-1 text-[var(--muted)]">
                        <span>上限</span>
                        <input
                          type="number"
                          min={1}
                          max={100}
                          value={seriesIngestMaxEps}
                          onChange={(e) => setSeriesIngestMaxEps(Math.max(1, Math.min(100, Number(e.target.value) || 24)))}
                          className="timecode w-12 rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5 text-right text-[var(--text)]"
                        />
                        <span>集</span>
                      </label>
                    </div>
                  </div>

                  <textarea
                    rows={2}
                    data-testid="viral-series-urls-input"
                    value={seriesIngestUrls}
                    onChange={(e) => setSeriesIngestUrls(e.target.value)}
                    placeholder="每行粘贴一个已授权剧集或播放列表链接（可选；也可直接勾选下方本地多集视频）…"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-[12px] text-[var(--text)]"
                  />

                  {videoLibraryAssets.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="text-[11px] font-medium text-[var(--muted)]">
                        或勾选本地素材库多集视频（已选 {seriesIngestAssetIds.length} 集）：
                      </div>
                      <div className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
                        {videoLibraryAssets.slice(0, 20).map((a) => {
                          const picked = seriesIngestAssetIds.includes(a.id);
                          return (
                            <button
                              key={a.id}
                              type="button"
                              onClick={() =>
                                setSeriesIngestAssetIds((prev) =>
                                  prev.includes(a.id) ? prev.filter((x) => x !== a.id) : [...prev, a.id],
                                )
                              }
                              className={`rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                                picked
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                              }`}
                            >
                              {picked ? '✓ ' : '+ '}
                              {formatCleanRefAssetTitle(a)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <button
                      type="button"
                      data-testid="viral-series-ingest-submit-btn"
                      disabled={viralOpsBusy !== null}
                      onClick={() => void handleIngestViralSeries()}
                      className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium disabled:opacity-50"
                    >
                      {viralOpsBusy === 'series_ingest' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <FolderPlus className="h-3.5 w-3.5" />}
                      <span>批量导入授权参考剧集</span>
                    </button>
                  </div>

                  {seriesAggregateResult && (
                    <div
                      data-testid="viral-series-aggregate-result"
                      className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] p-3 text-[11.5px]"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[var(--text)]">
                          整剧跨集聚合：{String(seriesAggregateResult.series_title || '多集参考')}
                        </span>
                        <span className="timecode text-[var(--muted)]">
                          {String(seriesAggregateResult.episode_count || 0)} 集 · 实测 {String(seriesAggregateResult.total_shots_observed || 0)} 镜 ·{' '}
                          {String(seriesAggregateResult.total_duration_s || 0)}s · 对白 {String(seriesAggregateResult.dialogue_lines_extracted || 0)} 句
                        </span>
                      </div>
                      {Array.isArray(seriesAggregateResult.episodes) && seriesAggregateResult.episodes.length > 0 && (
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                          {(seriesAggregateResult.episodes as Array<Record<string, unknown>>).slice(0, 8).map((ep, i) => (
                            <div key={i} className="rounded-lg bg-[var(--bg)]/70 px-2.5 py-1.5">
                              <div className="font-medium text-[var(--text)]">
                                第 {String(ep.episode_number ?? i + 1)} 集 · {String(ep.shot_count ?? 0)} 镜 / {String(ep.duration_s ?? 0)}s
                              </div>
                              <div className="truncate text-[11px] text-[var(--muted)]">
                                {sanitizeRawEnumText(String(ep.narrative_arc || ep.hook_strategy || '已提取结构骨架'))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* On-Demand Element-Swap Remake Card (Below Logsheet; Auto-Expands & Scrolls on Shot Action!) */}
            <section
              ref={elementSwapSectionRef}
              data-testid="viral-element-swap-card"
              className="surface-card overflow-hidden text-[12px]"
            >
              <button
                type="button"
                data-testid="viral-element-swap-toggle-btn"
                onClick={() => setShowElementSwapPanel((v) => !v)}
                className="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left transition hover:bg-[var(--surface-raised)]/50"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Wand2 className="h-4 w-4 text-[var(--accent)]" />
                  <span className="text-[13.5px] font-semibold text-[var(--text)]">
                    元素替换式复刻（保留原片动作运镜 · 替换主角/商品/场景）
                  </span>
                  <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[10.5px] text-[var(--muted)]">
                    须签署商用授权确认
                  </span>
                </div>
                <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--muted)]">
                  <span>{showElementSwapPanel ? '收起' : '展开配置'}</span>
                  {showElementSwapPanel ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                </div>
              </button>

              {showElementSwapPanel && (
                <div className="space-y-3.5 border-t border-[var(--border-subtle)] bg-[var(--bg)]/55 p-4">
                  {!refId && (
                    <div className="rounded-xl border border-[var(--warning)]/40 bg-[var(--warning)]/10 px-3 py-2 text-[11.5px] text-[var(--text)]">
                      提示：请先在上方拉片台导入并完成至少一次参考视频拆解，绑定参考原片后即可一键派发元素替换式复刻。
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="space-y-1.5">
                      <div className="font-medium text-[var(--text)]">替换目标类型</div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(
                          [
                            { id: 'character', label: '替换人物' },
                            { id: 'product', label: '替换商品' },
                            { id: 'scene', label: '替换场景' },
                          ] as const
                        ).map((opt) => (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => setSwapTarget(opt.id)}
                            className={`rounded-lg border py-1.5 text-[11.5px] font-medium transition ${
                              swapTarget === opt.id
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="font-medium text-[var(--text)]">动作迁移模式</div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(
                          [
                            { id: 'wan_animate2', label: '动作运镜精准驱动（推荐）' },
                            { id: 'wan21_scail2', label: '人物姿态深度替换' },
                          ] as const
                        ).map((vOpt) => (
                          <button
                            key={vOpt.id}
                            type="button"
                            onClick={() => setSwapVariant(vOpt.id)}
                            className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition ${
                              swapVariant === vOpt.id
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]'
                                : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {vOpt.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <div className="font-medium text-[var(--text)]">
                      选择要替换进去的{swapTarget === 'character' ? '人物' : swapTarget === 'product' ? '商品' : '场景'}参考图
                    </div>
                    <VisualAssetPicker
                      assets={libraryAssets as unknown as VisualPickerAsset[]}
                      selectedIds={swapTargetAssetId ? [swapTargetAssetId] : []}
                      onChange={(ids) => setSwapTargetAssetId(ids[0] || '')}
                      mode="single"
                      filterMime="image/"
                      projectId={pid}
                      allowUpload
                      compact
                      maxItems={12}
                      uploadLabel="上传替换参考图"
                      emptyHint="拖入或点选用于替换原片主角/商品/场景的高清参考图"
                      onUploaded={(created) => {
                        const lib = created as unknown as LibraryAsset;
                        setLibraryAssets((prev) => [lib, ...prev.filter((x) => x.id !== lib.id)]);
                        setUploadedAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                        setSwapTargetAssetId(created.id);
                      }}
                    />
                  </div>

                  <label className="block space-y-1">
                    <span className="font-medium text-[var(--muted)]">画面替换引导描述（选填）</span>
                    <input
                      type="text"
                      value={swapPrompt}
                      onChange={(e) => setSwapPrompt(e.target.value)}
                      placeholder="例如：完整保留原片运镜与肢体节奏，将主体自然替换为身穿新中式外套的新主角，光影与背景无缝贴合…"
                      className="w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-[12px] text-[var(--text)]"
                    />
                  </label>

                  {/* Mandatory Legal Consent Gate */}
                  <div className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
                    <label className="flex cursor-pointer items-start gap-2 text-[12px] text-[var(--text)]">
                      <input
                        type="checkbox"
                        data-testid="element-swap-consent-checkbox"
                        checked={swapAuthorized}
                        onChange={(e) => setSwapAuthorized(e.target.checked)}
                        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
                      />
                      <span className="font-medium leading-snug">
                        我确认已获得原片与替换人物/品牌肖像的合法商用授权
                      </span>
                    </label>
                    <input
                      type="text"
                      data-testid="element-swap-consent-holder"
                      value={swapConsentHolder}
                      onChange={(e) => setSwapConsentHolder(e.target.value)}
                      placeholder="必填：授权主体 / 书面授权备注（如：品牌方授权函 #2026-08 / 自有出镜演员肖像授权）"
                      className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                    />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] text-[var(--muted)]">
                      {!swapAuthorized || !swapConsentHolder.trim()
                        ? '勾选上方合法授权确认并填写授权主体后方可派发任务'
                        : '授权信息将随任务一同留痕归档'}
                    </span>
                    <button
                      type="button"
                      data-testid="element-swap-submit-btn"
                      disabled={
                        swapBusy || !refId || !swapTargetAssetId || !swapAuthorized || !swapConsentHolder.trim()
                      }
                      onClick={() => void handleDispatchElementSwap()}
                      className="btn-iris flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-semibold disabled:opacity-45"
                    >
                      {swapBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}
                      <span>{swapBusy ? '正在派发替换任务…' : '派发元素替换式复刻任务'}</span>
                    </button>
                  </div>

                  {swapReceipt && (() => {
                    const stLow = String(swapReceipt.state || '').toLowerCase();
                    const isActive = SWAP_JOB_ACTIVE_STATES.has(stLow);
                    const isFailed = stLow === 'failed';
                    const isSucceeded = stLow === 'succeeded' || stLow === 'completed';
                    const isWaiting = stLow === 'waiting_device' || stLow === 'retry_wait';
                    const statusLabel = SWAP_JOB_STATE_LABELS[stLow] || '处理中';
                    const progPct =
                      typeof swapReceipt.progress === 'number' && Number.isFinite(swapReceipt.progress)
                        ? Math.round(swapReceipt.progress <= 1 ? swapReceipt.progress * 100 : swapReceipt.progress)
                        : null;
                    const rawIssue = swapReceipt.error_message || swapReceipt.wait_reason || '';
                    const needsModelOrGuidance =
                      isFailed ||
                      isWaiting ||
                      /WAITING_MODEL|WAITING_NODE|WAITING_ENGINE|WAITING_DEVICE|safetensors|model.*not.*found|缺少/i.test(rawIssue);
                    const friendlyGuidance = rawIssue
                      ? formatFriendlyJobError(rawIssue)
                      : isFailed
                        ? '元素替换任务未能完成，请检查本地算力机与所需模型权重后重试。'
                        : '';

                    return (
                      <div
                        data-testid="element-swap-receipt"
                        className={`space-y-2 rounded-xl border px-3.5 py-2.5 text-[11.5px] text-[var(--text)] ${
                          isFailed
                            ? 'border-[var(--error)]/40 bg-[var(--error)]/10'
                            : isSucceeded
                              ? 'border-[var(--success)]/45 bg-[var(--success)]/12'
                              : isWaiting
                                ? 'border-[var(--warning)]/40 bg-[var(--warning)]/10'
                                : 'border-[var(--accent)]/35 bg-[var(--accent-soft)]/30'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            {isActive && <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />}
                            {isSucceeded && <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" />}
                            {isFailed && <AlertTriangle className="h-3.5 w-3.5 text-[var(--error)]" />}
                            <span className="font-medium">
                              替换任务 #{swapReceipt.job_id.slice(0, 8)}
                            </span>
                            <span
                              data-testid="element-swap-status-badge"
                              className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                                isFailed
                                  ? 'bg-[var(--error)]/15 text-[var(--error)]'
                                  : isSucceeded
                                    ? 'bg-[var(--success)]/15 text-[var(--success)]'
                                    : 'bg-[var(--surface)] text-[var(--text)]'
                              }`}
                            >
                              {statusLabel}
                              {stLow === 'running' && progPct !== null ? ` · ${progPct}%` : ''}
                            </span>
                          </div>
                          <span className="text-[11px] text-[var(--success)]">
                            {swapReceipt.consent_recorded ? '✓ 商用授权声明已留痕' : '授权待核验'}
                          </span>
                        </div>

                        {needsModelOrGuidance && friendlyGuidance && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)]/90 px-3 py-2 text-[11.5px]">
                            <span className="leading-relaxed text-[var(--text)]">{friendlyGuidance}</span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => navigate('/settings?tab=models')}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/60 bg-[var(--accent-soft)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                              >
                                <Settings2 className="h-3 w-3" />
                                <span>前往「设置 → 模型与能力组合」</span>
                              </button>
                              {isFailed && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    void narralumeApi
                                      .retryJob(swapReceipt.job_id)
                                      .then(() => {
                                        setSwapReceipt((prev) =>
                                          prev ? { ...prev, state: 'queued', error_message: null, wait_reason: null } : prev,
                                        );
                                        setToast('已重新提交元素替换式复刻任务', 'success');
                                      })
                                      .catch((err) => setToast(`重试失败：${formatApiError(err)}`, 'error'));
                                  }}
                                  className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  <span>重试</span>
                                </button>
                              )}
                            </div>
                          </div>
                        )}

                        {isSucceeded && swapReceipt.output_preview_url && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--success)]/30 bg-[var(--surface)] px-3 py-2">
                            <span className="text-[11.5px] text-[var(--text)]">
                              替换成片已自动存入当前工程素材库，可立即查看或载入时间线精剪。
                            </span>
                            <button
                              type="button"
                              onClick={() => navigate('/media?tab=assets')}
                              className="btn-iris inline-flex items-center gap-1 rounded-full px-3 py-1 text-[11px] font-medium"
                            >
                              <span>前往素材库查看成片</span>
                              <ArrowRight className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'monitor' && <PublishMonitorPanel />}

        {tab === 'shorts' && (
          <LongToShortsPanel
            projectId={pid}
            initialAssetId={selectedRefAssetId || undefined}
            libraryAssets={libraryAssets}
            backendOnline={backendOnline}
            onAssetUploaded={(created) => {
              setLibraryAssets((prev) => [created, ...prev.filter((x) => x.id !== created.id)]);
              setUploadedAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
            }}
          />
        )}

        {tab === 'adapt' && (() => {
          const marketPills = [
            { code: 'US', lang: 'en-US', shortLabel: '北美 US', langLabel: '美式英语 · 本土改写', style: '强钩子快节奏 · TikTok / Reels / Shorts' },
            { code: 'JP', lang: 'ja-JP', shortLabel: '日本 JP', langLabel: '日语短剧语境', style: '细腻情绪留白 · 悬疑反转张力' },
            { code: 'KR', lang: 'ko-KR', shortLabel: '韩国 KR', langLabel: '韩语情感短剧', style: '高戏剧冲突 · 特写情绪推进' },
            { code: 'EU', lang: 'en-GB', shortLabel: '欧洲 EU', langLabel: '欧式英语母版', style: '电影质感叙事 · 品牌高级克制' },
            { code: 'SEA', lang: 'id-ID', shortLabel: '东南亚 SEA', langLabel: '印尼/泰语本土化', style: '直给爽感开场 · 高互动完播节奏' },
            { code: 'CN', lang: 'zh-CN', shortLabel: '中文 CN', langLabel: '中文原创短剧', style: '3 秒黄金悬念 · 抖音/红果竖屏' },
          ] as const;
          const adaptModes = [
            { id: 'structure_borrow', title: '结构借鉴', desc: '保留节奏骨架，全新原创剧情' },
            { id: 'theme_swap', title: '题材替换', desc: '平移高完播结构至新行业或产品' },
            { id: 'deep_rewrite', title: '深度重构', desc: '全面重写冲突、人设与台词' },
            { id: 'localize', title: '跨文化改编', desc: '按目标海外市场重写语境与表达' },
            { id: 'multi_ref_fusion', title: '多参考融合', desc: '融合多部爆款钩子与转折节奏' },
            { id: 'creative_upgrade', title: '创意升级', desc: '强化画面视觉冲击与评论钩子' },
          ] as const;
          const activeModeMeta = adaptModes.find((m) => m.id === adaptMode) || adaptModes[3];
          const hookPool = ['视觉悬念开场', '人物台词冲突', '结果倒叙直击', '情绪特写切入'];
          const endingPool = ['留白反转', '下集预告', '互动提问引导', '品牌行动号召'];
          const matrixLangPool = ['en-US', 'ja-JP', 'ko-KR', 'es-ES', 'zh-CN'];
          const activeLangCount = Math.max(1, selectedMatrixLangs.length);
          const comboCount = Math.max(1, selectedHooks.length * selectedEndings.length * activeLangCount);
          const uniqueSlots = 1 + selectedHooks.length + selectedEndings.length;
          const totalSlots = comboCount * 3;
          const estReusePct = Math.max(0, Math.min(88, Math.round((1 - uniqueSlots / Math.max(1, totalSlots)) * 100)));
          const isSimilarityBlocked = adpQaState === 'SIMILARITY_WARNING_REQUIRES_REWRITE' || adpQaState === 'BLOCKED_SIMILARITY';

          // Compact Originality Summary Calculation (Replaces heavy stacked audit walls)
          const simDims = (similarityReport?.dimensions as Record<string, Record<string, unknown>> | undefined) || {};
          const simStatus = String(similarityReport?.status || '');
          const simIsWarn = simStatus === 'WARN_HIGH_OVERLAP' || isSimilarityBlocked;
          const simIsIncomplete = simStatus === 'INCOMPLETE_AUDIT' || adpQaState === 'ORIGINALITY_INCOMPLETE_REQUIRES_SOURCE_EVIDENCE';
          const maxSimPct =
            similarityReport && typeof similarityReport.max_similarity === 'number'
              ? Math.round(similarityReport.max_similarity * 100)
              : null;
          const auditDimSpecs: Array<{ key: string; shortLabel: string; label: string }> = [
            { key: 'text_tfidf', shortLabel: '台词', label: '剧本与台词原创度' },
            { key: 'plot_structure', shortLabel: '节拍', label: '叙事节拍差异度' },
            { key: 'visual_dhash', shortLabel: '画面', label: '画面构图视觉指纹' },
            { key: 'audio_rhythm', shortLabel: '声画', label: '配乐与人声节奏独立性' },
            ...(simDims.anti_reskin
              ? [{ key: 'anti_reskin', shortLabel: '反洗稿', label: '反“换名洗稿”事件骨架' }]
              : []),
          ];
          const auditRows = auditDimSpecs.map((d) => {
            const info = simDims[d.key];
            let numSim: number | null = null;
            if (info) {
              for (const k of ['similarity', 'max_similarity', 'skeleton_similarity', 'semantic_similarity_score', 'bpm_similarity']) {
                if (typeof info[k] === 'number' && Number.isFinite(info[k] as number)) {
                  numSim = info[k] as number;
                  break;
                }
              }
            }
            const st = info ? String(info.status || info.verdict || '').toUpperCase() : '';
            const risk = info ? String(info.reskin_risk || '').toLowerCase() : '';
            const unmeasured = st === 'UNOBSERVED' || st === 'NOT_MEASURED' || st === 'UNMEASURED' || st === 'INCOMPLETE_AUDIT';
            const origPct: number | null = numSim !== null ? Math.max(0, Math.min(100, Math.round((1 - numSim) * 100))) : null;
            const isRowWarn =
              st === 'WARN_HIGH_OVERLAP' ||
              st === 'WARN_RESKIN_DETECTED' ||
              st === 'BLOCKED_SIMILARITY' ||
              risk === 'high' ||
              (origPct !== null && origPct < 55);
            return {
              ...d,
              origPct,
              measured: origPct !== null && !unmeasured,
              isRowWarn,
            };
          });

          return (
            <div className="space-y-4">
              {/* ONE Razor-Clean Top Configuration Bar (Replaces 18-Card Wall: 6 Projects + 6 Modes + 6 Markets) */}
              <section
                data-testid="viral-adapt-config-bar"
                className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3 shadow-2xs"
              >
                {/* Row 1: Blueprint Project Dropdown + Compact Segmented Market Pills + Aspect & Duration */}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-2.5">
                    <StudioSelect
                      testId="viral-bound-project-select"
                      ariaLabel="选择蓝本工程"
                      value={resolvedSelectPid}
                      onValueChange={handleBindProjectChange}
                      options={projectSelectOptions}
                      className="h-8 min-w-[200px] max-w-[280px] rounded-xl border-[var(--border)] bg-[var(--bg)]/80 px-2.5 py-1 text-[12px] [&>span:first-child]:truncate"
                    />

                    <span className="hidden h-4 w-px bg-[var(--border-subtle)] xl:inline-block" />

                    <div
                      role="group"
                      aria-label="目标发行市场"
                      className="inline-flex flex-wrap items-center gap-0.5 rounded-xl bg-[var(--surface-raised)] p-0.5"
                    >
                      {marketPills.map((mc) => {
                        const selected = targetMarket === mc.code;
                        return (
                          <StudioTooltip key={mc.code} content={`${mc.langLabel} · ${mc.style}`}>
                            <button
                              type="button"
                              data-testid={`adapt-market-${mc.code}`}
                              onClick={() => {
                                setTargetMarket(mc.code);
                                setTargetLang(mc.lang);
                              }}
                              className={`rounded-lg px-2.5 py-1 text-[11.5px] transition-all ${
                                selected
                                  ? 'bg-[var(--surface)] font-semibold text-[var(--text)] shadow-2xs'
                                  : 'text-[var(--muted)] hover:text-[var(--text)]'
                              }`}
                            >
                              {mc.shortLabel}
                            </button>
                          </StudioTooltip>
                        );
                      })}
                    </div>
                  </div>

                  {/* Aspect & Duration Compact Selector + Return to Project */}
                  <div className="flex flex-wrap items-center gap-2">
                    <div
                      role="group"
                      aria-label="成片画幅"
                      className="inline-flex items-center gap-0.5 rounded-xl bg-[var(--surface-raised)] p-0.5"
                    >
                      {(['9:16', '16:9', '1:1'] as const).map((r) => (
                        <button
                          key={r}
                          type="button"
                          onClick={() => setAdaptAspect(r)}
                          className={`timecode rounded-lg px-2 py-1 text-[11.5px] transition-all ${
                            adaptAspect === r
                              ? 'bg-[var(--surface)] font-semibold text-[var(--text)] shadow-2xs'
                              : 'text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {r}
                        </button>
                      ))}
                    </div>

                    <StudioSelect
                      ariaLabel="成片时长"
                      value={String(adaptSeconds)}
                      onValueChange={(v) => setAdaptSeconds(Number(v))}
                      options={[
                        { value: '15', label: '15s' },
                        { value: '30', label: '30s' },
                        { value: '60', label: '60s' },
                        { value: '90', label: '90s' },
                      ]}
                      className="timecode h-8 min-w-[72px] rounded-xl border-[var(--border)] bg-[var(--bg)]/80 px-2.5 py-1 text-[12px]"
                    />

                    {sourceProject && (
                      <button
                        type="button"
                        onClick={() => navigate(`/projects/${sourceProject.id}/${sourceProject.active_mode || 'guided'}`)}
                        title="返回当前蓝本工程"
                        className="inline-flex h-8 items-center gap-1 rounded-xl px-2.5 text-[11.5px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
                      >
                        <span>返回工程</span>
                        <ArrowRight className="h-3 w-3" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Row 2: 6 Crisp 1-Line Adapt Mode Pills (with Hover Tooltip) + Compact Agent & Sync Utilities */}
                <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-2.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="mr-0.5 text-[11.5px] font-medium text-[var(--muted)]">改编模式</span>
                    {adaptModes.map((m) => {
                      const active = adaptMode === m.id;
                      return (
                        <StudioTooltip key={m.id} content={m.desc}>
                          <button
                            type="button"
                            data-testid={`adapt-mode-${m.id}`}
                            onClick={() => setAdaptMode(m.id)}
                            className={`rounded-full px-3 py-1 text-[11.5px] transition-all ${
                              active
                                ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                                : 'bg-[var(--surface-raised)]/80 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]'
                            }`}
                          >
                            {m.title}
                          </button>
                        </StudioTooltip>
                      );
                    })}
                    {recipeId && (
                      <button
                        type="button"
                        data-testid="viral-adapt-sync-aux-btn"
                        disabled={viralOpsBusy !== null}
                        onClick={() => void handleSyncRecipeAuxResults()}
                        title={`已关联拆解配方（${coverageInfo.label}），点击同步异步配音/字幕`}
                        className="ml-1 inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)] disabled:opacity-45"
                      >
                        {viralOpsBusy === 'sync_aux' ? <Loader2 className="h-3 w-3 animate-spin" /> : <RefreshCw className="h-3 w-3" />}
                        <span>同步配音/字幕</span>
                      </button>
                    )}
                  </div>

                  <WorkstationAgentStrip
                    compact
                    station="viral-adapt"
                    projectId={pid}
                    className="border-[var(--border-subtle)]/75 bg-[var(--bg)]/55"
                    agents={[
                      {
                        role: 'adaptation',
                        label: '跨文化改编编剧',
                        actionLabel: '跨文化改写建议',
                        hint: '针对目标发行市场给出本土化人名地名、文化梗与对白重塑方案',
                      },
                      {
                        role: 'ab_variant_strategist',
                        label: 'A/B 变体策划师',
                        actionLabel: '设计高复用变体矩阵',
                        hint: '在算力预算内推荐最具区分度的前 3 秒钩子与结尾组合',
                      },
                      {
                        role: 'originality_compliance_auditor',
                        label: '原创合规审核官',
                        actionLabel: '原创边界排查',
                        hint: '评估当前改编与参考原片的差异化程度与海外平台审核红线',
                      },
                      {
                        role: 'performance_growth_analyst',
                        label: '回流增长分析师',
                        actionLabel: '投放回流复盘',
                        hint: '分析已回流的播放/留存数据，指明下一批变体权重调整方向',
                      },
                    ]}
                    buildPrompt={(role) => {
                      const baseTitle = sourceProject?.title || '原创短片';
                      const loglineText = editLogline || sourceProject?.prompt || baseTitle;
                      if (role === 'ab_variant_strategist') {
                        return `请为《${baseTitle}》（目标市场 ${targetMarket}/${targetLang}，画幅 ${adaptAspect}，时长 ${adaptSeconds}s，算力上限 ${adaptBudgetMin} 分钟）设计高复用率的 A/B 变体实验矩阵（当前钩子：${selectedHooks.join('、')}；结尾：${selectedEndings.join('、')}）。`;
                      }
                      if (role === 'originality_compliance_auditor') {
                        return `请审查《${baseTitle}》面向 ${targetMarket} 的改编主线「${loglineText}」（共 ${adaptScenesDraft.length} 场）的原创差异化边界与目标市场内容合规风险。`;
                      }
                      if (role === 'performance_growth_analyst') {
                        return `请结合当前投放平台 ${feedbackPlatform}、变体 ${feedbackVariantId}（播放 ${feedbackViews || '待补录'}，3秒留存 ${feedbackRetention3s || '待补录'}%，完播 ${feedbackCompletion || '待补录'}%）给出回流归因与下一轮钩子迭代方向。`;
                      }
                      return `请以「${adaptMode}」模式，将《${baseTitle}》（主线：${loglineText}）面向 ${targetMarket}（${targetLang}，受众：${adaptAudience}）做深度文化本土化改写，突出前 3 秒钩子与情绪张力。`;
                    }}
                    buildContext={() => ({
                      project_id: pid,
                      target_market: targetMarket,
                      target_lang: targetLang,
                      adapt_mode: adaptMode,
                      combo_count: comboCount,
                    })}
                    onApplyResult={(role, data) => {
                      if (role === 'adaptation' && data.summary) {
                        setEditLogline(data.summary);
                      }
                    }}
                    applyLabel="填入改编主线"
                  />
                </div>
              </section>

              {/* Breathable 2-Column Stage: Spacious Flex-1 Composer & Scene Canvas + 340px Calm Audit & Production Rail */}
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_340px] lg:items-start">
                {/* Main Left/Center Stage (flex-1) */}
                <div className="min-w-0 space-y-5">
                  {/* Original Reconstruction Story Composer */}
                  <section
                    data-testid="viral-deep-brief-card"
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-5 shadow-2xs"
                  >
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <div>
                        <h2 className="text-[15.5px] font-semibold tracking-tight text-[var(--text)]">
                          原创故事重构台
                        </h2>
                        <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                          {recipeId
                            ? `保留拆解骨架（${coverageInfo.label}）· 彻底重建新故事与角色`
                            : `基于「${sourceProject?.title || '当前蓝本工程'}」节奏骨架，重写原创剧情与语境`}
                        </p>
                      </div>
                      <span className="timecode text-[11.5px] text-[var(--muted)]">
                        {targetMarket} · {targetLang} · {adaptAspect} · {adaptSeconds}s
                      </span>
                    </div>

                    <div className="mt-4 space-y-3.5">
                      <label className="block space-y-1.5">
                        <span className="text-[12px] font-medium text-[var(--text)]">
                          新故事 / 新产品核心构想
                        </span>
                        <textarea
                          rows={3}
                          data-testid="viral-user-story-brief-input"
                          value={userStoryBrief}
                          onChange={(e) => setUserStoryBrief(e.target.value)}
                          placeholder="写下你想拍的新故事、新产品或新题材，例如：改为赛博夜市里的旧钟表匠用一块倒走的怀表揭穿记忆黑市阴谋…"
                          className="w-full resize-y rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3.5 py-2.5 text-[13px] leading-relaxed text-[var(--text)] outline-none transition focus:border-[var(--accent)] focus:bg-[var(--surface)]"
                        />
                      </label>

                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                        <label className="space-y-1">
                          <span className="text-[11.5px] font-medium text-[var(--muted)]">新题材 / 主打商品</span>
                          <input
                            type="text"
                            data-testid="viral-new-theme-input"
                            value={newThemeOrProduct}
                            onChange={(e) => setNewThemeOrProduct(e.target.value)}
                            placeholder="如：民国悬疑 / 新中式茶饮"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-1.5 text-[12px] text-[var(--text)] outline-none transition focus:border-[var(--accent)] focus:bg-[var(--surface)]"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11.5px] font-medium text-[var(--muted)]">新时空与场景设定</span>
                          <input
                            type="text"
                            data-testid="viral-new-world-input"
                            value={newWorldSetting}
                            onChange={(e) => setNewWorldSetting(e.target.value)}
                            placeholder="如：雨夜重庆老缆车站"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-1.5 text-[12px] text-[var(--text)] outline-none transition focus:border-[var(--accent)] focus:bg-[var(--surface)]"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[11.5px] font-medium text-[var(--muted)]">主角与对手关系（选填）</span>
                          <input
                            type="text"
                            data-testid="viral-new-characters-input"
                            value={newCharactersHint}
                            onChange={(e) => setNewCharactersHint(e.target.value)}
                            placeholder="如：古董修复师 vs 拍卖行女总裁"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3 py-1.5 text-[12px] text-[var(--text)] outline-none transition focus:border-[var(--accent)] focus:bg-[var(--surface)]"
                          />
                        </label>
                      </div>

                      {/* ONE Collapsible Progressive-Disclosure Panel for All Advanced 6-Axis & Delivery Constraints */}
                      <details
                        data-testid="viral-advanced-constraints-details"
                        className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 px-3.5 py-2.5 text-[12px]"
                      >
                        <summary className="flex cursor-pointer list-none select-none items-center justify-between gap-2 text-[var(--muted)] hover:text-[var(--text)]">
                          <span className="flex items-center gap-1.5 font-medium text-[var(--text)]">
                            <Settings2 className="h-3.5 w-3.5 text-[var(--muted)]" />
                            <span>高级六轴与投放约束</span>
                          </span>
                          <span className="flex items-center gap-2 text-[11px] text-[var(--muted)]">
                            <span className="timecode">
                              {reconstructAxes.length}/{DEEP_RECONSTRUCT_AXES.length} 轴 · 算力上限 {adaptBudgetMin}m
                            </span>
                            <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                          </span>
                        </summary>

                        <div className="mt-3.5 space-y-3.5 border-t border-[var(--border-subtle)] pt-3.5">
                          <div className="space-y-1.5">
                            <div className="text-[11.5px] font-medium text-[var(--muted)]">六轴深度重构维度</div>
                            <div className="flex flex-wrap gap-1.5">
                              {DEEP_RECONSTRUCT_AXES.map((axis) => {
                                const on = reconstructAxes.includes(axis.id);
                                return (
                                  <button
                                    key={axis.id}
                                    type="button"
                                    onClick={() =>
                                      setReconstructAxes((prev) =>
                                        prev.includes(axis.id)
                                          ? prev.length > 1
                                            ? prev.filter((x) => x !== axis.id)
                                            : prev
                                          : [...prev, axis.id],
                                      )
                                    }
                                    className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                                      on
                                        ? 'border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                                        : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                                    }`}
                                  >
                                    {on ? '✓ ' : '+ '}
                                    {axis.label}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <label className="space-y-1">
                              <span className="text-[11.5px] font-medium text-[var(--muted)]">目标受众画像</span>
                              <input
                                type="text"
                                value={adaptAudience}
                                onChange={(e) => setAdaptAudience(e.target.value)}
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                              />
                            </label>
                            <div className="space-y-1">
                              <span className="text-[11.5px] font-medium text-[var(--muted)]">核心投放目标</span>
                              <div className="grid grid-cols-4 gap-1">
                                {(
                                  [
                                    ['completion_rate', '高完播'],
                                    ['hook_3s', '3秒停留'],
                                    ['conversion', '涨粉转化'],
                                    ['brand_story', '品牌质感'],
                                  ] as const
                                ).map(([gid, glbl]) => (
                                  <button
                                    key={gid}
                                    type="button"
                                    onClick={() => setAdaptGoal(gid)}
                                    className={`rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                                      adaptGoal === gid
                                        ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                        : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                                    }`}
                                  >
                                    {glbl}
                                  </button>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div className="space-y-1.5">
                            <div className="text-[11.5px] font-medium text-[var(--muted)]">配音、口型与本地化选项</div>
                            <div className="flex flex-wrap gap-1.5">
                              {[
                                '多语种原生配音与口型同步',
                                '双语硬字幕烧录',
                                '文化背景与人名地名本地化',
                                '保留原片视觉与角色设定',
                                '自动剔除原片水印与字幕',
                                '按当地合规尺度过滤台词',
                              ].map((opt) => {
                                const on = adaptConstraints.includes(opt);
                                return (
                                  <button
                                    key={opt}
                                    type="button"
                                    onClick={() =>
                                      setAdaptConstraints((prev) =>
                                        prev.includes(opt) ? prev.filter((x) => x !== opt) : [...prev, opt],
                                      )
                                    }
                                    className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                                      on
                                        ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text)]'
                                        : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                                    }`}
                                  >
                                    {on ? '✓ ' : '+ '}
                                    {opt}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Compute Budget Hard Cap & Anti-Reskin Auto Rewrite Switches */}
                          <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-3 sm:grid-cols-2">
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between text-[11.5px]">
                                <span className="font-medium text-[var(--muted)]">单批算力预算上限</span>
                                <span className="timecode font-semibold text-[var(--text)]">{adaptBudgetMin} 分钟</span>
                              </div>
                              <input
                                type="range"
                                min={10}
                                max={120}
                                step={5}
                                value={adaptBudgetMin}
                                onChange={(e) => setAdaptBudgetMin(Number(e.target.value))}
                                className="w-full accent-[var(--accent)]"
                              />
                              <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--text)]">
                                <input
                                  type="checkbox"
                                  checked={enforceHardBudget}
                                  onChange={(e) => setEnforceHardBudget(e.target.checked)}
                                  className="accent-[var(--accent)]"
                                />
                                <span>超出预算上限时自动拦截（硬预算保护）</span>
                              </label>
                            </div>
                            <div className="flex flex-col justify-center space-y-2">
                              <label className="flex cursor-pointer items-start gap-2 text-[11.5px] text-[var(--text)]">
                                <input
                                  type="checkbox"
                                  checked={autoRewriteOnReskin}
                                  onChange={(e) => setAutoRewriteOnReskin(e.target.checked)}
                                  className="mt-0.5 accent-[var(--accent)]"
                                />
                                <span>检测到换名洗稿风险时自动触发二轮深度重构</span>
                              </label>
                            </div>
                          </div>
                        </div>
                      </details>

                      {/* Clean Primary Action Row */}
                      <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                        <span className="text-[11.5px] text-[var(--muted)]">
                          <strong className="font-medium text-[var(--text)]">{activeModeMeta.title}</strong> · {activeModeMeta.desc}
                        </span>
                        <button
                          type="button"
                          data-testid="viral-generate-adaptation-btn"
                          disabled={adaptBusy}
                          onClick={handleGenerateAdaptationScript}
                          className="btn-iris flex shrink-0 items-center gap-2 rounded-full px-5 py-2 text-[13px] font-semibold disabled:opacity-60"
                        >
                          {adaptBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
                          <span>{adaptBusy ? '正在重构与查重…' : '生成六轴深度原创剧本'}</span>
                        </button>
                      </div>
                    </div>
                  </section>

                  {/* Immediate Visual Results Area: Scene-by-Scene Beat Mapper + 1-Click Promote (Guided / Assisted / Manual / Auto) */}
                  {adaptedScript && (
                    <div className="space-y-2.5">
                      <ViralBeatMapperCard
                        adaptationId={adaptationId}
                        adpRevision={adpRevision}
                        qaState={adpQaState}
                        editLogline={editLogline}
                        adaptAlternatives={adaptAlternatives}
                        adaptScenesDraft={adaptScenesDraft}
                        recipeTraits={sanitizedRecipeTraits}
                        referencePacks={referencePacks}
                        backendOnline={backendOnline}
                        savingScript={savingScript}
                        worldBible={worldBible}
                        reconstructionMatrix={reconstructionMatrix}
                        adaptedCharacters={adaptedCharacters}
                        antiReskinAudit={antiReskinAudit}
                        autoRewritten={autoRewritten}
                        rewritingSceneIdx={rewritingSceneIdx}
                        promotingMode={promotingMode}
                        onEditLogline={setEditLogline}
                        onScenesChange={setAdaptScenesDraft}
                        onSaveAllChanges={handleSaveAllAdaptationEdits}
                        onRewriteScene={handleRewriteAdaptationScene}
                        onPromoteToProject={handlePromoteAdaptationToProject}
                        onApplyAlternativeHook={(nextHook, label) => {
                          setAdaptScenesDraft((prev) =>
                            prev.map((sc, idx) => (idx === 0 ? { ...sc, purpose: nextHook } : sc)),
                          );
                          setToast(`已将方案 ${label} 应用至第 1 场开场，点击「保存全部修改」即可落库复检`);
                        }}
                      />
                      {adaptationId && backendOnline && (
                        <div className="flex items-center justify-end px-1">
                          <button
                            type="button"
                            data-testid="viral-promote-manual-btn"
                            disabled={Boolean(promotingMode)}
                            onClick={() => void handlePromoteAdaptationToProject('manual')}
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-3.5 py-1.5 text-[11.5px] font-medium text-[var(--muted)] transition-colors hover:border-[var(--accent)] hover:text-[var(--text)] disabled:opacity-50"
                          >
                            {promotingMode === 'manual' ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <Film className="h-3 w-3" />
                            )}
                            <span>{promotingMode === 'manual' ? '正在建项…' : '或直接转入专业手动剪辑台'}</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Slim Right Audit & Production Rail (340px, Calm & Progressive) */}
                <aside className="w-full space-y-3.5 lg:sticky lg:top-4">
                  {/* Top: Compact 原创度安全摘要 + 1-Click AI 合规深度复审 */}
                  <section
                    data-testid="viral-ai-compliance-verify-card"
                    className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-4 shadow-2xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text)]">
                        <ShieldCheck className="h-4 w-4 text-[var(--accent)]" />
                        <span>原创度安全摘要</span>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                          !similarityReport
                            ? 'bg-[var(--surface-raised)] text-[var(--muted)]'
                            : simIsWarn
                              ? 'bg-[var(--error)]/12 text-[var(--error)]'
                              : simIsIncomplete
                                ? 'bg-[var(--surface-raised)] text-[var(--text)]'
                                : 'bg-[var(--success)]/12 text-[var(--success)]'
                        }`}
                      >
                        {!similarityReport
                          ? '待生成校验'
                          : simIsWarn
                            ? `高相似拦截 (${maxSimPct ?? '--'}%)`
                            : simIsIncomplete
                              ? '待成片补测'
                              : `通过 · 相似 ${maxSimPct ?? 0}%`}
                      </span>
                    </div>

                    {similarityReport ? (
                      <div className="mt-3 space-y-2">
                        <div className="grid grid-cols-2 gap-1.5">
                          {auditRows.map((row) => (
                            <div
                              key={row.key}
                              className="flex items-center justify-between rounded-lg bg-[var(--bg)]/70 px-2.5 py-1.5 text-[11px]"
                            >
                              <span className="text-[var(--muted)]">{row.shortLabel}</span>
                              <span
                                className={`timecode font-semibold ${
                                  row.isRowWarn
                                    ? 'text-[var(--error)]'
                                    : row.measured
                                      ? 'text-[var(--text)]'
                                      : 'text-[var(--muted-dim)]'
                                }`}
                              >
                                {row.measured ? `${row.origPct}%` : '待测'}
                              </span>
                            </div>
                          ))}
                        </div>
                        <details className="group text-[11.5px]">
                          <summary className="flex cursor-pointer list-none items-center justify-between py-0.5 text-[var(--muted)] hover:text-[var(--text)]">
                            <span>查看逐维原创度细项</span>
                            <ChevronDown className="h-3 w-3 transition-transform group-open:rotate-180" />
                          </summary>
                          <div className="mt-2 space-y-2 border-t border-[var(--border-subtle)] pt-2">
                            {auditRows.map((row) => (
                              <div key={row.key} className="space-y-1">
                                <div className="flex items-center justify-between text-[11px]">
                                  <span className="text-[var(--text)]">{row.label}</span>
                                  <span className={`timecode ${row.isRowWarn ? 'text-[var(--error)]' : 'text-[var(--muted)]'}`}>
                                    {row.measured ? `${row.origPct}% 原创` : '待成片实测'}
                                  </span>
                                </div>
                                <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--surface-raised)]">
                                  <div
                                    style={{ width: `${row.measured && row.origPct !== null ? Math.max(8, row.origPct) : 14}%` }}
                                    className={`h-full rounded-full transition-all ${
                                      !row.measured
                                        ? 'bg-[var(--border)]'
                                        : row.isRowWarn
                                          ? 'bg-[var(--error)]'
                                          : 'bg-[var(--success)]'
                                    }`}
                                  />
                                </div>
                              </div>
                            ))}
                          </div>
                        </details>
                      </div>
                    ) : (
                      <p className="mt-2 text-[11.5px] leading-relaxed text-[var(--muted)]">
                        生成剧本后自动执行台词、节拍、画面、声画与反换名洗稿校验。
                      </p>
                    )}

                    {simIsWarn && (
                      <div className="mt-2.5 rounded-xl border border-[var(--error)]/35 bg-[var(--error)]/8 px-3 py-2 text-[11px] leading-relaxed text-[var(--error)]">
                        已触发高相似拦截：请在左侧修改主线或单场改写，保存复检通过后再批量投产。
                      </div>
                    )}

                    {/* Integrated 1-Click AI 合规深度复审 Strip */}
                    <div className="mt-3.5 border-t border-[var(--border-subtle)] pt-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11.5px] text-[var(--muted)]">
                          版权水印词与海外红线复核
                        </span>
                        <button
                          type="button"
                          data-testid="viral-ai-compliance-verify-btn"
                          disabled={complianceBusy}
                          title={
                            complianceBusy
                              ? '正在调用原创合规审核官执行复审…'
                              : '调用独立原创合规审核官对当前改编剧本做因果、原创边界与平台规范深度复审'
                          }
                          onClick={() => void handleRunAiComplianceVerify()}
                          className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] transition-colors hover:border-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)] disabled:opacity-50"
                        >
                          {complianceBusy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Sparkles className="h-3 w-3" />}
                          <span>{complianceBusy ? '复审中…' : 'AI 合规深度复审'}</span>
                        </button>
                      </div>

                      {complianceResult && (() => {
                        const vUp = String(complianceResult.verdict || '').toUpperCase();
                        const verdictLabel =
                          vUp === 'PASS'
                            ? '复审通过'
                            : vUp === 'BLOCK'
                              ? '合规拦截'
                              : vUp === 'DEFERRED_NO_LIVE_AI'
                                ? '基础通过 · 待连在线 AI'
                                : '建议人工复核';
                        return (
                          <div className="mt-2.5 space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 p-3 text-[11.5px]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-medium text-[var(--text)]">复审结论</span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                                  vUp === 'PASS'
                                    ? 'bg-[var(--success)]/15 text-[var(--success)]'
                                    : vUp === 'BLOCK'
                                      ? 'bg-[var(--error)]/15 text-[var(--error)]'
                                      : 'bg-[var(--surface-raised)] text-[var(--text)]'
                                }`}
                              >
                                {verdictLabel}
                              </span>
                            </div>
                            {(complianceResult.findings || []).length > 0 && (
                              <ul className="space-y-1 text-[11px] text-[var(--muted)]">
                                {complianceResult.findings.map((f, idx) => (
                                  <li key={idx} className="flex items-start gap-1.5">
                                    <span
                                      className={`mt-1 h-1.5 w-1.5 shrink-0 rounded-full ${
                                        f.severity === 'block'
                                          ? 'bg-[var(--error)]'
                                          : f.severity === 'warning'
                                            ? 'bg-[var(--muted)]'
                                            : 'bg-[var(--success)]'
                                      }`}
                                    />
                                    <span className="text-[var(--text)]">{f.detail || f.check}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        );
                      })()}
                    </div>
                  </section>

                  {/* Collapsible 1: 批量多语变体量产 (Hidden until needed or variants running) */}
                  <details
                    open={variants.length > 0}
                    data-testid="viral-batch-production-details"
                    className="group rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] shadow-2xs transition-colors open:border-[var(--border)]"
                  >
                    <summary className="flex cursor-pointer list-none select-none items-center justify-between gap-2 px-4 py-3 text-[13px] font-semibold text-[var(--text)]">
                      <span className="flex items-center gap-1.5">
                        <Globe2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>批量多语变体量产</span>
                      </span>
                      <span className="flex items-center gap-1.5 text-[11px] font-normal text-[var(--muted)]">
                        <span className="timecode rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text)]">
                          {comboCount} 组 · 省 {estReusePct}%
                        </span>
                        <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                      </span>
                    </summary>

                    <div className="space-y-3.5 border-t border-[var(--border-subtle)] px-4 pb-4 pt-3 text-[12px]">
                      <div className="space-y-1.5">
                        <div className="text-[11.5px] font-medium text-[var(--muted)]">前 3 秒黄金钩子</div>
                        <div className="flex flex-wrap gap-1.5">
                          {hookPool.map((h) => {
                            const on = selectedHooks.includes(h);
                            return (
                              <button
                                key={h}
                                type="button"
                                onClick={() =>
                                  setSelectedHooks((prev) =>
                                    prev.includes(h) ? (prev.length > 1 ? prev.filter((x) => x !== h) : prev) : [...prev, h],
                                  )
                                }
                                className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                                  on
                                    ? 'border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                                }`}
                              >
                                {h}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[11.5px] font-medium text-[var(--muted)]">结尾反转与引导</div>
                        <div className="flex flex-wrap gap-1.5">
                          {endingPool.map((e) => {
                            const on = selectedEndings.includes(e);
                            return (
                              <button
                                key={e}
                                type="button"
                                onClick={() =>
                                  setSelectedEndings((prev) =>
                                    prev.includes(e) ? (prev.length > 1 ? prev.filter((x) => x !== e) : prev) : [...prev, e],
                                  )
                                }
                                className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                                  on
                                    ? 'border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                                }`}
                              >
                                {e}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[11.5px] font-medium text-[var(--muted)]">多语种同步变体</div>
                        <div className="flex flex-wrap gap-1.5">
                          {matrixLangPool.map((lg) => {
                            const on = selectedMatrixLangs.includes(lg);
                            return (
                              <button
                                key={lg}
                                type="button"
                                onClick={() =>
                                  setSelectedMatrixLangs((prev) => (prev.includes(lg) ? prev.filter((x) => x !== lg) : [...prev, lg]))
                                }
                                className={`timecode rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${
                                  on
                                    ? 'border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                                    : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                                }`}
                              >
                                {on ? '✓ ' : '+ '}
                                {lg}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="rounded-xl bg-[var(--surface-raised)]/80 p-3 text-[11.5px]">
                        <div className="mb-1.5 flex items-center justify-between">
                          <span className="font-medium text-[var(--text)]">共享中段镜头复用</span>
                          <span className="timecode font-semibold text-[var(--success)]">省 {estReusePct}% 算力</span>
                        </div>
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                          <div style={{ width: `${Math.max(12, estReusePct)}%` }} className="h-full rounded-full bg-[var(--accent)] transition-all" />
                        </div>
                        <div className="mt-1.5 text-[11px] text-[var(--muted)]">
                          {comboCount} 组仅生成 {uniqueSlots} 镜（原 {totalSlots} 镜）· 预算上限 {adaptBudgetMin}m
                        </div>
                      </div>

                      {isSimilarityBlocked && (
                        <div className="rounded-xl border border-[var(--error)]/35 bg-[var(--error)]/8 px-3 py-2 text-[11px] text-[var(--error)]">
                          原创查重拦截中：请先改写并保存复检通过后再展开批量生产。
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={batchBusy || isSimilarityBlocked}
                        title={
                          isSimilarityBlocked
                            ? '当前原创查重未通过，请先在左侧改写分场台词并保存复检后再投产'
                            : batchBusy
                              ? '正在编译多版本拍摄计划并派发，请稍候'
                              : '批准已审剧本并按共享中段镜头方案展开批量生产'
                        }
                        onClick={handleRunAdaptAndBatch}
                        className="btn-iris flex w-full items-center justify-center gap-1.5 rounded-full py-2 text-[12px] font-semibold disabled:opacity-50"
                      >
                        {batchBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Globe2 className="h-3.5 w-3.5" />}
                        <span>{batchBusy ? '正在编译并派发…' : `批准并展开 ${comboCount} 组批量生产`}</span>
                      </button>

                      {variants.length > 0 && (
                        <div className="pt-1 [&_.grid]:!grid-cols-1">
                          <ViralBatchRunPanel
                            prodRunId={prodRunId || ''}
                            prodRunState={prodRunState}
                            variants={variants}
                            selectedVariantIds={selectedVariantIds}
                            onTogglePickVariant={(vid) =>
                              setSelectedVariantIds((prev) => (prev.includes(vid) ? prev.filter((x) => x !== vid) : [...prev, vid]))
                            }
                            onRunCommand={handleBatchRunCmd}
                            onOpenInNle={handleOpenVariantInNle}
                          />
                        </div>
                      )}
                    </div>
                  </details>

                  {/* Collapsible 2: 变体赛马数据回流与胜率排行 (Hidden until needed) */}
                  <details
                    data-testid="viral-feedback-loop-details"
                    className="group rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] shadow-2xs transition-colors open:border-[var(--border)]"
                  >
                    <summary className="flex cursor-pointer list-none select-none items-center justify-between gap-2 px-4 py-3 text-[13px] font-semibold text-[var(--text)]">
                      <span className="flex items-center gap-1.5">
                        <BarChart3 className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>变体赛马数据回流与胜率排行</span>
                      </span>
                      <span className="flex items-center gap-1.5 text-[11px] font-normal text-[var(--muted)]">
                        {topWinningFactors.length > 0 && (
                          <span className="timecode rounded-full bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px]">
                            {topWinningFactors.length} 因子
                          </span>
                        )}
                        <ChevronDown className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
                      </span>
                    </summary>

                    <div className="space-y-3 border-t border-[var(--border-subtle)] px-4 pb-4 pt-3 text-[12px]">
                      {variants.length > 0 && (
                        <label className="block space-y-1 text-[11.5px]">
                          <span className="font-medium text-[var(--muted)]">选择回流变体</span>
                          <select
                            value={feedbackVariantId}
                            onChange={(e) => setFeedbackVariantId(e.target.value)}
                            className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--text)]"
                          >
                            {variants.map((v) => {
                              const vid = String(v.variant_id);
                              const asgn = (v.assignments as Record<string, unknown> | undefined) || {};
                              return (
                                <option key={vid} value={vid}>
                                  {vid} · {Object.values(asgn).join(' / ')}
                                </option>
                              );
                            })}
                          </select>
                        </label>
                      )}

                      <div className="grid grid-cols-4 gap-1">
                        {(['TikTok', 'Shorts', 'Reels', '抖音'] as const).map((pl) => (
                          <button
                            key={pl}
                            type="button"
                            onClick={() => setFeedbackPlatform(pl)}
                            className={`rounded-lg border py-1.5 text-[11px] font-medium transition-colors ${
                              feedbackPlatform === pl
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {pl}
                          </button>
                        ))}
                      </div>

                      <div className="grid grid-cols-3 gap-2 text-[11px]">
                        <label className="space-y-1">
                          <span className="text-[var(--muted)]">24h 播放</span>
                          <input
                            type="number"
                            min={0}
                            value={feedbackViews}
                            onChange={(e) => setFeedbackViews(e.target.value)}
                            placeholder="18400"
                            className="timecode w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[var(--muted)]">3s 留存 %</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={feedbackRetention3s}
                            onChange={(e) => setFeedbackRetention3s(e.target.value)}
                            placeholder="68"
                            className="timecode w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-[var(--muted)]">完播率 %</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={feedbackCompletion}
                            onChange={(e) => setFeedbackCompletion(e.target.value)}
                            placeholder="48"
                            className="timecode w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1.5 text-[12px] text-[var(--text)]"
                          />
                        </label>
                      </div>

                      <button
                        type="button"
                        onClick={handleSubmitFeedback}
                        className="btn-iris w-full rounded-full py-2 text-[12px] font-medium"
                      >
                        记录 {feedbackPlatform} 变体表现并更新权重
                      </button>

                      {feedbackReceipt && (
                        <div className="rounded-xl border border-[var(--success)]/35 bg-[var(--success)]/10 px-3 py-2 text-[11px] text-[var(--text)]">
                          {feedbackReceipt}
                        </div>
                      )}

                      {topWinningFactors.length > 0 && (
                        <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[11px]">
                          <div className="font-semibold text-[var(--text)]">高胜率因子排行</div>
                          {topWinningFactors.map((tf) => (
                            <div key={tf.factor} className="flex items-center justify-between gap-2 text-[var(--muted)]">
                              <span className="truncate text-[var(--text)]">{tf.factor}</span>
                              <span className="timecode shrink-0">
                                均播 {Math.round(tf.avg_views).toLocaleString()} ({tf.count}次)
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </details>
                </aside>
              </div>
            </div>
          );
        })()}
      </div>
  );

  if (zoneMode === 'viral') {
    return innerContent;
  }

  return <AppShell>{innerContent}</AppShell>;
};
