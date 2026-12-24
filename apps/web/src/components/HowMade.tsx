import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';

import { Compare, Differences, type Side } from '@/components/Compare';
import { narralumeApi } from '@/lib/api';
import type { JobRecord, MakeAsk } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

const PILL = 'flex items-center gap-1.5 whitespace-nowrap rounded-full border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-[12.5px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50';
const isVideo = (j: JobRecord) => j.kind.startsWith('video.');
const sideOf = (j: JobRecord, label: string): Side => ({ asset: j.outputs![0], url: `/api/v1/assets/${j.outputs![0]}/content`, video: isVideo(j), label });

/** 工作台里做好的一份：怎么做的、照着再来、和另一份比。 */
export const HowMade: React.FC<{ job: JobRecord; others: JobRecord[]; onClose: () => void; onUse: (asked: MakeAsk) => void; onChange: () => void }> = ({ job, others, onClose, onUse, onChange }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [other, setOther] = useState('');
  const [name, setName] = useState('');
  const { data, error } = useQuery({ queryKey: ['how', job.id], queryFn: () => narralumeApi.howMade(job.id) });
  const seen = Boolean(job.outputs?.[0]) && !job.kind.startsWith('audio.');
  const rivals = seen ? others.filter((j) => j.id !== job.id && j.outputs?.[0] && isVideo(j) === isVideo(job) && !j.kind.startsWith('audio.')) : [];
  const rival = rivals.find((j) => j.id === other);
  const act = (work: () => Promise<unknown>, said: string) => void work().then(() => (setToast(said), onChange()), (err: Error) => setToast(err.message));
  return (
    <Dialog.Root open onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/60" />
        <Dialog.Content data-testid="how-made" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] flex max-h-[92vh] w-[min(860px,94vw)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
          <header className="flex shrink-0 items-center gap-4 px-6 pb-3 pt-5">
            <Dialog.Title className="text-[18px] font-semibold">这一份是怎么做的</Dialog.Title>
            <Dialog.Close aria-label="关上" className="ml-auto rounded-full p-2 text-[var(--muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </header>
          <div className="min-h-0 flex-1 space-y-6 overflow-y-auto px-6 pb-6">
            {error && <p role="alert" className="text-[13.5px]">{(error as Error).message}</p>}
            {rival && (
              <section className="space-y-3">
                <Compare key={rival.id} className="max-w-[600px]" left={sideOf(job, '这一份')} right={sideOf(rival, '选中的那份')} />
                <Differences left={job.id} right={rival.id} />
              </section>
            )}
            {!rival && data && (
              <dl data-testid="how-rows" className="grid grid-cols-[130px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[13px]">
                {data.rows.map((r) => (
                  <React.Fragment key={r.name}>
                    <dt className="break-words text-[var(--muted)]">{r.name}</dt>
                    <dd className="whitespace-pre-wrap break-words">{r.value}</dd>
                  </React.Fragment>
                ))}
                {data.asset_ids.length > 0 && (
                  <>
                    <dt className="text-[var(--muted)]">参考素材</dt>
                    <dd className="flex flex-wrap gap-2">
                      {data.asset_ids.map((a, i) => (
                        <img key={`${a}${i}`} src={`/api/v1/assets/${a}/thumbnail`} alt={`第 ${i + 1} 件参考素材`} className="h-14 w-14 rounded-lg bg-[var(--bg)] object-cover" />
                      ))}
                    </dd>
                  </>
                )}
              </dl>
            )}
            {rivals.length > 0 && (
              <section className="space-y-2">
                <h3 className="text-[13px] text-[var(--muted)]">和哪一份比</h3>
                <div className="flex gap-2 overflow-x-auto pb-1">
                  {rivals.slice(0, 24).map((j) => (
                    <button key={j.id} type="button" data-testid="rival" aria-pressed={j.id === other} aria-label={`和“${String(j.params.original_prompt ?? j.params.prompt ?? '').slice(0, 20)}”比`} onClick={() => setOther(j.id === other ? '' : j.id)} className="shrink-0 overflow-hidden rounded-lg border-2 border-transparent hover:border-[var(--border)] aria-pressed:border-[var(--accent)]">
                      <img src={`/api/v1/assets/${j.outputs![0]}/thumbnail`} alt="" className="h-16 w-24 object-cover" />
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
          {data?.asked && (
            <footer className="flex shrink-0 flex-wrap items-center gap-2 border-t border-[var(--border-subtle)] px-6 py-4">
              <button type="button" onClick={() => (onUse(data.asked!), onClose())} className={PILL}>
                照这个改一改再做
              </button>
              <button type="button" data-testid="again" onClick={() => act(() => narralumeApi.makeAgain(job.id), '原样再做一份，排上了')} className={PILL}>
                原样再做一份
              </button>
              <form
                className="ml-auto flex items-center gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  act(() => narralumeApi.keepPreset(name.trim(), data.asked!), '存进常用做法了');
                  setName('');
                }}
              >
                <input value={name} onChange={(e) => setName(e.target.value)} aria-label="常用做法叫什么" placeholder="起个名字，存成常用做法" className="w-[200px] rounded-full border border-[var(--border)] bg-[var(--bg)] px-4 py-1.5 text-[12.5px]" />
                <button type="submit" disabled={!name.trim()} className={PILL}>
                  存下来
                </button>
              </form>
            </footer>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
