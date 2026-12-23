import React, { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUpRight, KeyRound, Pencil, Plus, Sparkles } from 'lucide-react';

import { AppShell } from '@/components/AppShell';
import { NowWriting } from '@/components/LiveStage';
import { Mic } from '@/components/Voice';
import { narralumeApi } from '@/lib/api';
import type { FlowDraft } from '@/lib/types';
import { useWriting } from '@/lib/useActivity';
import { editedAgo, useStudioStore } from '@/store/useStudioStore';
import { PILL, PRIMARY, Spin } from './media/ui';

/** 编辑器整个是 n8n，单独开一页：连线、分支、循环、试跑、版本、导入导出都在里面。先占住新页，免得被浏览器当成弹窗拦掉。 */
const inNewTab = async (flow: () => Promise<string>) => {
  const tab = window.open('about:blank', '_blank');
  try {
    const { url } = await narralumeApi.openFlow(await flow());
    if (tab) tab.location.href = url;
    else window.location.href = url;
  } catch (err) {
    tab?.close();
    throw err;
  }
};

/** 工作流：说一句话、挑个现成的，或者自己连。定好以后不用守着，它自己跑。 */
export const FlowsPage: React.FC = () => {
  const cache = useQueryClient();
  const setToast = useStudioStore((s) => s.setToast);
  const { data, error, isPending, refetch } = useQuery({ queryKey: ['flows'], queryFn: narralumeApi.listFlows, retry: 1 });
  const [want, setWant] = useState('');
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<FlowDraft | null>(null);
  const writing = useWriting(busy ? 'flows' : '');

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
    } catch (err) {
      setToast((err as Error).message);
    }
    setBusy(false);
  };
  const open = (body: { template?: string; flow?: FlowDraft['flow']; flow_id?: string }) =>
    inNewTab(async () => {
      const saved = await narralumeApi.saveFlow(body);
      await cache.invalidateQueries({ queryKey: ['flows'] });
      setDraft(null);
      setTarget(null);
      setWant('');
      return saved.id;
    });

  return (
    <AppShell>
      <div className="mx-auto max-w-[1180px] space-y-9 px-8 py-7">
        <header className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="text-[24px] font-semibold text-[var(--text)]">自动工作流</h1>
            <p className="mt-1.5 text-[14px] text-[var(--muted)]">到点就做、来了文件就做、别的软件来叫就做。定好以后不用守着。</p>
          </div>
          <button type="button" onClick={() => void run(() => inNewTab(async () => ''))} className={PILL}>
            <Plus className="h-4 w-4" />
            自己从头连
          </button>
        </header>

        <form
          data-speak
          className="rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-4 focus-within:border-[var(--accent)]"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => setDraft(await narralumeApi.writeFlow(want, target?.id)));
          }}
        >
          <label htmlFor="flow-want" className="text-[13.5px] font-medium text-[var(--text)]">
            {target ? `想把“${target.name}”改成什么样` : '说说你想让它自动做什么'}
          </label>
          <textarea id="flow-want" data-testid="flow-want" rows={2} value={want} onChange={(e) => setWant(e.target.value)} placeholder={target ? '比如：改成每周一早上做，做完再配一段音乐' : '比如：每天早上八点，从我写好的十个题目里挑一个，做一条三十秒的竖屏短片'} className="mt-2 w-full resize-none bg-transparent text-[14.5px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
          <div className="mt-2 flex items-center justify-end gap-2.5">
            <span className="mr-auto">
              <Mic />
            </span>
            {target && (
              <button type="button" onClick={() => (setTarget(null), setDraft(null))} className={PILL}>
                不改了
              </button>
            )}
            <button type="submit" data-testid="flow-write" disabled={busy || !want.trim()} className={PRIMARY}>
              {busy ? <Spin /> : <Sparkles className="h-4 w-4" />}
              {target ? '写出改法' : '写成流程'}
            </button>
          </div>
        </form>

        {busy && writing && <NowWriting writing={writing} className="h-[36vh]" />}
        {draft && !busy && (
          <section data-testid="flow-draft" className="space-y-4 rounded-2xl border border-[var(--accent)] p-5">
            <p className="text-[14.5px] leading-relaxed text-[var(--text)]">{draft.say}</p>
            <ul className="space-y-1.5 text-[13.5px]">
              {draft.changes.map((c) => (
                <li key={`${c.do}${c.step}`} className="flex gap-3">
                  <span className={`w-10 shrink-0 ${c.do === '去掉' ? 'text-[var(--error)]' : c.do === '加上' ? 'text-[var(--success)]' : 'text-[var(--accent)]'}`}>{c.do}</span>
                  <span className="text-[var(--text)]">{c.step}</span>
                </li>
              ))}
            </ul>
            <div className="flex justify-end gap-2.5">
              <button type="button" onClick={() => setDraft(null)} className={PILL}>
                不要
              </button>
              <button type="button" data-testid="flow-keep" onClick={() => void run(() => open({ flow: draft.flow, flow_id: target?.id }))} className={PRIMARY}>
                {target ? '就这样改' : '存下来看看'}
              </button>
            </div>
          </section>
        )}

        {error && (
          <div role="alert" className="flex items-center gap-4 text-[14px] text-[var(--muted)]">
            {error.message}
            <button type="button" onClick={() => void refetch()} className={PILL}>
              再试一次
            </button>
          </div>
        )}
        {isPending && <Spin className="h-5 w-5" />}

        {data && data.items.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-[17px] font-semibold text-[var(--text)]">我的流程</h2>
            <ul className="divide-y divide-[var(--border-subtle)] border-y border-[var(--border-subtle)]">
              {data.items.map((f) => (
                <li key={f.id} data-testid="flow" className="flex items-center gap-4 py-3.5">
                  <button type="button" title="在新页里打开编辑" onClick={() => void run(() => inNewTab(async () => f.id))} className="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[14.5px] font-medium text-[var(--text)] hover:text-[var(--accent)]">
                    <span className="truncate">{f.name}</span>
                    <ArrowUpRight className="h-4 w-4 shrink-0 text-[var(--muted)]" />
                  </button>
                  <span className={`text-[13px] ${f.on ? 'text-[var(--success)]' : 'text-[var(--muted)]'}`}>{f.on ? '自动跑着' : '没有打开'}</span>
                  <span className="w-28 text-right text-[13px] text-[var(--muted)]">{editedAgo(f.updated_at)}</span>
                  <button type="button" aria-label={`说一句话改“${f.name}”`} title="说一句话改它" onClick={() => (setTarget(f), setDraft(null), document.getElementById('flow-want')?.focus())} className="rounded-full p-2 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
                    <Pencil className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {data && (
          <button type="button" data-testid="flow-door" onClick={() => void run(async () => {
            const { header, key } = await narralumeApi.flowDoor();
            await navigator.clipboard.writeText(`${header}: ${key}`);
            setToast('口令已复制。别的软件来叫时，把它放在请求头里；地址在流程的第一步里');
          })} className={PILL}>
            <KeyRound className="h-4 w-4" />
            复制给别的软件用的口令
          </button>
        )}

        {data && (
          <section className="space-y-3">
            <h2 className="text-[17px] font-semibold text-[var(--text)]">现成的，拿来就能用</h2>
            <ul className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              {data.templates.map((t) => (
                <li key={t.id}>
                  <button type="button" data-testid={`flow-template-${t.id}`} disabled={busy} onClick={() => void run(() => open({ template: t.id }))} className="h-full w-full rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface)] p-4 text-left hover:border-[var(--accent)] disabled:opacity-60">
                    <span className="block text-[14.5px] font-medium text-[var(--text)]">{t.name}</span>
                    <span className="mt-1.5 block text-[13px] leading-relaxed text-[var(--muted)]">{t.hint}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </AppShell>
  );
};
