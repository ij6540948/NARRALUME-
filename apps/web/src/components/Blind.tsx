import React, { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { EyeOff, Loader2, Play, Square } from 'lucide-react';

import { narralumeApi } from '@/lib/api';
import type { ProjectRecord, ShotItem } from '@/lib/types';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const PILL = 'flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-40';

/** 模型盲比：两个模型拍同一个镜头，先选喜欢哪版，再揭晓是谁拍的。 */
export const Blind: React.FC<{ project: ProjectRecord; shot: ShotItem }> = ({ project, shot }) => {
  const { setToast, selectProject, watchRun } = useStudioStore();
  const cache = useQueryClient();
  const queryKey = ['blind', project.id, shot.id];
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [told, setTold] = useState<Record<string, string> | null>(null);
  const [playing, setPlaying] = useState(false);
  const films = useRef<Record<string, HTMLVideoElement | null>>({});
  const { data } = useQuery({ queryKey, queryFn: () => narralumeApi.blind(project.id, shot.id), refetchInterval: (q) => (q.state.data?.sides.some((s) => !JOB_ENDED.includes(s.state)) ? 3000 : false) });
  const start = useMutation({
    mutationFn: () => narralumeApi.startBlind(project.id, shot.id, models),
    onSuccess: (now) => (cache.setQueryData(queryKey, now), setTold(null), void watchRun(project.id)),
    onError: (err) => setToast(err.message),
  });
  const vote = useMutation({
    mutationFn: (v: string) => narralumeApi.voteBlind(project.id, shot.id, v),
    onSuccess: async (res, v) => {
      if (v !== 'drop') setTold(res.names);
      await Promise.all([cache.invalidateQueries({ queryKey }), cache.invalidateQueries({ queryKey: ['takes'] }), selectProject(project.id)]);
    },
    onError: (err) => setToast(err.message),
  });
  if (!data || data.models.length < 2) return null;
  const models = picked.length === 2 ? picked : data.models.slice(0, 2).map((m) => m.id);
  const ready = data.sides.length === 2 && data.sides.every((s) => s.preview_url);
  const broken = data.sides.some((s) => s.state === 'failed');
  const toggle = () => {
    for (const v of Object.values(films.current)) if (v) void (playing ? v.pause() : v.play());
    setPlaying(!playing);
  };
  if (data.sides.length === 2)
    return (
      <section data-testid="blind" className="space-y-3 rounded-xl border border-[var(--border)] p-3.5">
        <div className="flex items-center justify-between gap-3 text-[13px]">
          <span className="font-medium text-[var(--text)]">{ready ? '哪一版更好？选完再告诉你是谁拍的' : broken ? '有一版没拍出来，这次不算' : '两个模型都在拍，拍好了一起给你看'}</span>
          {ready && (
            <button type="button" onClick={toggle} className={PILL}>
              {playing ? <Square className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              {playing ? '停' : '两边一起放'}
            </button>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {data.sides.map((s) => (
            <div key={s.side} className="space-y-2">
              {ready ? (
                <video ref={(v) => void (films.current[s.side] = v)} src={s.preview_url!} loop playsInline muted className="aspect-video w-full rounded-lg bg-black object-contain" />
              ) : (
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
  return (
    <section data-testid="blind" className="space-y-3">
      {told && (
        <p role="status" className="rounded-lg bg-[var(--accent-soft)] px-3.5 py-2.5 text-[13px] text-[var(--text)]">
          左边是 {told.left}，右边是 {told.right}。
        </p>
      )}
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={PILL}>
        <EyeOff className="h-3.5 w-3.5" />
        让两个模型盲比
      </button>
      {open && (
        <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] p-3.5">
          <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">同一句描述各拍一版，先选喜欢哪版，再揭晓。比够三次，以后就默认用你更喜欢的那个。</p>
          <div className="flex flex-wrap gap-2">
            {data.models.map((m) => (
              <button key={m.id} type="button" aria-pressed={models.includes(m.id)} onClick={() => !models.includes(m.id) && setPicked([models[1], m.id])} className={`${PILL} aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)]`}>
                {m.name}
              </button>
            ))}
          </div>
          {data.score.map((s) => (
            <p key={s.model} className="flex justify-between text-[12.5px] text-[var(--muted)]">
              <span className="text-[var(--text)]">
                {s.name}
                {data.favourite === s.model && <span className="ml-2 text-[var(--accent)]">现在默认用它</span>}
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
