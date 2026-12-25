import React, { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Sparkles, Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import type { SeriesSplitNovelResponse, ViralOptions } from '@/lib/types';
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
  onOpenMakeStudio: (seed: StudioSeed) => void;
  onSwitchToMonitor: (seriesId?: string) => void;
}

const toggle = <T,>(list: T[], val: T) => (list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);

/** Composable progressive production workbench spanning single-shot to full-series orchestration. */
export const UnifiedProductionWorkbench: React.FC<UnifiedProductionWorkbenchProps> = ({
  onOpenMakeStudio,
  onSwitchToMonitor,
}) => {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { backendOnline, bootstrap, setToast } = useStudioStore();
  const platformOpts = usePlatformOptions().data;

  const seriesList = useQuery({ queryKey: ['series'], queryFn: narralumeApi.listSeries, enabled: backendOnline }).data?.items ?? [];
  const references = useQuery({ queryKey: ['references'], queryFn: narralumeApi.listReferences, enabled: backendOnline }).data?.items ?? [];
  const castList = useQuery({ queryKey: ['cast', 'character'], queryFn: () => narralumeApi.listCast('character'), enabled: backendOnline }).data?.items ?? [];
  const characterList = useQuery({ queryKey: ['characters-all'], queryFn: () => narralumeApi.listCharacters(), enabled: backendOnline }).data?.items ?? [];

  const [activePreset, setActivePreset] = useState('full_series');
  const [scope, setScope] = useState<ProductionScope>('full_series');
  const [source, setSource] = useState<CreationSource>('novel_split');
  const [strategy, setStrategy] = useState<ProductionStrategy>('pilot_then_scale');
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

  const isSeriesScope = scope === 'selected_episodes' || scope === 'full_series' || scope === 'multi_series_queue';
  const isReferenceSource = source === 'single_reference' || source === 'reference_series' || source === 'viral_structure' || source === 'multi_reference';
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
    if (scope === 'single_shot') return navigate('/studio');
    if (scope === 'batch_variants' || (!isSeriesScope && isReferenceSource)) {
      return onOpenMakeStudio({ references: selectedRefIds, idea: brief.trim() || undefined });
    }
    setLaunching(true);
    try {
      if (!isSeriesScope) {
        const ideaText = brief.trim() || newSeriesLogline.trim();
        if (!ideaText) return setToast('请先写下创意梗概或剧本要点');
        const res = await narralumeApi.oneClickProject({ idea: ideaText, title: newSeriesTitle.trim() || undefined, aspect, duration_seconds: durationSeconds, budget_cap: budgetCap, confirm_storyboard_before_generate: strategy === 'script_first' || pilotGateAfter > 0 });
        await bindCast([res.project.id]);
        await bootstrap();
        toast('单集制作已启动');
        return navigate(`/projects/${res.project.id}/${strategy === 'script_first' ? 'guided' : 'auto'}`);
      }
      const sid = await ensureSeriesId();
      if (selectedRefIds.length > 0) {
        await narralumeApi.updateSeries(sid, {
          style_lock: { reference_ids: selectedRefIds },
          static_bible: { reference_ids: selectedRefIds },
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
          settings: { aspect, duration_seconds: durationSeconds, ...(selectedRefIds.length ? { reference_ids: selectedRefIds } : {}) },
          idempotency_key: crypto.randomUUID(),
        });
        await narralumeApi.arrangeProjects([ep.id], { series_id: sid });
        epIds = [ep.id];
      } else if (selectedRefIds.length > 0) {
        for (const pid of epIds) {
          await narralumeApi.projectCommand(pid, { command: 'update_meta', payload: { settings: { reference_ids: selectedRefIds } } });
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
        ...(selectedRefIds.length ? { reference_ids: selectedRefIds, policy: { reference_ids: selectedRefIds } } : {}),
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

  return (
    <div data-testid="unified-workbench" className="space-y-6 pb-16">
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
          <div className="space-y-4">
            <div className="space-y-2">
              <span className="block text-[13px] font-medium text-[var(--text)]">生产范围</span>
              <div role="group" aria-label="生产范围" className="flex flex-wrap gap-2">
                {SCOPE_ITEMS.map((item) => (
                  <button key={item.id} type="button" data-testid={`scope-${item.id}`} aria-pressed={scope === item.id} onClick={() => (setActivePreset(''), setScope(item.id))} className={PILL}>{item.label}</button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <span className="block text-[13px] font-medium text-[var(--text)]">创作来源</span>
              <div role="group" aria-label="创作来源" className="flex flex-wrap gap-2">
                {SOURCE_ITEMS.map((item) => (
                  <button key={item.id} type="button" data-testid={`source-${item.id}`} aria-pressed={source === item.id} onClick={() => (setActivePreset(''), setSource(item.id))} className={PILL}>{item.label}</button>
                ))}
              </div>
            </div>
            <div className="space-y-2">
              <span className="block text-[13px] font-medium text-[var(--text)]">生产策略</span>
              <div role="group" aria-label="生产策略" className="flex flex-wrap gap-2">
                {STRATEGY_ITEMS.map((item) => (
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
            existingEpisodes={existingEpisodes} selectedEpisodeNums={selectedEpisodeNums} onToggleEpisode={(n) => setSelectedEpisodeNums((cur) => toggle(cur, n))}
            queuedSeriesIds={queuedSeriesIds} onToggleQueuedSeries={(id) => setQueuedSeriesIds((cur) => toggle(cur, id))}
          />
        </section>

        <WorkbenchGuardCard
          scope={scope} source={source} strategy={strategy} isSeriesScope={isSeriesScope} isReferenceSource={isReferenceSource}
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
  );
};
