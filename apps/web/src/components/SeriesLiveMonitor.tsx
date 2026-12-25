import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, BookOpen, CheckCircle2, GitBranch, Layers, Pause, Play, RefreshCw, ShieldAlert, SlidersHorizontal, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';

import { useConfirm } from '@/components/ConfirmDialog';
import { StudioSelect } from '@/components/StudioControls';
import { ApiError, narralumeApi } from '@/lib/api';
import { sanitizeVisibleText, translateSeriesRunState, translateWaitReason } from '@/lib/studioExtTypes';
import type { SeriesControlResponse } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY } from '@/pages/media/ui';
import { SeriesBibleDialog } from './viral/SeriesBibleDialog';
import { SeriesDevicesLedger } from './viral/SeriesDevicesLedger';
import { SeriesEpisodesList, stateBadgeTone } from './viral/SeriesEpisodesList';
import { SeriesMonitorDialogs } from './viral/SeriesMonitorDialogs';

const LEDGER_FIELD_LABELS: Record<string, string> = {
  foreshadowing: '伏笔',
  character_states: '角色状态',
  prop_ownership: '道具归属',
  truth_vs_reader: '双时间线',
  episode_ending: '本集结尾摘要',
  episode_endings: '各集结尾摘要',
  ledger_revision: '记录版本号',
};

export interface SeriesLiveMonitorProps {
  initialSeriesId?: string;
  currentProjectId?: string;
  mode?: 'full' | 'compact';
  onOpenSeriesInViral?: (seriesId: string) => void;
}

/** Real-time series & multi-episode live production monitor and human takeover dashboard. */
export const SeriesLiveMonitor: React.FC<SeriesLiveMonitorProps> = ({
  initialSeriesId = '',
  currentProjectId,
  mode = 'full',
  onOpenSeriesInViral,
}) => {
  const { t } = useTranslation();
  const cache = useQueryClient();
  const { backendOnline, setToast } = useStudioStore();
  const { confirm, dialog: confirmDialog } = useConfirm();

  const seriesList = useQuery({ queryKey: ['series'], queryFn: narralumeApi.listSeries, enabled: backendOnline, refetchInterval: 8000 }).data?.items ?? [];
  const [selectedId, setSelectedId] = useState(initialSeriesId);
  useEffect(() => { if (initialSeriesId) setSelectedId(initialSeriesId); }, [initialSeriesId]);

  const activeSeriesId = useMemo(
    () => (selectedId && seriesList.some((s) => s.id === selectedId) ? selectedId : initialSeriesId && seriesList.some((s) => s.id === initialSeriesId) ? initialSeriesId : seriesList[0]?.id ?? ''),
    [selectedId, initialSeriesId, seriesList],
  );

  const statusQuery = useQuery({ queryKey: ['series-status', activeSeriesId], queryFn: () => narralumeApi.getSeriesProductionStatus(activeSeriesId), enabled: backendOnline && Boolean(activeSeriesId), refetchInterval: 4000 });
  const ledgerQuery = useQuery({ queryKey: ['series-ledger', activeSeriesId], queryFn: () => narralumeApi.getSeriesLedger(activeSeriesId), enabled: backendOnline && Boolean(activeSeriesId), refetchInterval: 8000 });
  const clusterQuery = useQuery({ queryKey: ['cluster'], queryFn: narralumeApi.getCluster, enabled: backendOnline && mode === 'full', refetchInterval: 5000 });
  const providers = useQuery({ queryKey: ['providers'], queryFn: narralumeApi.listProviders, enabled: backendOnline && mode === 'full', refetchInterval: 10000 }).data;

  const status = statusQuery.data;
  const ledger = ledgerQuery.data;
  const workers = clusterQuery.data?.workers ?? [];

  const [busyAction, setBusyAction] = useState('');
  const [policyOpen, setPolicyOpen] = useState(false);
  const [policy, setPolicy] = useState({ pilot: 1, budget: 30, watermark: 8, maxActive: 0 });
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [reconcile, setReconcile] = useState({ reason: '', cost: 0, episodes: [] as number[], result: null as SeriesControlResponse | null });
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [bibleOpen, setBibleOpen] = useState(false);
  const [ledgerDraft, setLedgerDraft] = useState({ episode: 1, ending: '', author: '总编剧' });
  const [previewAsset, setPreviewAsset] = useState<{ title: string; assetId: string } | null>(null);

  const runMeta = (status?.production_run ?? null) as Record<string, unknown> | null;
  const runState = String(runMeta?.state ?? 'IDLE');
  const episodes = status?.episodes ?? [];
  const completedCount = episodes.filter((e) => e.run_state === 'SUCCEEDED').length;
  const activeCount = episodes.filter((e) => e.run_state === 'RUNNING' || e.run_state === 'QUEUED').length;
  const reviewCount = episodes.filter((e) => e.run_state === 'WAITING_APPROVAL' || e.run_state === 'FAILED' || e.run_state === 'WAITING_AI_QUOTA' || e.waiting_jobs > 0).length;
  const totalActiveJobs = episodes.reduce((n, e) => n + e.active_jobs, 0);
  const totalWaitingJobs = episodes.reduce((n, e) => n + e.waiting_jobs, 0);
  const readiness = (status?.supply_readiness ?? {}) as { ready?: boolean; detail?: string; metrics?: Record<string, unknown> };
  const metrics = (readiness.metrics ?? {}) as Record<string, unknown>;
  const aiCooldowns = Array.isArray(metrics.ai_cooldowns) ? metrics.ai_cooldowns : [];
  const confirmed = (ledger?.confirmed_state ?? {}) as Record<string, unknown>;
  const charCount = Object.keys((confirmed.character_states ?? {}) as Record<string, unknown>).length;
  const foreshadowCount = Array.isArray(confirmed.foreshadowing) ? confirmed.foreshadowing.length : 0;

  const refreshAll = async () => {
    if (!activeSeriesId) return;
    await Promise.all([
      cache.invalidateQueries({ queryKey: ['series-status', activeSeriesId] }),
      cache.invalidateQueries({ queryKey: ['series-ledger', activeSeriesId] }),
      cache.invalidateQueries({ queryKey: ['cluster'] }),
    ]);
  };

  const runBusy = async (tag: string, fn: () => Promise<void>) => {
    if (!activeSeriesId || busyAction) return;
    setBusyAction(tag);
    try { await fn(); } catch (err) { setToast(sanitizeVisibleText(err instanceof Error ? err.message : '操作未能执行')); } finally { setBusyAction(''); }
  };

  const runControl = (action: 'pause' | 'resume' | 'stop' | 'approve_gate', okMsg: string) =>
    runBusy(action, async () => {
      await narralumeApi.controlSeries(activeSeriesId, { action, ...(action === 'approve_gate' ? { gate_id: 'pilot' } : {}) });
      await refreshAll();
      toast(okMsg);
    });

  const handleStop = async () => {
    if (await confirm({ title: '停止当前整剧连拍', description: '停止后将优雅取消在途分集任务，已完成与已锁定的镜头全部保留。', confirmLabel: '确认停止', danger: true })) {
      await runControl('stop', '已停止整剧连拍，已完成分集均已保留');
    }
  };

  const openPolicy = () => {
    const pol = (status?.production_policy ?? {}) as Record<string, unknown>;
    const cap = typeof pol.budget_cap === 'number' ? pol.budget_cap : Number((pol.budget_cap as Record<string, unknown> | undefined)?.max_jobs ?? 30);
    setPolicy({ pilot: Number(pol.pilot_gate_after ?? 0), budget: cap, watermark: Number(pol.video_queue_watermark ?? 8), maxActive: Number(pol.max_active_episodes ?? 0) });
    setPolicyOpen(true);
  };

  if (!activeSeriesId) {
    if (mode === 'compact') return null;
    return (
      <section data-testid="series-live-monitor-empty" className="surface-card flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
        <Layers className="h-6 w-6 text-[var(--muted)]" />
        <p className="text-[14.5px] font-medium text-[var(--text)]">{t('seriesMonitor.emptyTitle', { defaultValue: '当前还没有创建连载剧集' })}</p>
        <p className="max-w-[460px] text-[13px] text-[var(--muted)]">{t('seriesMonitor.emptyHint', { defaultValue: '前往「统一渐进开工台」拆章建剧或创建系列后，即可实时查看各集进度、显卡占用与试拍确认进度。' })}</p>
      </section>
    );
  }

  const isPaused = runState === 'PAUSED' || runState === 'PAUSED_BY_OPERATOR';

  if (mode === 'compact') {
    const waitingLabels = (status?.waiting_reasons ?? []).map(translateWaitReason);
    return (
      <section data-testid="series-compact-strip" className="surface-card flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-[13px]">
        <div className="flex min-w-0 flex-wrap items-center gap-2.5">
          <Layers className="h-4 w-4 shrink-0 text-[var(--accent)]" />
          <span className="truncate font-semibold text-[var(--text)]">整剧连拍：{status?.title ?? '加载中…'}</span>
          <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${stateBadgeTone(runState)}`}>{translateSeriesRunState(runState)}</span>
          <span className="metric-num text-[12px] text-[var(--muted)]">已完成 {completedCount}/{episodes.length} 集 / 在途 {totalActiveJobs} / 连续记录第 {status?.ledger_revision ?? 0} 版</span>
          {waitingLabels.slice(0, 2).map((lbl) => <span key={lbl} className="rounded-full bg-[var(--warning-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--warning)]">{lbl}</span>)}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isPaused && <button type="button" disabled={Boolean(busyAction)} onClick={() => void runControl('resume', '已恢复整剧连拍')} className={PILL}><Play className="h-3.5 w-3.5" />继续整剧</button>}
          {runState === 'RUNNING' && <button type="button" disabled={Boolean(busyAction)} onClick={() => void runControl('pause', '已暂停整剧连拍')} className={PILL}><Pause className="h-3.5 w-3.5" />暂停整剧</button>}
          {(status?.needs_human_takeover || runState.startsWith('WAITING_GATE')) && <button type="button" disabled={Boolean(busyAction)} onClick={() => void runControl('approve_gate', '已确认试拍样片，开始自动量产')} className="btn-iris inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[12px] font-medium"><CheckCircle2 className="h-3.5 w-3.5" />确认样片量产</button>}
          {onOpenSeriesInViral ? <button type="button" onClick={() => onOpenSeriesInViral(activeSeriesId)} className={PILL}><Activity className="h-3.5 w-3.5 text-[var(--accent)]" />打开整剧监控</button> : <Link to={`/viral?tab=monitor&series=${encodeURIComponent(activeSeriesId)}`} className={PILL}><Activity className="h-3.5 w-3.5 text-[var(--accent)]" />打开整剧监控</Link>}
        </div>
        {confirmDialog}
      </section>
    );
  }

  return (
    <div data-testid="series-live-monitor" className="space-y-5">
      <section className="surface-card space-y-4 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="flex items-center gap-2 text-[17px] font-semibold text-[var(--text)]"><Activity className="h-4 w-4 text-[var(--accent)]" /><span>{t('seriesMonitor.heading', { defaultValue: '整剧与多集实时监控台' })}</span></h2>
            <StudioSelect testId="monitor-series-select" ariaLabel="选择监控剧集" value={activeSeriesId} onValueChange={setSelectedId} options={seriesList.map((s) => ({ value: s.id, label: s.title }))} className="min-w-[180px]" />
            <span data-testid="monitor-run-state" className={`rounded-full px-3 py-1 text-[12px] font-medium ${stateBadgeTone(runState)}`}>{translateSeriesRunState(runState)}</span>
            {typeof runMeta?.generation === 'number' && <span className="metric-num text-[12px] text-[var(--muted)]">第 {runMeta.generation} 轮连拍</span>}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" data-testid="series-refresh-btn" onClick={() => void refreshAll()} className={PILL}><RefreshCw className={`h-3.5 w-3.5 ${statusQuery.isFetching ? 'animate-spin motion-reduce:animate-none' : ''}`} />刷新</button>
            <button type="button" data-testid="series-pause-btn" disabled={Boolean(busyAction) || isPaused || runState === 'IDLE'} onClick={() => void runControl('pause', '已暂停整剧连拍')} className={PILL}><Pause className="h-3.5 w-3.5" />暂停</button>
            <button type="button" data-testid="series-resume-btn" disabled={Boolean(busyAction) || runState === 'IDLE'} onClick={() => void runControl('resume', '已恢复整剧连拍')} className={PILL}><Play className="h-3.5 w-3.5" />继续</button>
            <button type="button" data-testid="series-stop-btn" disabled={Boolean(busyAction) || runState === 'IDLE' || runState === 'CANCELED'} onClick={() => void handleStop()} className={`${PILL} text-[var(--error)]`}><Square className="h-3.5 w-3.5" />停止</button>
            <button type="button" data-testid="series-approve-gate-btn" disabled={Boolean(busyAction)} onClick={() => void runControl('approve_gate', '已确认试拍样片，开始自动量产')} title="先试拍确认再量产：看完样片满意后点此继续拍后续集数" className={PILL}><CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" />确认样片量产</button>
            <button type="button" data-testid="series-reconcile-btn" onClick={() => (setReconcile((r) => ({ ...r, result: null })), setReconcileOpen(true))} title="修改角色、场景或剧本设定后，检查受影响的分集并同步重拍" className={PILL}><GitBranch className="h-3.5 w-3.5 text-[var(--accent)]" />改设定同步重拍</button>
            <button type="button" data-testid="series-bible-toolbar-btn" onClick={() => setBibleOpen(true)} title="管理全剧世界观、术语译名与画风统一设定" className={PILL}><BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />全剧设定档案</button>
            <button type="button" data-testid="series-policy-btn" onClick={openPolicy} className={PILL}><SlidersHorizontal className="h-3.5 w-3.5" />在线调策略</button>
          </div>
        </div>

        {(status?.needs_human_takeover || (status?.takeover_reasons?.length ?? 0) > 0 || runState.startsWith('WAITING_GATE')) && (
          <div role="alert" data-testid="monitor-takeover-banner" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--warning)] bg-[var(--warning-soft)] px-4 py-3 text-[13px]">
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
              <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[var(--warning)]" />
              <div className="min-w-0 space-y-1">
                <p className="font-semibold text-[var(--text)]">有步骤需要你确认一下</p>
                <ul className="flex flex-wrap gap-2 text-[12px] text-[var(--text)]">
                  {(status?.takeover_reasons ?? []).map((r, i) => <li key={i} className="rounded-md bg-[var(--surface)]/80 px-2 py-0.5">{translateWaitReason(r)}</li>)}
                  {runState.startsWith('WAITING_GATE') && <li className="rounded-md bg-[var(--surface)]/80 px-2 py-0.5">试拍样片已做好，请先看效果，确认后再自动拍后续集数</li>}
                </ul>
              </div>
            </div>
            <button type="button" disabled={Boolean(busyAction)} onClick={() => void runControl('approve_gate', '已确认试拍样片，开始自动量产')} className={PRIMARY}><CheckCircle2 className="h-4 w-4" />确认并继续量产</button>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <div className="rounded-xl bg-[var(--bg)] px-4 py-3"><span className="text-[12px] text-[var(--muted)]">分集完成情况</span><p className="metric-num mt-1 text-[20px] font-semibold text-[var(--text)]">{completedCount} / {episodes.length} 集</p><span className="text-[12px] text-[var(--muted)]">进行中 {activeCount} 集</span></div>
          <div className="rounded-xl bg-[var(--bg)] px-4 py-3"><span className="text-[12px] text-[var(--muted)]">在途与排队任务</span><p className="metric-num mt-1 text-[20px] font-semibold text-[var(--text)]">{totalActiveJobs} 运行 / {totalWaitingJobs} 排队</p><span className="text-[12px] text-[var(--muted)]">活跃设备 {(status?.active_devices ?? []).length} 台</span></div>
          <div className="rounded-xl bg-[var(--bg)] px-4 py-3"><span className="text-[12px] text-[var(--muted)]">审片与返工关注</span><p className="metric-num mt-1 text-[20px] font-semibold text-[var(--text)]">{reviewCount} 集</p><span className="text-[12px] text-[var(--muted)]">含待确认、受阻或重试</span></div>
          <div className="rounded-xl bg-[var(--bg)] px-4 py-3"><span className="text-[12px] text-[var(--muted)]">剧情连续记录</span><p className="metric-num mt-1 text-[20px] font-semibold text-[var(--text)]">第 {status?.ledger_revision ?? ledger?.ledger_revision ?? 0} 版</p><span className="text-[12px] text-[var(--muted)]">角色 {charCount} / 伏笔 {foreshadowCount}</span></div>
        </div>

        <div data-testid="monitor-backpressure" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-4 py-3 text-[12.5px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-[var(--text)]">当前算力与排队状态</span>
            {readiness.ready !== false && (status?.waiting_reasons?.length ?? 0) === 0 ? (
              <span className="rounded-full bg-[var(--badge-done-bg)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--badge-done-fg)]">算力充足，排队顺畅</span>
            ) : (
              <>
                {(status?.waiting_reasons ?? []).map((code) => <span key={code} className="rounded-full bg-[var(--warning-soft)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--warning)]">{translateWaitReason(code)}</span>)}
                {readiness.detail && <span className="text-[var(--muted)]">{sanitizeVisibleText(readiness.detail)}</span>}
              </>
            )}
          </div>
          <div className="metric-num flex flex-wrap items-center gap-4 text-[12px] text-[var(--muted)]">
            {metrics.free_gb != null && <span>磁盘剩余 {String(metrics.free_gb)} GB（安全线 {String(metrics.warn_free_gb ?? '-')} GB）</span>}
            {metrics.video_waiting != null && <span>排队镜头 {String(metrics.video_waiting)} / 上限 {String(metrics.video_queue_watermark ?? '-')}</span>}
            {providers?.active_provider_or_null?.provider_id && <span>编剧服务：{sanitizeVisibleText(providers.active_provider_or_null.provider_id)}{aiCooldowns.length > 0 ? '（额度冷却中）' : ''}</span>}
          </div>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(340px,1fr)]">
        <SeriesEpisodesList episodes={episodes} loading={statusQuery.isLoading} currentProjectId={currentProjectId} onPreview={setPreviewAsset} />
        <SeriesDevicesLedger workers={workers} activeDevices={status?.active_devices ?? []} ledger={ledger} ledgerRevision={status?.ledger_revision ?? 0} onOpenCommit={() => (setLedgerDraft((d) => ({ ...d, episode: Math.max(1, episodes.length) })), setLedgerOpen(true))} onOpenBible={() => setBibleOpen(true)} />
      </div>

      <SeriesBibleDialog
        open={bibleOpen}
        onOpenChange={setBibleOpen}
        seriesId={activeSeriesId}
        seriesTitle={status?.title}
        staticBible={ledger?.static_bible}
        onSaved={async () => {
          await Promise.all([cache.invalidateQueries({ queryKey: ['series'] }), refreshAll()]);
        }}
      />

      <SeriesMonitorDialogs
        busyAction={busyAction} episodes={episodes} ledgerRevision={ledger?.ledger_revision ?? status?.ledger_revision ?? 0}
        policyOpen={policyOpen} onPolicyOpen={setPolicyOpen}
        policyPilot={policy.pilot} onPolicyPilot={(pilot) => setPolicy((p) => ({ ...p, pilot }))}
        policyBudget={policy.budget} onPolicyBudget={(budget) => setPolicy((p) => ({ ...p, budget }))}
        policyWatermark={policy.watermark} onPolicyWatermark={(watermark) => setPolicy((p) => ({ ...p, watermark }))}
        policyMaxActive={policy.maxActive} onPolicyMaxActive={(maxActive) => setPolicy((p) => ({ ...p, maxActive }))}
        onSavePolicy={() => void runBusy('update_policy', async () => { await narralumeApi.controlSeries(activeSeriesId, { action: 'update_policy', policy_patch: { pilot_gate_after: policy.pilot, budget_cap: { max_jobs: policy.budget }, video_queue_watermark: policy.watermark, ...(policy.maxActive > 0 ? { max_active_episodes: policy.maxActive } : {}) } }); await refreshAll(); setPolicyOpen(false); toast('整剧生产策略已实时生效'); })}
        reconcileOpen={reconcileOpen} onReconcileOpen={setReconcileOpen}
        reconcileEpisodes={reconcile.episodes} onToggleReconcileEp={(n) => setReconcile((r) => ({ ...r, episodes: r.episodes.includes(n) ? r.episodes.filter((x) => x !== n) : [...r.episodes, n] }))}
        reconcileCost={reconcile.cost} onReconcileCost={(cost) => setReconcile((r) => ({ ...r, cost }))}
        reconcileReason={reconcile.reason} onReconcileReason={(reason) => setReconcile((r) => ({ ...r, reason }))}
        reconcileResult={reconcile.result}
        onSubmitReconcile={(tok) => void runBusy('reconcile_change', async () => { const res = await narralumeApi.controlSeries(activeSeriesId, { action: 'reconcile_change', target_episode_numbers: reconcile.episodes.length ? reconcile.episodes : undefined, estimated_additional_cost: reconcile.cost || 0, reason: reconcile.reason.trim() || '改设定同步重拍影响检查', ...(tok ? { confirm_token: tok } : {}) }); setReconcile((r) => ({ ...r, result: res })); await refreshAll(); if (res.executed) toast(res.tier === 'T2_CONFIRMED_EXECUTED' ? '已确认并执行同步重拍' : '无冲突，已自动完成同步更新'); })}
        ledgerCommitOpen={ledgerOpen} onLedgerCommitOpen={setLedgerOpen}
        ledgerEpisode={ledgerDraft.episode} onLedgerEpisode={(episode) => setLedgerDraft((d) => ({ ...d, episode }))}
        ledgerAuthor={ledgerDraft.author} onLedgerAuthor={(author) => setLedgerDraft((d) => ({ ...d, author }))}
        ledgerEndingNote={ledgerDraft.ending} onLedgerEndingNote={(ending) => setLedgerDraft((d) => ({ ...d, ending }))}
        onSubmitLedgerCommit={() => void runBusy('ledger_commit', async () => {
          if (!ledger) return;
          try {
            await narralumeApi.commitSeriesLedger(activeSeriesId, { expected_ledger_revision: ledger.ledger_revision, episode_number: ledgerDraft.episode, episode_ending: ledgerDraft.ending.trim() || undefined, author: ledgerDraft.author.trim() || '总编剧' });
            await refreshAll();
            setLedgerOpen(false);
            setLedgerDraft((d) => ({ ...d, ending: '' }));
            toast('剧情连续记录已保存为新版本');
          } catch (err) {
            if (err instanceof ApiError && err.status === 409) {
              await cache.invalidateQueries({ queryKey: ['series-ledger', activeSeriesId] });
              await cache.invalidateQueries({ queryKey: ['series-status', activeSeriesId] });
              const rawFields = Array.isArray(err.detail?.conflict_fields) ? (err.detail.conflict_fields as string[]) : Array.isArray(err.detail?.conflicting_fields) ? (err.detail.conflicting_fields as string[]) : [];
              const fieldNames = rawFields.map((f) => LEDGER_FIELD_LABELS[f] ?? sanitizeVisibleText(f)).join('、');
              toast.warning(fieldNames ? `剧情连续记录存在版本冲突（冲突项：${fieldNames}），已自动刷新最新版，请核对后重新提交` : '剧情连续记录已更新至新版本，已自动刷新最新内容，请核对后重新提交');
              return;
            }
            throw err;
          }
        })}
        previewAsset={previewAsset} onClosePreview={() => setPreviewAsset(null)}
      />
      {confirmDialog}
    </div>
  );
};
