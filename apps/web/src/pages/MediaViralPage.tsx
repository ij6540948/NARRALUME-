import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import {
  BarChart3,
  Bookmark,
  CheckCircle2,
  Clapperboard,
  ExternalLink,
  Eye,
  EyeOff,
  Film,
  Flame,
  Globe2,
  Import,
  Layers,
  Loader2,
  Plus,
  Sparkles,
  SplitSquareHorizontal,
} from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { AssetLibraryPanel, type LibraryAsset } from '@/components/AssetLibraryPanel';
import { MediaPreview } from '@/components/MediaPreview';
import { ReferencePackPanel } from '@/components/ReferencePackPanel';
import { type VisualPickerAsset } from '@/components/VisualAssetPicker';
import { ViralBreakdownLogsheet } from '@/components/viral/ViralBreakdownLogsheet';
import { PublishMonitorPanel } from '@/components/viral/PublishMonitorPanel';
import {
  ViralBatchRunPanel,
  ViralBeatMapperCard,
  ViralOriginalityAuditCard,
  type ReferencePackOption,
} from '@/components/viral/ViralBeatMapperAndMatrix';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export const MediaViralPage: React.FC = () => {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { projects, backendOnline, viralCampaign, setViralCampaign, createProjectFromPrompt, setToast } = useStudioStore();
  const validTabs = ['assets', 'packs', 'radar', 'breakdown', 'adapt', 'monitor'] as const;
  const qTab = searchParams.get('tab') as (typeof validTabs)[number] | null;
  const tab: 'assets' | 'packs' | 'radar' | 'breakdown' | 'adapt' | 'monitor' =
    qTab && validTabs.includes(qTab) ? qTab : 'assets';
  const setTab = (next: 'assets' | 'packs' | 'radar' | 'breakdown' | 'adapt' | 'monitor') => {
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
  const [refUrl, setRefUrl] = useState('');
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
  const [selectedSourceProjectId, setSelectedSourceProjectId] = useState<string>(() => viralCampaign.projectId || '');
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

  const pid = selectedSourceProjectId || projects[0]?.id || 'coast-light';
  const sourceProject = projects.find((p) => p.id === pid) || projects[0];

  // Persist active viral campaign across tab switches & cross-page jumps
  useEffect(() => {
    setViralCampaign({
      refId: refId || '',
      recipeId: recipeId || '',
      adaptationId: adaptationId || '',
      prodRunId: prodRunId || '',
      projectId: selectedSourceProjectId || '',
      targetMarket,
      targetLang,
    });
  }, [refId, recipeId, adaptationId, prodRunId, selectedSourceProjectId, targetMarket, targetLang, setViralCampaign]);

  useEffect(() => {
    const qAsset = searchParams.get('assetId');
    if (qAsset) {
      setSelectedRefAssetId(qAsset);
      setRefKeyframeUrl(`/api/v1/assets/${qAsset}/content`);
    }
  }, [searchParams]);

  // Ensure library assets & reference packs load immediately
  useEffect(() => {
    if (!backendOnline) return;
    narralumeApi
      .listAssets()
      .then((res) => {
        const items = (res.items || []) as Array<Record<string, unknown>>;
        setUploadedAssets(items);
        setLibraryAssets(items as unknown as LibraryAsset[]);
      })
      .catch(() => {});
    narralumeApi
      .listReferencePacks(pid)
      .then((res) => {
        const packs = (res.items || []).map((x) => ({
          id: String(x.id || ''),
          name: String(x.name || '未命名参考包'),
          pack_type: String(x.pack_type || 'character'),
          ref_asset_ids: Array.isArray(x.ref_asset_ids) ? (x.ref_asset_ids as string[]) : [],
        }));
        setReferencePacks(packs);
      })
      .catch(() => {});
  }, [backendOnline, pid]);

  // Auto-load existing real trend candidates, cohorts & deep cross-platform analytics
  useEffect(() => {
    if (!backendOnline || tab !== 'radar') return;
    Promise.all([
      narralumeApi.listTrendCandidates(targetMarket, { sort: trendSort, date_range: trendRange || undefined }).catch(() => ({ items: [] })),
      narralumeApi.getTrendCohorts(targetMarket).catch(() => null),
      narralumeApi.getTrendAnalytics('views').catch(() => null),
    ]).then(([list, cohorts, analytics]) => {
      setCandidates(((list as Record<string, unknown>)?.items as Array<Record<string, unknown>>) || []);
      if (cohorts) setCohortSummary(cohorts);
      if (analytics) setTrendAnalytics(analytics);
    });
  }, [backendOnline, tab, targetMarket, trendSort, trendRange]);

  const handleCollectLiveTrends = async () => {
    if (!backendOnline) {
      setToast('请先启动主控端服务后再拉取实时公开热点');
      return;
    }
    if (radarBusy) return;
    setRadarBusy(true);
    try {
      const res = await narralumeApi.collectLiveTrends(targetMarket, 16);
      const [list, cohorts] = await Promise.all([
        narralumeApi.listTrendCandidates(targetMarket),
        narralumeApi.getTrendCohorts(),
      ]);
      setCandidates((list.items as Array<Record<string, unknown>>) || []);
      setCohortSummary(cohorts);
      setToast(`已拉取 ${res.collected_count} 条 ${targetMarket} 实时公开热点（含视频榜与图文背景）`);
    } catch (err) {
      setToast(`实时采集提示：${String(err)}`);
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
    const created = await createProjectFromPrompt(prompt, 'guided');
    setToast(`已用热点《${title.slice(0, 18)}》立项，正在进入引导制片`);
    navigate(`/projects/${created.id}/guided`);
  };

  const handleSendTrendToBreakdown = (cand: Record<string, unknown>) => {
    const prov = (cand.provenance as Record<string, unknown> | undefined) || {};
    const url = String(prov.source_receipt || '').trim();
    if (url) setRefUrl(url);
    setTab('breakdown');
    setToast('已将热点原片链接带入逐镜拆解工作台');
  };

  const handleImportTrend = async () => {
    const row = {
      platform: 'YouTube/Shorts',
      source_receipt: `authorized_import_${Date.now()}`,
      title: trendTitle.trim() || '3秒悬念开场短剧结构样本',
      market: targetMarket,
      language: targetLang,
      category: 'short_drama',
      metrics: { views: Number(trendViews) || 0 },
    };
    if (backendOnline) {
      try {
        const imp = (await narralumeApi.importTrends({ source_id: 'creator_authorized_csv', market: targetMarket, rows: [row] })) as { import_id: string };
        await narralumeApi.commitTrendImport(imp.import_id);
        const [list, cohorts] = await Promise.all([narralumeApi.listTrendCandidates(), narralumeApi.getTrendCohorts()]);
        setCandidates((list.items as Array<Record<string, unknown>>) || []);
        setCohortSummary(cohorts);
        setTrendTitle('');
        setToast('已导入趋势样本并完成同题材组爆款统计');
        return;
      } catch (err) {
        setToast(`导入趋势样本失败（主控端报错）：${String(err)}`);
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
      const [list, cohorts, analytics] = await Promise.all([
        narralumeApi.listTrendCandidates(targetMarket, { sort: trendSort, date_range: trendRange || undefined }),
        narralumeApi.getTrendCohorts(targetMarket),
        narralumeApi.getTrendAnalytics('views').catch(() => null),
      ]);
      setCandidates((list.items as Array<Record<string, unknown>>) || []);
      setCohortSummary(cohorts);
      if (analytics) setTrendAnalytics(analytics);
      setToast(`已批量导入 ${rows.length} 条平台数据并完成同题材组校准`);
    } catch (err) {
      setToast(`批量导入解析失败：${String(err)}`);
    }
  };

  const handleAnalyzeReference = async () => {
    const pickedVideo =
      uploadedAssets.find((u) => String(u.id) === selectedRefAssetId) ||
      (!refUrl.trim() ? uploadedAssets.find((u) => String(u.mime || '').startsWith('video/')) : undefined);
    if (!refUrl.trim() && !pickedVideo) {
      setToast('请先在下方点选或上传一段参考视频，或粘贴视频链接后再开始拆解');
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
        if (ref.source_asset_id) {
          setSelectedRefAssetId(ref.source_asset_id);
          setRefKeyframeUrl(`/api/v1/assets/${ref.source_asset_id}/content`);
        }
        setRefId(ref.reference_id);
        const nextAnalyzed = Array.from(new Set([...analyzedRefIds, ref.reference_id]));
        setAnalyzedRefIds(nextAnalyzed);
        setRefRevision(1);
        const anl = (await narralumeApi.analyzeReference(ref.reference_id)) as {
          video_md?: string;
          staged_results?: Record<string, unknown>;
        };
        setVideoMd(anl.video_md || '');
        const staged = anl.staged_results || null;
        setAnalysisData(staged);
        const shotsArr = Array.isArray(staged?.shots) ? (staged.shots as Array<{ keyframe_asset_ids?: string[] }>) : [];
        const kfId = shotsArr[0]?.keyframe_asset_ids?.[0];
        if (kfId) setRefKeyframeUrl(`/api/v1/assets/${kfId}/content`);
        else if (ref.source_asset_id) setRefKeyframeUrl(`/api/v1/assets/${ref.source_asset_id}/content`);
        else if (pickedVideo) setRefKeyframeUrl(`/api/v1/assets/${String(pickedVideo.id)}/content`);
        const rec = await narralumeApi.createRecipe(pid, nextAnalyzed);
        setRecipeId(rec.recipe_id);
        setRecipeTraits(rec.traits || []);
        setRecipeConflicts(rec.conflicts || []);
        setToast(
          ref.download_notice
            ? `已提炼骨架配方（链接下载提示：${ref.download_notice}）`
            : nextAnalyzed.length > 1
              ? `已融合 ${nextAnalyzed.length} 条参考视频结构并生成原创创作配方`
              : `已完成逐镜拆解（共 ${shotsArr.length} 镜）并提炼出原创节奏配方`,
        );
        return;
      } catch (err) {
        setToast(`参考拆解提示：${String(err)}`);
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
      setToast(`镜头微调提示：${String(err)}`);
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
      setToast(`多参考融合失败：${String(err)}`);
    }
  };

  // Stage A: Generate full localized original script + A/B hook alternatives + 4D originality check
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
        const adp = await narralumeApi.adaptRecipe(rid, {
          target_market: targetMarket,
          language: targetLang,
          audience: adaptAudience.trim() || '18-35 短剧与影视核心观众',
          goal: adaptGoal,
          mode: adaptMode,
          constraints: adaptConstraints,
          aspect: adaptAspect,
          seconds: adaptSeconds,
        });
        setAdaptationId(adp.adaptation_id);
        setAdpRevision(1);
        setAdpQaState(adp.QA_state || '');
        setAdaptedScript(adp.script || null);
        setEditLogline(String((adp.script as Record<string, unknown> | undefined)?.logline || ''));
        setAdaptScenesDraft(
          Array.isArray((adp.script as Record<string, unknown> | undefined)?.scenes)
            ? ((adp.script as Record<string, unknown>).scenes as Array<Record<string, unknown>>)
            : [],
        );
        setAdaptAlternatives(
          Array.isArray(adp.alternatives) ? (adp.alternatives as Array<{ variant?: string; hook?: string }>) : [],
        );
        setSimilarityReport(adp.originality_similarity || null);
        if (adp.QA_state === 'SIMILARITY_WARNING_REQUIRES_REWRITE' || adp.QA_state === 'BLOCKED_SIMILARITY') {
          setToast('原创查重拦截：当前改编与参考相似度偏高，请先在下方微调故事主线或分场台词并保存复检后再批准投产');
        } else {
          setToast(`已生成 ${targetMarket} (${targetLang}) 原创本土化剧本并完成四维查重，请审阅后批准批量投产`);
        }
        return;
      } catch (err) {
        setToast(`生成本土化剧本提示：${String(err)}`);
        return;
      } finally {
        setAdaptBusy(false);
      }
    }
    setAdaptedScript({
      logline: `[${targetMarket}/${targetLang}] ${sourceProject?.title || '原创短剧'} 文化本土化改编版`,
      cta: '关注追更下一集',
      scenes: [
        { scene_id: 'sc-01', purpose: '0-3s 强冲突开场钩子', dialogue: ['这封寄自十年前的信，为什么写着你的名字？'], estimated_seconds: Math.round(adaptSeconds / 3) },
        { scene_id: 'sc-02', purpose: '中段反转与情感推进', dialogue: ['如果今晚潮水退去前找不到钥匙，真相就会彻底消失。'], estimated_seconds: Math.round(adaptSeconds / 3) },
        { scene_id: 'sc-03', purpose: '高潮定格与留白引导', dialogue: ['灯塔突然亮了——可里面根本没有人。'], estimated_seconds: Math.round(adaptSeconds / 3) },
      ],
    });
    setEditLogline(`[${targetMarket}/${targetLang}] ${sourceProject?.title || '原创短剧'} 文化本土化改编版`);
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
      setAdaptedScript(res.script || adaptedScript);
      setToast(`已保存全部逐镜修改（修订 v${res.revision}）并实时完成原创度复检`);
    } catch (err) {
      setToast(`保存修改失败：${String(err)}`);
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
          const adp = await narralumeApi.adaptRecipe(rid, {
            target_market: targetMarket,
            language: targetLang,
            audience: adaptAudience.trim() || '18-35 短剧与影视核心观众',
            goal: adaptGoal,
            mode: adaptMode,
            constraints: adaptConstraints,
            aspect: adaptAspect,
            seconds: adaptSeconds,
          });
          adpId = adp.adaptation_id;
          liveRev = 1;
          setAdaptationId(adpId);
          setAdpRevision(1);
          setAdpQaState(adp.QA_state || '');
          setAdaptedScript(adp.script || null);
          setEditLogline(String((adp.script as Record<string, unknown> | undefined)?.logline || ''));
          setAdaptScenesDraft(
            Array.isArray((adp.script as Record<string, unknown> | undefined)?.scenes)
              ? ((adp.script as Record<string, unknown>).scenes as Array<Record<string, unknown>>)
              : [],
          );
          setAdaptAlternatives(
            Array.isArray(adp.alternatives) ? (adp.alternatives as Array<{ variant?: string; hook?: string }>) : [],
          );
          setSimilarityReport(adp.originality_similarity || null);
        } else if (adaptScenesDraft.length > 0) {
          // Persist latest inline edits before approval so zero edits are lost and revision matches
          const saved = await narralumeApi.patchAdaptation(adpId, { logline: editLogline, scenes: adaptScenesDraft });
          liveRev = saved.revision;
          setAdpRevision(saved.revision);
          setAdpQaState(saved.qa_state || '');
          if (saved.originality_similarity) setSimilarityReport(saved.originality_similarity);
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
        setToast(`已批准剧本并展开 ${prev.variants.length} 组 Hypit 批量变体计划（批次 ${run.run_id.slice(0, 8)}）`);
        return;
      } catch (err) {
        setToast(`批量变体投产提示：${String(err)}`);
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
      setToast(`批次控制失败：${String(err)}`);
    }
  };

  const handleOpenVariantInNle = async (vid: string) => {
    if (!prodRunId || !backendOnline) return;
    try {
      const res = await narralumeApi.openVariantInNle(prodRunId, vid);
      setToast(`已将变体 ${vid}（${res.clips_loaded} 个镜头）载入统一 NLE 时间线`);
      navigate(res.nle_route);
    } catch (err) {
      setToast(`载入时间线失败：${String(err)}`);
    }
  };

  const handleSubmitFeedback = async () => {
    if (!prodRunId) {
      setToast('请先在左侧点击「批准剧本并展开批量生产计划」后再执行回流绑定');
      return;
    }
    const viewsNum = Number(feedbackViews) || 0;
    const ret3Num = feedbackRetention3s.trim() ? Number(feedbackRetention3s) : undefined;
    const compNum = feedbackCompletion.trim() ? Number(feedbackCompletion) : undefined;
    if (backendOnline) {
      try {
        const res = await narralumeApi.postFeedback(prodRunId, {
          publication_id: `pub-${feedbackPlatform.toLowerCase()}-${Date.now()}`,
          artifact_id: `art-${prodRunId}-${feedbackVariantId}`,
          variant_id: feedbackVariantId,
          actual_metric_snapshot: {
            views: viewsNum,
            ...(ret3Num !== undefined && !Number.isNaN(ret3Num) ? { retention_3s_pct: ret3Num } : {}),
            ...(compNum !== undefined && !Number.isNaN(compNum) ? { completion_rate_pct: compNum } : {}),
            platform: feedbackPlatform,
          },
          source: 'authorized_creator_studio_export',
        });
        setFeedbackReceipt(
          `已回流绑定至变体 ${feedbackVariantId} · 24h 播放 ${viewsNum.toLocaleString()}${ret3Num !== undefined ? ` · 3s留存 ${ret3Num}%` : ''}${compNum !== undefined ? ` · 完播 ${compNum}%` : ''}`,
        );
        const recLookup = String(res.updated_recipe_id || recipeId || '');
        if (recLookup) {
          const recObj = await narralumeApi.getRecipe(recLookup).catch(() => null);
          const fl = ((recObj?.provenance as Record<string, unknown> | undefined)?.feedback_learning as Record<string, unknown> | undefined);
          if (Array.isArray(fl?.top_performing_factors)) {
            setTopWinningFactors(fl.top_performing_factors as Array<{ factor: string; avg_views: number; count: number }>);
          }
        }
        setToast('已回流真实表现并刷新配方胜率因子排行');
        return;
      } catch (err) {
        setToast(`回流绑定失败：${String(err)}`);
        return;
      }
    }
    setFeedbackReceipt(`离线记录：变体 ${feedbackVariantId} · 24h 播放 ${viewsNum.toLocaleString()}`);
    setToast('已记录真实发布回流观测快照');
  };

  const tabMeta: Record<typeof tab, { title: string; subtitle: string }> = {
    assets: { title: '本地素材库', subtitle: '集中管理上传的视频、分镜画面与音频资产，支持一键加入参考包或拖入时间线。' },
    packs: { title: '参考资产包', subtitle: '绑定多角度人物、道具、场景与画风图集，确保全剧跨镜头视觉一致不漂移。' },
    radar: { title: '全球热点趋势雷达', subtitle: '实时追踪各地区公开爆款风向，按题材分群提炼高完播率选题灵感。' },
    breakdown: { title: '爆款双片逐镜拆解', subtitle: '同步对照参考视频与原创分镜，只提炼景别与情绪节拍，绝不照搬原画面与台词。' },
    adapt: { title: '跨市场本土化与批量量产', subtitle: '选定蓝本与目标发行地区，自动文化改写、四维原创查重并共享中段镜头批量出片。' },
    monitor: { title: '全网发布浏览量与观看率监察', subtitle: '持续监控已发布至 YouTube / Shorts / 抖音 / TikTok / B站 / Reels 的真实播放量、小时增速、3秒留存与完播率。' },
  };

  return (
    <AppShell>
      <div className="mx-auto max-w-[1380px] space-y-6 px-4 py-6 md:px-8">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <div className="eyebrow-label">MEDIA & VIRAL STUDIO</div>
            <h1 className="mt-0.5 text-[24px] font-semibold tracking-tight text-[var(--text)]">{tabMeta[tab].title}</h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">{tabMeta[tab].subtitle}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-1 text-[12px] shadow-2xs">
            {[
              { id: 'assets', label: '素材库', icon: Film },
              { id: 'packs', label: '参考包', icon: Layers },
              { id: 'radar', label: '热点雷达', icon: BarChart3 },
              { id: 'breakdown', label: '逐镜拆解', icon: SplitSquareHorizontal },
              { id: 'adapt', label: '跨市场量产', icon: Globe2 },
              { id: 'monitor', label: '发布监察', icon: Eye },
            ].map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  data-testid={`media-tab-${t.id}`}
                  onClick={() => setTab(t.id as 'assets' | 'packs' | 'radar' | 'breakdown' | 'adapt' | 'monitor')}
                  className={`flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 font-medium transition-colors duration-150 ${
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
          const marketDisplayName: Record<string, string> = { CN: '国内', US: '北美', EU: '欧洲', JP: '日本', KR: '韩国' };

          return (
            <div className="space-y-5">
              {/* Top Commercial Radar Control Bar */}
              <div className="surface-card space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 text-[15.5px] font-semibold text-[var(--text)]">
                      <Flame className="h-4 w-4 text-[var(--cinema-mark)]" />
                      <span>多平台爆款视频与实时热搜雷达</span>
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--muted)]">
                      同步抓取公开视频榜（B 站热门 / YouTube 影视 / Vimeo 导演短片）与 Google 热搜图文背景，点击任意热点可直接立项拍片或带入拆解。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]">
                      <Import className="h-3.5 w-3.5" />
                      <span>导入 CSV/JSON 榜单</span>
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
                      className="flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>手动录入灵感</span>
                    </button>
                    <button
                      type="button"
                      data-testid="radar-collect-btn"
                      disabled={radarBusy}
                      onClick={handleCollectLiveTrends}
                      className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-2 text-[12.5px] font-medium disabled:opacity-60"
                    >
                      {radarBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Import className="h-3.5 w-3.5" />}
                      <span>{radarBusy ? '正在同步热点…' : '一键拉取今日热点'}</span>
                    </button>
                  </div>
                </div>

                {/* Market + Source Filter Row */}
                <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3.5 text-[12px]">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[var(--muted)]">关注地区：</span>
                    {[
                      ['CN', '国内 · B站/短片'],
                      ['US', '北美 · YouTube/Vimeo/热搜'],
                      ['EU', '欧洲'],
                      ['JP', '日本'],
                      ['KR', '韩国'],
                    ].map(([code, lbl]) => (
                      <button
                        key={code}
                        type="button"
                        data-testid={`radar-market-${code}`}
                        onClick={() => setTargetMarket(code)}
                        className={`rounded-full border px-3 py-1 font-medium transition ${
                          targetMarket === code
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                        }`}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={trendSort}
                      onChange={(e) => setTrendSort(e.target.value as 'recent' | 'views_desc' | 'likes_desc')}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] text-[var(--text)]"
                    >
                      <option value="recent">按最新收录</option>
                      <option value="views_desc">按播放量最高</option>
                      <option value="likes_desc">按点赞量最高</option>
                    </select>
                    <select
                      value={trendRange}
                      onChange={(e) => setTrendRange(e.target.value as '' | '24h' | '7d' | '30d')}
                      className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] text-[var(--text)]"
                    >
                      <option value="">全部时间</option>
                      <option value="24h">近 24 小时</option>
                      <option value="7d">近 7 天</option>
                      <option value="30d">近 30 天</option>
                    </select>
                    <div className="flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-0.5 text-[11.5px]">
                      {(
                        [
                          { id: 'all', label: `全部 ${candidates.length}` },
                          { id: 'video', label: `视频榜 ${videoCount}` },
                          { id: 'search', label: `热搜事件 ${searchCount}` },
                          { id: 'saved', label: `已收藏 ${savedCount}` },
                        ] as const
                      ).map((f) => (
                        <button
                          key={f.id}
                          type="button"
                          onClick={() => setTrendSourceFilter(f.id)}
                          className={`rounded-full px-2.5 py-1 font-medium transition ${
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

                {/* Collapsible Manual Trend Entry */}
                {showManualTrend && (
                  <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 md:grid-cols-[1fr_180px_auto]">
                    <input
                      type="text"
                      value={trendTitle}
                      onChange={(e) => setTrendTitle(e.target.value)}
                      placeholder="手动记一条你看到的爆款标题或题材（如：雨夜 3 秒反转悬疑短剧）"
                      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[13px]"
                    />
                    <input
                      type="number"
                      value={trendViews}
                      onChange={(e) => setTrendViews(e.target.value)}
                      placeholder="参考播放量（可选）"
                      className="timecode rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2 text-[13px]"
                    />
                    <button
                      type="button"
                      onClick={handleImportTrend}
                      className="btn-iris rounded-xl px-4 py-2 text-[12.5px] font-medium"
                    >
                      录入并分析
                    </button>
                  </div>
                )}

                {/* Honest Cohort Analytics Bar (Plain Chinese, zero raw error codes) */}
                {cohortSummary && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--surface-raised)]/70 px-3.5 py-2.5 text-[12px]">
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
                        const s = await narralumeApi.getTopicSuggestions(targetMarket).catch(() => null);
                        if (s) {
                          setTopicSuggestions(s.suggestions || []);
                          setToast(s.suggestions.length ? `已基于 ${s.evidence_count} 条实测样本提炼选题建议` : s.notice || '暂无足够样本');
                        }
                      }}
                      className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-3 py-1 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      提炼高潜选题方向
                    </button>
                  </div>
                )}

                {trendAnalytics && (
                  <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-3 text-[11.5px] sm:grid-cols-3">
                    <div>
                      <div className="text-[var(--muted)]">跨平台爆款扩散</div>
                      <div className="mt-0.5 font-semibold text-[var(--text)]">
                        {Array.isArray(trendAnalytics.cross_platform_topics)
                          ? `监测到 ${trendAnalytics.cross_platform_topics.length} 个跨端扩散题材`
                          : '正在积累跨平台样本'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">爆款 vs 平庸对照组</div>
                      <div className="mt-0.5 font-semibold text-[var(--text)]">
                        {String(((trendAnalytics.hit_vs_flop_contrast as Record<string, unknown> | undefined)?.summary) || '已按同题材对比组划分头部与尾部样本')}
                      </div>
                    </div>
                    <div>
                      <div className="text-[var(--muted)]">历史回流校验样本</div>
                      <div className="mt-0.5 font-semibold text-[var(--text)]">
                        {String(((trendAnalytics.feedback_backtest as Record<string, unknown> | undefined)?.sample_count) ?? 0)} 条真实发布回流
                      </div>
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
                              const created = await createProjectFromPrompt(prompt, 'guided');
                              setToast(`已用选题「${catLbl}」快速立项，正在进入引导制片`);
                              navigate(`/projects/${created.id}/guided`);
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
              </div>

              {/* Visual Cinema Trend Cards Grid */}
              {filteredCandidates.length === 0 ? (
                <div className="surface-card flex flex-col items-center justify-center gap-3 p-12 text-center">
                  <BarChart3 className="h-8 w-8 text-[var(--muted)]" />
                  <div className="text-[15px] font-semibold text-[var(--text)]">当前地区暂无热点样本</div>
                  <p className="max-w-md text-[12.5px] text-[var(--muted)]">
                    点击右上角「一键拉取今日热点」，系统将自动抓取公开视频热门榜与图文趋势，并支持一键立项拍片或带入逐镜拆解。
                  </p>
                  <button
                    type="button"
                    disabled={radarBusy}
                    onClick={handleCollectLiveTrends}
                    className="btn-iris mt-1 rounded-full px-5 py-2 text-[12.5px] font-medium"
                  >
                    立即拉取 {marketDisplayName[targetMarket] || targetMarket} 今日热点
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
                                  if (!backendOnline) return;
                                  await narralumeApi.createTrendSnapshot(cid, metrics, 'creator_radar_snapshot').catch(() => {});
                                  setToast('已为该爆款追加最新指标快照用于增速对比');
                                }}
                                className="rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
                              >
                                快照
                              </button>
                              <button
                                type="button"
                                title={isSaved ? '已收藏' : '收藏到灵感池'}
                                onClick={() => {
                                  if (backendOnline) narralumeApi.setCandidateDisposition(cid, 'save').catch(() => {});
                                  setCandidates((prev) => prev.map((x) => (String(x.id) === cid ? { ...x, disposition: 'saved' } : x)));
                                  setToast('已收藏该热点用于后续原创改编');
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
                                onClick={() => {
                                  if (backendOnline) narralumeApi.setCandidateDisposition(cid, 'exclude').catch(() => {});
                                  setCandidates((prev) => prev.filter((x) => String(x.id) !== cid));
                                  setToast('已屏蔽该条热点');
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
            recipeTraits={recipeTraits}
            recipeConflicts={recipeConflicts}
            videoMd={videoMd}
            busy={breakdownBusy}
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
          />
        )}

        {tab === 'monitor' && <PublishMonitorPanel />}

        {tab === 'adapt' && (() => {
          const marketCards = [
            { code: 'US', lang: 'en-US', title: '北美市场', langLabel: '美式英语 · 本土改写', style: '强钩子快节奏 · TikTok / Reels / Shorts' },
            { code: 'JP', lang: 'ja-JP', title: '日本市场', langLabel: '日语短剧语境', style: '细腻情绪留白 · 悬疑反转张力' },
            { code: 'KR', lang: 'ko-KR', title: '韩国市场', langLabel: '韩语情感短剧', style: '高戏剧冲突 · 特写情绪推进' },
            { code: 'EU', lang: 'en-GB', title: '欧洲市场', langLabel: '欧式英语母版', style: '电影质感叙事 · 品牌高级克制' },
            { code: 'SEA', lang: 'id-ID', title: '东南亚市场', langLabel: '印尼/泰语本土化', style: '直给爽感开场 · 高互动完播节奏' },
            { code: 'CN', lang: 'zh-CN', title: '中文市场', langLabel: '中文原创短剧', style: '3 秒黄金悬念 · 抖音/红果竖屏' },
          ];
          const hookPool = ['视觉悬念开场', '人物台词冲突', '结果倒叙直击', '情绪特写切入'];
          const endingPool = ['留白反转', '下集预告', '互动提问引导', '品牌行动号召'];
          const matrixLangPool = ['en-US', 'ja-JP', 'ko-KR', 'es-ES', 'zh-CN'];
          const activeLangCount = Math.max(1, selectedMatrixLangs.length);
          const comboCount = Math.max(1, selectedHooks.length * selectedEndings.length * activeLangCount);
          const uniqueSlots = 1 + selectedHooks.length + selectedEndings.length;
          const totalSlots = comboCount * 3;
          const estReusePct = Math.max(0, Math.min(88, Math.round((1 - uniqueSlots / Math.max(1, totalSlots)) * 100)));
          const isSimilarityBlocked = adpQaState === 'SIMILARITY_WARNING_REQUIRES_REWRITE' || adpQaState === 'BLOCKED_SIMILARITY';

          return (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1.65fr_1fr]">
              {/* Left 65%: Commercial 3-Step Visual Localization & Batch Matrix Studio */}
              <div className="space-y-5">
                {/* Step 1: Choose Source Project / Recipe Visually */}
                <section className="surface-card space-y-3.5 p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-semibold text-[var(--on-accent)]">
                        1
                      </span>
                      <span className="text-[14.5px] font-semibold text-[var(--text)]">选择改编蓝本工程</span>
                    </div>
                    <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                      {recipeId ? '已关联拉片节奏配方' : '将自动从选中工程提炼结构'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                    {projects.slice(0, 6).map((p) => {
                      const active = p.id === pid;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => setSelectedSourceProjectId(p.id)}
                          className={`group flex items-center gap-2.5 rounded-xl border p-2 text-left transition-all ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/30'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)]/50 hover:border-[var(--border)]'
                          }`}
                        >
                          <div className="h-11 w-16 shrink-0 overflow-hidden rounded-lg bg-[var(--preview)]">
                            <MediaPreview compact src={p.cover_url} alt={p.title} className="h-full w-full object-cover" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="truncate text-[12.5px] font-semibold text-[var(--text)]">{p.title}</div>
                            <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                              {(p.shots || []).length} 个镜头 · {String(p.settings?.aspect || '16:9')}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>

                {/* Step 2: Visual Global Market Cards + Full Adaptation Strategy Settings */}
                <section className="surface-card space-y-4 p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-semibold text-[var(--on-accent)]">
                        2
                      </span>
                      <span className="text-[14.5px] font-semibold text-[var(--text)]">出海市场、改编模式与出片规格</span>
                    </div>
                    <span className="text-[11.5px] text-[var(--muted)]">
                      {targetMarket} · {targetLang} · {adaptAspect} · {adaptSeconds}s
                    </span>
                  </div>

                  {/* Adaptation Mode 6 Spec Cards (X05-01) */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {(
                      [
                        { id: 'structure_borrow', title: '结构借鉴', desc: '锁定黄金3秒与节奏骨架，全新原创剧情' },
                        { id: 'theme_swap', title: '题材替换', desc: '平移高完播结构至新行业/新产品/新题材' },
                        { id: 'deep_rewrite', title: '深度重构', desc: '拆解核心冲突与反差，全面改写人设台词' },
                        { id: 'localize', title: '跨文化改编', desc: '面向海外市场重构文化语境、梗与称谓' },
                        { id: 'multi_ref_fusion', title: '多参考融合', desc: '融合多部爆款钩子与转折节奏生成新配方' },
                        { id: 'creative_upgrade', title: '创意升级', desc: '强化视觉奇观、运镜张力与互动评论钩子' },
                      ] as const
                    ).map((m) => (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => setAdaptMode(m.id)}
                        className={`rounded-xl border p-2.5 text-left transition-all ${
                          adaptMode === m.id
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/35'
                            : 'border-[var(--border-subtle)] bg-[var(--bg)]/45 hover:border-[var(--border)]'
                        }`}
                      >
                        <div className="text-[12.5px] font-semibold text-[var(--text)]">{m.title}</div>
                        <div className="mt-0.5 text-[10.5px] leading-snug text-[var(--muted)]">{m.desc}</div>
                      </button>
                    ))}
                  </div>

                  {/* 6 Global Market Cards */}
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {marketCards.map((mc) => {
                      const selected = targetMarket === mc.code;
                      return (
                        <button
                          key={mc.code}
                          type="button"
                          onClick={() => {
                            setTargetMarket(mc.code);
                            setTargetLang(mc.lang);
                          }}
                          className={`rounded-xl border p-3 text-left transition-all ${
                            selected
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] ring-1 ring-[var(--accent)]/35'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)]/45 hover:border-[var(--border)]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="text-[13px] font-semibold text-[var(--text)]">{mc.title}</span>
                            <span className="timecode rounded bg-[var(--surface)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--muted)]">
                              {mc.code}
                            </span>
                          </div>
                          <div className="mt-1 text-[11.5px] font-medium text-[var(--text)]/85">{mc.langLabel}</div>
                          <div className="mt-0.5 text-[10.5px] leading-snug text-[var(--muted)]">{mc.style}</div>
                        </button>
                      );
                    })}
                  </div>

                  {/* Audience + Goal + Aspect + Duration */}
                  <div className="grid grid-cols-1 gap-3 border-t border-[var(--border-subtle)] pt-3.5 sm:grid-cols-2">
                    <label className="space-y-1 text-[12px]">
                      <span className="font-medium text-[var(--muted)]">目标受众画像</span>
                      <input
                        type="text"
                        value={adaptAudience}
                        onChange={(e) => setAdaptAudience(e.target.value)}
                        placeholder="如：北美 18-35 岁悬疑短剧观众 / 电商种草人群"
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px] text-[var(--text)]"
                      />
                    </label>
                    <div className="space-y-1 text-[12px]">
                      <span className="font-medium text-[var(--muted)]">核心投放目标</span>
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
                            className={`rounded-lg border py-2 text-[11.5px] font-medium transition-colors ${
                              adaptGoal === gid
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {glbl}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1 text-[12px]">
                      <span className="font-medium text-[var(--muted)]">成片画幅</span>
                      <div className="grid grid-cols-3 gap-1.5">
                        {(['9:16', '16:9', '1:1'] as const).map((r) => (
                          <button
                            key={r}
                            type="button"
                            onClick={() => setAdaptAspect(r)}
                            className={`rounded-lg border py-1.5 text-[11.5px] font-medium transition-colors ${
                              adaptAspect === r
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {r === '9:16' ? '9:16 竖屏' : r === '16:9' ? '16:9 横屏' : '1:1 方形'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="space-y-1 text-[12px]">
                      <span className="font-medium text-[var(--muted)]">目标单集时长</span>
                      <div className="grid grid-cols-4 gap-1.5">
                        {[15, 30, 60, 90].map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setAdaptSeconds(sec)}
                            className={`timecode rounded-lg border py-1.5 text-[11.5px] font-medium transition-colors ${
                              adaptSeconds === sec
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {sec} 秒
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Audio / Lip-Sync / Subtitle / Cultural Localization Feature Switches */}
                  <div className="space-y-1.5">
                    <div className="text-[12px] font-medium text-[var(--muted)]">配音、口型、字幕与本地化处理选项</div>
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
                            className={`rounded-full border px-3 py-1 text-[11.5px] transition-colors ${
                              on
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--text)]'
                                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {on ? '✓ ' : '+ '}
                            {opt}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Stage A Studio Action Bar (Crisp Sculpted CTA — Zero 1000px Stretched Form Bar) */}
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 px-4 py-3">
                    <div className="text-[12px] text-[var(--muted)]">
                      将按 <strong className="text-[var(--text)]">{targetMarket} · {adaptAspect} · {adaptSeconds} 秒</strong> 规格生成原创分场与四维查重报告
                    </div>
                    <button
                      type="button"
                      disabled={adaptBusy}
                      onClick={handleGenerateAdaptationScript}
                      className="btn-iris flex shrink-0 items-center gap-2 rounded-full px-5 py-2 text-[12.5px] font-semibold disabled:opacity-60"
                    >
                      <Sparkles className="h-3.5 w-3.5" />
                      <span>{adaptBusy ? 'AI 专家团队正在改写与查重…' : `① 生成 ${targetMarket} 原创剧本与查重`}</span>
                    </button>
                  </div>

                  {/* Interactive Left-Skeleton vs Right-New-Shot Beat Mapper (X05-04 / X05-06) */}
                  {adaptedScript && (
                    <ViralBeatMapperCard
                      adaptationId={adaptationId}
                      adpRevision={adpRevision}
                      qaState={adpQaState}
                      editLogline={editLogline}
                      adaptAlternatives={adaptAlternatives}
                      adaptScenesDraft={adaptScenesDraft}
                      recipeTraits={recipeTraits}
                      referencePacks={referencePacks}
                      backendOnline={backendOnline}
                      savingScript={savingScript}
                      onEditLogline={setEditLogline}
                      onScenesChange={setAdaptScenesDraft}
                      onSaveAllChanges={handleSaveAllAdaptationEdits}
                      onApplyAlternativeHook={(nextHook, label) => {
                        setAdaptScenesDraft((prev) =>
                          prev.map((sc, idx) => (idx === 0 ? { ...sc, purpose: nextHook } : sc)),
                        );
                        setToast(`已将方案 ${label} 应用至第 1 场开场，点击「保存全部修改」即可落库复检`);
                      }}
                    />
                  )}
                </section>

                {/* Step 3: Interactive A/B Variant Factor Matrix + Live GPU Savings Bar */}
                <section className="surface-card space-y-4 p-5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="flex h-5 w-5 items-center justify-center rounded-full bg-[var(--accent)] text-[11px] font-semibold text-[var(--on-accent)]">
                        3
                      </span>
                      <span className="text-[14.5px] font-semibold text-[var(--text)]">多版本批量变体矩阵（自动共享中段镜头）</span>
                    </div>
                    <span className="timecode rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)]">
                      共 {comboCount} 组变体 · 省算力 {estReusePct}%
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                    <div className="space-y-2">
                      <div className="text-[12px] font-medium text-[var(--muted)]">前 3 秒黄金钩子（多选组合）</div>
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
                              className={`rounded-full border px-3 py-1 text-[12px] transition-colors ${
                                on
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)] font-medium'
                                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                              }`}
                            >
                              {h}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="text-[12px] font-medium text-[var(--muted)]">结尾反转与互动引导（多选组合）</div>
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
                              className={`rounded-full border px-3 py-1 text-[12px] transition-colors ${
                                on
                                  ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)] font-medium'
                                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                              }`}
                            >
                              {e}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </div>

                  {/* Cross-Language Matrix Dimension (X06-02) */}
                  <div className="space-y-1.5">
                    <div className="text-[12px] font-medium text-[var(--muted)]">同批裂变多语种版本（可选多语并行赛马，未本土化前自动门禁拦配音）</div>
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
                            className={`timecode rounded-full border px-3 py-1 text-[11.5px] transition-colors ${
                              on
                                ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)] font-medium'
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

                  {/* Live reuse telemetry + GPU Budget Guardrail */}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1.3fr_1fr]">
                    <div className="rounded-xl bg-[var(--surface-raised)] p-3.5 text-[12px]">
                      <div className="mb-1.5 flex items-center justify-between">
                        <span className="font-medium text-[var(--text)]">共享中段镜头复用率</span>
                        <span className="timecode font-semibold text-[var(--success)]">{estReusePct}% 算力节省</span>
                      </div>
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                        <div style={{ width: `${Math.max(12, estReusePct)}%` }} className="h-full rounded-full bg-[var(--accent)] transition-all" />
                      </div>
                      <div className="mt-1.5 text-[11px] text-[var(--muted)]">
                        {comboCount} 组视频仅需生成 {uniqueSlots} 个独立镜头（原需 {totalSlots} 个）。
                      </div>
                    </div>

                    <div className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3.5 text-[12px]">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-[var(--text)]">单批算力预算上限</span>
                        <span className="timecode font-semibold text-[var(--text)]">{adaptBudgetMin} 分钟</span>
                      </div>
                      <input
                        type="range"
                        min={10}
                        max={120}
                        step={5}
                        value={adaptBudgetMin}
                        onChange={(e) => setAdaptBudgetMin(Number(e.target.value))}
                        className="my-1.5 w-full accent-[var(--accent)]"
                      />
                      <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--muted)]">
                        <input
                          type="checkbox"
                          checked={enforceHardBudget}
                          onChange={(e) => setEnforceHardBudget(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        <span>超出预算上限时自动拦截（防算力透支）</span>
                      </label>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg)]/65 px-4 py-3">
                    <div className="text-[12px] text-[var(--muted)]">
                      {isSimilarityBlocked ? (
                        <span className="font-medium text-[var(--error)]">原创查重拦截中：请先改写并保存复检通过后再展开批量生产</span>
                      ) : (
                        <>
                          已配置 <strong className="timecode text-[var(--text)]">{comboCount} 组变体</strong> · 预计节省{' '}
                          <strong className="timecode text-[var(--success)]">{estReusePct}%</strong> 算力
                        </>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={batchBusy || isSimilarityBlocked}
                      onClick={handleRunAdaptAndBatch}
                      className="btn-iris flex shrink-0 items-center gap-2 rounded-full px-5 py-2 text-[12.5px] font-semibold disabled:opacity-50"
                    >
                      <Globe2 className="h-3.5 w-3.5" />
                      <span>
                        {batchBusy
                          ? '正在编译多版本拍摄计划并派发…'
                          : `② 批准并展开 ${comboCount} 组批量生产`}
                      </span>
                    </button>
                  </div>

                  {variants.length > 0 && (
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
                  )}
                </section>
              </div>

              {/* Right 35%: Real 4D Originality Hard Gate + Variant-by-Variant Performance Loop */}
              <div className="space-y-5">
                <ViralOriginalityAuditCard similarityReport={similarityReport} qaState={adpQaState} />

                <section className="surface-card space-y-4 p-5">
                  <div className="flex items-center gap-2 text-[14.5px] font-semibold text-[var(--text)]">
                    <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                    <span>变体赛马回流与胜率因子排行</span>
                  </div>
                  <p className="text-[12px] leading-relaxed text-[var(--muted)]">
                    按变体录入 24 小时真实播放、3 秒留存与完播率，系统自动计算各钩子与结尾因子的胜率并更新配方权重。
                  </p>

                  {variants.length > 0 && (
                    <label className="block space-y-1 text-[11.5px]">
                      <span className="font-medium text-[var(--muted)]">选择回流变体</span>
                      <select
                        value={feedbackVariantId}
                        onChange={(e) => setFeedbackVariantId(e.target.value)}
                        className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px]"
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

                  <div className="space-y-1.5">
                    <div className="text-[11.5px] font-medium text-[var(--muted)]">投放平台</div>
                    <div className="grid grid-cols-4 gap-1.5">
                      {(['TikTok', 'Shorts', 'Reels', '抖音'] as const).map((pl) => (
                        <button
                          key={pl}
                          type="button"
                          onClick={() => setFeedbackPlatform(pl)}
                          className={`rounded-lg border py-1.5 text-[11.5px] font-medium transition-colors ${
                            feedbackPlatform === pl
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          {pl}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 text-[12px] sm:grid-cols-3">
                    <label className="space-y-1">
                      <span className="text-[var(--muted)]">24 小时播放量</span>
                      <input
                        type="number"
                        min={0}
                        value={feedbackViews}
                        onChange={(e) => setFeedbackViews(e.target.value)}
                        placeholder="如：18400"
                        className="timecode w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[var(--muted)]">3 秒留存率 (%)</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={feedbackRetention3s}
                        onChange={(e) => setFeedbackRetention3s(e.target.value)}
                        placeholder="选填（如 68）"
                        className="timecode w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[var(--muted)]">全片完播率 (%)</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={feedbackCompletion}
                        onChange={(e) => setFeedbackCompletion(e.target.value)}
                        placeholder="选填（如 48）"
                        className="timecode w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13px]"
                      />
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={handleSubmitFeedback}
                    className="btn-iris w-full rounded-full py-2.5 text-[13px] font-medium"
                  >
                    记录 {feedbackPlatform} 变体表现并更新配方权重
                  </button>

                  {feedbackReceipt && (
                    <div className="rounded-xl border border-[var(--success)]/40 bg-[var(--success)]/10 px-3.5 py-2.5 text-[12px] text-[var(--text)]">
                      {feedbackReceipt}
                    </div>
                  )}

                  {topWinningFactors.length > 0 && (
                    <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-3 text-[11.5px]">
                      <div className="font-semibold text-[var(--text)]">高胜率因子排行（实测回流学习）</div>
                      {topWinningFactors.map((tf) => (
                        <div key={tf.factor} className="flex items-center justify-between text-[var(--muted)]">
                          <span className="truncate text-[var(--text)]">{tf.factor}</span>
                          <span className="timecode shrink-0">
                            均播 {Math.round(tf.avg_views).toLocaleString()} ({tf.count}次)
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </div>
          );
        })()}
      </div>
    </AppShell>
  );
};
