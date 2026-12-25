import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Pause, Play } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

import { AppShell } from '@/components/AppShell';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import { formatDuration } from '@/lib/time';
import type { Floor, JobRecord } from '@/lib/types';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

type FloorMachineEx = Floor['machines'][number] & { throttle_reason?: string | null };

const URGENCY = [
  [1, '加急'],
  [0, '平常'],
  [-1, '不急'],
] as const;
const CTRL_BTN = 'inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] px-2.5 py-0.5 text-[12px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const nameOf = (kind: string) => JOB_NAMES[kind] ?? kind;
const card = (name: string) => name.replace(/NVIDIA GeForce |AMD Radeon /, '');
/** 同一种显卡有好几台，带上电脑名才分得清。 */
const place = (m: { id: string; pool: string }) => m.id.replace(`worker-${m.pool}-`, '');
const where = (m?: Floor['machines'][number]) => m && (m.pool === 'cpu' ? place(m) : `${card(m.name)}（${place(m)}）`);
const long = (s: number | null) => formatDuration(s, 'compact');

const Bar: React.FC<{ value: number | null; label: string }> = ({ value, label }) =>
  value == null ? <span className="block h-1 w-full rounded-full bg-[var(--surface-hover)]" /> : <progress max={1} value={value} aria-label={label} className="block h-1 w-full accent-[var(--accent)]" />;

const Film: React.FC<{ film: Floor['films'][number]; machines: FloorMachineEx[]; jobs: JobRecord[] }> = ({ film, machines, jobs }) => {
  const { t } = useTranslation();
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const refresh = () => {
    void cache.invalidateQueries({ queryKey: ['floor'] });
    void cache.invalidateQueries({ queryKey: ['floor-jobs'] });
  };
  const hurry = useMutation({ mutationFn: (u: number) => narralumeApi.setUrgency(film.id!, u), onSuccess: refresh, onError: (err: Error) => setToast(err.message) });
  const pause = useMutation({ mutationFn: (jobId: string) => narralumeApi.pauseJob(jobId), onSuccess: () => { refresh(); setToast(t('floor.jobPaused', { defaultValue: '已暂停该任务' })); }, onError: (err: Error) => setToast(err.message) });
  const resume = useMutation({ mutationFn: (jobId: string) => narralumeApi.resumeJob(jobId), onSuccess: () => { refresh(); setToast(t('floor.jobResumed', { defaultValue: '已继续该任务' })); }, onError: (err: Error) => setToast(err.message) });

  const doingIds = new Set(film.doing.map((d) => d.job_id));
  const extraJobs = jobs.filter((j) => !JOB_ENDED.includes(j.state) && !doingIds.has(j.id));

  return (
    <li data-testid="floor-film" className="surface-card space-y-3 p-5">
      <div className="flex items-center gap-3">
        {film.id ? (
          <Link to={`/projects/${film.id}/auto`} className="min-w-0 flex-1 truncate text-[15px] font-medium text-[var(--text)] hover:underline">
            {film.title}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[15px] font-medium text-[var(--text)]">{film.title}</span>
        )}
        {film.id && (
          <div role="radiogroup" aria-label={`《${film.title}》急不急`} className="flex rounded-full bg-[var(--bg)] p-1 text-[12.5px]">
            {URGENCY.map(([value, label]) => (
              <button key={label} type="button" role="radio" aria-checked={film.urgency === value} disabled={hurry.isPending} onClick={() => hurry.mutate(value)} className="rounded-full px-3 py-1 text-[var(--muted)] aria-checked:bg-[var(--accent-soft)] aria-checked:text-[var(--text)]">
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
      {film.doing.map((d) => {
        const raw = jobs.find((j) => j.id === d.job_id);
        const isPaused = raw?.state === 'paused';
        const worker = machines.find((m) => m.id === d.worker_id);
        return (
          <div key={d.job_id} className="space-y-1.5 text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[var(--text)]">{nameOf(d.kind)}</span>
              <span className="flex items-center gap-2 text-[var(--muted)]">
                <span className="truncate">
                  在 {where(worker) ?? d.worker_id} 上{d.seconds != null && `，做了 ${long(d.seconds)}`}
                </span>
                {isPaused ? (
                  <button type="button" data-testid={`floor-job-resume-${d.job_id}`} disabled={resume.isPending} onClick={() => resume.mutate(d.job_id)} className={CTRL_BTN}>
                    <Play className="h-3 w-3" />{t('floor.resumeJob', { defaultValue: '继续' })}
                  </button>
                ) : (
                  <button type="button" data-testid={`floor-job-pause-${d.job_id}`} disabled={pause.isPending} onClick={() => pause.mutate(d.job_id)} className={CTRL_BTN}>
                    <Pause className="h-3 w-3" />{t('floor.pauseJob', { defaultValue: '暂停' })}
                  </button>
                )}
              </span>
            </div>
            <Bar value={d.progress} label={`${nameOf(d.kind)}的进度`} />
            {raw?.wait_reason && <p className="text-[12px] text-[var(--warning)]">{t('floor.waitReasonPrefix', { defaultValue: '等待原因：' })}{raw.wait_reason}</p>}
            <details className="text-[12px] text-[var(--muted)]">
              <summary className="cursor-pointer hover:text-[var(--text)]">{t('floor.runDetails', { defaultValue: '查看运行详情' })}</summary>
              <div className="mt-1 space-y-0.5 rounded-lg bg-[var(--bg)] px-3 py-2">
                <p>任务号：{d.job_id.slice(0, 12)} · 状态：{isPaused ? '已暂停' : '执行中'}{d.progress != null ? ` · 进度 ${Math.round(d.progress * 100)}%` : ''}</p>
                {d.detail && <p>实时说明：{d.detail}</p>}
                {worker?.throttle_reason && <p className="text-[var(--warning)]">节点限流：{worker.throttle_reason}</p>}
              </div>
            </details>
          </div>
        );
      })}
      {film.waiting.map((w) => (
        <p key={w.kind + w.model} className="text-[13px] text-[var(--muted)]">
          <span className="text-[var(--text)]">
            {nameOf(w.kind)}还排着 {w.count} 件
          </span>
          {w.model && `，用 ${w.model}`}。{w.able ? `${w.able} 台电脑能做，轮到就开始` : '还没有在线的电脑能做它，装好或上线后自动开始'}
        </p>
      ))}
      {extraJobs.length > 0 && (
        <details className="border-t border-[var(--border-subtle)] pt-2 text-[12.5px] text-[var(--muted)]">
          <summary className="cursor-pointer hover:text-[var(--text)]">
            {t('floor.queuedAndPaused', { defaultValue: '排队与暂停任务明细' })}（{extraJobs.length}）
          </summary>
          <ul className="mt-2 space-y-2">
            {extraJobs.map((j) => (
              <li key={j.id} className="space-y-1 rounded-xl bg-[var(--bg)] px-3 py-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[var(--text)]">
                    {nameOf(j.kind)}
                    <span className="ml-2 text-[12px] text-[var(--muted)]">{j.state === 'paused' ? '已暂停' : j.state === 'WAITING_DEVICE' ? '等待算力设备' : '排队中'}</span>
                  </span>
                  {j.state === 'paused' ? (
                    <button type="button" data-testid={`floor-job-resume-${j.id}`} disabled={resume.isPending} onClick={() => resume.mutate(j.id)} className={CTRL_BTN}>
                      <Play className="h-3 w-3" />{t('floor.resumeJob', { defaultValue: '继续' })}
                    </button>
                  ) : (
                    <button type="button" data-testid={`floor-job-pause-${j.id}`} disabled={pause.isPending} onClick={() => pause.mutate(j.id)} className={CTRL_BTN}>
                      <Pause className="h-3 w-3" />{t('floor.pauseJob', { defaultValue: '暂停' })}
                    </button>
                  )}
                </div>
                {j.wait_reason && <p className="text-[12px] text-[var(--warning)]">{j.wait_reason}</p>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </li>
  );
};

const Vital: React.FC<{ name: string; value?: number; unit: string; hot?: boolean }> = ({ name, value, unit, hot }) =>
  value === undefined ? null : (
    <span className={`metric-num ${hot ? 'font-medium text-[var(--error)]' : ''}`}>
      {name} {Math.round(value)}
      {unit}
    </span>
  );

const Machine: React.FC<{ machine: FloorMachineEx }> = ({ machine: m }) => {
  const { t } = useTranslation();
  const v = m.vitals;
  const throttled = Boolean(m.throttle_reason);
  const baseStatus = !m.online ? '不在线' : m.doing.length ? '在忙' : '闲着';
  const statusText = m.online && throttled ? `${baseStatus} · ${t('floor.throttled', { defaultValue: '已限流' })}` : baseStatus;
  const statusClass = !m.online
    ? 'bg-[var(--surface-raised)] text-[var(--muted)]'
    : throttled
      ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
      : m.doing.length
        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
        : 'bg-[var(--success-soft)] text-[var(--success)]';
  return (
    <li data-testid="floor-machine" className="surface-card space-y-3 p-5 text-[13px]">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-[14.5px] font-semibold text-[var(--text)]">
            {m.pool === 'cpu' ? '没有合用显卡的电脑' : card(m.name)}
          </div>
          <div className="mt-0.5 truncate text-[12px] text-[var(--muted)]">{place(m)}</div>
        </div>
        <span className={`shrink-0 whitespace-nowrap rounded-full px-2.5 py-0.5 text-[11.5px] font-medium ${statusClass}`}>{statusText}</span>
      </div>
      <p className="text-[12.5px] text-[var(--muted)]">{m.role}</p>
      {throttled && (
        <p role="status" data-testid="machine-throttle-reason" className="flex items-start gap-2 rounded-xl border border-[var(--warning)]/60 bg-[var(--bg)] px-3 py-2 text-[12.5px] text-[var(--warning)]">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>{m.throttle_reason}</span>
        </p>
      )}
      {m.doing.map((d) => (
        <div key={d.job_id} className="space-y-1.5">
          <div className="flex justify-between gap-3">
            <span className="truncate text-[var(--text)]">
              {nameOf(d.kind)}，《{d.film}》
            </span>
            <span className="metric-num shrink-0 text-[var(--muted)]">{long(d.seconds)}</span>
          </div>
          <Bar value={d.progress} label={`${nameOf(d.kind)}的进度`} />
        </div>
      ))}
      {m.online && (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] text-[var(--muted)]">
          <Vital name="显卡" value={v.gpu} unit="%" />
          <Vital name="显存" value={v.vram} unit="%" />
          <Vital name="温度" value={v.heat} unit="°" hot={v.heat !== undefined && v.heat_limit !== undefined && v.heat >= v.heat_limit - 5} />
          <Vital name="功耗" value={v.watts} unit="W" />
          <Vital name="处理器" value={v.cpu} unit="%" />
          <Vital name="内存" value={v.ram} unit="%" />
          <Vital name="硬盘还空" value={v.disk_free === undefined ? undefined : v.disk_free / 2 ** 30} unit="G" hot={v.disk_free !== undefined && v.disk_free < 20 * 2 ** 30} />
        </p>
      )}
      <p className="metric-num border-t border-[var(--border-subtle)] pt-2.5 text-[12px] text-[var(--muted)]">{m.done ? `这一天做完 ${m.done} 件，忙了 ${Math.round(m.busy * 100)}% 的时间` : '这一天还没做过活'}</p>
    </li>
  );
};

/** 制作现场：几部片子一起往前走，谁在做、谁在等、哪台闲着，一眼看全。 */
export const FloorPage: React.FC = () => {
  const { t } = useTranslation();
  const { data, error } = useQuery({ queryKey: ['floor'], queryFn: narralumeApi.floor, refetchInterval: 3000 });
  const jobsQuery = useQuery({ queryKey: ['floor-jobs'], queryFn: () => narralumeApi.listJobs(), refetchInterval: 3000 });
  const allJobs = jobsQuery.data?.items ?? [];
  const machines = (data?.machines ?? []) as FloorMachineEx[];
  const jobsOf = (filmId: string | null) => allJobs.filter((j) => (filmId ? j.project_id === filmId : !j.project_id || j.project_id === 'desk'));

  return (
    <AppShell>
      <div className="mx-auto max-w-[1520px] space-y-6 px-6 py-6 xl:px-8">
        <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text)]">{t('floor.title', { defaultValue: '制作现场' })}</h1>
        {(error || jobsQuery.error) && <p className="text-[13.5px] text-[var(--error)]">{((error ?? jobsQuery.error) as Error).message}</p>}
        <div className="grid grid-cols-1 gap-7 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <section className="min-w-0 space-y-3.5">
            <h2 className="text-[15.5px] font-semibold text-[var(--text)]">{t('floor.filmsHeading', { defaultValue: '正在做的片子' })}</h2>
            {data && data.films.length === 0 && (
              <p className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)]/60 px-6 py-10 text-center text-[13px] leading-relaxed text-[var(--muted)]">
                {t('floor.emptyFilms', { defaultValue: '现在没有要做的活。开始出片后，每部片子做到哪都会显示在这里，几部可以一起做。' })}
              </p>
            )}
            <ul className="space-y-3">{data?.films.map((f) => <Film key={f.id ?? 'desk'} film={f} machines={machines} jobs={jobsOf(f.id)} />)}</ul>
          </section>
          <section className="min-w-0 space-y-3.5">
            <h2 className="text-[15.5px] font-semibold text-[var(--text)]">{t('floor.machinesHeading', { defaultValue: '电脑和显卡' })}</h2>
            {data && machines.length === 0 && (
              <p className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface)]/60 px-6 py-10 text-center text-[13px] text-[var(--muted)]">
                还没有接入电脑。到
                <Link to="/settings?at=machines" className="mx-1 font-medium text-[var(--accent)] hover:underline">
                  设置
                </Link>
                里看怎么接。
              </p>
            )}
            <ul className="grid grid-cols-1 gap-3.5 md:grid-cols-[repeat(2,minmax(0,1fr))]">{machines.map((m) => <Machine key={m.id} machine={m} />)}</ul>
          </section>
        </div>
      </div>
    </AppShell>
  );
};
