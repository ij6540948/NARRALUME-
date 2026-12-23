import React, { useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Copy, Loader2, X } from 'lucide-react';

import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

/** 复制去问，再把回答贴回来。 */
export const AskElsewhere: React.FC<{ prompt: string; onAnswer: (answer: string) => Promise<void> }> = ({ prompt, onAnswer }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    try {
      await onAnswer(answer);
      setAnswer('');
    } catch (err) {
      setToast((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <textarea readOnly rows={5} value={prompt} aria-label="发给 AI 的内容" className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[12.5px] text-[var(--muted)]" />
      <button type="button" onClick={() => void navigator.clipboard.writeText(prompt).then(() => setToast('复制好了'), () => setToast('浏览器不让复制，请在框里全选后复制'))} className="flex items-center justify-center gap-2 rounded-full border border-[var(--accent)] bg-[var(--accent-soft)] py-2 text-[13.5px]">
        <Copy className="h-4 w-4" />
        <span>复制</span>
      </button>
      <textarea rows={6} value={answer} onChange={(e) => setAnswer(e.target.value)} aria-label="AI 的回答" placeholder="把 AI 的完整回答贴在这里" className="rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[13px]" />
      <button type="button" disabled={busy || !answer.trim()} onClick={() => void submit()} className="btn-iris flex items-center justify-center gap-2 rounded-full py-2 text-[14px] font-medium disabled:opacity-50">
        {busy && <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />}
        <span>检查并继续</span>
      </button>
    </div>
  );
};

/** 没装 AI 客户端时：把这一步拿去任何 AI 里问，再把回答贴回来，检查通过就接着往下做。 */
export const HandoffDialog: React.FC<{ projectId: string; children: React.ReactNode }> = ({ projectId, children }) => {
  const { resumeRun } = useStudioStore();
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const key = ['handoff', projectId];
  const { data, error } = useQuery({ queryKey: key, queryFn: () => narralumeApi.handoff(projectId), enabled: open, staleTime: 0 });
  const submit = async (answer: string) => {
    if (!data?.stage) return;
    const next = await narralumeApi.answerHandoff(projectId, data.stage, answer);
    cache.setQueryData(key, next);
    if (!next.stage) {
      setOpen(false);
      await resumeRun(projectId);
    }
  };
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Trigger asChild>{children}</Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/65" />
        <Dialog.Content data-testid="handoff" className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[calc(100%-32px)] max-w-[680px] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[var(--text)] shadow-2xl">
          <div className="flex items-start justify-between gap-4">
            <div>
              <Dialog.Title className="text-[17px] font-semibold">{data?.stage ? `这一步：${data.title}` : '自己找 AI 写'}</Dialog.Title>
              <Dialog.Description className="mt-1 text-[13px] text-[var(--muted)]">复制下面的内容，发给你常用的 AI，再把它的完整回答贴回来。</Dialog.Description>
            </div>
            <Dialog.Close aria-label="关闭" className="text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          {error && <p role="alert" className="text-[13px]">{(error as Error).message}</p>}
          {data?.stage === null && <p className="text-[13.5px]">文字部分都写好了，可以接着做。</p>}
          {data?.stage && (
            <>
              {data.problems && (
                <p role="alert" className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-xl border border-[var(--warning)] p-3 text-[12.5px]">
                  刚才的回答还差一点，新的内容里已经写明怎么改：{data.problems}
                </p>
              )}
              <AskElsewhere key={data.stage} prompt={data.prompt ?? ''} onAnswer={submit} />
            </>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
