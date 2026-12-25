import React, { useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Clapperboard, Pause, Play, RotateCcw, Square, TrendingUp, X } from 'lucide-react';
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

const ICON = 'flex h-8 w-8 items-center justify-center rounded-full bg-black/60 text-white hover:bg-[var(--accent)]';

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

/** 几个版本并排同时播，一起停，看哪个好。 */
const Compare: React.FC<{ batch: Batch; onClose: () => void }> = ({ batch, onClose }) => {
  const done = batch.items.filter((i) => i.outputs[0]);
  const players = useRef<HTMLVideoElement[]>([]);
  const [on, setOn] = useState(false);
  const [heard, setHeard] = useState(0);
  const all = (action: (v: HTMLVideoElement) => void) => players.current.filter(Boolean).forEach(action);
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
            {done.map((i, n) => (
              <li key={i.flow_id} className="flex min-h-0 min-w-[240px] flex-col gap-3">
                <video ref={(v) => void (players.current[n] = v!)} src={`/api/v1/assets/${i.outputs[0]}/content`} muted={heard !== n} playsInline onPlay={() => setOn(true)} onPause={() => setOn(false)} className="min-h-0 w-full flex-1 rounded-2xl bg-black object-contain" />
                <div className="flex items-center justify-between gap-3">
                  <h3 className="min-w-0 truncate text-[14px]">{i.title}</h3>
                  <button type="button" aria-pressed={heard === n} onClick={() => setHeard(n)} className={PILL}>
                    听这个
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

/** 发布以后的真实数据：填进来，几个版本放一起比，下次写新版本会用上。 */
const Results: React.FC<{ batch: Batch }> = ({ batch }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const done = batch.items.filter((i) => i.outputs[0]);
  const [who, setWho] = useState(done[0].variant_id);
  const rows = done.flatMap((i) => {
    const last = batch.feedback.filter((f) => f.variant_id === i.variant_id).at(-1);
    return last ? [{ name: i.title, 播放: last.metrics.views ?? 0, 点赞: last.metrics.likes ?? 0 }] : [];
  });
  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    const v = Object.fromEntries(new FormData(form)) as Record<string, string>;
    const item = done.find((i) => i.variant_id === who)!;
    try {
      await narralumeApi.postFeedback(batch.run_id, {
        publication_id: v.link,
        artifact_id: item.outputs[0],
        variant_id: who,
        source: v.link,
        exposure_hours: Number(v.hours),
        paid_promotion: v.paid === 'on',
        actual_metric_snapshot: { views: Number(v.views), likes: v.likes ? Number(v.likes) : null },
      });
      form.reset();
      await cache.invalidateQueries({ queryKey: ['batches'] });
      setToast('记下了，下次写新版本时会用上');
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  return (
    <details className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] px-5 py-3.5 text-[13.5px] text-[var(--text)]">
      <summary className="flex cursor-pointer items-center gap-2">
        <TrendingUp className="h-4 w-4 text-[var(--accent)]" />
        {rows.length ? `发布后，${[...rows].sort((a, b) => b.播放 - a.播放)[0].name} 播放最多` : '发布以后，把数据填进来比一比'}
      </summary>
      <div className="grid gap-6 pb-2 pt-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <form onSubmit={(e) => void submit(e)} className="space-y-3">
          <div role="group" aria-label="哪个版本" className="flex flex-wrap gap-2">
            {done.map((i) => (
              <button key={i.variant_id} type="button" aria-pressed={who === i.variant_id} onClick={() => setWho(i.variant_id)} className={`${PILL} max-w-full`}>
                <span className="truncate">{i.title}</span>
              </button>
            ))}
          </div>
          <input required type="url" name="link" aria-label="发布链接" placeholder="粘贴发布链接" className={FIELD} />
          <div className="grid grid-cols-3 gap-2">
            <input required type="number" min={0} name="views" aria-label="播放量" placeholder="播放" className={FIELD} />
            <input type="number" min={0} name="likes" aria-label="点赞数" placeholder="点赞" className={FIELD} />
            <input required type="number" min={1} name="hours" aria-label="发布了几小时" placeholder="几小时" className={FIELD} />
          </div>
          <div className="flex items-center justify-between">
            <label className="flex items-center gap-2 text-[var(--muted)]">
              <input type="checkbox" name="paid" className="accent-[var(--accent)]" />
              投过流量
            </label>
            <button type="submit" className={PILL}>
              记下来
            </button>
          </div>
        </form>
        {rows.length > 0 && (
          <div className="h-[220px]">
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
      </div>
    </details>
  );
};

/** 一次开做的几个版本：整批一起管，做好了并排比。 */
const Versions: React.FC<{ batch: Batch }> = ({ batch }) => {
  const setToast = useStudioStore((s) => s.setToast);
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
