import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Award, ChevronDown, ChevronUp, Compass, Sparkles, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import type { RecipeLibraryItem, SeriesSplitNovelResponse, ViralOptions } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import type { StudioSeed } from '@/pages/media/Radar';
import { PILL } from '@/pages/media/ui';
import { WorkbenchGuardCard } from './viral/WorkbenchGuardCard';
import { WorkbenchSourceCard } from './viral/WorkbenchSourceCard';
import {
  SCOPE_ITEMS,
  SOURCE_ITEMS,
  STRATEGY_ITEMS,
  WORKBENCH_PRESETS,
  type CreationSource,
  type ProductionScope,
  type ProductionStrategy,
  type ScenarioPreset,
} from './viral/workbenchPresets';

export interface UnifiedProductionWorkbenchProps {
  options?: ViralOptions;
  initialRecipe?: RecipeLibraryItem | null;
  onClearInitialRecipe?: () => void;
  onOpenMakeStudio: (seed: StudioSeed) => void;
  onSwitchToMonitor: (seriesId?: string) => void;
  onSwitchTab?: (tab: string, seriesId?: string) => void;
  onNavigateTab?: (tab: string, seriesId?: string) => void;
}

const toggle = <T,>(list: T[], val: T) => (list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);

/** Composable progressive production workbench spanning full 9x10x11 V4 orchestration matrix. */
export const UnifiedProductionWorkbench: React.FC<UnifiedProductionWorkbenchProps> = ({
  initialRecipe,
  onClearInitialRecipe,
  onOpenMakeStudio,
  onSwitchToMonitor,
  onSwitchTab,
  onNavigateTab,
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const cache = useQueryClient();
  const { backendOnline, bootstrap, projects, setToast } = useStudioStore();
  const platformOpts = usePlatformOptions().data;

  const seriesList = useQuery({ queryKey: ['series'], queryFn: narralumeApi.listSeries, enabled: backendOnline }).data?.items ?? [];
  const references = useQuery({ queryKey: ['references'], queryFn: narralumeApi.listReferences, enabled: backendOnline }).data?.items ?? [];
  const recipes = useQuery({ queryKey: ['recipes', 'workbench'], queryFn: () => narralumeApi.listRecipes({ limit: 50 }), enabled: backendOnline, retry: false }).data?.items ?? [];
  const castList = useQuery({ queryKey: ['cast', 'character'], queryFn: () => narralumeApi.listCast('character'), enabled: backendOnline }).data?.items ?? [];
  const characterList = useQuery({ queryKey: ['characters-all'], queryFn: () => narralumeApi.listCharacters(), enabled: backendOnline }).data?.items ?? [];

  const [activePreset, setActivePreset] = useState('full_series');
  const [matrixExpanded, setMatrixExpanded] = useState(false);
  const [scope, setScope] = useState<ProductionScope>('full_series');
  const [source, setSource] = useState<CreationSource>('novel_split');
  const [strategy, setStrategy] = useState<ProductionStrategy>('pilot_then_scale');
  const [selectedRecipeId, setSelectedRecipeId] = useState('');
  const [pickedRecipeTitle, setPickedRecipeTitle] = useState('');
  const [baseProjectId, setBaseProjectId] = useState('');
  const [selectedSeriesId, setSelectedSeriesId] = useState('__new__');
  const [newSeriesTitle, setNewSeriesTitle] = useState('');
  const [newSeriesLogline, setNewSeriesLogline] = useState('');
  const [brief, setBrief] = useState('');
  const [novelText, setNovelText] = useState('');
  const [maxEpisodes, setMaxEpisodes] = useState(12);
  const [aspect, setAspect] = useState('9:16');
  const [durationSeconds, setDurationSeconds] = useState(60);
  const [pilotGateAfter, setPilotGateAfter] = useState(1);
  const [budgetCap, setBudgetCap] = useState(30);
  const [videoWatermark, setVideoWatermark] = useState(8);
  const [selectedRefIds, setSelectedRefIds] = useState<string[]>([]);
  const [selectedCastIds, setSelectedCastIds] = useState<string[]>([]);
  const [selectedEpisodeNums, setSelectedEpisodeNums] = useState<number[]>([]);
  const [queuedSeriesIds, setQueuedSeriesIds] = useState<string[]>([]);
  const [splitResult, setSplitResult] = useState<SeriesSplitNovelResponse | null>(null);
  const [splitting, setSplitting] = useState(false);
  const [launching, setLaunching] = useState(false);

  useEffect(() => {
    if (!initialRecipe) return;
    const preset = WORKBENCH_PRESETS.find((p) => p.id === 'golden_direct');
    setActivePreset('golden_direct');
    setScope(preset?.scope ?? 'single_episode');
    setSource('existing_project_recipe');
    setStrategy('verified_recipe_direct');
    setPilotGateAfter(preset?.pilotGateAfter ?? 0);
    setAspect(preset?.aspect ?? '9:16');
    setDurationSeconds(preset?.durationSeconds ?? 45);
    setSelectedRecipeId(initialRecipe.recipe_id || initialRecipe.id || '');
    setPickedRecipeTitle(initialRecipe.title || initialRecipe.name || '');
    const refIds = Array.from(
      new Set([
        ...((initialRecipe.references ?? []).map((r) => r.id).filter(Boolean)),
        ...(initialRecipe.source_reference_id ? [initialRecipe.source_reference_id] : []),
      ]),
    );
    if (refIds.length) setSelectedRefIds(refIds);
    onClearInitialRecipe?.();
  }, [initialRecipe, onClearInitialRecipe]);

  const isSeriesScope = scope === 'selected_episodes' || scope === 'full_series' || scope === 'multi_series_queue';
  const isReferenceSource = source === 'single_reference' || source === 'reference_series' || source === 'viral_structure' || source === 'multi_reference';
  const activeRecipe = useMemo(() => recipes.find((r) => (r.recipe_id || r.id) === selectedRecipeId) ?? null, [recipes, selectedRecipeId]);
  const recipeDetail = useQuery({
    queryKey: ['recipe-detail', selectedRecipeId],
    queryFn: () => narralumeApi.getRecipe(selectedRecipeId),
    enabled: backendOnline && Boolean(selectedRecipeId),
    retry: false,
  }).data;
  const urlSeriesId = searchParams.get('series') ?? '';
  useEffect(() => {
    if (urlSeriesId && selectedSeriesId === '__new__' && seriesList.some((s) => s.id === urlSeriesId)) {
      setSelectedSeriesId(urlSeriesId);
    }
  }, [urlSeriesId, selectedSeriesId, seriesList]);
  const visibleScopes = useMemo(() => (matrixExpanded ? SCOPE_ITEMS : SCOPE_ITEMS.filter((i) => i.primary || i.id === scope)), [matrixExpanded, scope]);
  const visibleSources = useMemo(() => (matrixExpanded ? SOURCE_ITEMS : SOURCE_ITEMS.filter((i) => i.primary || i.id === source)), [matrixExpanded, source]);
  const visibleStrategies = useMemo(() => (matrixExpanded ? STRATEGY_ITEMS : STRATEGY_ITEMS.filter((i) => i.primary || i.id === strategy)), [matrixExpanded, strategy]);
  const effectiveSeriesId = selectedSeriesId !== '__new__' ? selectedSeriesId : '';
  const existingEpisodes = useQuery({
    queryKey: ['series-projects', effectiveSeriesId],
    queryFn: () => narralumeApi.listProjects(undefined, effectiveSeriesId),
    enabled: backendOnline && Boolean(effectiveSeriesId),
  }).data?.items ?? [];

  const aspectOptions = useMemo(
    () => (platformOpts?.aspects?.length ? platformOpts.aspects.map((a) => ({ value: a.id, label: a.id })) : ['9:16', '16:9', '1:1', '4:5'].map((v) => ({ value: v, label: v }))),
    [platformOpts?.aspects],
  );

  const applyPreset = (p: ScenarioPreset) => {
    setActivePreset(p.id);
    setScope(p.scope);
    setSource(p.source);
    setStrategy(p.strategy);
    setPilotGateAfter(p.pilotGateAfter);
    setAspect(p.aspect);
    setDurationSeconds(p.durationSeconds);
  };

  const ensureSeriesId = async (): Promise<string> => {
    if (effectiveSeriesId) return effectiveSeriesId;
    const title = newSeriesTitle.trim() || brief.trim().split('\n')[0]?.slice(0, 18) || novelText.trim().split('\n')[0]?.slice(0, 18) || '新建连载短剧';
    const created = await narralumeApi.createSeries({ title, logline: newSeriesLogline.trim() || brief.trim().slice(0, 200) });
    const sid = String(created.id ?? '');
    if (!sid) throw new Error('未能创建剧集记录');
    setSelectedSeriesId(sid);
    await cache.invalidateQueries({ queryKey: ['series'] });
    return sid;
  };

  const bindCast = async (projectIds: string[]) => {
    if (!selectedCastIds.length || !projectIds.length) return;
    const failed = new Set<string>();
    for (const pid of projectIds) {
      for (const cid of selectedCastIds) {
        try {
          await narralumeApi.joinCast(pid, cid);
        } catch {
          failed.add(castList.find((c) => c.id === cid)?.name ?? cid);
        }
      }
    }
    if (failed.size > 0) {
      toast.warning(`以下造型未能自动绑定，请先在造型室选定主图后重试：${[...failed].join('、')}`);
    }
  };

  const handleSplitNovel = async () => {
    if (!novelText.trim()) return setToast('请先粘贴小说原文或导入文本文件');
    setSplitting(true);
    try {
      const sid = await ensureSeriesId();
      const res = await narralumeApi.splitSeriesNovel(sid, { novel_text: novelText.trim(), max_episodes: maxEpisodes, create_projects: true, aspect, duration_seconds: durationSeconds });
      setSplitResult(res);
      await Promise.all([bootstrap(), cache.invalidateQueries({ queryKey: ['series'] }), cache.invalidateQueries({ queryKey: ['series-projects', sid] })]);
      if (res.projects.length) await bindCast(res.projects.map((p) => p.project_id));
      toast(`拆章完成：识别 ${res.chapter_count} 章，已建 ${res.projects.length} 集`);
    } catch (err) {
      setToast(sanitizeVisibleText(err instanceof Error ? err.message : '拆章失败'));
    } finally {
      setSplitting(false);
    }
  };

  const handleLaunch = async () => {
    if (launching) return;
    if (source === 'overseas_localize') {
      const targetSeries = effectiveSeriesId || undefined;
      const seriesTitle = seriesList.find((s) => s.id === targetSeries)?.title;
      const goTab = onNavigateTab ?? onSwitchTab;
      toast(seriesTitle ? `已带入剧集《${seriesTitle}》与当前配置，切至海外批量译制台` : '已带入当前剧集与配置，切至海外批量译制台');
      if (goTab) {
        goTab('overseas', targetSeries);
      } else {
        navigate(targetSeries ? `/viral?tab=overseas&series=${encodeURIComponent(targetSeries)}` : '/viral?tab=overseas');
      }
      return;
    }
    const recipeRefs = [
      ...((activeRecipe?.references ?? []).map((r) => r.id).filter(Boolean)),
      ...(activeRecipe?.source_reference_id ? [activeRecipe.source_reference_id] : []),
    ];
    const effectiveRefIds = Array.from(new Set(selectedRefIds.length ? selectedRefIds : recipeRefs));
    if (scope === 'single_shot' || scope === 'single_specialty') {
      return navigate('/studio', {
        state: {
          studioPrefill: {
            ...(brief.trim() ? { text: brief.trim() } : {}),
            ...(aspect ? { ratio: aspect } : {}),
          },
        },
      });
    }
    if (scope === 'batch_variants' || (!isSeriesScope && isReferenceSource)) {
      return onOpenMakeStudio({
        references: effectiveRefIds,
        idea: brief.trim() || activeRecipe?.title || activeRecipe?.name || pickedRecipeTitle || undefined,
      });
    }
    setLaunching(true);
    try {
      if (!isSeriesScope) {
        if (source === 'existing_project_recipe' && baseProjectId) {
          toast('已打开所选基础工程');
          return navigate(`/projects/${baseProjectId}/${strategy === 'script_first' ? 'guided' : 'auto'}`);
        }
        const ideaText = brief.trim() || newSeriesLogline.trim() || activeRecipe?.title || activeRecipe?.name || pickedRecipeTitle || (selectedRecipeId ? '按已选黄金配方制作' : '');
        if (!ideaText) return setToast('请先写下创意梗概、剧本片段或选定黄金配方');
        const effectiveDuration = scope === 'single_clip' ? Math.min(durationSeconds, 20) : durationSeconds;
        const res = await narralumeApi.oneClickProject({
          idea: ideaText,
          title: newSeriesTitle.trim() || undefined,
          aspect,
          duration_seconds: effectiveDuration,
          budget_cap: budgetCap,
          confirm_storyboard_before_generate: strategy === 'script_first' || strategy === 'partial_trial' || strategy === 'low_cost_validation' || pilotGateAfter > 0,
          scope,
          source,
          strategy,
          ...(selectedRecipeId ? { recipe_id: selectedRecipeId } : {}),
          ...(effectiveRefIds.length ? { reference_ids: effectiveRefIds } : {}),
        });
        await bindCast([res.project.id]);
        await bootstrap();
        toast(scope === 'single_clip' ? '单片段快拍已启动' : '单集制作已启动');
        return navigate(`/projects/${res.project.id}/${strategy === 'script_first' ? 'guided' : 'auto'}`);
      }
      const sid = await ensureSeriesId();
      if (effectiveRefIds.length > 0) {
        await narralumeApi.updateSeries(sid, {
          style_lock: { reference_ids: effectiveRefIds },
          static_bible: { reference_ids: effectiveRefIds },
        });
      }
      let epIds = existingEpisodes.map((e) => e.id);
      if (source === 'novel_split' && novelText.trim() && epIds.length === 0) {
        const splitRes = await narralumeApi.splitSeriesNovel(sid, { novel_text: novelText.trim(), max_episodes: maxEpisodes, create_projects: true, aspect, duration_seconds: durationSeconds });
        setSplitResult(splitRes);
        epIds = splitRes.projects.map((p) => p.project_id);
      }
      if (epIds.length === 0) {
        const title = newSeriesTitle.trim() ? `${newSeriesTitle.trim()} 第 1 集` : '第 1 集';
        const ep = await narralumeApi.createProject({
          title,
          prompt: brief.trim() || newSeriesLogline.trim() || title,
          active_mode: strategy === 'script_first' ? 'guided' : 'auto',
          settings: { aspect, duration_seconds: durationSeconds, ...(effectiveRefIds.length ? { reference_ids: effectiveRefIds } : {}), ...(selectedRecipeId ? { recipe_id: selectedRecipeId } : {}) },
          idempotency_key: crypto.randomUUID(),
        });
        await narralumeApi.arrangeProjects([ep.id], { series_id: sid });
        epIds = [ep.id];
      } else if (effectiveRefIds.length > 0 || selectedRecipeId) {
        for (const pid of epIds) {
          await narralumeApi.projectCommand(pid, {
            command: 'update_meta',
            payload: {
              settings: {
                ...(effectiveRefIds.length > 0 ? { reference_ids: effectiveRefIds } : {}),
                ...(selectedRecipeId ? { recipe_id: selectedRecipeId } : {}),
              },
            },
          });
        }
      }
      await bindCast(epIds);
      const strategyMeta = STRATEGY_ITEMS.find((x) => x.id === strategy);
      const res = await narralumeApi.produceSeries(sid, {
        ...(scope === 'selected_episodes' && selectedEpisodeNums.length > 0 ? { episode_numbers: selectedEpisodeNums } : {}),
        pilot_gate_after: pilotGateAfter,
        policy_preset: strategyMeta?.policyPreset ?? 'balanced',
        mode: strategy === 'script_first' ? 'guided' : 'auto',
        budget_cap: { max_jobs: budgetCap },
        video_queue_watermark: videoWatermark,
        scope,
        source,
        strategy,
        ...(selectedRecipeId ? { recipe_id: selectedRecipeId } : {}),
        ...(effectiveRefIds.length ? { reference_ids: effectiveRefIds } : {}),
        policy: {
          scope,
          source,
          strategy,
          ...(effectiveRefIds.length ? { reference_ids: effectiveRefIds } : {}),
          ...(selectedRecipeId ? { recipe_id: selectedRecipeId } : {}),
        },
        ...(scope === 'multi_series_queue' && queuedSeriesIds.length > 0 ? { queue_series_ids: queuedSeriesIds.filter((q) => q !== sid) } : {}),
      });
      await Promise.all([bootstrap(), cache.invalidateQueries({ queryKey: ['series'] }), cache.invalidateQueries({ queryKey: ['series-status', sid] })]);
      toast(`整剧连拍已启动，共排入 ${res.episode_count} 集`);
      onSwitchToMonitor(sid);
    } catch (err) {
      setToast(sanitizeVisibleText(err instanceof Error ? err.message : '启动生产失败'));
    } finally {
      setLaunching(false);
    }
  };

  const activeRecipeLabel = activeRecipe?.title || activeRecipe?.name || pickedRecipeTitle || (selectedRecipeId ? `配方 ${selectedRecipeId.slice(0, 8)}` : '');
  const executionPreview = useMemo(() => {
    const scopeLabel = SCOPE_ITEMS.find((x) => x.id === scope)?.label ?? '当前范围';
    const sourceLabel = SOURCE_ITEMS.find((x) => x.id === source)?.label ?? '当前来源';
    const strategyLabel = STRATEGY_ITEMS.find((x) => x.id === strategy)?.label ?? '当前策略';
    const selectedSeriesTitle = seriesList.find((s) => s.id === effectiveSeriesId)?.title || newSeriesTitle.trim();
    const baseProjectTitle = projects.find((pr) => pr.id === baseProjectId)?.title;
    const confirmStoryboard = strategy === 'script_first' || strategy === 'partial_trial' || strategy === 'low_cost_validation' || pilotGateAfter > 0;
    const extras: string[] = [];
    if (selectedCastIds.length > 0) extras.push(`自动绑定已选 ${selectedCastIds.length} 个常驻造型与音色`);
    if (activeRecipeLabel) extras.push(`套用黄金配方「${activeRecipeLabel}」`);

    if (source === 'overseas_localize') {
      return {
        target: '海外多语种译制台',
        summary: `即将进入海外多语种译制台${selectedSeriesTitle ? `并带入剧集《${selectedSeriesTitle}》` : ''}，按「${strategyLabel}」策略准备跨语种配音、术语表与口型适配。`,
        detail: extras.join('；'),
      };
    }
    if (scope === 'single_shot' || scope === 'single_specialty') {
      return {
        target: '单镜灵感工坊',
        summary: `即将打开单镜灵感工坊，并自动带入你的提示词与 ${aspect} 画幅设置，无需先建项目即可直接出图出片。`,
        detail: extras.join('；'),
      };
    }
    if (scope === 'batch_variants' || (!isSeriesScope && isReferenceSource)) {
      return {
        target: '爆款同款改编台',
        summary:
          scope === 'batch_variants'
            ? `即将进入爆款同款改编台，按「${sourceLabel}」与「${strategyLabel}」批量产出多版本方案，共用镜头自动复用不重复烧算力。`
            : `即将进入爆款同款改编台，拆解参考片节奏结构并按「${strategyLabel}」生成你的原创版本。`,
        detail: extras.join('；'),
      };
    }
    if (!isSeriesScope) {
      if (source === 'existing_project_recipe' && baseProjectId) {
        return {
          target: strategy === 'script_first' ? '分步引导制作台' : '全自动制片台',
          summary: `即将打开基础工程${baseProjectTitle ? `《${baseProjectTitle}》` : ''}并进入${strategy === 'script_first' ? '分步引导制作台' : '全自动制片台'}继续推进，完成后可随时进专业时间线精剪。`,
          detail: extras.join('；'),
        };
      }
      const clipSeconds = scope === 'single_clip' ? Math.min(durationSeconds, 20) : durationSeconds;
      return {
        target: strategy === 'script_first' ? '新建项目并分步制作' : '新建项目并全流程制片',
        summary: `即将新建项目并按「${strategyLabel}」自动启动${scope === 'single_clip' ? `单片段快拍（${aspect}，最长 ${clipSeconds} 秒）` : `${scopeLabel}全流程制片（${aspect}，约 ${clipSeconds} 秒）`}，${confirmStoryboard ? '出片前先展示分镜供确认，' : ''}完成后可随时进专业时间线精剪。`,
        detail: extras.join('；'),
      };
    }
    if (source === 'novel_split' && novelText.trim() && existingEpisodes.length === 0) {
      extras.unshift(`开工时自动按小说章节拆出最多 ${maxEpisodes} 集工程`);
    }
    if (scope === 'selected_episodes' && selectedEpisodeNums.length > 0) {
      extras.unshift(`本次仅排拍已勾选的 ${selectedEpisodeNums.length} 集`);
    }
    if (scope === 'multi_series_queue') {
      const queuedCount = queuedSeriesIds.filter((q) => q !== effectiveSeriesId).length;
      if (queuedCount > 0) extras.unshift(`主剧完成后顺序衔接 ${queuedCount} 部排队剧集`);
    }
    return {
      target: '整剧连拍实时监控台',
      summary:
        pilotGateAfter > 0
          ? `即将启动连续剧自动生产（先试拍前 ${pilotGateAfter} 集样片确认，通过后全自动连拍后续集数），开工后自动切换至整剧实时监控台。`
          : `即将启动连续剧自动生产（直通连拍不设试拍停顿，受单轮上限 ${budgetCap} 份预算保护），开工后自动切换至整剧实时监控台。`,
      detail: extras.join('；'),
    };
  }, [
    scope,
    source,
    strategy,
    aspect,
    durationSeconds,
    pilotGateAfter,
    budgetCap,
    isSeriesScope,
    isReferenceSource,
    effectiveSeriesId,
    seriesList,
    newSeriesTitle,
    projects,
    baseProjectId,
    selectedCastIds.length,
    activeRecipeLabel,
    novelText,
    existingEpisodes.length,
    maxEpisodes,
    selectedEpisodeNums.length,
    queuedSeriesIds,
  ]);

  return (
    <div data-testid="unified-workbench" className="space-y-6 pb-16">
      <div
        data-testid="workbench-beginner-guide"
        className="flex items-start gap-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] px-4 py-3 text-[13px] leading-relaxed text-[var(--text)]"
      >
        <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
        <p>
          {t('viral.launch.beginnerGuide', {
            defaultValue: '第 1 步：选一张最贴近目标的场景卡 → 第 2 步：填创意/小说或参考 → 第 3 步：点右下角立即开工；默认已配好最优策略，进阶选项可按需展开',
          })}
        </p>
      </div>

      <section aria-label={t('viral.launch.presetsHeading', { defaultValue: '场景快捷预设' })} className="space-y-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div>
            <h2 className="text-[16px] font-semibold text-[var(--text)]">{t('viral.launch.presetsHeading', { defaultValue: '场景快捷预设' })}</h2>
            <p className="mt-0.5 text-[12.5px] text-[var(--muted)]">{t('viral.launch.presetsHint', { defaultValue: '点选预设快速填入组合，下方范围、来源与策略仍可自由搭配。' })}</p>
          </div>
          <Link to="/media?at=cast" className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--accent)] hover:underline">
            <Users className="h-3.5 w-3.5" />
            <span>{t('viral.sharedCastLink', { defaultValue: '前往共享造型室' })}</span>
          </Link>
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
          {WORKBENCH_PRESETS.map((p) => (
            <button key={p.id} type="button" data-testid={`preset-${p.id}`} aria-pressed={activePreset === p.id} onClick={() => applyPreset(p)} className={`surface-card-interactive flex flex-col items-start gap-1.5 p-3.5 text-left ${activePreset === p.id ? 'border-[var(--accent)] bg-[var(--surface-raised)] ring-1 ring-[var(--accent)]' : ''}`}>
              <span className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--text)]">
                <Sparkles className={`h-3.5 w-3.5 shrink-0 ${activePreset === p.id ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}`} />
                <span>{p.label}</span>
              </span>
              <span className="line-clamp-2 text-[12px] leading-relaxed text-[var(--muted)]">{p.summary}</span>
            </button>
          ))}
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1.45fr)_minmax(340px,1fr)]">
        <section className="surface-card space-y-5 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] pb-3">
            <span className="text-[13.5px] font-semibold text-[var(--text)]">
              自由组合矩阵（{SCOPE_ITEMS.length} 范围 × {SOURCE_ITEMS.length} 来源 × {STRATEGY_ITEMS.length} 策略）
            </span>
            <button type="button" data-testid="workbench-matrix-toggle" aria-expanded={matrixExpanded} onClick={() => setMatrixExpanded((v) => !v)} className={PILL}>
              {matrixExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              <span>{matrixExpanded ? '收起常用项' : '展开全部 9×10×11 选项'}</span>
            </button>
          </div>
          <div className="space-y-4">
            <div className="space-y-2">
              <span className="block text-[13px] font-medium text-[var(--text)]">生产范围（{SCOPE_ITEMS.length} 档）</span>
              <div role="group" aria-label="生产范围" className="flex flex-wrap gap-2">
                {visibleScopes.map((item) => (
                  <button key={item.id} type="button" data-testid={`scope-${item.id}`} aria-pressed={scope === item.id} onClick={() => (setActivePreset(''), setScope(item.id))} className={PILL}>{item.label}</button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <span className="block text-[13px] font-medium text-[var(--text)]">创作来源（{SOURCE_ITEMS.length} 类）</span>
              <div role="group" aria-label="创作来源" className="flex flex-wrap gap-2">
                {visibleSources.map((item) => (
                  <button key={item.id} type="button" data-testid={`source-${item.id}`} aria-pressed={source === item.id} onClick={() => (setActivePreset(''), setSource(item.id))} className={PILL}>{item.label}</button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <span className="block text-[13px] font-medium text-[var(--text)]">生产策略（{STRATEGY_ITEMS.length} 种）</span>
              <div role="group" aria-label="生产策略" className="flex flex-wrap gap-2">
                {visibleStrategies.map((item) => (
                  <button key={item.id} type="button" data-testid={`strategy-${item.id}`} aria-pressed={strategy === item.id} onClick={() => (setActivePreset(''), setStrategy(item.id))} className={PILL}>{item.label}</button>
                ))}
              </div>
            </div>
          </div>

          <WorkbenchSourceCard
            scope={scope} source={source} isSeriesScope={isSeriesScope} isReferenceSource={isReferenceSource}
            seriesList={seriesList} selectedSeriesId={selectedSeriesId} onSeriesChange={(id) => (setSelectedSeriesId(id), setSelectedEpisodeNums([]))}
            newSeriesTitle={newSeriesTitle} onNewSeriesTitle={setNewSeriesTitle} newSeriesLogline={newSeriesLogline} onNewSeriesLogline={setNewSeriesLogline}
            brief={brief} onBrief={setBrief} novelText={novelText} onNovelText={setNovelText} maxEpisodes={maxEpisodes} onMaxEpisodes={setMaxEpisodes}
            splitting={splitting} splitResult={splitResult} onSplitNovel={() => void handleSplitNovel()}
            references={references} selectedRefIds={selectedRefIds} onToggleRef={(id) => setSelectedRefIds((cur) => (source === 'multi_reference' ? toggle(cur, id) : cur.includes(id) ? [] : [id]))}
            recipes={recipes} selectedRecipeId={selectedRecipeId} onSelectRecipe={(id) => (setSelectedRecipeId(id), setPickedRecipeTitle(''))}
            projects={projects} baseProjectId={baseProjectId} onSelectBaseProject={setBaseProjectId}
            onSwitchTab={(onNavigateTab ?? onSwitchTab) ? (tab) => (onNavigateTab ?? onSwitchTab)?.(tab, tab === 'overseas' ? effectiveSeriesId || undefined : undefined) : undefined}
            existingEpisodes={existingEpisodes} selectedEpisodeNums={selectedEpisodeNums} onToggleEpisode={(n) => setSelectedEpisodeNums((cur) => toggle(cur, n))}
            queuedSeriesIds={queuedSeriesIds} onToggleQueuedSeries={(id) => setQueuedSeriesIds((cur) => toggle(cur, id))}
          />
        </section>

        <div className="min-w-0 space-y-5">
          {selectedRecipeId && (() => {
            const score = activeRecipe?.score ?? activeRecipe?.avg_score;
            const traits = (recipeDetail?.traits?.length ? recipeDetail.traits : activeRecipe?.traits ?? []).map((x) => sanitizeVisibleText(String(x.trait ?? ''))).filter(Boolean);
            const constraints = (recipeDetail?.originality_constraints ?? []).map((c) => sanitizeVisibleText(c)).filter(Boolean);
            return (
              <section data-testid="workbench-recipe-preview" className="surface-card space-y-2 border-[var(--accent)]/40 p-4 text-[12.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
                    <Award className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span>已挂载黄金配方摘要</span>
                  </span>
                  <span className="metric-num rounded-full bg-[var(--badge-done-bg)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--badge-done-fg)]">
                    {score != null ? `实测评分 ${Number(score).toFixed(2)}` : '待实测'}
                  </span>
                </div>
                <p className="font-medium text-[var(--text)]">{sanitizeVisibleText(activeRecipeLabel)}</p>
                {traits.length > 0 && (
                  <ul className="list-disc space-y-0.5 pl-4 text-[12px] text-[var(--muted)]">
                    {traits.slice(0, 4).map((tr, i) => <li key={i} className="line-clamp-1">{tr}</li>)}
                  </ul>
                )}
                {constraints.length > 0 && (
                  <p className="text-[11.5px] text-[var(--muted)]">防洗稿底线：{constraints.slice(0, 2).join('；')}</p>
                )}
              </section>
            );
          })()}

          <section
            data-testid="workbench-execution-preview"
            aria-live="polite"
            className="surface-card space-y-1.5 border-[var(--accent)]/45 bg-[var(--surface-raised)] p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text)]">
                <Compass className="h-4 w-4 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                <span>点击开工后将为你执行</span>
              </span>
              <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--accent)]">
                {executionPreview.target}
              </span>
            </div>
            <p className="text-[12.5px] leading-relaxed text-[var(--text)]">{executionPreview.summary}</p>
            {executionPreview.detail && (
              <p className="text-[12px] leading-relaxed text-[var(--muted)]">{executionPreview.detail}</p>
            )}
          </section>

          <WorkbenchGuardCard
            scope={scope} source={source} strategy={strategy} isSeriesScope={isSeriesScope} isReferenceSource={isReferenceSource}
            activeRecipeTitle={activeRecipeLabel}
            aspect={aspect} onAspect={setAspect} aspectOptions={aspectOptions} durationSeconds={durationSeconds} onDurationSeconds={setDurationSeconds}
            pilotGateAfter={pilotGateAfter} onPilotGateAfter={setPilotGateAfter} budgetCap={budgetCap} onBudgetCap={setBudgetCap}
            videoWatermark={videoWatermark} onVideoWatermark={setVideoWatermark}
            castList={castList} characterCount={characterList.length} selectedCastIds={selectedCastIds}
            onToggleCast={(id) => {
              if (!castList.find((c) => c.id === id)?.ready) return;
              setSelectedCastIds((cur) => toggle(cur, id));
            }}
            launching={launching} onLaunch={() => void handleLaunch()}
          />
        </div>
      </div>
    </div>
  );
};
