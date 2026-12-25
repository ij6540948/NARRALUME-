import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EyeOff, Loader2 } from 'lucide-react';

import { Beside } from '@/components/Compare';
import { narralumeApi } from '@/lib/api';
import type { BlindTest, ProjectRecord, ShotItem } from '@/lib/types';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40';

type BlindModelEx = { id: string; name: string; dynamic?: boolean; enabled?: boolean };
type BlindScoreEx = { model: string; name: string; won: number; same: number; seen: number; enabled?: boolean };
type EvalMetric = { id?: string; name?: string; value?: number; ok?: boolean; detail?: string };
type BlindDataEx = Omit<BlindTest, 'models' | 'score'> & {
  models: BlindModelEx[];
  score: BlindScoreEx[];
  overridden_by_explicit?: boolean;
  explicit_choice?: Record<string, string> | null;
};
type BlindVoteResult = {
  names: Record<string, string>;
  vbench?: Record<string, EvalMetric[]>;
  score: BlindScoreEx[];
};

const fmtMetricVal = (v: number) => (Number.isFinite(v) ? (Number.isInteger(v) ? String(v) : v.toFixed(2)) : '-');

/** 模型盲比：两个模型拍同一个镜头，先选喜欢哪版，再揭晓是谁拍的。 */
export const Blind: React.FC<{ project: ProjectRecord; shot: ShotItem }> = ({ project, shot }) => {
  const { setToast, selectProject, watchRun } = useStudioStore();
  const cache = useQueryClient();
  const queryKey = ['blind', project.id, shot.id];
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [told, setTold] = useState<{ names: Record<string, string>; vbench?: Record<string, EvalMetric[]> } | null>(null);
  const { data: rawData } = useQuery({ queryKey, queryFn: () => narralumeApi.blind(project.id, shot.id), refetchInterval: (q) => (q.state.data?.sides.some((s) => !JOB_ENDED.includes(s.state)) ? 3000 : false) });
  const data = rawData as BlindDataEx | undefined;
  const availableModels = (data?.models ?? []).filter((m) => m.enabled !== false);
  const validPicked = picked.filter((id) => availableModels.some((m) => m.id === id));
  const models = validPicked.length === 2 ? validPicked : availableModels.slice(0, 2).map((m) => m.id);

  const start = useMutation({
    mutationFn: () => narralumeApi.startBlind(project.id, shot.id, models),
    onSuccess: (now) => (cache.setQueryData(queryKey, now), setTold(null), void watchRun(project.id)),
    onError: (err: Error) => setToast(err.message),
  });
  const vote = useMutation({
    mutationFn: (v: string) => narralumeApi.voteBlind(project.id, shot.id, v) as Promise<BlindVoteResult>,
    onSuccess: async (res, v) => {
      if (v !== 'drop') setTold({ names: res.names, vbench: res.vbench });
      await Promise.all([cache.invalidateQueries({ queryKey }), cache.invalidateQueries({ queryKey: ['takes'] }), selectProject(project.id)]);
    },
    onError: (err: Error) => setToast(err.message),
  });
  if (!data || availableModels.length < 2) return null;
  const ready = data.sides.length === 2 && data.sides.every((s) => s.preview_url);
  const broken = data.sides.some((s) => s.state === 'failed');
  if (data.sides.length === 2)
    return (
      <section data-testid="blind" className="space-y-3 rounded-xl border border-[var(--border)] p-3.5">
        <div className="flex items-center justify-between gap-3 text-[13px]">
          <span className="font-medium text-[var(--text)]">{ready ? '哪一版更好？选完再告诉你是谁拍的' : broken ? '有一版没拍出来，这次不算' : '两个模型都在拍，拍好了一起给你看'}</span>
        </div>
        {ready && <Beside left={data.sides[0].asset_id!} right={data.sides[1].asset_id!} />}
        <div className="grid grid-cols-2 gap-3">
          {data.sides.map((s) => (
            <div key={s.side} className="space-y-2">
              {!ready && (
                <div className="flex aspect-video w-full items-center justify-center rounded-lg bg-[var(--bg)] text-[12.5px] text-[var(--muted)]">
                  {JOB_ENDED.includes(s.state) ? (s.preview_url ? '拍好了' : '没拍出来') : <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />}
                </div>
              )}
              {ready && (
                <button type="button" disabled={vote.isPending} onClick={() => vote.mutate(s.side)} className={`${PILL} w-full justify-center`}>
                  {s.side === 'left' ? '左边好' : '右边好'}
                </button>
              )}
            </div>
          ))}
        </div>
        <div className="flex justify-center gap-2">
          {ready && (
            <button type="button" disabled={vote.isPending} onClick={() => vote.mutate('same')} className={PILL}>
              差不多
            </button>
          )}
          <button type="button" disabled={vote.isPending} onClick={() => vote.mutate('drop')} className={PILL}>
            不比了
          </button>
        </div>
      </section>
    );
  const leftScores = told?.vbench?.left ?? [];
  const rightScores = told?.vbench?.right ?? [];
  const hasScores = leftScores.length > 0 || rightScores.length > 0;
  return (
    <section data-testid="blind" className="space-y-3">
      {told && (
        <div role="status" className="space-y-2 rounded-lg bg-[var(--accent-soft)] px-3.5 py-2.5 text-[13px] text-[var(--text)]">
          <p>
            左边是 {told.names.left}，右边是 {told.names.right}。
          </p>
          {hasScores && (
            <div data-testid="blind-vbench" className="grid grid-cols-2 gap-2 border-t border-[var(--border-subtle)] pt-2 text-[12px] text-[var(--muted)]">
              <div>
                <p className="font-medium text-[var(--text)]">左边评测</p>
                {leftScores.map((m, idx) => (
                  <p key={m.id ?? idx}>{m.name ?? '指标'}：{m.value != null ? fmtMetricVal(m.value) : '-'}</p>
                ))}
              </div>
              <div>
                <p className="font-medium text-[var(--text)]">右边评测</p>
                {rightScores.map((m, idx) => (
                  <p key={m.id ?? idx}>{m.name ?? '指标'}：{m.value != null ? fmtMetricVal(m.value) : '-'}</p>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={PILL}>
        <EyeOff className="h-3.5 w-3.5" />
        让两个模型盲比
      </button>
      {open && (
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3.5">
          <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">同一句描述各拍一版，先选喜欢哪版，再揭晓。比够三次，以后就默认用你更喜欢的那个。</p>
          {data.overridden_by_explicit && (
            <p className="rounded-lg bg-[var(--surface-raised)] px-3 py-2 text-[12px] text-[var(--warning)]">
              当前环节已显式指定模型或引擎，系统不会静默替换；盲比默认偏好仅在未显式指定时生效。
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            {availableModels.map((m) => (
              <button key={m.id} type="button" aria-pressed={models.includes(m.id)} onClick={() => !models.includes(m.id) && setPicked([models[1], m.id])} className={`${PILL} aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]`}>
                <span>{m.name}</span>
                {(m.dynamic || m.id.startsWith('workflow:')) && <span className="rounded bg-[var(--bg)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted)]">官方库</span>}
              </button>
            ))}
          </div>
          {data.score.map((s) => (
            <p key={s.model} className="flex justify-between text-[12.5px] text-[var(--muted)]">
              <span className="text-[var(--text)]">
                {s.name}
                {s.enabled === false && <span className="ml-2 text-[var(--muted)]">已停用</span>}
                {s.enabled !== false && data.favourite === s.model && <span className="ml-2 text-[var(--accent)]">现在默认用它</span>}
              </span>
              比过 {s.seen} 次，赢了 {s.won} 次
            </p>
          ))}
          <button type="button" disabled={shot.locked || start.isPending} onClick={() => start.mutate()} className={PILL}>
            各拍一版
          </button>
        </div>
      )}
    </section>
  );
};
