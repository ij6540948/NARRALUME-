import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, Clapperboard, MessageSquareShare, Play, RotateCcw, Sparkles, Square, Trash2, Volume2, WandSparkles } from 'lucide-react';

import { AskElsewhere } from '@/components/HandoffDialog';
import { NowWriting } from '@/components/LiveStage';
import { LoraTrainDialog } from '@/components/LoraKit';
import { StageKit } from '@/components/StageKit';
import { Waveform } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import type { CastItem, CastOptions, CastView, JobRecord } from '@/lib/types';
import { useWriting } from '@/lib/useActivity';
import { useStudioStore } from '@/store/useStudioStore';
import { Choice, Option, PILL, PRIMARY, Ring, Spin } from './ui';

const content = (id: string) => `/api/v1/assets/${id}/content`;
const viewOf = (j: JobRecord) => (j.params.cast as { view: string }).view;
const OFFLINE = (j: JobRecord) => j.state === 'WAITING_DEVICE';
const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[13.5px] text-[var(--text)] placeholder:text-[var(--muted-dim)]';

/** 正在画的一张：排队、画到多少、没画成都说清楚。 */
const Drawing: React.FC<{ job: JobRecord; ratio: string; onRetry: () => void }> = ({ job, ratio, onRetry }) => (
  <div style={{ aspectRatio: ratio.replace(':', ' / ') }} className="flex min-h-0 w-full flex-col items-center justify-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-raised)] p-3 text-center text-[12px] leading-snug text-[var(--muted)]">
    {job.state === 'failed' ? (
      <>
        <span className="line-clamp-4">没画成：{job.wait_reason}</span>
        <button type="button" onClick={onRetry} className={PILL}>
          <RotateCcw className="h-3.5 w-3.5" />
          再画一次
        </button>
      </>
    ) : (
      <>
        {!OFFLINE(job) && <Ring value={job.progress ? Math.round(job.progress * 100) : null} label="画到哪了" />}
        <span>{OFFLINE(job) ? '等电脑上线' : job.state === 'queued' ? '排队中' : '正在画'}</span>
      </>
    )}
  </div>
);

/** 请进片子：选一部，新加进去，或者顶替里面的某一个。 */
const Join: React.FC<{ item: CastItem }> = ({ item }) => {
  const { projects, setToast } = useStudioStore();
  const [chosen, setChosen] = useState('');
  const [open, setOpen] = useState(false);
  const { data } = useQuery({ queryKey: ['cast-join', chosen], queryFn: () => narralumeApi.getProject(chosen), enabled: Boolean(chosen) });
  const same = Object.entries(data?.script_data?.sheets ?? {}).filter(([, s]) => s.kind === item.kind);
  const join = async (name = '') => {
    try {
      const done = await narralumeApi.joinCast(chosen, item.id, name);
      setToast(`“${item.name}”进了《${data?.title}》${name && name !== item.name ? `，演${done.name}` : ''}`);
      setOpen(false);
      setChosen('');
    } catch (err) {
      setToast((err as Error).message);
    }
  };
  const row = 'block w-full truncate rounded-xl px-3 py-2 text-left hover:bg-[var(--surface-hover)]';
  return (
    <Popover.Root open={open} onOpenChange={(v) => (setOpen(v), setChosen(''))}>
      <Popover.Trigger data-testid="cast-join" disabled={!item.ready || !projects.length} className={PRIMARY}>
        <Clapperboard className="h-4 w-4" />
        {item.kind === 'character' ? '请来演' : '用到片子里'}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={10} className="z-[70] max-h-[360px] w-[280px] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 text-[13.5px] text-[var(--text)] shadow-2xl">
          {!data && <p className="px-3 py-2 text-[12.5px] text-[var(--muted)]">放进哪部片子</p>}
          {!data && projects.map((p) => <button key={p.id} type="button" onClick={() => setChosen(p.id)} className={row}>{p.title}</button>)}
          {data && same.length > 0 && <p className="px-3 py-2 text-[12.5px] text-[var(--muted)]">顶替《{data.title}》里的谁</p>}
          {data && same.map(([name]) => <button key={name} type="button" onClick={() => void join(name)} className={row}>{name}</button>)}
          {data && <button type="button" onClick={() => void join()} className={`${row} text-[var(--accent)]`}>作为新的加进去</button>}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};

/** 一个角色、场景或道具从一句话做到能上场的全过程。 */
export const CastStudio: React.FC<{ id: string; options: CastOptions; onClose: () => void }> = ({ id, options, onClose }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const key = ['cast-item', id];
  const { data: item, error } = useQuery({ queryKey: key, queryFn: () => narralumeApi.getCast(id) });
  const [busy, setBusy] = useState('');
  const [shown, setShown] = useState('');
  const [say, setSay] = useState('');
  const [voice, setVoice] = useState('');
  const [line, setLine] = useState(options.voice_line);
  const [redo, setRedo] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState('');
  const [looking, setLooking] = useState('');
  const [playing, setPlaying] = useState('');
  const [trainOpen, setTrainOpen] = useState(false);
  const [trainJobId, setTrainJobId] = useState('');
  const player = useRef<HTMLAudioElement>(null);
  const writing = useWriting(busy === 'design' ? id : '');

  // 画好一张、排到了、画到多少，主控一有变化就推过来
  useEffect(() => {
    const source = new EventSource(`/api/v1/events?project_id=${id}`);
    source.addEventListener('change', () => void cache.invalidateQueries({ queryKey: ['cast-item', id] }));
    return () => source.close();
  }, [cache, id]);

  const step = async (what: Parameters<typeof narralumeApi.castStep>[1], body: Record<string, unknown>): Promise<CastItem | undefined> => {
    setBusy(what);
    try {
      const next = await narralumeApi.castStep(id, what, body);
      cache.setQueryData(key, next);
      return next;
    } catch (err) {
      setToast((err as Error).message);
      return undefined;
    } finally {
      setBusy('');
    }
  };
  /** 设计好接着就画几张候选，不用再点一次。 */
  const design = async (body: Record<string, unknown> = {}) => {
    setRedo(null);
    setElsewhere('');
    const next = await step('design', body);
    const first = next?.views.find((v) => v.anchor);
    if (first) await step('draw', { view: first.view });
  };
  const started = useRef(false);
  useEffect(() => {
    if (!item || item.designed || started.current) return;
    started.current = true;
    void design();
  }, [item]);

  if (!item) return <Dialog.Root open onOpenChange={(v) => !v && onClose()}><Dialog.Portal><Dialog.Content aria-describedby={undefined} className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg)] text-[var(--text)]"><Dialog.Title className="sr-only">造型室</Dialog.Title>{error ? (error as Error).message : <Spin className="h-5 w-5" />}</Dialog.Content></Dialog.Portal></Dialog.Root>;

  const anchor = item.views.find((v) => v.anchor);
  const view = item.views.find((v) => v.view === shown) ?? anchor;
  const jobsOf = (v: CastView) => item.jobs.filter((j) => viewOf(j) === v.view);
  const voiceJobs = item.jobs.filter((j) => viewOf(j) === 'voice');
  const trainJobs = item.jobs.filter((j) => j.kind === 'lora.train');
  const castPhotoIds = Array.from(new Set(item.views.flatMap((v) => (v.current ? [v.current, ...v.all] : v.all))));
  const big = looking && view?.all.includes(looking) ? looking : view?.current;
  const outdated = item.views.filter((v) => v.stale.length && v.current);
  const choosing = Boolean(anchor && view === anchor && !anchor.current);
  const retry = (job: JobRecord) => void narralumeApi.retryJob(job.id).then(() => cache.invalidateQueries({ queryKey: key }), (err: Error) => setToast(err.message));
  const hear = (asset: string) => {
    if (playing === asset) return player.current!.pause();
    player.current!.src = content(asset);
    void player.current!.play();
    setPlaying(asset);
  };

  return (
    <Dialog.Root open onOpenChange={(v) => !v && onClose()}>
      <Dialog.Portal>
        <Dialog.Content data-testid="cast-studio" aria-describedby={undefined} className="fixed inset-0 z-50 flex flex-col overflow-hidden bg-[var(--bg)] text-[var(--text)]">
          <header className="flex h-[62px] shrink-0 items-center gap-4 border-b border-[var(--border-subtle)] px-6">
            <Dialog.Close className="flex items-center gap-2 text-[13.5px] text-[var(--muted)] hover:text-[var(--text)]">
              <ArrowLeft className="h-4 w-4" />
              回到造型室
            </Dialog.Close>
            <Dialog.Title className="sr-only">{item.name || '新的造型'}</Dialog.Title>
            <input key={item.name} defaultValue={item.name} aria-label="名字" placeholder="起个名字" onBlur={(e) => e.target.value.trim() && e.target.value !== item.name && void narralumeApi.editCast(id, { name: e.target.value.trim() }).then((next) => cache.setQueryData(key, next), (err: Error) => setToast(err.message))} className="w-[220px] rounded-lg bg-transparent px-2 py-1 text-[17px] font-semibold hover:bg-[var(--surface-hover)]" />
            <div className="ml-auto flex items-center gap-2.5">
              <button type="button" aria-label="从造型室拿掉" title="从造型室拿掉" onClick={() => window.confirm(`把“${item.name}”从造型室拿掉？已经用到片子里的不受影响。`) && void narralumeApi.deleteCast(id).then(onClose, (err: Error) => setToast(err.message))} className="p-2 text-[var(--muted)] hover:text-[var(--error)]">
                <Trash2 className="h-4 w-4" />
              </button>
              <Join item={item} />
            </div>
          </header>

          {!item.designed ? (
            <div className="mx-auto flex min-h-0 w-full max-w-[760px] flex-1 flex-col justify-center gap-5 overflow-y-auto px-6 py-8">
              <p className="text-[19px] font-medium leading-relaxed">{item.request.description}</p>
              {busy === 'design' ? (
                writing ? <NowWriting writing={writing} className="h-[48vh]" /> : <p className="flex items-center gap-2.5 text-[14px] text-[var(--muted)]"><Spin /> 正在琢磨长相、穿着和细节</p>
              ) : elsewhere ? (
                <AskElsewhere prompt={elsewhere} onAnswer={async (answer) => design({ answer })} />
              ) : (
                <div className="flex gap-3">
                  <button type="button" onClick={() => void design()} className={PRIMARY}>
                    <Sparkles className="h-4 w-4" />
                    再让 AI 设计一次
                  </button>
                  <button type="button" data-testid="cast-elsewhere" onClick={() => void narralumeApi.castPrompt(id).then((r) => setElsewhere(r.prompt), (err: Error) => setToast(err.message))} className={PILL}>
                    <MessageSquareShare className="h-4 w-4" />
                    我自己找 AI 设计
                  </button>
                </div>
              )}
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 overflow-y-auto lg:grid-cols-[minmax(0,1fr)_400px] lg:overflow-hidden">
              <section aria-label="样子" className="flex min-h-0 flex-col gap-4 px-6 py-5">
                {choosing && view ? (
                  <>
                    <h2 className="text-[16px] font-medium">{view.all.length ? '挑一张最像你想的，别的角度会照着它画' : jobsOf(view).some(OFFLINE) ? '样子已经设计好，等能画图的电脑上线就开始画，不用守着' : '正在画几个样子给你挑'}</h2>
                    <ul className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-4 overflow-y-auto xl:grid-cols-4">
                      {view.all.map((a, i) => (
                        <li key={a}>
                          <button type="button" data-testid="cast-candidate" disabled={Boolean(busy)} onClick={() => void step('pick', { view: view.view, asset_id: a })} aria-label={`就要第 ${i + 1} 张`} className="group relative block w-full overflow-hidden rounded-2xl border-2 border-transparent hover:border-[var(--accent)]">
                            <img src={content(a)} alt={`第 ${i + 1} 个样子`} className="w-full" />
                            <span className="absolute inset-x-0 bottom-0 flex items-center justify-center gap-1.5 bg-[var(--accent)] py-2 text-[13px] text-white opacity-0 group-hover:opacity-100 group-focus-visible:opacity-100">
                              <Check className="h-4 w-4" />
                              就要这张
                            </span>
                          </button>
                        </li>
                      ))}
                      {jobsOf(view).map((j) => (
                        <li key={j.id}>
                          <Drawing job={j} ratio={view.ratio} onRetry={() => retry(j)} />
                        </li>
                      ))}
                    </ul>
                    <button type="button" disabled={Boolean(busy)} onClick={() => void step('draw', { view: view.view })} className={`${PILL} self-start`}>
                      {busy === 'draw' ? <Spin className="h-3.5 w-3.5" /> : <RotateCcw className="h-3.5 w-3.5" />}
                      都不像，换一批
                    </button>
                  </>
                ) : (
                  view && (
                    <>
                      <div className="flex min-h-[320px] flex-1 items-center justify-center overflow-hidden rounded-2xl bg-[var(--surface)]">
                        {big ? <img src={content(big)} alt={`${item.name} ${view.label}`} className="max-h-full max-w-full object-contain" /> : jobsOf(view)[0] ? <div className="w-[260px]"><Drawing job={jobsOf(view)[0]} ratio={view.ratio} onRetry={() => retry(jobsOf(view)[0])} /></div> : (
                          <button type="button" disabled={Boolean(busy)} onClick={() => void step('draw', { view: view.view })} className={PRIMARY}>
                            <Sparkles className="h-4 w-4" />
                            画出“{view.label}”
                          </button>
                        )}
                      </div>
                      {view.all.length > 1 && (
                        <div className="flex items-center gap-2 overflow-x-auto" aria-label="画过的几版">
                          {view.all.map((a, i) => (
                            <button key={a} type="button" aria-label={`看第 ${i + 1} 版`} aria-pressed={big === a} onClick={() => setLooking(a)} className="shrink-0 overflow-hidden rounded-lg border-2 border-transparent aria-pressed:border-[var(--accent)]">
                              <img src={`/api/v1/assets/${a}/thumbnail`} alt="" className="h-14 w-11 object-cover object-top" />
                            </button>
                          ))}
                          {big !== view.current && view.view !== 'angles' && (
                            <button type="button" disabled={Boolean(busy)} onClick={() => void step('pick', { view: view.view, asset_id: big })} className={PILL}>
                              <Check className="h-3.5 w-3.5" />
                              换成这一版
                            </button>
                          )}
                        </div>
                      )}
                      {view.view !== 'angles' && big && (
                        <form
                          onSubmit={(e) => {
                            e.preventDefault();
                            void step('draw', { view: view.view, say, based_on: big }).then((ok) => ok && setSay(''));
                          }}
                          className="flex items-center gap-2 rounded-full border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-5 pr-1.5 focus-within:border-[var(--accent)]"
                        >
                          <WandSparkles className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                          <input data-testid="cast-say" value={say} onChange={(e) => setSay(e.target.value)} aria-label="哪里要改" placeholder={item.kind === 'character' ? '哪里要改？比如：头发剪短到耳朵，换成米色风衣' : '哪里要改？比如：再旧一点，换成夜里'} className="min-w-0 flex-1 bg-transparent text-[14px] placeholder:text-[var(--muted-dim)] focus:outline-none" />
                          <button type="submit" disabled={Boolean(busy) || !say.trim()} className={PRIMARY}>
                            {busy === 'draw' && <Spin />}
                            改
                          </button>
                        </form>
                      )}
                    </>
                  )
                )}
                {!choosing && (
                  <div className="flex gap-2">
                    <StageKit stage="image.edit" className={PILL} />
                    {item.kind === 'scene' && <StageKit stage="image.angles" className={PILL} />}
                  </div>
                )}
                <ul aria-label="各个角度" className="flex shrink-0 gap-3 overflow-x-auto pb-1">
                  {item.views.map((v) => {
                    const working = jobsOf(v).some((j) => j.state !== 'failed');
                    const pic = v.current ?? v.all.at(-1);
                    return (
                      <li key={v.view} className="w-[92px] shrink-0">
                        <button type="button" data-testid={`cast-view-${v.view}`} aria-pressed={view === v} onClick={() => (setShown(v.view), setLooking(''))} className="block w-full text-left">
                          <span className={`relative flex h-[104px] w-full items-center justify-center overflow-hidden rounded-xl border-2 bg-[var(--surface-raised)] ${view === v ? 'border-[var(--accent)]' : 'border-transparent'}`}>
                            {pic && <img src={`/api/v1/assets/${pic}/thumbnail`} alt="" className={`h-full w-full object-cover object-top ${v.stale.length ? 'opacity-45' : ''}`} />}
                            {working && <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white"><Spin /></span>}
                          </span>
                          <span className="mt-1.5 block truncate text-[12px] text-[var(--muted)]">{v.label.replace(/（.*?）/g, '')}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
                {outdated.length > 0 && (
                  <p role="status" className="flex flex-wrap items-center gap-3 text-[13px] text-[var(--warning)]">
                    样子换过了，{outdated.length} 张还是旧样子。
                    <button type="button" disabled={Boolean(busy)} onClick={() => void (async () => { for (const v of outdated) await step('draw', { view: v.view }); })()} className={PILL}>
                      照新样子重画
                    </button>
                  </p>
                )}
              </section>

              <aside className="min-h-0 space-y-7 border-l border-[var(--border-subtle)] bg-[var(--surface)] px-6 py-5 lg:overflow-y-auto">
                <section className="space-y-3">
                  <div className="flex items-center justify-between">
                    <h2 className="text-[15px] font-semibold">设定</h2>
                    <button type="button" onClick={() => setRedo(redo === null ? item.request.description : null)} className="text-[12.5px] text-[var(--accent)]">
                      {redo === null ? '重新设计' : '不改了'}
                    </button>
                  </div>
                  {redo !== null ? (
                    <div className="space-y-3">
                      <textarea rows={5} value={redo} onChange={(e) => setRedo(e.target.value)} aria-label="它是什么样的" className={FIELD} />
                      <div className="flex items-center justify-between">
                        <Choice label="画风" value={options.looks.find((l) => l.id === item.request.look)?.name ?? ''}>
                          {(close) => options.looks.map((l) => <Option key={l.id} on={l.id === item.request.look} onClick={() => (void design({ description: redo, look: l.id }), close())}>{l.name}</Option>)}
                        </Choice>
                        <button type="button" disabled={Boolean(busy) || !redo.trim()} onClick={() => void design({ description: redo })} className={PRIMARY}>
                          {busy === 'design' && <Spin />}
                          照这个重做
                        </button>
                      </div>
                    </div>
                  ) : busy === 'design' && writing ? (
                    <NowWriting writing={writing} className="h-[260px]" />
                  ) : (
                    <dl className="space-y-2.5 text-[13.5px] leading-relaxed">
                      {item.facts.map((f, i) => (
                        <div key={i} className="grid grid-cols-[64px_minmax(0,1fr)] gap-3">
                          <dt className="text-[var(--muted)]">{f.label}</dt>
                          <dd>
                            {f.text}
                            {f.guessed && <span className="ml-2 text-[12px] text-[var(--muted-dim)]">AI 补的</span>}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </section>

                {item.kind === 'character' && (
                  <section className="space-y-3">
                    <div className="flex items-center justify-between">
                      <h2 className="text-[15px] font-semibold">声音</h2>
                      <StageKit stage="audio.tts" className={PILL} />
                    </div>
                    {(item.voice.all ?? []).map((a, i) => (
                      <div key={a} className={`flex items-center gap-3 rounded-2xl border p-2.5 ${item.voice.current === a ? 'border-[var(--accent)]' : 'border-[var(--border-subtle)]'}`}>
                        <button type="button" aria-label={playing === a ? '停下' : `听第 ${i + 1} 个声音`} onClick={() => hear(a)} className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white">
                          {playing === a ? <Square className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-4 w-4" />}
                        </button>
                        <div className="h-9 min-w-0 flex-1">
                          <Waveform url={content(a)} color="#8295e8" label={`第 ${i + 1} 个声音`} />
                        </div>
                        {item.voice.current === a ? <span className="px-2 text-[12px] text-[var(--accent)]">在用</span> : <button type="button" onClick={() => void step('pick', { view: 'voice', asset_id: a })} className={PILL}>用这个</button>}
                      </div>
                    ))}
                    {voiceJobs.map((j) => (
                      <p key={j.id} className="flex items-center gap-2 text-[12.5px] text-[var(--muted)]">
                        {j.state !== 'failed' && <Spin className="h-3.5 w-3.5" />}
                        {j.wait_reason ?? '正在录'}
                        {j.state === 'failed' && <button type="button" onClick={() => retry(j)} className={PILL}>再录一次</button>}
                      </p>
                    ))}
                    <textarea rows={2} value={voice || (item.voice.say ?? '')} onChange={(e) => setVoice(e.target.value)} aria-label="声音是什么样的" placeholder="声音是什么样的？比如：三十岁男声，低沉，带点沙哑，说话慢" className={FIELD} />
                    <input value={line} onChange={(e) => setLine(e.target.value)} aria-label="让他说一句" className={FIELD} />
                    <button type="button" data-testid="cast-speak" disabled={Boolean(busy) || !(voice || item.voice.say)} onClick={() => void step('speak', { line, say: voice || item.voice.say })} className={PILL}>
                      <Volume2 className="h-4 w-4" />
                      说一句听听
                    </button>
                    <audio ref={player} hidden onPause={() => setPlaying('')} />
                  </section>
                )}

                {item.kind === 'character' && (
                  <section className="space-y-3 border-t border-[var(--border-subtle)] pt-5">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-[15px] font-semibold">人物专属模型</h2>
                      <button type="button" data-testid="cast-train-lora" onClick={() => { setTrainJobId(trainJobs[0]?.id ?? ''); setTrainOpen(true); }} className={PILL}>
                        <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                        训练人物专属模型
                      </button>
                    </div>
                    <p className="text-[12.5px] leading-relaxed text-[var(--muted)]">用这个角色的多角度定妆图训练专属人物权重，后续所有镜头都能稳定保持同一张脸与穿搭。</p>
                    {trainJobs.map((j) => (
                      <div key={j.id} className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
                        <span className="truncate">训练任务 {j.id.slice(0, 8)} · {j.state}{j.wait_reason ? `（${j.wait_reason}）` : ''}</span>
                        <button type="button" onClick={() => { setTrainJobId(j.id); setTrainOpen(true); }} className="shrink-0 text-[var(--accent)] hover:underline">查看进度</button>
                      </div>
                    ))}
                  </section>
                )}

                <section className="space-y-3">
                  <h2 className="text-[15px] font-semibold">标签</h2>
                  <input key={item.tags.join()} defaultValue={item.tags.join('、')} aria-label="标签" placeholder="用顿号隔开，比如：民国、女主" onBlur={(e) => e.target.value !== item.tags.join('、') && void narralumeApi.editCast(id, { tags: e.target.value.split(/[、，,\s]+/).filter(Boolean) }).then((next) => cache.setQueryData(key, next), (err: Error) => setToast(err.message))} className={FIELD} />
                </section>
              </aside>
            </div>
          )}
          <LoraTrainDialog
            open={trainOpen}
            onOpenChange={setTrainOpen}
            castId={item.id}
            defaultName={item.name}
            initialAssetIds={castPhotoIds}
            initialJobId={trainJobId}
            onDone={() => void cache.invalidateQueries({ queryKey: key })}
          />
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
