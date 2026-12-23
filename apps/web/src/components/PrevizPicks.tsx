import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useNavigate } from 'react-router-dom';

import { narralumeApi } from '@/lib/api';
import type { ProjectRecord, StageExport } from '@/lib/types';
import { Choice, HoverVideo, Option, PILL, PRIMARY } from '@/pages/media/ui';
import { useStudioStore } from '@/store/useStudioStore';

type Pick = StageExport['shots'][number] & { shot: string; prompt: string };
const NEW = 'new';
const SKIP = 'skip';

/** 预演台导出了分镜：每段小样对到哪个镜头，点一下就照它的机位、走位和节奏出片。 */
export const PrevizPicks: React.FC<{ project: ProjectRecord; batch: StageExport; from: string; onDone: () => void }> = ({ project, batch, from, onDone }) => {
  const navigate = useNavigate();
  const { changeShots, submitShotGenerate, setToast } = useStudioStore();
  const shots = project.shots ?? [];
  const start = Math.max(0, shots.findIndex((s) => s.id === from));
  const [picks, setPicks] = useState<Pick[]>(() =>
    batch.shots.map((s) => {
      const shot = shots[start + s.number - 1];
      return { ...s, shot: !shot ? NEW : shot.locked ? SKIP : shot.id, prompt: shot?.prompt ?? '' };
    }),
  );
  const [busy, setBusy] = useState(false);
  const used = picks.filter((p) => p.shot !== SKIP);
  const twice = used.some((p, i) => p.shot !== NEW && used.findIndex((o) => o.shot === p.shot) !== i);
  const blank = used.some((p) => !p.prompt.trim());
  const change = (i: number, patch: Partial<Pick>) => setPicks((now) => now.map((p, n) => (n === i ? { ...p, ...patch } : p)));
  const nameOf = (id: string) => (id === NEW ? '加成新镜头' : id === SKIP ? '不用这段' : `${shots.findIndex((s) => s.id === id) + 1}. ${shots.find((s) => s.id === id)?.title ?? ''}`);
  /** 镜头已经写好拍什么的，给人看中文说明就行；没写过的才要填。 */
  const written = (p: Pick) => {
    const shot = shots.find((s) => s.id === p.shot);
    return shot?.prompt && String(shot.camera.summary ?? shot.prompt);
  };
  const finish = () => narralumeApi.stageDone(project.id, batch.folder).then(onDone, (err: Error) => setToast(err.message));

  const apply = async (make: boolean) => {
    setBusy(true);
    const links = used.map((p) => ({ shot_id: p.shot === NEW ? '' : p.shot, asset_id: p.asset_id, prompt: p.prompt.trim(), title: `预演第 ${p.number} 镜` }));
    if (await changeShots(project.id, '照预演小样', 'follow_previz', { links })) {
      await finish();
      if (make) {
        const now = useStudioStore.getState().projects.find((p) => p.id === project.id)?.shots ?? [];
        for (const link of links) {
          const shot = now.find((s) => s.camera.previz === link.asset_id);
          if (shot && !(await submitShotGenerate(project.id, shot.id))) break; // 原因已经弹出来了，后面的多半也一样
        }
        navigate(`/projects/${project.id}/assisted`);
      }
    }
    setBusy(false);
  };

  return (
    <Dialog.Root open onOpenChange={(v) => !v && void finish()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/65" />
        <Dialog.Content data-testid="previz-picks" className="fixed left-1/2 top-1/2 z-[61] flex max-h-[88vh] w-[min(820px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-3xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
          <div className="flex items-start justify-between gap-4 px-6 pb-4 pt-5">
            <div>
              <Dialog.Title className="text-[18px] font-semibold">照预演小样出片</Dialog.Title>
              <Dialog.Description className="mt-1.5 text-[13.5px] text-[var(--muted)]">机位、走位和节奏照小样，人物和场景照设定图，镜头时长跟着小样走。</Dialog.Description>
            </div>
            <Dialog.Close aria-label="关掉，不用这批小样" className="rounded-full p-2 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <ul className="min-h-0 divide-y divide-[var(--border-subtle)] overflow-y-auto border-y border-[var(--border-subtle)] px-6">
            {picks.map((p, i) => (
              <li key={p.asset_id} className={`flex gap-4 py-4 ${p.shot === SKIP ? 'opacity-55' : ''}`}>
                <HoverVideo assetId={p.asset_id} className="aspect-video w-[190px] shrink-0 rounded-xl" />
                <div className="min-w-0 flex-1 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-3 text-[13px]">
                    <span className="text-[var(--muted)]">小样第 {p.number} 镜，{p.seconds.toFixed(1)} 秒</span>
                    <Choice label="用在" value={nameOf(p.shot)} wide>
                      {(close) => (
                        <>
                          {shots.map((s) => (
                            <Option key={s.id} on={p.shot === s.id} disabled={s.locked} hint={s.locked ? '锁着' : undefined} onClick={() => (change(i, { shot: s.id, prompt: s.prompt }), close())}>
                              {nameOf(s.id)}
                            </Option>
                          ))}
                          {[NEW, SKIP].map((v) => (
                            <Option key={v} on={p.shot === v} onClick={() => (change(i, { shot: v }), close())}>
                              {nameOf(v)}
                            </Option>
                          ))}
                        </>
                      )}
                    </Choice>
                  </div>
                  {written(p) ? (
                    <p className="line-clamp-3 text-[13.5px] leading-relaxed text-[var(--muted)]">{written(p)}</p>
                  ) : (
                  <textarea
                    rows={2}
                    disabled={p.shot === SKIP}
                    value={p.prompt}
                    onChange={(e) => change(i, { prompt: e.target.value })}
                    aria-label={`小样第 ${p.number} 镜拍什么`}
                    placeholder="这一镜拍什么？比如：清晨的码头，她从左边跑到船边"
                    className="w-full resize-none rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13.5px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)]"
                  />
                  )}
                </div>
              </li>
            ))}
          </ul>
          <div className="flex items-center justify-end gap-3 px-6 py-4">
            {(twice || blank) && <p className="mr-auto text-[13px] text-[var(--warning)]">{twice ? '有两段用在了同一个镜头上，改一个' : '每一镜都要写拍什么'}</p>}
            <button type="button" disabled={busy || !used.length || twice || blank} onClick={() => void apply(false)} className={PILL}>
              先对上，稍后再出
            </button>
            <button type="button" disabled={busy || !used.length || twice || blank} onClick={() => void apply(true)} className={PRIMARY}>
              出这 {used.length} 个镜头
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
