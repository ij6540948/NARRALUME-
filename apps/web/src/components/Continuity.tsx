import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, Plus, X } from 'lucide-react';

import { StudioSelect } from '@/components/StudioControls';
import { narralumeApi } from '@/lib/api';
import { formatSeconds, fpsOf } from '@/lib/time';
import type { ContinuityRecord, LengthPlan, ProjectRecord, ShotState } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40';
const FIELD = 'min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[12.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const Spin = () => <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />;

/** 一个镜头里谁是什么样子，能改、能加、能去掉；改过的 AI 不再动。 */
const States: React.FC<{ kinds: string[]; number: number; given: ShotState[]; busy: boolean; onSave: (states: ShotState[]) => void }> = ({ kinds, number, given, busy, onSave }) => {
  const [rows, setRows] = useState(given);
  const change = (at: number, patch: Partial<ShotState>) => setRows(rows.map((r, i) => (i === at ? { ...r, ...patch } : r)));
  const ready = rows.every((r) => r.who.trim() && r.now.trim());
  return (
    <div className="space-y-2">
      {rows.map((r, i) => (
        <div key={i} data-testid="state" className="space-y-1">
          <div className="flex items-center gap-1.5">
            <input value={r.who} onChange={(e) => change(i, { who: e.target.value })} aria-label="谁" placeholder="谁" className={FIELD} />
            <StudioSelect ariaLabel="哪一类" value={r.kind} onValueChange={(kind) => change(i, { kind })} options={kinds.map((k) => ({ value: k, label: k }))} className="min-w-[80px]" />
            <button type="button" aria-label={`去掉${r.who}的${r.kind}`} onClick={() => setRows(rows.filter((_, x) => x !== i))} className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex">
            <input value={r.now} onChange={(e) => change(i, { now: e.target.value })} aria-label="什么样子" placeholder="镜头开始时什么样子" className={FIELD} />
          </div>
          <p className="text-[12px] text-[var(--muted)]">
            {r.mine ? '你定的' : `第 ${r.since} 个镜头起`}
            {r.why && `，${r.why}`}
          </p>
        </div>
      ))}
      <div className="flex gap-2">
        <button type="button" onClick={() => setRows([...rows, { who: '', kind: kinds[0], now: '', since: number, why: '' }])} className={PILL}>
          <Plus className="h-3.5 w-3.5" />
          加一条
        </button>
        {rows !== given && (
          <button type="button" disabled={busy || !ready} onClick={() => onSave(rows)} className={PILL}>
            存下来
          </button>
        )}
      </div>
    </div>
  );
};

/** 总时长：现在多长、定好多长，差了就请 AI 重新分，看过再改。 */
const Length: React.FC<{ project: ProjectRecord; length: ContinuityRecord['length'] }> = ({ project, length }) => {
  const { updateShot, setToast } = useStudioStore();
  const [plan, setPlan] = useState<LengthPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const fps = fpsOf(project);
  const now = (project.shots ?? []).reduce((all, s) => all + s.duration_frames, 0);
  const moved = plan?.shots.filter((s) => s.frames !== s.was) ?? [];
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    await work().catch((err: Error) => setToast(err.message));
    setBusy(false);
  };
  return (
    <div data-testid="fit-length" className="space-y-2 border-b border-[var(--border-subtle)] pb-3">
      <div className="flex items-center justify-between gap-3">
        <p className="text-[13px] text-[var(--text)]">
          镜头加起来 {formatSeconds(now / fps)}，算上转场和声音是 {formatSeconds(length.timeline / fps)}，定好的是 {formatSeconds(length.target / fps)}
          {length.edited && <span className="block text-[12px] text-[var(--muted)]">这条亲手剪过，长短到剪辑台里调。</span>}
        </p>
        <button type="button" disabled={busy || length.edited || !project.shots?.length} onClick={() => void act(async () => setPlan(await narralumeApi.fitLength(project.id, '')))} className={`${PILL} shrink-0`}>
          {busy && <Spin />}
          对齐时长
        </button>
      </div>
      {plan && (
        <>
          {plan.say && <p className="text-[12.5px] text-[var(--muted)]">{plan.say}</p>}
          <ul className="space-y-1 text-[12.5px]">
            {moved.map((s) => (
              <li key={s.id}>
                {s.number}. {s.title}：{(s.was / fps).toFixed(1)} 秒改成 {(s.frames / fps).toFixed(1)} 秒<span className="text-[var(--muted)]">{s.why && `，${s.why}`}</span>
              </li>
            ))}
          </ul>
          <div className="flex gap-2">
            {moved.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    for (const s of moved) await updateShot(project.id, s.id, { duration_frames: s.frames });
                    setPlan(null);
                  })
                }
                className={PILL}
              >
                照这个改
              </button>
            )}
            <button type="button" onClick={() => setPlan(null)} className={PILL}>
              不改了
            </button>
          </div>
        </>
      )}
    </div>
  );
};

/** 场记：前后接不接得上、每个镜头谁是什么样子、总时长对不对。 */
export const Continuity: React.FC<{ project: ProjectRecord }> = ({ project }) => {
  const { updateShot, selectProject, setToast } = useStudioStore();
  const cache = useQueryClient();
  const queryKey = ['continuity', project.id, project.current_revision];
  const { data, error } = useQuery({ queryKey, queryFn: () => narralumeApi.continuity(project.id) });
  const act = useMutation({
    mutationFn: (work: () => Promise<ContinuityRecord>) => work(),
    onSuccess: async (now) => {
      cache.setQueryData(queryKey, now);
      await selectProject(project.id);
    },
    onError: (err) => setToast(err.message),
  });
  if (error) return <p role="alert" className="text-[12.5px]">{error.message}</p>;
  if (!data) return null;
  return (
    <div data-testid="continuity" className="min-h-0 flex-1 space-y-3 overflow-y-auto pr-1">
      <Length project={project} length={data.length} />
      <div className="flex items-center justify-between gap-3">
        <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">衣服、伤、道具、站位这些要前后接上的，记在每个镜头上，出片时照着画。</p>
        <button type="button" data-testid="continuity-ask" disabled={act.isPending || !data.shots.length} onClick={() => act.mutate(() => narralumeApi.checkContinuity(project.id, ''))} className={`${PILL} shrink-0`}>
          {act.isPending && <Spin />}
          {data.asked ? '重新查一遍' : '请 AI 查一遍'}
        </button>
      </div>
      {data.conflicts.map((c) => (
        <div key={c.shot_id + c.what} data-testid="conflict" className="space-y-2 rounded-xl border border-[var(--accent)] p-3 text-[12.5px]">
          <p>
            第 {c.number} 个镜头：{c.what}
          </p>
          <p className="text-[var(--muted)]">{c.prompt}</p>
          <button type="button" disabled={c.locked} onClick={() => void updateShot(project.id, c.shot_id, { prompt: c.prompt })} className={PILL}>
            {c.locked ? '锁着，解锁后才能改' : '照这个改'}
          </button>
        </div>
      ))}
      {data.asked && data.conflicts.length === 0 && <p className="text-[12.5px]">查出来的都处理了。改过镜头以后可以再查一遍。</p>}
      {data.shots.map((s) => (
        <details key={s.id} data-testid="shot-states" className="border-t border-[var(--border-subtle)] pt-2.5">
          <summary className="cursor-pointer text-[13px] text-[var(--text)]">
            {s.number}. {s.title}
            <span className="ml-2 text-[12px] text-[var(--muted)]">{s.states.length ? `${s.states.length} 条` : '没有记'}</span>
          </summary>
          <div className="pt-2">
            <States key={JSON.stringify(s.states)} kinds={data.kinds} number={s.number} given={s.states} busy={act.isPending} onSave={(states) => act.mutate(() => narralumeApi.setStates(project.id, s.id, states))} />
          </div>
        </details>
      ))}
    </div>
  );
};
