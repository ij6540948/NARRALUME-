import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { BookMarked, Globe2, Languages, Mic2, Play, Scale } from 'lucide-react';
import { toast } from 'sonner';

import { StudioSelect, StudioSwitch, type SelectOption } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, translateSeriesRunState } from '@/lib/studioExtTypes';
import type { LocalizationEngineOption, LocalizationScenarioOption, SeriesLocalizeResponse } from '@/lib/types';
import { PILL, PRIMARY, Spin } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

const LANGUAGES = [
  { id: 'en', label: '英语' },
  { id: 'ja', label: '日语' },
  { id: 'ko', label: '韩语' },
  { id: 'es', label: '西班牙语' },
  { id: 'pt', label: '葡萄牙语' },
  { id: 'th', label: '泰语' },
  { id: 'id', label: '印尼语' },
  { id: 'fr', label: '法语' },
] as const;

const DUB_LABELS: Record<string, string> = { auto: '自动择优分配', pyvideotrans: '多语种译制配音 (pyvideotrans)', videolingo: '双语精译配音 (VideoLingo)' };
const LIP_LABELS: Record<string, string> = { none: '不改口型（仅换音轨）', musetalk: '实时唇形同步 (MuseTalk)', latentsync: '电影级口型对齐 (LatentSync)' };
const SCENARIO_LABELS: Record<string, string> = {
  single_speaker: '单人口播 / 旁白',
  multi_speaker: '多人对话 / 群像戏',
  emotional_drama: '强情绪戏剧冲突',
  fast_short_drama: '竖屏快节奏短剧',
};
const SKIP_REASON_LABELS: Record<string, string> = {
  missing_film_asset: '尚未生成成片',
};

const FALLBACK_DUB: SelectOption[] = [{ value: 'auto', label: DUB_LABELS.auto }, { value: 'pyvideotrans', label: DUB_LABELS.pyvideotrans }, { value: 'videolingo', label: DUB_LABELS.videolingo }];
const FALLBACK_LIP: SelectOption[] = [{ value: 'none', label: LIP_LABELS.none }, { value: 'musetalk', label: LIP_LABELS.musetalk }, { value: 'latentsync', label: LIP_LABELS.latentsync }];
const FALLBACK_SCENARIOS: SelectOption[] = [
  { value: 'single_speaker', label: SCENARIO_LABELS.single_speaker },
  { value: 'multi_speaker', label: SCENARIO_LABELS.multi_speaker },
  { value: 'emotional_drama', label: SCENARIO_LABELS.emotional_drama },
  { value: 'fast_short_drama', label: SCENARIO_LABELS.fast_short_drama },
];

function toOptions(
  raw: Array<LocalizationEngineOption | LocalizationScenarioOption | string> | undefined,
  labelMap: Record<string, string>,
  fallback: SelectOption[],
  prepend?: SelectOption,
): SelectOption[] {
  if (!raw?.length) return fallback;
  const mapped = raw.map((item) => {
    if (typeof item === 'string') {
      const k = item.toLowerCase();
      return { value: item, label: sanitizeVisibleText(labelMap[k] ?? labelMap[item] ?? item) };
    }
    const id = item.id;
    const base = item.label || labelMap[id.toLowerCase()] || item.name || id;
    return { value: id, label: sanitizeVisibleText(base) };
  });
  if (prepend && !mapped.some((m) => m.value === prepend.value)) return [prepend, ...mapped];
  return mapped;
}

function findOptionNote(
  raw: Array<LocalizationEngineOption | LocalizationScenarioOption | string> | undefined,
  selectedId: string,
): string | undefined {
  const hit = raw?.find((item) => typeof item !== 'string' && item.id.toLowerCase() === selectedId.toLowerCase());
  if (!hit || typeof hit === 'string') return undefined;
  const note = typeof hit.notes === 'string' && hit.notes ? hit.notes : hit.description;
  return note ? sanitizeVisibleText(note) : undefined;
}

export interface OverseasDubbingPanelProps {
  initialSeriesId?: string;
}

/** Overseas batch dubbing, series glossary injection, and A/B blind-test comparison bench. */
export const OverseasDubbingPanel: React.FC<OverseasDubbingPanelProps> = ({ initialSeriesId }) => {
  const { backendOnline, setToast } = useStudioStore();
  const seriesList = useQuery({ queryKey: ['series'], queryFn: narralumeApi.listSeries, enabled: backendOnline }).data?.items ?? [];
  const enginesQuery = useQuery({ queryKey: ['localization-engines'], queryFn: narralumeApi.listLocalizationEngines, enabled: backendOnline, retry: false });

  const dubOptions = useMemo(() => toOptions(enginesQuery.data?.dub_engines, DUB_LABELS, FALLBACK_DUB, { value: 'auto', label: DUB_LABELS.auto }), [enginesQuery.data?.dub_engines]);
  const lipOptions = useMemo(() => toOptions(enginesQuery.data?.lip_engines, LIP_LABELS, FALLBACK_LIP, { value: 'none', label: LIP_LABELS.none }), [enginesQuery.data?.lip_engines]);
  const scenarioOptions = useMemo(() => toOptions(enginesQuery.data?.scenarios, SCENARIO_LABELS, FALLBACK_SCENARIOS), [enginesQuery.data?.scenarios]);

  const [seriesId, setSeriesId] = useState(initialSeriesId || '');
  useEffect(() => {
    if (initialSeriesId) setSeriesId(initialSeriesId);
  }, [initialSeriesId]);
  const activeSeriesId = seriesId && seriesList.some((s) => s.id === seriesId) ? seriesId : seriesList[0]?.id ?? '';
  useEffect(() => { if (!seriesId && seriesList[0]?.id) setSeriesId(seriesList[0].id); }, [seriesId, seriesList]);

  const [langs, setLangs] = useState<string[]>(['en', 'ja']);
  const [useGlossary, setUseGlossary] = useState(true);
  const [dubEngine, setDubEngine] = useState('auto');
  const [lipEngine, setLipEngine] = useState('none');
  const [blindPair, setBlindPair] = useState(false);
  const [scenario, setScenario] = useState('fast_short_drama');
  const [result, setResult] = useState<SeriesLocalizeResponse | null>(null);

  useEffect(() => {
    if (dubOptions.length && !dubOptions.some((o) => o.value === dubEngine)) setDubEngine(dubOptions[0].value);
  }, [dubOptions, dubEngine]);
  useEffect(() => {
    if (lipOptions.length && !lipOptions.some((o) => o.value === lipEngine)) setLipEngine(lipOptions[0].value);
  }, [lipOptions, lipEngine]);
  useEffect(() => {
    if (scenarioOptions.length && !scenarioOptions.some((o) => o.value === scenario)) setScenario(scenarioOptions[0].value);
  }, [scenarioOptions, scenario]);

  const dubNote = useMemo(() => findOptionNote(enginesQuery.data?.dub_engines, dubEngine), [enginesQuery.data?.dub_engines, dubEngine]);
  const lipNote = useMemo(() => findOptionNote(enginesQuery.data?.lip_engines, lipEngine), [enginesQuery.data?.lip_engines, lipEngine]);

  const toggleLang = (id: string) => setLangs((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));

  const submit = useMutation({
    mutationFn: () => {
      if (!activeSeriesId) throw new Error('请先选择一部待译制剧集');
      if (!langs.length) throw new Error('请至少勾选一种目标出海语种');
      return narralumeApi.localizeSeries(activeSeriesId, {
        target_languages: langs,
        dub_engine: dubEngine.toLowerCase(),
        lip_engine: lipEngine.toLowerCase(),
        use_series_glossary: useGlossary,
        blind_test_pair: blindPair,
        scenario_tag: scenario,
      });
    },
    onSuccess: (res) => {
      setResult(res);
      const skipped = res.skipped_episodes ?? [];
      const parts = [`已排入 ${res.jobs.length} 项海外译制任务`];
      if (res.blind_test_pair) parts.push('含双工具盲测对比组');
      if (res.lip_sync_pending_after_dub) parts.push('配音完成后自动衔接对口型');
      if (skipped.length > 0) {
        parts.push(`跳过 ${skipped.length} 个无成片分集（${skipped.map((ep) => `第 ${ep.episode_number} 集`).join('、')}）`);
      }
      toast(parts.join('，'));
    },
    onError: (err: Error) => setToast(sanitizeVisibleText(err.message)),
  });

  return (
    <div data-testid="overseas-dubbing-panel" className="grid grid-cols-1 gap-6 pb-14 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
      <section className="surface-card space-y-5 p-5">
        <header className="space-y-1">
          <h2 className="flex items-center gap-2 text-[16px] font-semibold text-[var(--text)]"><Globe2 className="h-4 w-4 text-[var(--accent)]" />海外批量译制与双工具盲测台</h2>
          <p className="text-[12.5px] text-[var(--muted)]">整剧多语种批量配音与口型同步，支持自动注入静态圣经术语表，并可在典型场景下开启双工具盲测对比择优。</p>
        </header>

        <div className="space-y-1.5">
          <span className="block text-[12px] text-[var(--muted)]">选择出海译制剧集</span>
          <StudioSelect testId="overseas-series-select" ariaLabel="选择出海译制剧集" value={activeSeriesId || '__empty__'} onValueChange={(v) => v !== '__empty__' && setSeriesId(v)} options={seriesList.length ? seriesList.map((s) => ({ value: s.id, label: s.title })) : [{ value: '__empty__', label: '暂无剧集（请先在开工台建剧）' }]} className="w-full" />
        </div>

        <div className="space-y-2">
          <span className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)]"><Languages className="h-4 w-4 text-[var(--accent)]" />目标发行语种（已选 {langs.length} 种）</span>
          <div role="group" aria-label="目标发行语种" className="flex flex-wrap gap-2">
            {LANGUAGES.map((l) => (
              <button key={l.id} type="button" data-testid={`overseas-lang-${l.id}`} aria-pressed={langs.includes(l.id)} onClick={() => toggleLang(l.id)} className={PILL}>{l.label}</button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5" title={dubNote}>
            <span className="flex items-center gap-1.5 text-[12px] text-[var(--muted)]"><Mic2 className="h-3.5 w-3.5" />配音译制工具</span>
            <StudioSelect testId="overseas-dub-engine" ariaLabel="配音译制工具" value={dubEngine} onValueChange={setDubEngine} options={dubOptions} className="w-full" />
          </div>
          <div className="space-y-1.5" title={lipNote}>
            <span className="block text-[12px] text-[var(--muted)]">口型同步方案</span>
            <StudioSelect testId="overseas-lip-engine" ariaLabel="口型同步方案" value={lipEngine} onValueChange={setLipEngine} options={lipOptions} className="w-full" />
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-4">
          <div className="flex items-center justify-between gap-3">
            <div>
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)]"><BookMarked className="h-3.5 w-3.5 text-[var(--accent)]" />注入全剧术语表</p>
              <p className="text-[12px] text-[var(--muted)]">自动读取剧集静态圣经里的人名、地点与专有词译法，确保多集跨语种称呼一致。</p>
            </div>
            <StudioSwitch testId="overseas-glossary-switch" ariaLabel="注入全剧术语表" checked={useGlossary} onCheckedChange={setUseGlossary} />
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-[var(--border-subtle)] pt-3">
            <div>
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--text)]"><Scale className="h-3.5 w-3.5 text-[var(--accent)]" />开启双工具盲测对比</p>
              <p className="text-[12px] text-[var(--muted)]">同时按两套工具各出样片进行盲听盲看，实测后再锁定整剧量产主力方案。</p>
            </div>
            <StudioSwitch testId="overseas-blind-switch" ariaLabel="开启双工具盲测对比" checked={blindPair} onCheckedChange={setBlindPair} />
          </div>
          <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
            <span className="block text-[12px] text-[var(--muted)]">典型测试场景标签</span>
            <div role="group" aria-label="典型测试场景" className="flex flex-wrap gap-2">
              {scenarioOptions.map((sc) => (
                <button key={sc.value} type="button" data-testid={`overseas-scenario-${sc.value}`} aria-pressed={scenario === sc.value} onClick={() => setScenario(sc.value)} className={PILL}>{sc.label}</button>
              ))}
            </div>
          </div>
        </div>

        <div className="flex justify-end">
          <button type="button" data-testid="overseas-submit" disabled={submit.isPending || !activeSeriesId || !langs.length} onClick={() => submit.mutate()} className={PRIMARY}>
            {submit.isPending ? <Spin /> : <Play className="h-4 w-4" />}
            <span>{submit.isPending ? '正在排入译制队列…' : '提交海外批量译制'}</span>
          </button>
        </div>
      </section>

      <aside className="surface-card flex flex-col overflow-hidden">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border-subtle)] px-5 py-3.5">
          <h3 className="text-[15px] font-semibold text-[var(--text)]">译制与盲测任务队列</h3>
          {result && <span className="metric-num text-[12px] text-[var(--muted)]">术语注入 {result.glossary_terms_injected} 条 / 任务 {result.jobs.length} 项</span>}
        </header>
        {!result ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 py-12 text-center text-[13px] text-[var(--muted)]">
            <Globe2 className="h-6 w-6 text-[var(--muted-dim)]" />
            <p>配置语种与工具后提交，即可实时查看各分集配音、口型同步与双工具盲测队列。</p>
          </div>
        ) : (
          <div data-testid="overseas-jobs-table" className="space-y-3 p-5">
            <div className="flex flex-wrap gap-2 text-[12px]">
              <span className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 font-medium text-[var(--accent)]">配音：{sanitizeVisibleText(DUB_LABELS[result.dub_engine] ?? result.dub_engine)}</span>
              <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[var(--text)]">口型：{sanitizeVisibleText(LIP_LABELS[result.lip_engine] ?? result.lip_engine)}</span>
              <span className="rounded-full bg-[var(--surface-raised)] px-2.5 py-0.5 text-[var(--muted)]">场景：{sanitizeVisibleText(SCENARIO_LABELS[result.scenario_tag] ?? scenarioOptions.find((o) => o.value === result.scenario_tag)?.label ?? result.scenario_tag)}</span>
              {result.blind_test_pair && <span className="rounded-full bg-[var(--badge-done-bg)] px-2.5 py-0.5 font-medium text-[var(--badge-done-fg)]">双工具盲测已开启</span>}
            </div>
            {result.lip_sync_pending_after_dub && (
              <p data-testid="overseas-lip-pending-notice" className="rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)] px-3.5 py-2 text-[12px] text-[var(--accent)]">
                配音完成后自动衔接对口型：待配音音轨生成完毕后，系统将自动衔接所选口型同步方案。
              </p>
            )}
            {(result.skipped_episodes?.length ?? 0) > 0 && (
              <div data-testid="overseas-skipped-episodes" className="space-y-1 rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[12px]">
                <p className="font-medium text-[var(--warning)]">以下 {result.skipped_episodes!.length} 个分集因暂无成片已跳过：</p>
                <ul className="space-y-0.5 text-[var(--muted)]">
                  {result.skipped_episodes!.map((ep) => (
                    <li key={`${ep.project_id}-${ep.episode_number}`}>
                      第 {ep.episode_number} 集：{sanitizeVisibleText((ep.reason && SKIP_REASON_LABELS[ep.reason.trim().toLowerCase()]) || ep.reason || '尚未生成成片')}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {result.jobs.length === 0 ? (
              <p className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-4 py-6 text-center text-[12.5px] text-[var(--muted)]">
                当前无可排队的译制任务，请先为分集生成成片后再发起译制。
              </p>
            ) : (
              <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]">
                {result.jobs.map((job, idx) => (
                  <li key={job.job_id || job.id || idx} className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12.5px]">
                    <div className="min-w-0 flex-1">
                      <span className="metric-num mr-2 font-semibold text-[var(--text)]">{job.episode_number ? `第 ${job.episode_number} 集` : `任务 ${idx + 1}`}</span>
                      <span className="text-[var(--text)]">{LANGUAGES.find((l) => l.id === (job.target_language || job.language))?.label ?? sanitizeVisibleText(job.target_language || job.language || '')}</span>
                      {job.blind_slot && (
                        <span data-testid="overseas-blind-slot" className="ml-2 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                          盲测 {sanitizeVisibleText(job.blind_slot)}
                        </span>
                      )}
                      {job.blind_pair_id && (
                        <span data-testid="overseas-blind-pair" className="ml-1.5 rounded bg-[var(--surface-raised)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                          对照组 {sanitizeVisibleText(job.blind_pair_id)}
                        </span>
                      )}
                      <p className="text-[11.5px] text-[var(--muted)]">
                        {job.kind === 'audio.lip' ? '口型同步' : '译制配音'} / {sanitizeVisibleText(DUB_LABELS[job.engine || job.dub_engine || result.dub_engine] ?? LIP_LABELS[job.engine || job.lip_engine || result.lip_engine] ?? (job.engine || job.dub_engine || result.dub_engine))}
                      </p>
                    </div>
                    <span className="rounded-full bg-[var(--badge-active-bg)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--badge-active-fg)]">
                      {translateSeriesRunState(job.state || 'QUEUED')}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </aside>
    </div>
  );
};
