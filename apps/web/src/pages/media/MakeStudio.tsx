import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, ExternalLink, MessageSquareShare, RotateCcw, Sparkles, Square, Undo2, WandSparkles, X } from 'lucide-react';

import { AskElsewhere } from '@/components/HandoffDialog';
import { StageKit } from '@/components/StageKit';
import { NowWriting } from '@/components/LiveStage';
import { Mic } from '@/components/Voice';
import { narralumeApi } from '@/lib/api';
import { useWriting } from '@/lib/useActivity';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';
import type { BatchCost, ReferenceVideo, Variant, ViralOptions } from '@/lib/types';
import { Breakdown } from './Breakdown';
import { growth, type StudioSeed } from './Radar';
import { Script } from './Script';
import { Choice, compact, Option, PILL, PRIMARY, Ring, Spin } from './ui';

const LENGTHS = [15, 30, 60, 90, 180, 300];
const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
const youtubeId = (url?: string | null) => url?.match(/(?:v=|youtu\.be\/|shorts\/)([\w-]{11})/)?.[1];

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

/** 审稿人对这一版的意见：先看总分和最弱的一处，想细看再展开。 */
const Verdict: React.FC<{ variant: Variant; picked: string; busy: boolean; onImprove: () => void }> = ({ variant, picked, busy, onImprove }) => {
  const j = variant.judge!;
  return (
    <div data-testid="verdict" className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3 text-[13.5px] leading-relaxed text-[var(--text)]">
      <p className="flex items-baseline gap-3">
        <strong className="text-[20px] font-semibold">{j.total}</strong>
        <span className="text-[13px] text-[var(--muted)]">满分 5 分{picked && `。审稿人会先拍这个：${picked}`}</span>
      </p>
      <p>
        <span className="text-[var(--muted)]">最弱的地方：</span>
        {j.weakest}
      </p>
      <p>
        <span className="text-[var(--muted)]">怎么改：</span>
        {j.fix}
      </p>
      {j.close && (
        <p className="text-[var(--warning)]">和参考片撞了：{j.close}</p>
      )}
      <details>
        <summary className="cursor-pointer text-[13px] text-[var(--muted)]">每一项的分数</summary>
        <table className="mt-2 w-full text-left text-[13px]">
          <tbody>
            {j.scores.map((s) => (
              <tr key={s.item} className="border-t border-[var(--border-subtle)] align-baseline">
                <th scope="row" className="w-[34%] py-1.5 pr-3 font-normal text-[var(--muted)]">{s.item}</th>
                <td className={`w-8 py-1.5 font-semibold ${s.score < 3 ? 'text-[var(--warning)]' : ''}`}>{s.score}</td>
                <td className="py-1.5">{s.why}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-[13px]"><span className="text-[var(--muted)]">最值得留的：</span>{j.best}</p>
      </details>
      <button type="button" data-testid="improve" disabled={busy} onClick={onImprove} className={PILL}>
        <WandSparkles className="h-3.5 w-3.5" />
        照这个意见改
      </button>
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
  const [revision, setRevision] = useState(1);
  const [stage, setStage] = useState<'idle' | 'queued' | 'studying' | 'writing' | 'judging' | 'improving' | 'scripting' | 'starting'>('idle');
  const [elsewhere, setElsewhere] = useState('');
  const [draft, setDraft] = useState<{ id: string; summary: string; variants: Variant[]; chosen: string[]; pick?: string | null; pickWhy?: string } | null>(null);
  const [reading, setReading] = useState('');
  const [plan, setPlan] = useState<{ id: string; cost: BatchCost } | null>(null);
  const [script, setScript] = useState<{ draft: string; prompt: string } | null>(null);
  const writing = useWriting(stage === 'studying' ? reading : ['writing', 'judging', 'improving', 'scripting'].includes(stage) ? recipe : '');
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
    setPlan(null);
    setScript(null);
    setRevision(1);
    setDraft({ id: res.adaptation_id, summary: res.summary, variants: res.alternatives, chosen: res.alternatives.map((v) => v.variant_id) });
    setElsewhere('');
    setStage('idle');
  };
  /** 另找一次 AI 当审稿人。没审成不耽误用稿子。 */
  const judge = async (id: string, variants: Variant[]) => {
    setStage('judging');
    try {
      const res = await narralumeApi.judgeVariants(id, variants);
      setDraft((d) => d && { ...d, variants: res.alternatives, pick: res.pick, pickWhy: res.pick_why });
      setStage('idle');
    } catch (err) {
      fail(err);
    }
  };
  const improve = async (variantId: string) => {
    setStage('improving');
    setPlan(null);
    try {
      const res = await narralumeApi.improveVariant(draft!.id, draft!.variants, variantId);
      setDraft((d) => d && { ...d, variants: res.alternatives });
      setStage('idle');
    } catch (err) {
      fail(err);
    }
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
    void (async () => {
      try {
        for (const r of refs.filter((x) => !x.studied)) {
          setReading(r.id);
          setStage('studying');
          await narralumeApi.studyScript(r.id);
          await reload();
        }
        setStage('writing');
        const id = await narralumeApi.createRecipe(ids);
        setRecipe(id);
        const written = await narralumeApi.writeVariants(id, brief);
        accept(written);
        await judge(written.adaptation_id, written.alternatives);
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
  /** 勾好、改好的版本先定稿，再说怎么做。 */
  const settle = async () => {
    const done = await narralumeApi.settleVariants(draft!.id, revision, draft!.variants.filter((v) => draft!.chosen.includes(v.variant_id)));
    setRevision(done.revision);
    return done.draft;
  };
  const planned = (res: { plan_id: string; cost_estimate: BatchCost }) => {
    setPlan({ id: res.plan_id, cost: res.cost_estimate });
    setScript(null);
    setStage('idle');
  };
  /** 写成一套稿子，共用的镜头只做一次；写完先把要做多少摆出来。 */
  const together = async (elsewhereToo = false) => {
    setStage(elsewhereToo ? 'starting' : 'scripting');
    setPlan(null);
    try {
      const id = await settle();
      const res = await narralumeApi.planVariants(id, { together: true, handoff: elsewhereToo });
      if (!elsewhereToo) return planned(res);
      setScript({ draft: id, prompt: res.prompt! });
      setStage('idle');
    } catch (err) {
      fail(err);
    }
  };
  const start = async (planId?: string) => {
    setStage('starting');
    try {
      await narralumeApi.startBatch(planId ?? (await narralumeApi.planVariants(await settle())).plan_id);
      await bootstrap();
      onStarted();
    } catch (err) {
      fail(err);
    }
  };
  const change = (id: string, patch: Partial<Variant>) => (setPlan(null), setDraft((d) => d && { ...d, variants: d.variants.map((v) => (v.variant_id === id ? { ...v, ...patch, ...('idea' in patch && !patch.judge ? { judge: undefined } : {}) } : v)) }));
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
                {current?.text ? (
                  <Script key={current.id} item={current} />
                ) : current?.ready ? (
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
                <div data-speak className="space-y-3 rounded-2xl border border-[var(--border)] bg-[var(--bg)] p-4 focus-within:border-[var(--accent)]">
                  <label htmlFor="make-request" className="sr-only">
                    你想拍什么
                  </label>
                  <textarea id="make-request" data-testid="make-request" rows={4} value={request} onChange={(e) => setRequest(e.target.value)} placeholder={watching ? '照着它的路子，你想讲什么、卖什么？比如：我家的手冲咖啡壶，想让上班族觉得早上也能很从容' : '想讲什么、卖什么、想让看的人有什么感觉？'} className="w-full resize-none bg-transparent text-[14.5px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)] focus:outline-none" />
                  <div className="flex flex-wrap gap-2">
                    <Mic />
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
                  <div className="flex">
                    <StageKit stage="adapt" name="写稿" className={PILL} />
                    <StageKit stage="judge" name="审稿" className={`${PILL} ml-2`} />
                    <StageKit stage="improve" name="改稿" className={`${PILL} ml-2`} />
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
                {['studying', 'writing', 'judging', 'improving'].includes(stage) && (
                  <div data-testid="writing-now" className="space-y-3">
                    <p role="status" className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]">
                      <Spin />
                      {{ studying: '先把参考片的剧本拆透，再动笔', writing: '拆透了，正在写你的版本', judging: '写好了，换一个没参与写的来审稿打分。稿子已经能看能改', improving: '正在照意见改，原稿会留着' }[stage as 'studying' | 'writing' | 'judging' | 'improving']}
                      <button type="button" onClick={() => void narralumeApi.stopWriting(stage === 'studying' ? reading : recipe)} className={`${PILL} ml-auto`}>
                        <Square className="h-3.5 w-3.5" />
                        停下
                      </button>
                    </p>
                    {writing && <NowWriting writing={writing} className={stage === 'judging' ? 'h-[22vh]' : 'h-[46vh]'} />}
                  </div>
                )}
                {elsewhere && (
                  <section className="space-y-3 rounded-2xl border border-[var(--border)] p-4">
                    <h2 className="text-[14px] font-medium">复制下面的内容，发给你常用的 AI，再把它的完整回答贴回来</h2>
                    <AskElsewhere prompt={elsewhere} onAnswer={async (answer) => accept(await narralumeApi.writeVariants(recipe, { ...brief, answer }))} />
                  </section>
                )}
                {draft && (
                  <div className="space-y-4">
                    <p className="text-[13.5px] leading-relaxed text-[var(--muted)]">{draft.summary}</p>
                    {draft.variants.some((v) => !v.judge) && (
                      <button type="button" data-testid="judge" disabled={busy} onClick={() => void judge(draft.id, draft.variants)} className={PILL}>
                        <Check className="h-3.5 w-3.5" />
                        {draft.variants.some((v) => v.judge) ? '改过了，再审一遍' : '找人审稿打分'}
                      </button>
                    )}
                    {draft.variants.some((v) => v.judge) && <p className="text-[12.5px] text-[var(--muted)]">分数是审稿意见，不是播放量预测。发布后把真实数据填回来，下次审稿会对照着看。</p>}
                    {draft.variants.map((v) => {
                      const on = draft.chosen.includes(v.variant_id);
                      return (
                        <article key={v.variant_id} data-testid="variant" className={`space-y-2.5 rounded-2xl border p-4 ${on ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)] opacity-70'}`}>
                          <div className="flex items-center gap-3">
                            <input value={v.title} onChange={(e) => change(v.variant_id, { title: e.target.value })} aria-label="名字" className="min-w-0 flex-1 bg-transparent text-[15.5px] font-semibold text-[var(--text)] focus:outline-none" />
                            <button type="button" role="checkbox" aria-checked={on} aria-label={`要做《${v.title}》`} onClick={() => (setPlan(null), setDraft({ ...draft, chosen: toggle(draft.chosen, v.variant_id) }))} className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full border ${on ? 'border-[var(--accent)] bg-[var(--accent)] text-white' : 'border-[var(--border)]'}`}>
                              {on && <Check className="h-3.5 w-3.5" />}
                            </button>
                          </div>
                          <p className="text-[13px] text-[var(--accent)]">{v.change}</p>
                          <textarea value={v.idea} onChange={(e) => change(v.variant_id, { idea: e.target.value })} aria-label="内容" className="w-full resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--text)] focus:outline-none" style={{ fieldSizing: 'content', minHeight: '2lh' } as React.CSSProperties} />
                          {v.before && (
                            <p className="flex items-baseline justify-between gap-3 text-[13px] text-[var(--muted)]">
                              <span>这次改了：{v.changed}</span>
                              <button type="button" disabled={busy} onClick={() => change(v.variant_id, { ...v.before!, before: undefined, changed: undefined })} className="flex shrink-0 items-center gap-1 text-[var(--accent)]">
                                <Undo2 className="h-3.5 w-3.5" />
                                换回原稿
                              </button>
                            </p>
                          )}
                          {v.judge && <Verdict variant={v} picked={draft.pick === v.variant_id ? (draft.pickWhy ?? '') : ''} busy={busy} onImprove={() => void improve(v.variant_id)} />}
                        </article>
                      );
                    })}
                  </div>
                )}
                {stage === 'scripting' && (writing ? <NowWriting writing={writing} className="h-[46vh]" /> : <p role="status" className="flex items-center gap-2.5 text-[13.5px] text-[var(--muted)]"><Spin /> 正在把这几个版本写成一套稿子，写完会先检查一遍</p>)}
                {script && (
                  <section className="space-y-3 rounded-2xl border border-[var(--border)] p-4">
                    <h2 className="text-[14px] font-medium">复制下面的内容，发给你常用的 AI，再把它的完整回答贴回来</h2>
                    <AskElsewhere prompt={script.prompt} onAnswer={async (answer) => planned(await narralumeApi.planVariants(script.draft, { together: true, answer }))} />
                  </section>
                )}
                {plan && (
                  <section data-testid="batch-plan" className="space-y-3 rounded-2xl border border-[var(--accent)] p-4">
                    <h2 className="text-[15px] font-semibold">稿子写好了，也检查过了</h2>
                    <p className="text-[13.5px] leading-relaxed">
                      {plan.cost.variant_count} 个版本一共要做 {plan.cost.requests} 件：{Object.entries(plan.cost.kinds).map(([name, n]) => `${name} ${n}`).join('，')}。镜头合计 {plan.cost.video_seconds} 秒。
                    </p>
                    {plan.cost.shared > 0 && <p className="text-[13.5px] leading-relaxed text-[var(--success)]">有 {plan.cost.shared} 件是几个版本共用的，只做一次，少拍 {plan.cost.video_seconds_without_sharing - plan.cost.video_seconds} 秒。</p>}
                    {plan.cost.over && <p className="text-[13.5px] leading-relaxed text-[var(--error)]">超过了一批的上限（镜头 {plan.cost.limits.video_seconds} 秒、{plan.cost.limits.requests} 件），少选几个版本，或者把片子改短一点。</p>}
                  </section>
                )}
                {!draft && !busy && !elsewhere && <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">{options.originality.join('；')}。</p>}
              </div>
              {draft && (
                <footer className="flex flex-wrap items-center justify-end gap-2.5 border-t border-[var(--border-subtle)] px-6 py-3.5">
                  {plan ? (
                    <button type="button" data-testid="batch-start" disabled={busy || plan.cost.over} onClick={() => void start(plan.id)} className={PRIMARY}>
                      {stage === 'starting' && <Spin />}
                      开做这 {plan.cost.variant_count} 条
                    </button>
                  ) : (
                    <>
                      <button type="button" disabled={busy || !draft.chosen.length} onClick={() => void together(true)} className="mr-auto text-[12.5px] text-[var(--muted)] underline underline-offset-2 hover:text-[var(--text)] disabled:opacity-50">
                        稿子拿去别的 AI 写
                      </button>
                      <button type="button" data-testid="make-start" title="每个版本开成一部单独的片子，排好分镜会先给你看" disabled={busy || !draft.chosen.length} onClick={() => void start()} className={PILL}>
                        {stage === 'starting' && <Spin />}
                        每条单独精做
                      </button>
                      <button type="button" data-testid="make-together" title="几个版本共用的镜头只做一次，开做前先告诉你要做多少" disabled={busy || !draft.chosen.length} onClick={() => void together()} className={PRIMARY}>
                        {stage === 'scripting' && <Spin />}
                        一起批量做这 {draft.chosen.length} 条
                      </button>
                    </>
                  )}
                </footer>
              )}
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
