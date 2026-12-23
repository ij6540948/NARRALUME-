import React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';

import { AppShell } from '@/components/AppShell';
import { narralumeApi } from '@/lib/api';
import { JOB_NAMES } from '@/lib/jobNames';
import type { Floor } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const URGENCY = [
  [1, '加急'],
  [0, '平常'],
  [-1, '不急'],
] as const;
const nameOf = (kind: string) => JOB_NAMES[kind] ?? kind;
const card = (name: string) => name.replace(/NVIDIA GeForce |AMD Radeon /, '');
/** 同一种显卡有好几台，带上电脑名才分得清。 */
const place = (m: { id: string; pool: string }) => m.id.replace(`worker-${m.pool}-`, '');
const where = (m?: Floor['machines'][number]) => m && (m.pool === 'cpu' ? place(m) : `${card(m.name)}（${place(m)}）`);
const long = (s: number | null) => (s == null ? '' : s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分钟`);

const Bar: React.FC<{ value: number | null; label: string }> = ({ value, label }) =>
  value == null ? <span className="block h-1 w-full rounded-full bg-[var(--surface-hover)]" /> : <progress max={1} value={value} aria-label={label} className="block h-1 w-full accent-[var(--accent)]" />;

const Film: React.FC<{ film: Floor['films'][number]; machines: Floor['machines'] }> = ({ film, machines }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const hurry = useMutation({ mutationFn: (u: number) => narralumeApi.setUrgency(film.id!, u), onSuccess: () => cache.invalidateQueries({ queryKey: ['floor'] }), onError: (err) => setToast(err.message) });
  return (
    <li data-testid="floor-film" className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-5">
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
      {film.doing.map((d) => (
        <div key={d.job_id} className="space-y-1.5 text-[13px]">
          <div className="flex justify-between gap-3">
            <span className="text-[var(--text)]">{nameOf(d.kind)}</span>
            <span className="truncate text-[var(--muted)]">
              在 {where(machines.find((m) => m.id === d.worker_id)) ?? d.worker_id} 上{d.seconds != null && `，做了 ${long(d.seconds)}`}
            </span>
          </div>
          <Bar value={d.progress} label={`${nameOf(d.kind)}的进度`} />
        </div>
      ))}
      {film.waiting.map((w) => (
        <p key={w.kind + w.model} className="text-[13px] text-[var(--muted)]">
          <span className="text-[var(--text)]">
            {nameOf(w.kind)}还排着 {w.count} 件
          </span>
          {w.model && `，用 ${w.model}`}。{w.able ? `${w.able} 台电脑能做，轮到就开始` : '还没有在线的电脑能做它，装好或上线后自动开始'}
        </p>
      ))}
    </li>
  );
};

const Vital: React.FC<{ name: string; value?: number; unit: string; hot?: boolean }> = ({ name, value, unit, hot }) =>
  value === undefined ? null : (
    <span className={hot ? 'text-[var(--error)]' : ''}>
      {name} {Math.round(value)}
      {unit}
    </span>
  );

const Machine: React.FC<{ machine: Floor['machines'][number] }> = ({ machine: m }) => {
  const v = m.vitals;
  return (
    <li data-testid="floor-machine" className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-5 text-[13px]">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-[15px] font-medium text-[var(--text)]">
          {m.pool === 'cpu' ? '没有合用显卡的电脑' : card(m.name)}
          <span className="ml-2 text-[12.5px] font-normal text-[var(--muted)]">{place(m)}</span>
        </span>
        <span className={m.online ? (m.doing.length ? 'text-[var(--accent)]' : 'text-[var(--success)]') : 'text-[var(--muted)]'}>{!m.online ? '不在线' : m.doing.length ? '在忙' : '闲着'}</span>
      </div>
      <p className="text-[12.5px] text-[var(--muted)]">{m.role}</p>
      {m.doing.map((d) => (
        <div key={d.job_id} className="space-y-1.5">
          <div className="flex justify-between gap-3">
            <span className="truncate text-[var(--text)]">
              {nameOf(d.kind)}，《{d.film}》
            </span>
            <span className="shrink-0 text-[var(--muted)]">{long(d.seconds)}</span>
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
      <p className="text-[12.5px] text-[var(--muted)]">{m.done ? `这一天做完 ${m.done} 件，忙了 ${Math.round(m.busy * 100)}% 的时间` : '这一天还没做过活'}</p>
    </li>
  );
};

/** 制作现场：几部片子一起往前走，谁在做、谁在等、哪台闲着，一眼看全。 */
export const FloorPage: React.FC = () => {
  const { data, error } = useQuery({ queryKey: ['floor'], queryFn: narralumeApi.floor, refetchInterval: 3000 });
  return (
    <AppShell>
      <div className="mx-auto max-w-[1680px] space-y-6 px-8 py-7">
        <h1 className="text-[24px] font-semibold text-[var(--text)]">制作现场</h1>
        {error && <p className="text-[13.5px] text-[var(--error)]">{error.message}</p>}
        <div className="grid grid-cols-1 gap-8 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
          <section className="min-w-0 space-y-3">
            <h2 className="text-[16px] font-semibold text-[var(--text)]">正在做的片子</h2>
            {data && data.films.length === 0 && <p className="text-[13.5px] text-[var(--muted)]">现在没有要做的活。开始出片后，每部片子做到哪都会显示在这里，几部可以一起做。</p>}
            <ul className="space-y-3">{data?.films.map((f) => <Film key={f.id ?? 'desk'} film={f} machines={data.machines} />)}</ul>
          </section>
          <section className="min-w-0 space-y-3">
            <h2 className="text-[16px] font-semibold text-[var(--text)]">电脑和显卡</h2>
            {data && data.machines.length === 0 && (
              <p className="text-[13.5px] text-[var(--muted)]">
                还没有接入电脑。到
                <Link to="/settings?at=machines" className="mx-1 text-[var(--accent)] hover:underline">
                  设置
                </Link>
                里看怎么接。
              </p>
            )}
            <ul className="grid grid-cols-1 gap-3 md:grid-cols-2">{data?.machines.map((m) => <Machine key={m.id} machine={m} />)}</ul>
          </section>
        </div>
      </div>
    </AppShell>
  );
};
