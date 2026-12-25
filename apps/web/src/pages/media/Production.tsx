import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CheckCircle2, Clapperboard, Lock, Pause, Play, RotateCcw, Scissors, Send, Square, TrendingUp, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';

import { Frame } from '@/components/Frame';
import { narralumeApi } from '@/lib/api';
import type { Batch, RunGlance, RunOverview } from '@/lib/types';
import { RUN_ENDED, useStudioStore } from '@/store/useStudioStore';
import { BatchShots } from './BatchShots';
import { compact, HoverVideo, PILL, PRIMARY, Ring, Spin } from './ui';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const at = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' });

/** 做到哪一步了，用一句人话说。 */
function saying(run: RunGlance & { state: string; step: string | null }): string {
  if (run.attention.length) return run.attention[0].title ?? '等你看一眼';
  if (run.state === 'SUCCEEDED') return '做好了';
  if (run.state === 'PAUSED') return '暂停中';
  if (run.state === 'CANCELED') return '停下了';
  if (run.saying) return run.saying;
  return run.shots && run.shots_ready < run.shots ? `${run.step ?? ''}，${run.shots_ready}/${run.shots} 个镜头有画面` : (run.step ?? '排队中');
}

const Film: React.FC<{ run: RunGlance & { project_id: string; title: string; state: string; step: string | null; outputs: string[] }; children?: React.ReactNode }> = ({ run, children }) => {
  const alive = !RUN_ENDED.includes(run.state);
  const picture = run.outputs[0] ?? run.cover;
  return (
    <article data-testid="film" className="group min-w-0">
      <div className={`relative overflow-hidden rounded-2xl border ${run.attention.length ? 'border-[var(--warning)]' : 'border-[var(--border-subtle)] group-hover:border-[var(--accent)]'}`}>
        <Link to={`/projects/${run.project_id}/auto`} aria-label={`打开《${run.title}》`}>
          {run.outputs[0] ? <HoverVideo assetId={run.outputs[0]} className="aspect-video" /> : <Frame src={picture && `/api/v1/assets/${picture}/content`} alt={run.title} empty="" className="aspect-video w-full object-cover" />}
          {alive && (
            <span className={`absolute inset-0 flex items-center justify-center ${picture ? 'bg-black/40' : ''}`}>
              <Ring value={run.state === 'PAUSED' || run.percent ? run.percent : null} label={`《${run.title}》做到百分之 ${run.percent}`} />
            </span>
          )}
        </Link>
        <div className="absolute right-2 top-2 flex gap-1.5">{children}</div>
      </div>
      <h3 className="mt-3 truncate text-[14.5px] font-medium text-[var(--text)]">{run.title}</h3>
      <p className={`mt-1 line-clamp-2 text-[13px] ${run.attention.length ? 'text-[var(--warning)]' : 'text-[var(--muted)]'}`}>{saying(run)}</p>
    </article>
  );
};

const ICON = 'flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-[var(--accent)] hover:text-[var(--on-accent)]';

/** 一部片子自己的暂停、继续、停止。 */
const Controls: React.FC<{ run: RunOverview }> = ({ run }) => {
  const { watchRun, pauseRun, resumeRun, stopRun } = useStudioStore();
  const cache = useQueryClient();
  const act = async (action: (id: string) => Promise<void>) => {
    await watchRun(run.project_id);
    await action(run.project_id);
    await cache.invalidateQueries({ queryKey: ['productions'] });
  };
  if (RUN_ENDED.includes(run.state)) return null;
  return (
    <>
      {run.state === 'PAUSED' ? (
        <button type="button" title="继续" aria-label={`继续做《${run.title}》`} onClick={() => void act(resumeRun)} className={ICON}>
          <Play className="ml-0.5 h-4 w-4" />
        </button>
      ) : (
        <button type="button" title="暂停" aria-label={`暂停《${run.title}》`} onClick={() => void act(pauseRun)} className={ICON}>
          <Pause className="h-4 w-4" />
        </button>
      )}
      <button type="button" title="停止" aria-label={`停止《${run.title}》`} onClick={() => void act(stopRun)} className={ICON}>
        <Square className="h-3.5 w-3.5" />
      </button>
    </>
  );
};

/** 几个版本并排同时播，一起停，看哪个好；满意可直接锁定并进入统一时间线。 */
const Compare: React.FC<{ batch: Batch; onClose: () => void }> = ({ batch, onClose }) => {
  const { projects, setPublishing, setToast } = useStudioStore();
  const cache = useQueryClient();
  const done = batch.items.filter((i) => i.outputs[0]);
  const players = useRef<HTMLVideoElement[]>([]);
  const [on, setOn] = useState(false);
  const [heard, setHeard] = useState(0);
  const [lockingId, setLockingId] = useState('');
  const [lockedIds, setLockedIds] = useState<string[]>(() =>
    done
      .filter((item) => {
        const proj = projects.find((p) => p.id === item.project_id);
        const s = proj?.settings;
        const lockedList = Array.isArray(s?.locked_variant_ids) ? (s.locked_variant_ids as string[]) : [];
        return Boolean(s?.selected_variant_locked || (item.variant_id && lockedList.includes(item.variant_id)));
      })
      .map((i) => i.project_id),
  );
  useEffect(() => {
    let alive = true;
    void Promise.all(done.map((item) => narralumeApi.getProject(item.project_id).catch(() => null))).then((loaded) => {
      if (!alive) return;
      const persisted = done
        .filter((item, idx) => {
          const s = loaded[idx]?.settings;
          const lockedList = Array.isArray(s?.locked_variant_ids) ? (s.locked_variant_ids as string[]) : [];
          return Boolean(s?.selected_variant_locked || (item.variant_id && lockedList.includes(item.variant_id)));
        })
        .map((i) => i.project_id);
      if (persisted.length) setLockedIds((prev) => Array.from(new Set([...prev, ...persisted])));
    });
    return () => { alive = false; };
  }, [batch.run_id]);
  const all = (action: (v: HTMLVideoElement) => void) => players.current.filter(Boolean).forEach(action);

  const selectAndLock = async (item: Batch['items'][number]) => {
    setLockingId(item.project_id);
    try {
      const { shots } = await narralumeApi.batchShots(batch.run_id);
      const targets = shots.filter((s) => s.project_id === item.project_id && !s.locked);
      for (const s of targets) await narralumeApi.batchCommand(batch.run_id, 'lock-shot', s.shot_id);
      const existing = projects.find((p) => p.id === item.project_id)?.settings.locked_variant_ids;
      const nextLockedVariants = Array.from(new Set([...(Array.isArray(existing) ? (existing as string[]) : []), ...(item.variant_id ? [item.variant_id] : [])]));
      await narralumeApi.projectCommand(item.project_id, {
        command: 'update_meta',
        payload: { settings: { selected_variant_locked: true, locked_variant_ids: nextLockedVariants, selected_batch_run_id: batch.run_id, selected_variant_id: item.variant_id } },
      });
      setLockedIds((prev) => (prev.includes(item.project_id) ? prev : [...prev, item.project_id]));
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['batches'] }),
        cache.invalidateQueries({ queryKey: ['batch-shots', batch.run_id] }),
      ]);
      setToast(`已选定《${item.title}》并锁定 ${targets.length} 个镜头`);
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setLockingId('');
    }
  };

  return (
    <Dialog.Root open onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-50 flex flex-col bg-[var(--bg)] text-[var(--text)]">
          <header className="flex items-center justify-between gap-4 border-b border-[var(--border-subtle)] px-6 py-3.5">
            <Dialog.Title className="text-[16px] font-semibold">{done.length} 个版本一起看</Dialog.Title>
            <div className="flex items-center gap-2.5">
              <button type="button" onClick={() => (on ? all((v) => v.pause()) : all((v) => void v.play()))} className={PRIMARY}>
                {on ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                {on ? '一起停' : '一起放'}
              </button>
              <button type="button" onClick={() => all((v) => (v.currentTime = 0))} className={PILL}>
                <RotateCcw className="h-4 w-4" />
                从头看
              </button>
              <Dialog.Close aria-label="关闭" className="p-2 text-[var(--muted)] hover:text-[var(--text)]">
                <X className="h-5 w-5" />
              </Dialog.Close>
            </div>
          </header>
          <ul className="grid min-h-0 flex-1 auto-cols-fr grid-flow-col gap-4 overflow-x-auto p-6">
            {done.map((i, n) => {
              const locked = lockedIds.includes(i.project_id);
              const busy = lockingId === i.project_id;
              return (
                <li key={i.flow_id} className="flex min-h-0 min-w-[260px] flex-col gap-3">
                  <video ref={(v) => void (players.current[n] = v!)} src={`/api/v1/assets/${i.outputs[0]}/content`} muted={heard !== n} playsInline onPlay={() => setOn(true)} onPause={() => setOn(false)} className="min-h-0 w-full flex-1 rounded-2xl bg-black object-contain" />
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <h3 className="min-w-0 truncate text-[14px] font-medium">{i.title}</h3>
                      <button type="button" aria-pressed={heard === n} onClick={() => setHeard(n)} className={PILL}>
                        听这个
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button type="button" data-testid="compare-select-lock" disabled={busy} aria-pressed={locked} onClick={() => void selectAndLock(i)} className={PILL}>
                        {locked ? <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" /> : <Lock className="h-3.5 w-3.5" />}
                        {locked ? '已选定并锁定' : busy ? '锁定中...' : '选定此版并锁定'}
                      </button>
                      <button
                        type="button"
                        data-testid="compare-publish-btn"
                        onClick={() => {
                          onClose();
                          setPublishing({
                            title: i.title,
                            assetId: i.outputs[0],
                            projectId: i.project_id,
                            runId: batch.run_id,
                            variantId: i.variant_id ?? undefined,
                          });
                        }}
                        className={PILL}
                      >
                        <Send className="h-3.5 w-3.5" />
                        一键发布
                      </button>
                      <Link to={`/projects/${i.project_id}/manual`} data-testid="compare-open-timeline" onClick={onClose} className={PRIMARY}>
                        <Scissors className="h-3.5 w-3.5" />
                        进入同一时间线
                      </Link>
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

const WINDOWS = [
  { id: '24h', label: '24 小时', hours: 24 },
  { id: '72h', label: '72 小时', hours: 72 },
  { id: '7d', label: '7 天', hours: 168 },
] as const;

const SOURCES = [
  { id: 'owner_verified', label: '创作者本人核验', scope: 'owner_authorized' as const },
  { id: 'public_estimate', label: '公开页面估算', scope: 'public_only' as const },
  { id: 'data_unavailable', label: '数据暂不可用', scope: 'unavailable' as const },
] as const;

/** 发布以后的真实效果回流（F09）：绑定批次与版本，记录观测窗口与指标。 */
const Results: React.FC<{ batch: Batch }> = ({ batch }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const done = batch.items.filter((i) => i.outputs[0]);
  const [who, setWho] = useState(done[0]?.variant_id ?? '');
  const [win, setWin] = useState<(typeof WINDOWS)[number]['id']>('24h');
  const [srcKind, setSrcKind] = useState<(typeof SOURCES)[number]['id']>('owner_verified');
  const [submitting, setSubmitting] = useState(false);
  const [feedbackNotice, setFeedbackNotice] = useState<{ ok: boolean; text: string } | null>(null);

  const fbQuery = useQuery({
    queryKey: ['batch-feedback', batch.run_id],
    queryFn: () => narralumeApi.listFeedback(batch.run_id),
  });
  const observations = fbQuery.data?.observations ?? [];
  const metricRecords = observations.length
    ? observations.map((o) => ({
        id: String(o.feedback_id ?? ''),
        variant_id: String(o.variant_id ?? ''),
        publication_id: String(o.publication_id ?? ''),
        exposure_hours: Number(o.exposure_hours ?? 0),
        scope: String(o.permission_scope ?? ''),
        metrics: (o.metrics ?? {}) as Record<string, number | null>,
      }))
    : batch.feedback.map((f) => ({
        id: f.feedback_id,
        variant_id: f.variant_id,
        publication_id: '',
        exposure_hours: f.exposure_hours,
        scope: '',
        metrics: f.metrics,
      }));

  const rows = done.flatMap((i) => {
    const last = metricRecords.filter((f) => f.variant_id === i.variant_id).at(-1);
    return last ? [{ name: i.title, 播放: Number(last.metrics.views ?? 0), 点赞: Number(last.metrics.likes ?? 0) }] : [];
  });

  const activeSource = SOURCES.find((s) => s.id === srcKind) ?? SOURCES[0];
  const activeWindow = WINDOWS.find((w) => w.id === win) ?? WINDOWS[0];
  const optNum = (raw: string | undefined) => (raw !== undefined && raw.trim() !== '' ? Number(raw) : null);

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const v = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const item = done.find((i) => i.variant_id === who);
    if (!item || !item.variant_id) {
      setFeedbackNotice({ ok: false, text: '请先选择一个已完成出片的版本' });
      return;
    }
    const isUnavail = activeSource.scope === 'unavailable';
    const snapshot: Record<string, number | null> = isUnavail
      ? { views: null }
      : {
          views: Number(v.views),
          likes: optNum(v.likes),
          comments: optNum(v.comments),
          shares: optNum(v.shares),
          saves: optNum(v.saves),
        };
    if (activeSource.scope === 'owner_authorized') {
      const ownFields = ['completion_rate', 'impressions', 'clicks', 'ctr', 'retention', 'avg_watch_seconds', 'revenue'] as const;
      for (const k of ownFields) {
        const val = optNum(v[k]);
        if (val !== null) snapshot[k] = val;
      }
    }
    setSubmitting(true);
    setFeedbackNotice(null);
    try {
      const res = await narralumeApi.postFeedback(batch.run_id, {
        publication_id: v.publication_id.trim(),
        artifact_id: item.outputs[0],
        variant_id: item.variant_id,
        source: activeSource.id,
        permission_scope: activeSource.scope,
        exposure_hours: activeWindow.hours,
        platform: v.platform?.trim() || '',
        language: v.language?.trim() || '',
        account_id: v.account_id?.trim() || null,
        window_start: v.window_start ? new Date(v.window_start).toISOString() : null,
        window_end: v.window_end ? new Date(v.window_end).toISOString() : null,
        unavailable_reason: isUnavail ? (v.unavailable_reason?.trim() || '平台未提供观测指标') : null,
        idempotency_key: v.idempotency_key?.trim() || crypto.randomUUID(),
        paid_promotion: v.paid === 'on',
        data_class: 'actual',
        actual_metric_snapshot: snapshot,
      });
      form.reset();
      await Promise.all([
        cache.invalidateQueries({ queryKey: ['batches'] }),
        cache.invalidateQueries({ queryKey: ['batch-feedback', batch.run_id] }),
      ]);
      const msg = res.deduplicated ? '相同窗口的记录已存在，未重复写入' : '效果数据已回流，下次写新版本时会对照参考';
      setFeedbackNotice({ ok: true, text: msg });
      setToast(msg);
    } catch (err) {
      const msg = (err as Error).message;
      setFeedbackNotice({ ok: false, text: msg });
      setToast(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <details data-testid="feedback-panel" className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] px-5 py-3.5 text-[13.5px] text-[var(--text)]">
      <summary className="flex cursor-pointer items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
          {rows.length ? `效果数据回流：${[...rows].sort((a, b) => b.播放 - a.播放)[0].name} 播放领先` : '效果数据回流：发布后把真实表现填进来比一比'}
        </span>
        <span className="text-[12px] text-[var(--muted)]">已记录 {metricRecords.length} 条</span>
      </summary>
      <div className="grid gap-6 pb-2 pt-4 lg:grid-cols-[360px_minmax(0,1fr)]">
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <div className="flex items-center justify-between text-[12px] text-[var(--muted)]">
            <span>批次编号：{batch.run_id.slice(0, 12)}</span>
            <span>数据归类：实测回流</span>
          </div>
          <div role="group" aria-label="哪个版本" className="flex flex-wrap gap-2">
            {done.map((i) => (
              <button key={i.variant_id ?? i.flow_id} type="button" aria-pressed={who === i.variant_id} onClick={() => setWho(i.variant_id ?? '')} className={`${PILL} max-w-full`}>
                <span className="truncate">{i.title}</span>
              </button>
            ))}
          </div>
          <input required type="text" name="publication_id" aria-label="发布任务编号或作品链接" placeholder="填写发布任务编号或作品链接" className={FIELD} />
          <div className="grid grid-cols-3 gap-2">
            <input type="text" name="platform" aria-label="发布平台" placeholder="平台（如抖音）" className={FIELD} />
            <input type="text" name="language" aria-label="语种" placeholder="语种（如 zh-CN）" className={FIELD} />
            <input type="text" name="account_id" aria-label="账号标识" placeholder="账号标识" className={FIELD} />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <label className="space-y-1 text-[11.5px] text-[var(--muted)]">
              <span>统计起</span>
              <input type="datetime-local" name="window_start" aria-label="统计开始时间" className={FIELD} />
            </label>
            <label className="space-y-1 text-[11.5px] text-[var(--muted)]">
              <span>统计止</span>
              <input type="datetime-local" name="window_end" aria-label="统计结束时间" className={FIELD} />
            </label>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-[var(--muted)]">观测窗：</span>
            {WINDOWS.map((w) => (
              <button key={w.id} type="button" data-testid={`feedback-window-${w.id}`} aria-pressed={win === w.id} onClick={() => setWin(w.id)} className={PILL}>
                {w.label}
              </button>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[12px] text-[var(--muted)]">来源：</span>
            {SOURCES.map((s) => (
              <button key={s.id} type="button" data-testid={`feedback-source-${s.id}`} aria-pressed={srcKind === s.id} onClick={() => setSrcKind(s.id)} className={PILL}>
                {s.label}
              </button>
            ))}
          </div>
          {activeSource.scope === 'unavailable' ? (
            <input required type="text" name="unavailable_reason" aria-label="数据不可用原因" placeholder="请说明数据不可用原因（如：平台后台暂未开放导出）" className={FIELD} />
          ) : (
            <>
              <div className="grid grid-cols-2 gap-2">
                <input required type="number" min={0} name="views" aria-label="播放量" placeholder="播放量 *" className={FIELD} />
                <input type="number" min={0} name="saves" aria-label="收藏数" placeholder="收藏" className={FIELD} />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input type="number" min={0} name="likes" aria-label="点赞数" placeholder="点赞" className={FIELD} />
                <input type="number" min={0} name="comments" aria-label="评论数" placeholder="评论" className={FIELD} />
                <input type="number" min={0} name="shares" aria-label="转发数" placeholder="转发" className={FIELD} />
              </div>
              <details className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 px-3 py-2 text-[12px]">
                <summary className="cursor-pointer font-medium text-[var(--muted)]">高级指标（仅本人核验可填）与防重键</summary>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <input type="number" min={0} name="impressions" disabled={activeSource.scope !== 'owner_authorized'} aria-label="曝光量" placeholder="曝光" className={`${FIELD} disabled:opacity-50`} />
                  <input type="number" min={0} name="clicks" disabled={activeSource.scope !== 'owner_authorized'} aria-label="点击数" placeholder="点击" className={`${FIELD} disabled:opacity-50`} />
                  <input type="number" min={0} max={100} step="0.01" name="ctr" disabled={activeSource.scope !== 'owner_authorized'} aria-label="点击率" placeholder="点击率 %" className={`${FIELD} disabled:opacity-50`} />
                  <input type="number" min={0} max={100} step="0.1" name="completion_rate" disabled={activeSource.scope !== 'owner_authorized'} aria-label="完播率" placeholder="完播率 %" className={`${FIELD} disabled:opacity-50`} />
                  <input type="number" min={0} max={100} step="0.1" name="retention" disabled={activeSource.scope !== 'owner_authorized'} aria-label="留存率" placeholder="留存率 %" className={`${FIELD} disabled:opacity-50`} />
                  <input type="number" min={0} step="0.1" name="avg_watch_seconds" disabled={activeSource.scope !== 'owner_authorized'} aria-label="平均观看秒数" placeholder="均播秒数" className={`${FIELD} disabled:opacity-50`} />
                  <input type="number" min={0} step="0.01" name="revenue" disabled={activeSource.scope !== 'owner_authorized'} aria-label="收益" placeholder="收益金额" className={`${FIELD} disabled:opacity-50`} />
                  <input type="text" name="idempotency_key" aria-label="防重复提交键" placeholder="幂等防重键（留空自动生成）" className={FIELD} />
                </div>
              </details>
            </>
          )}
          {feedbackNotice && (
            <p role={feedbackNotice.ok ? 'status' : 'alert'} className={`text-[12.5px] ${feedbackNotice.ok ? 'text-[var(--success)]' : 'text-[var(--error)]'}`}>
              {feedbackNotice.text}
            </p>
          )}
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-[var(--muted)]">
              <input type="checkbox" name="paid" className="accent-[var(--accent)]" />
              投过流量
            </label>
            <button type="submit" disabled={submitting} className={PRIMARY}>
              {submitting ? '提交中...' : '记下来'}
            </button>
          </div>
        </form>
        <div className="space-y-4">
          {fbQuery.isError && <p role="alert" className="text-[12.5px] text-[var(--error)]">{(fbQuery.error as Error).message}</p>}
          {fbQuery.data && (
            <div data-testid="feedback-promotion-gate" className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
              <span className={`rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${fbQuery.data.promotion_eligible ? 'bg-[#65A983]/20 text-[var(--success)]' : 'bg-[var(--accent-soft)] text-[var(--warning)]'}`}>
                {fbQuery.data.promotion_eligible ? '满足晋升门禁' : '暂不可自动晋升'}
              </span>
              <span className="text-[var(--muted)]">
                {fbQuery.data.reason}（同条件至少 {fbQuery.data.min_samples_required} 组样本）
              </span>
            </div>
          )}
          {(fbQuery.data?.variant_comparison?.length ?? 0) > 0 && (
            <div data-testid="feedback-variant-comparison" className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] p-3 text-[12px]">
              <p className="font-medium text-[var(--text)]">同条件版本对照表</p>
              {fbQuery.data!.variant_comparison.map((grp, idx) => (
                <div key={idx} className="space-y-1.5 border-t border-[var(--border-subtle)] pt-2 first:border-t-0 first:pt-0">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[var(--muted)]">
                    <span>
                      {grp.condition.platform || '未标平台'} / {grp.condition.language || '未标语种'} / {grp.condition.exposure_bucket_hours}h 窗
                    </span>
                    <span className={grp.promotion_eligible ? 'text-[var(--success)]' : 'text-[var(--warning)]'}>{grp.reason}</span>
                  </div>
                  <div className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                    {grp.variants.map((v) => {
                      const title = done.find((d) => d.variant_id === v.variant_id)?.title ?? v.variant_id;
                      return (
                        <div key={v.variant_id} className="flex items-center justify-between rounded-lg bg-[var(--surface)] px-2.5 py-1.5">
                          <span className="truncate font-medium text-[var(--text)]">{title}</span>
                          <span className="shrink-0 tabular-nums text-[var(--muted)]">
                            样本 {v.sample_count} · 均播 {v.avg_views != null ? compact(v.avg_views) : '-'}
                            {v.relative_index != null ? ` · 指数 ${v.relative_index.toFixed(2)}` : ''}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
          {rows.length > 0 && (
            <div className="h-[200px]">
              <ResponsiveContainer>
                <BarChart data={rows} margin={{ left: 4, right: 8, top: 8 }}>
                  <CartesianGrid vertical={false} stroke="var(--border-subtle)" />
                  <XAxis dataKey="name" tick={{ fill: 'var(--muted)', fontSize: 12 }} axisLine={false} tickLine={false} />
                  <YAxis tickFormatter={compact} tick={{ fill: 'var(--muted)', fontSize: 12 }} axisLine={false} tickLine={false} width={52} />
                  <Tooltip cursor={{ fill: 'var(--surface-hover)' }} formatter={(n) => compact(Number(n))} contentStyle={{ background: 'var(--surface-raised)', border: '1px solid var(--border)', borderRadius: 12, color: 'var(--text)' }} />
                  <Bar dataKey="播放" fill="var(--accent)" radius={[6, 6, 0, 0]} maxBarSize={48} />
                  <Bar dataKey="点赞" fill="var(--success)" radius={[6, 6, 0, 0]} maxBarSize={48} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          {metricRecords.length > 0 && (
            <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 text-[12.5px]">
              {metricRecords.slice(-6).reverse().map((r) => {
                const title = done.find((d) => d.variant_id === r.variant_id)?.title ?? r.variant_id;
                const scopeLabel = r.scope === 'owner_authorized' ? '本人核验' : r.scope === 'public_only' ? '公开估算' : '已登记';
                return (
                  <li key={r.id || `${r.variant_id}-${r.exposure_hours}-${r.publication_id}`} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span className="font-medium">{title}</span>
                    <span className="text-[var(--muted)]">
                      {r.exposure_hours}h · {scopeLabel} · 播放 {compact(Number(r.metrics.views ?? 0))}
                      {r.metrics.completion_rate != null ? ` · 完播 ${r.metrics.completion_rate}%` : ''}
                      {r.metrics.likes != null ? ` · 赞 ${compact(Number(r.metrics.likes))}` : ''}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </details>
  );
};

/** 一次开做的几个版本：整批一起管，做好了并排比。 */
const Versions: React.FC<{ batch: Batch }> = ({ batch }) => {
  const { setPublishing, setToast } = useStudioStore();
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [looking, setLooking] = useState('');
  const has = (...states: string[]) => batch.items.some((i) => states.includes(i.state));
  const alive = batch.items.some((i) => !RUN_ENDED.includes(i.state));
  const done = batch.items.filter((i) => i.outputs[0]);
  const command = async (action: Parameters<typeof narralumeApi.batchCommand>[1]) => {
    setBusy(true);
    try {
      await narralumeApi.batchCommand(batch.run_id, action);
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
      await cache.invalidateQueries({ queryKey: ['batches'] });
    }
  };
  return (
    <section data-testid="batch" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[16px] font-semibold text-[var(--text)]">
          {at(batch.created_at)}开做的 {batch.wanted} 个版本
          {batch.missing > 0 && <span className="ml-3 text-[13px] font-normal text-[var(--warning)]">有 {batch.missing} 个没有开成，要重新开一批</span>}
        </h2>
        <fieldset disabled={busy} className="flex flex-wrap gap-2">
          {done.length > 1 && (
            <button type="button" onClick={() => setComparing(true)} className={PRIMARY}>
              一起看，挑最好的
            </button>
          )}
          {alive && !has('PAUSED') && (
            <button type="button" onClick={() => void command('pause')} className={PILL}>
              <Pause className="h-3.5 w-3.5" />
              全部暂停
            </button>
          )}
          {has('PAUSED') && (
            <button type="button" onClick={() => void command('resume')} className={PILL}>
              <Play className="h-3.5 w-3.5" />
              全部继续
            </button>
          )}
          {alive && (
            <button type="button" onClick={() => void command('cancel')} className={PILL}>
              <Square className="h-3.5 w-3.5" />
              全部停止
            </button>
          )}
          {has('FAILED', 'CANCELED') && (
            <button type="button" onClick={() => void command('retry')} className={PILL}>
              <RotateCcw className="h-3.5 w-3.5" />
              没做完的接着做
            </button>
          )}
        </fieldset>
      </div>
      <div className="grid grid-cols-2 gap-x-5 gap-y-6 lg:grid-cols-3 2xl:grid-cols-4">
        {batch.items.map((i) => (
          <Film key={i.flow_id} run={i}>
            {i.outputs[0] && (
              <button
                type="button"
                data-testid="batch-publish-btn"
                title="一键发布（自动带批次与版本归因）"
                aria-label={`发布《${i.title}》`}
                onClick={() => setPublishing({ title: i.title, assetId: i.outputs[0], projectId: i.project_id, runId: batch.run_id, variantId: i.variant_id ?? undefined })}
                className={ICON}
              >
                <Send className="h-3.5 w-3.5" />
              </button>
            )}
            <button type="button" data-testid="batch-shots" title="看每个镜头" aria-label={`看《${i.title}》的每个镜头`} onClick={() => setLooking(i.project_id)} className={ICON}>
              <Clapperboard className="h-4 w-4" />
            </button>
          </Film>
        ))}
      </div>
      {done.length > 0 && <Results batch={batch} />}
      {looking && <BatchShots batch={batch} projectId={looking} onPick={setLooking} onClose={() => setLooking('')} />}
      {comparing && <Compare batch={batch} onClose={() => setComparing(false)} />}
    </section>
  );
};

/** 生产：所有在做的、等你拿主意的、刚做好的片子。 */
export const Production: React.FC<{ onStart: () => void }> = ({ onStart }) => {
  const runs = useQuery({ queryKey: ['productions'], queryFn: narralumeApi.runsAttention, refetchInterval: 4000 });
  const batches = useQuery({ queryKey: ['batches'], queryFn: narralumeApi.listBatches, refetchInterval: 4000 });
  const error = runs.error ?? batches.error;
  const single = (runs.data?.items ?? []).filter((r) => !r.in_batch);
  const waiting = (runs.data?.items ?? []).filter((r) => r.attention.length > 0);
  const rest = single.filter((r) => r.attention.length === 0);
  const groups = [
    { title: '等你拿主意', runs: waiting },
    { title: '正在做', runs: rest.filter((r) => !RUN_ENDED.includes(r.state)) },
    { title: '这几天做好的', runs: rest.filter((r) => RUN_ENDED.includes(r.state)) },
  ].filter((g) => g.runs.length);
  if (error) return <p role="alert">{(error as Error).message}</p>;
  if (!runs.data || !batches.data) return <Spin className="mx-auto h-5 w-5" />;
  if (!groups.length && !batches.data.items.length)
    return (
      <div className="flex flex-col items-center gap-5 py-20 text-center">
        <p className="text-[17px] text-[var(--text)]">还没有在做的片子</p>
        <button type="button" onClick={onStart} className={PRIMARY}>
          去找一条喜欢的，照着做
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    );
  return (
    <div className="space-y-11">
      {groups.map((g) => (
        <section key={g.title} className="space-y-4">
          <h2 className="text-[16px] font-semibold text-[var(--text)]">{g.title}</h2>
          <div className="grid grid-cols-2 gap-x-5 gap-y-6 lg:grid-cols-3 2xl:grid-cols-4">
            {g.runs.map((r) => (
              <Film key={r.project_id} run={r}>
                <Controls run={r} />
              </Film>
            ))}
          </div>
        </section>
      ))}
      {batches.data.items.map((b) => (
        <Versions key={b.run_id} batch={b} />
      ))}
    </div>
  );
};
