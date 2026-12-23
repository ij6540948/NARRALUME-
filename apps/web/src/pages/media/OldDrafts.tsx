import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery } from '@tanstack/react-query';
import { diffChars } from 'diff';
import { History, Undo2, X } from 'lucide-react';

import { narralumeApi } from '@/lib/api';
import { PILL, Spin } from './ui';

interface Line {
  name: string;
  was: string;
  now: string;
}

interface Props<T> {
  ownerId: string;
  busy: boolean;
  lines: (old: T) => Line[];
  onRestore: (old: T) => Promise<void>;
}

/** 改之前的每一份都在这里：先看和现在差在哪，再决定要不要换回去。 */
export function OldDrafts<T>({ ownerId, busy, lines, onRestore }: Props<T>): React.ReactElement {
  const [open, setOpen] = useState(false);
  const { data, error } = useQuery({ queryKey: ['old', ownerId], queryFn: () => narralumeApi.oldDrafts<T>(ownerId), enabled: open, staleTime: 0 });
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger data-testid="old-drafts" disabled={busy} className={PILL}>
        <History className="h-3.5 w-3.5" />
        以前的样子
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/65" />
        <Dialog.Content aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[60] flex max-h-[86vh] w-[calc(100%-32px)] max-w-[760px] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--text)] shadow-2xl">
          <div className="flex items-center justify-between gap-4">
            <Dialog.Title className="text-[17px] font-semibold">以前的样子</Dialog.Title>
            <Dialog.Close aria-label="关闭" className="text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          {error && <p role="alert" className="text-[13.5px]">{(error as Error).message}</p>}
          {!data && !error && <Spin />}
          {data?.items.length === 0 && <p className="text-[13.5px] text-[var(--muted)]">还没有改过。以后每改一次，这里就多一份。</p>}
          <ul className="min-h-0 space-y-1 overflow-y-auto pr-2">
            {data?.items.map((h) => (
              <li key={h.id} className="border-t border-[var(--border-subtle)] py-3 text-[13.5px]">
                <details>
                  <summary className="cursor-pointer">
                    {h.note}
                    <span className="ml-3 text-[12.5px] text-[var(--muted)]">{new Date(h.created_at).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}</span>
                  </summary>
                  <dl className="mt-3 space-y-3 leading-relaxed">
                    {lines(h.content).map((l, i) => (
                      <div key={i}>
                        <dt className="text-[13px] text-[var(--muted)]">{l.name}</dt>
                        <dd className="whitespace-pre-wrap">
                          {diffChars(l.now, l.was).map((p, n) =>
                            p.added ? (
                              <ins key={n} className="rounded bg-[var(--accent-soft)] no-underline">{p.value}</ins>
                            ) : p.removed ? (
                              <del key={n} className="text-[var(--muted-dim)]">{p.value}</del>
                            ) : (
                              <span key={n}>{p.value}</span>
                            ),
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                  <button type="button" data-testid="restore-old" disabled={busy} onClick={() => void onRestore(h.content).then(() => setOpen(false))} className={`${PILL} mt-3`}>
                    <Undo2 className="h-3.5 w-3.5" />
                    换回这一份
                  </button>
                </details>
              </li>
            ))}
          </ul>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
