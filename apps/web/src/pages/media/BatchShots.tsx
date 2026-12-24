import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Lock, LockOpen, RotateCcw, Scissors, X } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Frame } from '@/components/Frame';
import { narralumeApi } from '@/lib/api';
import type { Batch, BatchShot } from '@/lib/types';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { useStudioStore } from '@/store/useStudioStore';
import { HoverVideo, PILL, PRIMARY, Spin } from './ui';

/** 一个镜头：画面、查出来的毛病、用户自己的意见。锁住以后，整批重做也不动它。 */
const Shot: React.FC<{ shot: BatchShot; onLock: () => Promise<void>; onSay: (fine: boolean, words: string) => Promise<void> }> = ({ shot, onLock, onSay }) => {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const wrong = shot.checks.filter((c) => !c.ok);
  const act = (work: () => Promise<void>) => {
    setBusy(true);
    void work().finally(() => setBusy(false));
  };
  return (
    <li data-testid="batch-shot" className="grid grid-cols-[220px_minmax(0,1fr)] gap-5 border-t border-[var(--border-subtle)] py-4">
      {shot.asset?.mime.startsWith('video/') ? <HoverVideo assetId={shot.asset.id} className="aspect-video rounded-xl" /> : <Frame src={shot.asset && `/api/v1/assets/${shot.asset.id}/content`} alt={shot.title} empty="还没有画面" className="aspect-video w-full rounded-xl object-cover" />}
      <div className="min-w-0 space-y-2 text-[13.5px] leading-relaxed text-[var(--text)]">
        <h3 className="text-[14.5px] font-medium">
          第 {shot.number} 个镜头，{shot.title}
        </h3>
        {shot.asset && shot.checks.length === 0 && <p className="text-[var(--muted)]">还没有查过</p>}
        {shot.checks.length > 0 && wrong.length === 0 && <p className="text-[var(--muted)]">查了 {shot.checks.length} 项，没有毛病</p>}
        {wrong.map((c) => (
          <p key={c.id} className={c.soft ? 'text-[var(--muted)]' : 'text-[var(--warning)]'}>
            {c.name}
            {c.detail && `：${c.detail}`}
          </p>
        ))}
        {shot.said && <p>{shot.said.status === 'PASS' ? '你看过，说可以' : `你说要改：${shot.said.detail}`}</p>}
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <button type="button" data-testid="lock-shot" aria-pressed={shot.locked} disabled={busy} title="锁住以后，整批重做也不动它" onClick={() => act(onLock)} className={PILL}>
            {shot.locked ? <Lock className="h-3.5 w-3.5" /> : <LockOpen className="h-3.5 w-3.5" />}
            {shot.locked ? '锁住了' : '锁住'}
          </button>
          {shot.asset && (
            <>
              <button type="button" data-testid="shot-fine" aria-pressed={shot.said?.status === 'PASS'} disabled={busy} onClick={() => act(() => onSay(true, '用户看过，可以'))} className={PILL}>
                <Check className="h-3.5 w-3.5" />
                可以
              </button>
              <button type="button" data-testid="shot-wrong" aria-expanded={asking} disabled={busy} onClick={() => setAsking(!asking)} className={PILL}>
                <RotateCcw className="h-3.5 w-3.5" />
                要改
              </button>
            </>
          )}
          <Link to={`/projects/${shot.project_id}/assisted?shot=${shot.shot_id}`} className={PILL}>
            打开这个镜头
          </Link>
        </div>
        {asking && (
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const words = String(new FormData(e.currentTarget).get('words')).trim();
              act(async () => {
                await onSay(false, words);
                setAsking(false);
              });
            }}
          >
            <input name="words" autoFocus required pattern=".*\S.*" aria-label="哪里要改" placeholder="哪里要改？" className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-[13.5px]" />
            <button type="submit" disabled={busy} className={PILL}>
              记下来
            </button>
          </form>
        )}
      </div>
    </li>
  );
};

/** 这一批里每部片子的每个镜头，挑一部看；要细剪就进它自己的时间线。 */
export const BatchShots: React.FC<{ batch: Batch; projectId: string; onPick: (projectId: string) => void; onClose: () => void }> = ({ batch, projectId, onPick, onClose }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const key = ['batch-shots', batch.run_id];
  const every = usePlatformOptions().data?.refresh_ms;
  const { data, error } = useQuery({ queryKey: key, queryFn: () => narralumeApi.batchShots(batch.run_id), refetchInterval: every?.batch_shots });
  const film = useQuery({ queryKey: ['batch-films', batch.run_id], queryFn: () => narralumeApi.batchFilms(batch.run_id), refetchInterval: every?.batch_films }).data?.artifacts.find((a) => a.project_id === projectId);
  const shots = data?.shots.filter((s) => s.project_id === projectId) ?? [];
  const act = async (work: () => Promise<unknown>) => {
    try {
      await work();
      await cache.invalidateQueries({ queryKey: key });
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  return (
    <Dialog.Root open onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-50 flex flex-col bg-[var(--bg)] text-[var(--text)]">
          <header className="flex flex-wrap items-center gap-3 border-b border-[var(--border-subtle)] px-6 py-3.5">
            <Dialog.Title className="mr-auto text-[16px] font-semibold">每个镜头</Dialog.Title>
            <Link to={`/projects/${projectId}/manual`} className={PRIMARY}>
              <Scissors className="h-4 w-4" />
              进剪辑
            </Link>
            <Dialog.Close aria-label="关闭" className="p-2 text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-5 w-5" />
            </Dialog.Close>
          </header>
          <div className="mx-auto min-h-0 w-full max-w-[980px] flex-1 overflow-y-auto px-6 py-5">
            <div role="group" aria-label="哪个版本" className="mb-4 flex flex-wrap gap-2">
              {batch.items.map((i) => (
                <button key={i.flow_id} type="button" aria-pressed={i.project_id === projectId} onClick={() => onPick(i.project_id)} className={`${PILL} max-w-[260px]`}>
                  <span className="truncate">{i.title}</span>
                </button>
              ))}
            </div>
            {film?.quality && film.quality.reasons.length > 0 && <p className="mb-3 text-[13.5px] leading-relaxed text-[var(--warning)]">整条成片：{film.quality.reasons.join('；')}</p>}
            {error && <p role="alert">{(error as Error).message}</p>}
            {!data && !error && <Spin />}
            {data && shots.length === 0 && <p className="text-[13.5px] text-[var(--muted)]">这一条还没有分好镜头。</p>}
            <ul>
              {shots.map((s) => (
                <Shot key={s.shot_id} shot={s} onLock={() => act(() => narralumeApi.batchCommand(batch.run_id, s.locked ? 'unlock-shot' : 'lock-shot', s.shot_id))} onSay={(fine, words) => act(() => narralumeApi.reviewShot(batch.run_id, s, fine, words))} />
              ))}
            </ul>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
