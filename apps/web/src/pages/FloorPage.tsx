import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Activity, AlertTriangle, Cpu, Pause, Play } from 'lucide-react';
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
const CTRL_BTN = 'inline-flex h-7 items-center gap-1 rounded-lg bg-[var(--surface-well)] px-2.5 text-[12px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)] disabled:opacity-50';
const nameOf = (kind: string) => JOB_NAMES[kind] ?? kind;
const card = (name: string) => name.replace(/NVIDIA GeForce |AMD Radeon /, '');
/** 同一种显卡有好几台，带上电脑名才分得清。 */
const place = (m: { id: string; pool: string }) => m.id.replace(`worker-${m.pool}-`, '');
const where = (m?: Floor['machines'][number]) => m && (m.pool === 'cpu' ? place(m) : `${card(m.name)}（${place(m)}）`);
const long = (s: number | null) => formatDuration(s, 'compact');

const Bar: React.FC<{ value: number | null; label: string; tone?: 'accent' | 'warning' | 'error' }> = ({ value, label, tone = 'accent' }) => {
  const pct = value == null ? null : Math.max(0, Math.min(1, value));
  const fill = tone === 'error' ? 'bg-[var(--error)]' : tone === 'warning' ? 'bg-[var(--warning)]' : 'bg-[var(--accent)]';
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={pct == null ? undefined : Math.round(pct * 100)}
      className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-well)]"
    >
      {pct != null && (
        <div
          className={`h-full w-full origin-left rounded-full transition-transform duration-200 ${fill}`}
          style={{ transform: `scaleX(${pct})` }}
        />
      )}
    </div>
  );
};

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
    <li data-testid="floor-film" className="space-y-3.5 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {film.id ? (
          <Link to={`/projects/${film.id}/auto`} className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[var(--text)] hover:text-[var(--accent)]">
            {film.title}
          </Link>
        ) : (
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[var(--text)]">{film.title}</span>
        )}
        {film.id && (
          <div role="radiogroup" aria-label={`《${film.title}》急不急`} className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-well)] p-0.5 text-[12px]">
            {URGENCY.map(([value, label]) => (
              <button
                key={label}
                type="button"
                role="radio"
                aria-checked={film.urgency === value}
                disabled={hurry.isPending}
                onClick={() => hurry.mutate(value)}
                className="cursor-pointer rounded-md px-2.5 py-1 font-medium text-[var(--muted)] transition-colors hover:text-[var(--text)] aria-checked:bg-[var(--surface)] aria-checked:text-[var(--text)] aria-checked:shadow-[var(--shadow-tab-active)]"
              >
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
          <div key={d.job_id} className="space-y-2 text-[13px]">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-[var(--text)]">{nameOf(d.kind)}</span>
              <span className="flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
                <span className="metric-num truncate">
                  在 {where(worker) ?? d.worker_id} 上{d.seconds != null && `，做了 ${long(d.seconds)}`}
                </span>
                {isPaused ? (
                  <button type="button" data-testid={`floor-job-resume-${d.job_id}`} disabled={resume.isPending} onClick={() => resume.mutate(d.job_id)} className={CTRL_BTN}>
                    <Play className="h-3 w-3" aria-hidden="true" />{t('floor.resumeJob', { defaultValue: '继续' })}
                  </button>
                ) : (
                  <button type="button" data-testid={`floor-job-pause-${d.job_id}`} disabled={pause.isPending} onClick={() => pause.mutate(d.job_id)} className={CTRL_BTN}>
                    <Pause className="h-3 w-3" aria-hidden="true" />{t('floor.pauseJob', { defaultValue: '暂停' })}
                  </button>
                )}
              </span>
            </div>
            <Bar value={d.progress} label={`${nameOf(d.kind)}的进度`} />
            {raw?.wait_reason && <p className="text-[12px] text-[var(--warning)]">{t('floor.waitReasonPrefix', { defaultValue: '等待原因：' })}{raw.wait_reason}</p>}
            <details className="studio-disclosure">
              <summary>{t('floor.runDetails', { defaultValue: '查看运行详情' })}</summary>
              <div className="space-y-1 border-t border-[var(--border-subtle)] px-3.5 py-2.5 text-[12px] text-[var(--muted)]">
                <p className="metric-num">任务号：{d.job_id.slice(0, 12)}，状态：{isPaused ? '已暂停' : '执行中'}{d.progress != null ? `，进度 ${Math.round(d.progress * 100)}%` : ''}</p>
                {d.detail && <p>实时说明：{d.detail}</p>}
                {worker?.throttle_reason && <p className="text-[var(--warning)]">节点限流：{worker.throttle_reason}</p>}
              </div>
            </details>
          </div>
        );
      })}
      {film.waiting.map((w) => (
        <p key={w.kind + w.model} className="text-[13px] leading-[1.5] text-[var(--muted)]">
          <span className="font-medium text-[var(--text)]">
            {nameOf(w.kind)}还排着 {w.count} 件
          </span>
          {w.model && `，用 ${w.model}`}。{w.able ? `${w.able} 台电脑能做，轮到就开始` : '还没有在线的电脑能做它，装好或上线后自动开始'}
        </p>
      ))}
      {extraJobs.length > 0 && (
        <details className="studio-disclosure">
          <summary>
            {t('floor.queuedAndPaused', { defaultValue: '排队与暂停任务明细' })}（{extraJobs.length}）
          </summary>
          <ul className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] px-3.5">
            {extraJobs.map((j) => (
              <li key={j.id} className="space-y-1 py-2.5 text-[12.5px]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[var(--text)]">
                    {nameOf(j.kind)}
                    <span className="ml-2 text-[12px] text-[var(--muted)]">{j.state === 'paused' ? '已暂停' : j.state === 'WAITING_DEVICE' ? '等待算力设备' : '排队中'}</span>
                  </span>
                  {j.state === 'paused' ? (
                    <button type="button" data-testid={`floor-job-resume-${j.id}`} disabled={resume.isPending} onClick={() => resume.mutate(j.id)} className={CTRL_BTN}>
                      <Play className="h-3 w-3" aria-hidden="true" />{t('floor.resumeJob', { defaultValue: '继续' })}
                    </button>
                  ) : (
                    <button type="button" data-testid={`floor-job-pause-${j.id}`} disabled={pause.isPending} onClick={() => pause.mutate(j.id)} className={CTRL_BTN}>
                      <Pause className="h-3 w-3" aria-hidden="true" />{t('floor.pauseJob', { defaultValue: '暂停' })}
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

const VitalGauge: React.FC<{ name: string; value?: number; max?: number; unit: string; hot?: boolean }> = ({ name, value, max = 100, unit, hot }) => {
  if (value === undefined) return null;
  const ratio = Math.max(0, Math.min(1, max > 0 ? value / max : 0));
  const fill = hot || ratio >= 0.9 ? 'bg-[var(--error)]' : ratio >= 0.78 ? 'bg-[var(--warning)]' : 'bg-[var(--accent)]';
  return (
    <div className="space-y-1">
      <span className="metric-num block text-[12px] text-[var(--muted)]">
        {name} <strong className={`font-semibold ${hot ? 'text-[var(--error)]' : 'text-[var(--text)]'}`}>{Math.round(value)}{unit}</strong>
      </span>
      <div className="h-1 w-full overflow-hidden rounded-full bg-[var(--surface-well)]">
        <div className={`h-full w-full origin-left rounded-full transition-transform duration-200 ${fill}`} style={{ transform: `scaleX(${ratio})` }} />
      </div>
    </div>
  );
};

const VitalInline: React.FC<{ name: string; value?: number; unit: string; hot?: boolean }> = ({ name, value, unit, hot }) =>
  value === undefined ? null : (
    <span className={`metric-num text-[12px] ${hot ? 'font-medium text-[var(--error)]' : 'text-[var(--muted)]'}`}>
      {name} <strong className={`font-medium ${hot ? 'text-[var(--error)]' : 'text-[var(--text)]'}`}>{Math.round(value)}{unit}</strong>
    </span>
  );

const Machine: React.FC<{ machine: FloorMachineEx }> = ({ machine: m }) => {
  const { t } = useTranslation();
  const v = m.vitals;
  const throttled = Boolean(m.throttle_reason);
  const baseStatus = !m.online ? '不在线' : m.doing.length ? '在忙' : '闲着';
  const statusText = m.online && throttled ? `${baseStatus}（${t('floor.throttled', { defaultValue: '已限流' })}）` : baseStatus;
  const statusClass = !m.online
    ? 'bg-[var(--surface-well)] text-[var(--muted)]'
    : throttled
      ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
      : m.doing.length
        ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
        : 'bg-[var(--success-soft)] text-[var(--success)]';
  const hasGauges = v.gpu !== undefined || v.vram !== undefined || v.heat !== undefined || v.cpu !== undefined || v.ram !== undefined;
  const hasSecondary = v.watts !== undefined || v.disk_free !== undefined;
  return (
    <li data-testid="floor-machine" className="surface-card flex flex-col justify-between space-y-3.5 p-5 text-[13px]">
      <div className="space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-[14.5px] font-semibold text-[var(--text)]">
              {m.pool === 'cpu' ? '没有合用显卡的电脑' : card(m.name)}
            </div>
            <div className="mt-0.5 truncate text-[12px] text-[var(--muted)]">{place(m)}</div>
          </div>
          <span className={`shrink-0 whitespace-nowrap rounded-md px-2 py-0.5 text-[11.5px] font-medium ${statusClass}`}>{statusText}</span>
        </div>
        <p className="text-[12.5px] leading-[1.45] text-[var(--muted)]">{m.role}</p>
        {throttled && (
          <p role="status" data-testid="machine-throttle-reason" className="flex items-start gap-2 rounded-xl bg-[var(--warning-soft)] px-3 py-2 text-[12px] leading-[1.45] text-[var(--warning)]">
            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{m.throttle_reason}</span>
          </p>
        )}
        {m.doing.map((d) => (
          <div key={d.job_id} className="space-y-1.5 rounded-xl bg-[var(--surface-well)] px-3 py-2.5">
            <div className="flex justify-between gap-3 text-[12.5px]">
              <span className="truncate font-medium text-[var(--text)]">
                {nameOf(d.kind)}，《{d.film}》
              </span>
              <span className="metric-num shrink-0 text-[var(--muted)]">{long(d.seconds)}</span>
            </div>
            <Bar value={d.progress} label={`${nameOf(d.kind)}的进度`} />
          </div>
        ))}
        {m.online && hasGauges && (
          <div className="grid grid-cols-2 gap-x-4 gap-y-2.5 pt-1 sm:grid-cols-3">
            <VitalGauge name="显卡" value={v.gpu} unit="%" />
            <VitalGauge name="显存" value={v.vram} unit="%" />
            <VitalGauge name="温度" value={v.heat} max={v.heat_limit ?? 90} unit="°" hot={v.heat !== undefined && v.heat_limit !== undefined && v.heat >= v.heat_limit - 5} />
            <VitalGauge name="处理器" value={v.cpu} unit="%" />
            <VitalGauge name="内存" value={v.ram} unit="%" />
          </div>
        )}
        {m.online && hasSecondary && (
          <div className="flex flex-wrap gap-x-4 gap-y-1 pt-0.5">
            <VitalInline name="功耗" value={v.watts} unit="W" />
            <VitalInline name="硬盘还空" value={v.disk_free === undefined ? undefined : v.disk_free / 2 ** 30} unit="G" hot={v.disk_free !== undefined && v.disk_free < 20 * 2 ** 30} />
          </div>
        )}
      </div>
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
  const onlineCount = machines.filter((m) => m.online).length;
  const jobsOf = (filmId: string | null) => allJobs.filter((j) => (filmId ? j.project_id === filmId : !j.project_id || j.project_id === 'desk'));

  return (
    <AppShell>
      <div className="mx-auto max-w-[1520px] space-y-6 px-6 py-6 xl:px-8">
        <header className="flex flex-wrap items-end justify-between gap-4 border-b border-[var(--border-subtle)] pb-4">
          <div>
            <h1 className="text-[21px] font-semibold tracking-[-0.02em] text-[var(--text)]">{t('floor.title', { defaultValue: '制作现场' })}</h1>
            <p className="mt-1 text-[13px] text-[var(--muted)]">所有排产项目、排队优先级与本地显卡算力负载实时同步。</p>
          </div>
          {data && (
            <div className="flex flex-wrap items-center gap-4 text-[12.5px] text-[var(--muted)]">
              <span className="metric-num">排产项目 <strong className="font-semibold text-[var(--text)]">{data.films.length}</strong></span>
              <span className="h-3.5 w-px bg-[var(--border-subtle)]" aria-hidden="true" />
              <span className="metric-num">在线算力 <strong className="font-semibold text-[var(--text)]">{onlineCount} / {machines.length}</strong></span>
            </div>
          )}
        </header>
        {(error || jobsQuery.error) && <p role="alert" className="rounded-xl bg-[var(--error-soft)] px-4 py-3 text-[13px] text-[var(--error)]">{((error ?? jobsQuery.error) as Error).message}</p>}
        <div className="grid grid-cols-1 items-start gap-7 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)]">
          <section className="min-w-0 space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--text)]">{t('floor.filmsHeading', { defaultValue: '正在做的片子' })}</h2>
            {data && data.films.length === 0 ? (
              <div className="surface-card flex flex-col items-center gap-2.5 px-6 py-12 text-center">
                <Activity className="h-5 w-5 text-[var(--muted)]" aria-hidden="true" />
                <p className="max-w-[44ch] text-[13px] leading-[1.55] text-[var(--muted)]">
                  {t('floor.emptyFilms', { defaultValue: '现在没有要做的活。开始出片后，每部片子做到哪都会显示在这里，几部可以一起做。' })}
                </p>
                <Link to="/viral?tab=launch" className="mt-1 text-[12.5px] font-medium text-[var(--accent)] hover:underline underline-offset-4">
                  前往统一开工台发起制作
                </Link>
              </div>
            ) : (
              <ul className="surface-card divide-y divide-[var(--border-subtle)] overflow-hidden">
                {data?.films.map((f) => <Film key={f.id ?? 'desk'} film={f} machines={machines} jobs={jobsOf(f.id)} />)}
              </ul>
            )}
          </section>
          <section className="min-w-0 space-y-3">
            <h2 className="text-[15px] font-semibold text-[var(--text)]">{t('floor.machinesHeading', { defaultValue: '电脑和显卡' })}</h2>
            {data && machines.length === 0 ? (
              <div className="surface-card flex flex-col items-center gap-2.5 px-6 py-12 text-center">
                <Cpu className="h-5 w-5 text-[var(--muted)]" aria-hidden="true" />
                <p className="text-[13px] leading-[1.55] text-[var(--muted)]">
                  还没有接入电脑。到
                  <Link to="/settings?at=machines" className="mx-1 font-medium text-[var(--accent)] hover:underline underline-offset-4">
                    设置
                  </Link>
                  里看怎么接。
                </p>
              </div>
            ) : (
              <ul className="grid grid-cols-1 gap-3.5 md:grid-cols-[repeat(2,minmax(0,1fr))]">{machines.map((m) => <Machine key={m.id} machine={m} />)}</ul>
            )}
          </section>
        </div>
      </div>
    </AppShell>
  );
};
