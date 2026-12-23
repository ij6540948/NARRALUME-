import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ChevronDown, ExternalLink, MessageSquareShare, RotateCcw, Sparkles, X } from 'lucide-react';

import { AskElsewhere } from '@/components/HandoffDialog';
import { NowWriting } from '@/components/LiveStage';
import { narralumeApi } from '@/lib/api';
import { useWriting } from '@/lib/useActivity';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { ReferenceVideo, Variant, ViralOptions } from '@/lib/types';
import { Breakdown } from './Breakdown';
import { growth, type StudioSeed } from './Radar';
import { compact, PILL, PRIMARY, Ring, Spin } from './ui';

const LENGTHS = [15, 30, 60, 90, 180, 300];
const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
const youtubeId = (url?: string | null) => url?.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1];

/** 小圆角选项：平时只显示选了什么，点开才挑。 */
const Choice: React.FC<{ label: string; value: string; children: (close: () => void) => React.ReactNode; wide?: boolean }> = ({ label, value, children, wide }) => {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger className={PILL} aria-label={`${label}：${value}`}>
        <span className="text-[var(--muted)]">{label}</span>
        {value}
        <ChevronDown className="h-3 w-3 text-[var(--muted)]" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={8} collisionPadding={16} className={`z-[70] max-h-[60vh] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 text-[var(--text)] shadow-2xl ${wide ? 'w-[340px]' : 'w-[230px]'}`}>
          {children(() => setOpen(false))}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};
const Option: React.FC<{ on: boolean; onClick: () => void; disabled?: boolean; children: React.ReactNode; hint?: string }> = ({ on, onClick, disabled, children, hint }) => (
  <button type="button" aria-pressed={on} disabled={disabled} onClick={onClick} className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2 text-left text-[13px] hover:bg-[var(--accent-soft)] disabled:opacity-45">
    <span className="min-w-0">
      <span className="flex items-center gap-2.5">{children}</span>
      {hint && <span className="mt-0.5 block text-[12px] text-[var(--muted)]">{hint}</span>}
    </span>
    {on && <Check className="h-4 w-4 shrink-0 text-[var(--accent)]" />}
  </button>
);

/** 还没拆完时：能先看原片，同时看得到取片、拆解走到哪。 */
const Waiting: React.FC<{ item?: ReferenceVideo; url?: string; title: string; onRetry: () => void; onStop: () => void }> = ({ item, url, title, onRetry, onStop }) => {
  const id = youtubeId(url ?? item?.url);
  const job = item?.job;
  const stuck = job && ['failed', 'cancelled'].includes(job.state);
  return (
    <div className="space-y-4">
      {id ? (
        <iframe title={title} src={`https://www.youtube-nocookie.com/embed/${id}`} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen className="aspect-video w-full rounded-2xl border-0 bg-black" />
      ) : item?.asset_id ? (
        <video controls src={`/api/v1/assets/${item.asset_id}/content`} className="aspect-video w-full rounded-2xl bg-black" />
      ) : (
        <div className="flex aspect-video w-full items-center justify-center rounded-2xl bg-[var(--surface-raised)] text-[13.5px] text-[var(--muted)]">取回来就能在这里看</div>
      )}
      {job && !item.ready && (
        <div role="status" className="flex items-center gap-4 rounded-2xl bg-[var(--surface)] px-5 py-4">
          {!stuck && <Ring value={job.progress === null ? null : Math.round(job.progress * 100)} label="进度" />}
          <div className="min-w-0 flex-1 text-[13.5px] text-[var(--text)]">
            <p className="font-medium">{stuck ? (job.state === 'cancelled' ? '已经停下' : '没有拆成') : job.kind === 'media.ingest' ? '正在把片子取回来' : '正在一个镜头一个镜头地拆'}</p>
            <p className="mt-0.5 line-clamp-2 break-words text-[12.5px] text-[var(--muted)]">{stuck ? job.detail : job.state === 'WAITING_DEVICE' ? '等能做这件事的电脑上线，上线后自动开始' : job.kind === 'media.ingest' ? '取回来以后自动开始拆' : '镜头、台词、字幕、音乐都会拆出来。右边可以先写你想拍什么'}</p>
          </div>
          <button type="button" onClick={stuck ? onRetry : onStop} className={PILL}>
            {stuck ? <RotateCcw className="h-3.5 w-3.5" /> : <X className="h-3.5 w-3.5" />}
            {stuck ? '再试一次' : '停下'}
          </button>
        </div>
      )}
    </div>
  );
};

/** 同款工作室：左边看懂它，右边写你的。拆解没完也能先写要求，拆完自动接着写方案。 */
export const MakeStudio: React.FC<{ seed: StudioSeed; options: ViralOptions; onClose: () => void; onStarted: () => void }> = ({ seed, options, onClose, onStarted }) => {
  const { setToast, bootstrap } = useStudioStore();
  const cache = useQueryClient();
  const aspects = usePlatformOptions().data?.aspects ?? [];
  const [ids, setIds] = useState(seed.references);
  const [shown, setShown] = useState(seed.references[0] ?? '');
  const [request, setRequest] = useState(seed.idea ?? '');
  const [mode, setMode] = useState(seed.references.length > 1 ? 'multi_reference' : options.modes[0].id);
  const [market, setMarket] = useState(options.markets[0].id);
  const [aspect, setAspect] = useState('9:16');
  const [seconds, setSeconds] = useState(60);
  const [quantity, setQuantity] = useState(2);
  const [vary, setVary] = useState<string[]>([options.vary[0].id]);
  const [recipe, setRecipe] = useState('');
  const [stage, setStage] = useState<'idle' | 'queued' | 'writing' | 'starting'>('idle');
  const [elsewhere, setElsewhere] = useState('');
  const [draft, setDraft] = useState<{ id: string; summary: string; variants: Variant[]; chosen: string[] } | null>(null);
  const writing = useWriting(stage === 'writing' ? recipe : '');
  const all = useQuery({
    queryKey: ['references'],
    queryFn: narralumeApi.listReferences,
    refetchInterval: (q) => (q.state.data?.items.some((r) => r.job && !JOB_ENDED.includes(r.job.state)) ? 2000 : false),
  }).data?.items;
  const refs = ids.map((id) => all?.find((r) => r.id === id)).filter((r): r is ReferenceVideo => Boolean(r));
  const current = refs.find((r) => r.id === shown) ?? refs[0];
  const ready = refs.length === ids.length && refs.every((r) => r.ready);
  const candidate = seed.candidate;
  const watching = Boolean(candidate || ids.length);
  const title = current?.title ?? candidate?.title ?? '写一条新的';
  const place = options.markets.find((m) => m.id === market)!;
  const manner = options.modes.find((m) => m.id === mode)!;
  const brief = { request, target_market: place.name, language: place.language, aspect, seconds, quantity, vary, mode };

  const fail = (err: unknown) => {
    setStage('idle');
    setToast((err as Error).message);
  };
  const reload = () => cache.invalidateQueries({ queryKey: ['references'] });
  /** 需要的参考片还没拆就先拆上。 */
  const prepare = async (): Promise<string[]> => {
    if (ids.length || !candidate) return ids;
    const id = await narralumeApi.addReference({ url: candidate.provenance.source_receipt, title: candidate.title }, 'public_reference_abstract_only');
    setIds([id]);
    setShown(id);
    await reload();
    return [id];
  };
  const accept = (res: { adaptation_id: string; summary: string; alternatives: Variant[] }) => {
    setDraft({ id: res.adaptation_id, summary: res.summary, variants: res.alternatives, chosen: res.alternatives.map((v) => v.variant_id) });
    setElsewhere('');
    setStage('idle');
  };
  const write = async () => {
    setDraft(null);
    setElsewhere('');
    setStage('queued');
    try {
      await prepare();
    } catch (err) {
      fail(err);
    }
  };
  useEffect(() => {
    if (stage !== 'queued' || !ready) return;
    setStage('writing');
    void (async () => {
      try {
        const id = await narralumeApi.createRecipe(ids);
        setRecipe(id);
        accept(await narralumeApi.writeVariants(id, brief));
      } catch (err) {
        fail(err);
      }
    })();
  }, [stage, ready]);
  const ask = async () => {
    try {
      const id = await narralumeApi.createRecipe(ids);
      setRecipe(id);
      setElsewhere((await narralumeApi.adaptPrompt(id, brief)).prompt);
    } catch (err) {
      fail(err);
    }
  };
  const start = async () => {
    setStage('starting');
    try {
      await narralumeApi.makeVariants(draft!.id, 1, draft!.variants.filter((v) => draft!.chosen.includes(v.variant_id)));
      await bootstrap();
      onStarted();
    } catch (err) {
      fail(err);
    }
  };
  const change = (id: string, patch: Partial<Variant>) => setDraft((d) => d && { ...d, variants: d.variants.map((v) => (v.variant_id === id ? { ...v, ...patch } : v)) });
  const up = candidate ? growth(candidate) : null;
  const busy = stage !== 'idle';

  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Content data-testid="make-studio" aria-describedby={undefined} className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
          <header className="flex h-[58px] shrink-0 items-center gap-4 border-b border-[var(--border-subtle)] px-6">
            <Dialog.Close className="flex items-center gap-2 text-[13.5px] text-[var(--muted)] hover:text-[var(--text)]">
              <ArrowLeft className="h-4 w-4" />
              回到灵感
            </Dialog.Close>
            <Dialog.Title className="min-w-0 truncate text-[15px] font-medium">{title}</Dialog.Title>
            {(candidate?.provenance.source_receipt ?? current?.url) && (
              <a href={candidate?.provenance.source_receipt ?? current?.url ?? ''} target="_blank" rel="noreferrer" className="ml-auto flex shrink-0 items-center gap-1.5 text-[12.5px] text-[var(--muted)] hover:text-[var(--text)]">
                <ExternalLink className="h-3.5 w-3.5" />
                看原帖
              </a>
            )}
          </header>
          <div className={`grid min-h-0 flex-1 overflow-y-auto lg:overflow-hidden ${watching ? 'lg:grid-cols-[minmax(0,1.35fr)_minmax(400px,1fr)]' : ''}`}>
            {watching && (
              <section aria-label="看懂它" className="space-y-4 px-6 py-5 lg:overflow-y-auto">
                {refs.length > 1 && (
                  <div className="flex gap-2 overflow-x-auto">
                    {refs.map((r) => (
                      <button key={r.id} type="button" aria-pressed={r.id === current?.id} onClick={() => setShown(r.id)} className={`${PILL} max-w-[260px]`}>
                        {!r.ready && <Spin className="h-3 w-3" />}
                        <span className="truncate">{r.title}</span>
                      </button>
                    ))}
                  </div>
                )}
                {candidate && (
                  <p className="flex flex-wrap items-baseline gap-x-5 gap-y-1 text-[13px] text-[var(--muted)]">
                    {candidate.metrics.views != null && (
                      <span>
                        <strong className="text-[18px] font-semibold text-[var(--text)]">{compact(candidate.metrics.views)}</strong> 播放
                      </span>
                    )}
                    {up !== null && (
                      <span>
                        每小时涨 <strong className="text-[18px] font-semibold text-[var(--text)]">{compact(up)}</strong>
                      </span>
                    )}
                    <span>{candidate.provenance.author}</span>
                    <span>{new Date(candidate.observed_at).toLocaleString('zh-CN', { dateStyle: 'medium', timeStyle: 'short' })}看到的数据</span>
                  </p>
                )}
                {current?.ready ? (
                  <Breakdown key={current.id} item={current} />
                ) : (
                  <Waiting
                    item={current}
                    url={candidate?.provenance.source_receipt}
                    title={title}
                    onRetry={() => current && void narralumeApi.analyzeReference(current.id).then(reload, fail)}
                    onStop={() => current?.job && void narralumeApi.cancelJob(current.job.id).then(reload, fail)}
                  />
                )}
                {!ids.length && candidate && (
                  <button type="button" data-testid="study" onClick={() => void prepare().catch(fail)} className={PILL}>
                    只拆开看看它怎么拍的
                  </button>
                )}
              </section>
            )}
            <section aria-label="写你的" className={`flex min-h-0 flex-col ${watching ? 'border-l border-[var(--border-subtle)] bg-[var(--surface)]' : 'mx-auto w-full max-w-[820px]'}`}>
              <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
                <div className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-4 focus-within:border-[var(--accent)]">
                  <label htmlFor="make-request" className="sr-only">
                    你想拍什么
                  </label>
                  <textarea id="make-request" data-testid="make-request" rows={4} value={request} onChange={(e) => setRequest(e.target.value)} placeholder={watching ? '照着它的路子，你想讲什么、卖什么？比如：我家的手冲咖啡壶，想让上班族觉得早上也能很从容' : '想讲什么、卖什么、想让看的人有什么感觉？'} className="w-full resize-none bg-transparent text-[14.5px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
                  <div className="flex flex-wrap gap-2">
                    {watching && (
                      <Choice label="做法" value={manner.name} wide>
                        {(close) =>
                          options.modes.map((m) => (
                            <Option key={m.id} on={m.id === mode} disabled={(m.needs ?? 1) > Math.max(1, ids.length)} hint={(m.needs ?? 1) > Math.max(1, ids.length) ? `要先在灵感里选 ${m.needs} 条` : m.hint} onClick={() => (setMode(m.id), close())}>
                              {m.name}
                            </Option>
                          ))
                        }
                      </Choice>
                    )}
                    <Choice label="给谁看" value={place.name}>
                      {(close) =>
                        options.markets.map((m) => (
                          <Option key={m.id} on={m.id === market} onClick={() => (setMarket(m.id), close())}>
                            {m.name}
                          </Option>
                        ))
                      }
                    </Choice>
                    <Choice label="画面" value={aspect}>
                      {(close) =>
                        aspects.map((a) => (
                          <Option key={a.id} on={a.id === aspect} onClick={() => (setAspect(a.id), close())}>
                            <span className="flex h-8 w-9 items-center justify-center">
                              <span className="rounded-[3px] border-2 border-[var(--muted)]" style={{ aspectRatio: `${a.width}/${a.height}`, [a.width >= a.height ? 'width' : 'height']: '30px' }} />
                            </span>
                            {a.id}
                          </Option>
                        ))
                      }
                    </Choice>
                    <Choice label="多长" value={seconds < 60 ? `${seconds} 秒` : `${seconds / 60} 分钟`}>
                      {(close) =>
                        LENGTHS.map((n) => (
                          <Option key={n} on={n === seconds} onClick={() => (setSeconds(n), close())}>
                            {n < 60 ? `${n} 秒` : `${n / 60} 分钟`}
                          </Option>
                        ))
                      }
                    </Choice>
                    <Choice label="写几个版本" value={`${quantity} 个`}>
                      {(close) =>
                        Array.from({ length: options.max_variants }, (_, i) => i + 1).map((n) => (
                          <Option key={n} on={n === quantity} onClick={() => (setQuantity(n), close())}>
                            {n} 个
                          </Option>
                        ))
                      }
                    </Choice>
                    {quantity > 1 && (
                      <Choice label="版本之间换" value={options.vary.filter((v) => vary.includes(v.id)).map((v) => v.name).join('、') || '由 AI 决定'}>
                        {() =>
                          options.vary.map((v) => (
                            <Option key={v.id} on={vary.includes(v.id)} onClick={() => setVary(toggle(vary, v.id))}>
                              {v.name}
                            </Option>
                          ))
                        }
                      </Choice>
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <button type="button" data-testid="make-elsewhere" disabled={busy || (ids.length > 0 && !ready)} title={ids.length > 0 && !ready ? '拆完才能拿去问' : undefined} onClick={() => void ask()} className="flex items-center gap-1.5 text-[12.5px] text-[var(--muted)] hover:text-[var(--text)] disabled:opacity-50">
                      <MessageSquareShare className="h-3.5 w-3.5" />
                      我自己找 AI 写
                    </button>
                    <button type="button" data-testid="make-write" disabled={busy || !(request.trim() || watching)} onClick={() => void write()} className={PRIMARY}>
                      {busy ? <Spin /> : <Sparkles className="h-4 w-4" />}
                      {draft ? '换一批' : '写出我的版本'}
                    </button>
                  </div>
                </div>

                {stage === 'queued' && (
                  <p role="status" className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]">
                    <Spin /> 要求记下了。参考片一拆完就开始写，不用守着。
                    <button type="button" onClick={() => setStage('idle')} className="text-[var(--accent)] underline underline-offset-2">
                      先不写
                    </button>
                  </p>
                )}
                {stage === 'writing' && (writing ? <NowWriting writing={writing} className="h-[46vh]" /> : <p className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]"><Spin /> 正在把参考片和你的要求交给 AI</p>)}
                {elsewhere && (
                  <section className="space-y-3 rounded-2xl border border-[var(--border)] p-4">
                    <h2 className="text-[14px] font-medium">复制下面的内容，发给你常用的 AI，再把它的完整回答贴回来</h2>
                    <AskElsewhere prompt={elsewhere} onAnswer={async (answer) => accept(await narralumeApi.writeVariants(recipe, { ...brief, answer }))} />
                  </section>
                )}
                {draft && (
                  <div className="space-y-4">
                    <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">{draft.summary}</p>
                    {draft.variants.map((v) => {
                      const on = draft.chosen.includes(v.variant_id);
                      return (
                        <article key={v.variant_id} data-testid="variant" className={`space-y-2.5 rounded-2xl border p-4 ${on ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)] opacity-70'}`}>
                          <div className="flex items-center gap-3">
                            <input value={v.title} onChange={(e) => change(v.variant_id, { title: e.target.value })} aria-label="名字" className="min-w-0 flex-1 bg-transparent text-[15.5px] font-semibold text-[var(--text)] focus:outline-none" />
                            <button type="button" role="checkbox" aria-checked={on} aria-label={`要做《${v.title}》`} onClick={() => setDraft({ ...draft, chosen: toggle(draft.chosen, v.variant_id) })} className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${on ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border)]'}`}>
                              {on && <Check className="h-3.5 w-3.5" />}
                            </button>
                          </div>
                          <p className="text-[13px] text-[var(--accent)]">{v.change}</p>
                          <textarea value={v.idea} onChange={(e) => change(v.variant_id, { idea: e.target.value })} aria-label="内容" className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--text)] focus:outline-none" style={{ fieldSizing: 'content', minHeight: '5lh' } as React.CSSProperties} />
                        </article>
                      );
                    })}
                  </div>
                )}
                {!draft && !busy && !elsewhere && <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">{options.originality.join('；')}。</p>}
              </div>
              {draft && (
                <footer className="flex items-center justify-between gap-4 border-t border-[var(--border-subtle)] px-6 py-3.5">
                  <span className="text-[12.5px] text-[var(--muted)]">每个版本开成一部单独的片子，排好分镜会先给你看。</span>
                  <button type="button" data-testid="make-start" disabled={busy || draft.chosen.length === 0} onClick={() => void start()} className={PRIMARY}>
                    {stage === 'starting' && <Spin />}
                    开做这 {draft.chosen.length} 条
                  </button>
                </footer>
              )}
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
