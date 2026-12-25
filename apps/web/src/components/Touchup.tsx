import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Slider from '@radix-ui/react-slider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Copy, Music, Plus, Sparkles, X } from 'lucide-react';
import { useDropzone } from 'react-dropzone';

import { Frame } from '@/components/Frame';
import { MediaVideoPlayer } from '@/components/ShotPlayer';
import { WordsCut } from '@/components/WordsCut';
import { Waveform, type WaveformHandle } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import type { TouchupResult, TouchupTool } from '@/lib/types';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { Choice, HoverVideo, Option, PILL, PRIMARY, Ring, Spin } from '@/pages/media/ui';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const FIELD = 'w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3.5 py-2.5 text-[14px] leading-relaxed text-[var(--text)] placeholder:text-[var(--muted-dim)]';
const kindOf = (mime: string) => mime.split('/')[0];

/** 挑一件配合用的素材：现成的里面点，或者从电脑里拖。 */
export const PickAsset: React.FC<{ kind: string; label: string; value: string; onPick: (id: string) => void }> = ({ kind, label, value, onPick }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const items = (useQuery({ queryKey: ['assets'], queryFn: () => narralumeApi.listAssets() }).data?.items ?? []).filter((a) => kindOf(a.mime) === kind).slice(0, 60);
  const drop = useDropzone({
    accept: { [`${kind}/*`]: [] },
    multiple: false,
    onDrop: ([file]) =>
      file &&
      void narralumeApi.uploadAssetFile(file, undefined, { rightsBasis: 'owned' }).then(
        async (a) => {
          await cache.invalidateQueries({ queryKey: ['assets'] });
          onPick(String(a.id));
        },
        (err: Error) => setToast(err.message),
      ),
  });
  return (
    <div className="space-y-2">
      <p className="text-[13.5px]">{label}</p>
      <ul className="flex max-h-[190px] flex-wrap gap-2 overflow-y-auto">
        <li>
          <button type="button" {...drop.getRootProps()} aria-label="从电脑里选" className={`flex h-[68px] w-[92px] items-center justify-center rounded-xl border border-dashed text-[var(--muted)] hover:border-[var(--accent)] ${drop.isDragActive ? 'border-[var(--accent)]' : 'border-[var(--border)]'}`}>
            <input {...drop.getInputProps()} />
            <Plus className="h-5 w-5" />
          </button>
        </li>
        {items.map((a) => (
          <li key={a.id}>
            <button type="button" title={a.original_name} aria-label={a.original_name} aria-pressed={value === a.id} onClick={() => onPick(a.id)} className="h-[68px] w-[92px] overflow-hidden rounded-xl border-2 border-transparent aria-pressed:border-[var(--accent)]">
              {kind === 'audio' ? (
                <span className="flex h-full flex-col items-center justify-center gap-1 bg-[var(--surface-raised)] px-1.5 text-[11px] text-[var(--muted)]">
                  <Music className="h-4 w-4" />
                  <span className="w-full truncate">{a.original_name}</span>
                </span>
              ) : (
                <img src={`/api/v1/assets/${a.id}/thumbnail`} alt="" loading="lazy" className="h-full w-full object-cover" />
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};

/** 处理出来的东西：图和片子直接看，字能读能复制。 */
const Result: React.FC<{ item: TouchupResult }> = ({ item }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const text = item.made.find((m) => m.text)?.text;
  const media = item.made.filter((m) => /^(image|video|audio)\//.test(m.mime));
  return (
    <li data-testid="touchup-result" className="space-y-2">
      <p className="flex items-center justify-between text-[13px] text-[var(--text)]">
        {item.name}
        {text && (
          <button type="button" onClick={() => void navigator.clipboard.writeText(text).then(() => setToast('复制好了'))} className="flex items-center gap-1 text-[12px] text-[var(--accent)]">
            <Copy className="h-3 w-3" />
            复制文字
          </button>
        )}
      </p>
      {item.state === 'failed' && <p className="text-[12.5px] text-[var(--warning)]">没做成：{item.wait_reason}</p>}
      {!JOB_ENDED.includes(item.state) && (
        <p className="flex items-center gap-2.5 text-[12.5px] text-[var(--muted)]">
          <Ring value={item.progress ? Math.round(item.progress * 100) : null} label={item.name} />
          {item.state === 'WAITING_DEVICE' ? '等能做这件事的电脑上线' : '正在做'}
        </p>
      )}
      {text && <pre className="max-h-[200px] overflow-y-auto whitespace-pre-wrap rounded-xl bg-[var(--bg)] p-3 font-sans text-[12.5px] leading-relaxed text-[var(--text)]">{text}</pre>}
      <div className="grid grid-cols-2 gap-2">
        {media.map((m) =>
          m.mime.startsWith('audio/') ? (
            <div key={m.id} className="col-span-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-2">
              <Waveform url={`/api/v1/assets/${m.id}/content`} color="#8295e8" label={m.name} height={36} />
            </div>
          ) : (
            <a key={m.id} href={`/api/v1/assets/${m.id}/content`} target="_blank" rel="noreferrer" title={m.name}>
              {m.mime.startsWith('video/') ? <HoverVideo assetId={m.id} className="aspect-video w-full rounded-xl" /> : <Frame src={`/api/v1/assets/${m.id}/content`} alt={m.name} className="aspect-video w-full rounded-xl object-contain" />}
            </a>
          ),
        )}
      </div>
    </li>
  );
};

/** 放片子里的一段：使用 requestAnimationFrame 帧级精停（告别 250ms timeupdate 漂移），并原生支持 WaveSurfer 音频选区播放。 */
export const usePart = (
  player: React.RefObject<HTMLMediaElement | null>,
  wave?: React.RefObject<WaveformHandle | null>,
) => {
  const until = useRef(Infinity);
  const raf = useRef<number | null>(null);

  const stopLoop = () => {
    if (raf.current !== null) {
      window.cancelAnimationFrame(raf.current);
      raf.current = null;
    }
  };

  useEffect(() => stopLoop, []);

  return {
    seek: (from: number, to: number) => {
      if (wave?.current) {
        wave.current.playRange(from, to);
        return;
      }
      const el = player.current;
      if (!el) return;
      stopLoop();
      until.current = to;
      el.currentTime = from;
      void el.play();
      const tick = () => {
        const cur = player.current;
        if (!cur || cur.paused || until.current === Infinity) {
          raf.current = null;
          return;
        }
        if (cur.currentTime >= until.current) {
          cur.pause();
          cur.currentTime = until.current;
          until.current = Infinity;
          raf.current = null;
          return;
        }
        raf.current = window.requestAnimationFrame(tick);
      };
      raf.current = window.requestAnimationFrame(tick);
    },
    stopAt: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      if (e.currentTarget.currentTime < until.current) return;
      stopLoop();
      e.currentTarget.pause();
      until.current = Infinity;
    },
    look: (at: number) => {
      stopLoop();
      until.current = Infinity;
      if (wave?.current) {
        wave.current.seekToTime(at);
        return;
      }
      if (!player.current) return;
      player.current.pause();
      player.current.currentTime = at;
    },
  };
};

/** 框住其中几秒：拖两头，左边的片子跟着停到那一帧。 */
export const PartPicker: React.FC<{ long: number; rule: { least: number; most: number }; value: [number, number]; onChange: (v: [number, number]) => void; onLook: (at: number) => void; onPlay: () => void }> = ({ long, rule, value, onChange, onLook, onPlay }) => (
  <div data-testid="part-picker" className="space-y-2.5">
    <div className="flex items-center justify-between text-[13px]">
      <span className="tabular-nums">
        第 {value[0].toFixed(1)} 秒到第 {value[1].toFixed(1)} 秒<span className="text-[var(--muted)]">，共 {(value[1] - value[0]).toFixed(1)} 秒</span>
      </span>
      <button type="button" onClick={onPlay} className={PILL}>
        看这一段
      </button>
    </div>
    <Slider.Root
      min={0}
      max={long}
      step={0.1}
      value={value}
      minStepsBetweenThumbs={rule.least * 10}
      onValueChange={([a, b]) => {
        const moved = a !== value[0] ? 0 : 1;
        const next: [number, number] = b - a <= rule.most ? [a, b] : moved ? [b - rule.most, b] : [a, a + rule.most];
        onChange(next);
        onLook(next[moved]);
      }}
      className="relative flex h-9 w-full touch-none select-none items-center"
    >
      <Slider.Track className="relative h-7 w-full overflow-hidden rounded-md bg-[var(--bg)]">
        <Slider.Range className="absolute h-full bg-[var(--accent-soft)]" />
      </Slider.Track>
      {['从这里开始', '到这里结束'].map((label) => (
        <Slider.Thumb key={label} aria-label={label} className="block h-9 w-2 cursor-ew-resize rounded-sm bg-[var(--accent)]" />
      ))}
    </Slider.Root>
  </div>
);

const Form: React.FC<{ tool: TouchupTool; long: number; part: [number, number]; onPartChange: (v: [number, number]) => void; onLook: (at: number) => void; onSeek: (from: number, to: number) => void; onBack: () => void; onStarted: () => void }> = ({ tool, long, part, onPartChange, onLook, onSeek, onBack, onStarted }) => {
  const { touching, setToast, watchRun } = useStudioStore();
  const aspects = usePlatformOptions().data?.aspects ?? [];
  const [text, setText] = useState(touching?.tool === tool.id ? (touching.text ?? '') : '');
  const [more, setMore] = useState('');
  const [other, setOther] = useState('');
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [ratio, setRatio] = useState('');
  const [seconds, setSeconds] = useState(tool.lengths?.[1] ?? 0);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const write = async () => {
    setWriting(true);
    await narralumeApi.writeScript(touching!.assets.map((a) => a.id), text).then((r) => setText(r.script), (err: Error) => setToast(err.message));
    setWriting(false);
  };
  const lacking = Boolean((tool.text && !tool.text.optional && !text.trim()) || (tool.more?.required && !more.trim()) || (tool.with && !other) || (tool.part && long < tool.part.least));
  const start = async () => {
    setBusy(true);
    try {
      await narralumeApi.touchUp({ id: tool.id, asset_ids: touching!.assets.map((a) => a.id), with_id: other, text, more, choices, ratio, seconds: seconds || null, part: tool.part ? part : null, project_id: touching!.projectId ?? '', shot_id: touching!.shotId ?? '' });
      if (touching!.projectId) void watchRun(touching!.projectId);
      onStarted();
    } catch (err) {
      setToast((err as Error).message);
    }
    setBusy(false);
  };
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        void start();
      }}
    >
      <button type="button" onClick={onBack} className="flex items-center gap-1.5 text-[13px] text-[var(--muted)] hover:text-[var(--text)]">
        <ArrowLeft className="h-4 w-4" />
        别的处理
      </button>
      <div>
        <h3 className="text-[18px] font-semibold">{tool.name}</h3>
        {tool.what && <p className="mt-1 text-[13.5px] text-[var(--muted)]">{tool.what}</p>}
      </div>
      {tool.part && long > 0 && <PartPicker long={long} rule={tool.part} value={part} onChange={onPartChange} onLook={onLook} onPlay={() => onSeek(...part)} />}
      {tool.with && <PickAsset kind={tool.with.kind} label={tool.with.name} value={other} onPick={setOther} />}
      {tool.text && <textarea autoFocus data-testid="touchup-text" rows={3} value={text} onChange={(e) => setText(e.target.value)} aria-label={tool.text.hint} placeholder={tool.text.hint} className={`${FIELD} resize-none`} />}
      {tool.text?.write && (
        <button type="button" data-testid="touchup-write" disabled={writing} onClick={() => void write()} className={PILL}>
          {writing ? <Spin /> : <Sparkles className="h-3.5 w-3.5" />}
          {text.trim() ? '照上面写的，让 AI 写成文案' : '让 AI 看着素材写'}
        </button>
      )}
      {tool.more && <input value={more} onChange={(e) => setMore(e.target.value)} aria-label={tool.more.hint} placeholder={tool.more.hint} className={FIELD} />}
      <div className="flex flex-wrap gap-2">
        {tool.choices?.map((c) => (
          <Choice key={c.id} label={c.name} value={c.items[choices[c.id] ?? 0].name}>
            {(close) => c.items.map((x, i) => <Option key={x.name} on={i === (choices[c.id] ?? 0)} onClick={() => (setChoices({ ...choices, [c.id]: i }), close())}>{x.name}</Option>)}
          </Choice>
        ))}
        {tool.ratio && (
          <Choice label="画幅" value={ratio || '和原来一样'}>
            {(close) => aspects.map((a) => <Option key={a.id} on={a.id === ratio} onClick={() => (setRatio(a.id), close())}>{a.id}</Option>)}
          </Choice>
        )}
        {tool.lengths && (
          <Choice label="多长" value={`${seconds} 秒`}>
            {(close) => tool.lengths!.map((s) => <Option key={s} on={s === seconds} onClick={() => (setSeconds(s), close())}>{s} 秒</Option>)}
          </Choice>
        )}
      </div>
      <div className="flex items-center justify-between gap-4">
        <p className="text-[12.5px] text-[var(--muted)]">
          {touching?.shotId ? '做好就是这个镜头的新一版，原来的留着。' : '做出来是新文件，原来的不动。'}
          {!tool.ready && '现在没有电脑做得了，先排着，上线或下好模型就自动开始。'}
        </p>
        <button type="submit" data-testid="touchup-go" disabled={busy || lacking} className={`${PRIMARY} shrink-0`}>
          {busy ? <Spin /> : <Sparkles className="h-4 w-4" />}
          开始
        </button>
      </div>
    </form>
  );
};

/** 对素材或镜头直接做的处理。左边是要处理的和做出来的，右边挑怎么处理。 */
export const Touchup: React.FC = () => {
  const { touching, setTouching } = useStudioStore();
  const cache = useQueryClient();
  const player = useRef<HTMLVideoElement>(null);
  const wave = useRef<WaveformHandle>(null);
  const { seek, stopAt, look } = usePart(player, wave);
  const [long, setLong] = useState(0);
  const [part, setPart] = useState<[number, number]>([0, 3]);
  const [tool, setTool] = useState<TouchupTool | null>(null);
  const groups = useQuery({ queryKey: ['touchup'], queryFn: narralumeApi.touchupOptions, enabled: Boolean(touching) }).data?.groups ?? [];
  const first = touching?.assets[0];
  useEffect(() => {
    if (touching?.tool) setTool(groups.flatMap((g) => g.items).find((t) => t.id === touching.tool) ?? null);
  }, [touching, groups.length]);
  useEffect(() => {
    if (long > 0) setPart([0, Math.min(long, tool?.part ? Math.max(tool.part.least, Math.min(3, tool.part.most)) : 3)]);
  }, [long, tool?.id]);
  const kinds = [...new Set(touching?.assets.map((a) => kindOf(a.mime)))];
  const results = useQuery({
    queryKey: ['touchup-results', first?.id],
    queryFn: () => narralumeApi.touchupResults(first!.id),
    enabled: Boolean(first),
    refetchInterval: (q) => (q.state.data?.items.some((j) => !JOB_ENDED.includes(j.state)) ? 3000 : false),
  }).data?.items;
  const started = () => {
    setTool(null);
    void cache.invalidateQueries({ queryKey: ['touchup-results'] });
  };
  const close = () => {
    setTouching(null);
    setTool(null);
    void cache.invalidateQueries({ queryKey: ['assets'] });
  };
  return (
    <Dialog.Root open={Boolean(touching)} onOpenChange={(v) => !v && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/65" />
        <Dialog.Content aria-describedby={undefined} data-testid="touchup" className="fixed left-1/2 top-1/2 z-[61] grid h-[min(780px,90vh)] w-[min(1080px,94vw)] -translate-x-1/2 -translate-y-1/2 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] overflow-hidden rounded-3xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-2xl">
          <div className="min-h-0 space-y-4 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--surface-raised)] p-5">
            <Dialog.Title className="truncate text-[15px] font-medium">{touching && (touching.assets.length > 1 ? `${touching.assets.length} 个素材一起处理` : touching.title)}</Dialog.Title>
            {first &&
              (kinds[0] === 'video' ? (
                <MediaVideoPlayer
                  videoRef={player}
                  src={`/api/v1/assets/${first.id}/content`}
                  ariaLabel={touching!.title}
                  onLoadedMetadata={(e) => setLong(Math.floor(e.currentTarget.duration * 10) / 10)}
                  onTimeUpdate={stopAt}
                  className="max-h-[320px] w-full rounded-2xl"
                />
              ) : kinds[0] === 'image' ? (
                <img src={`/api/v1/assets/${first.id}/content`} alt={touching!.title} className="max-h-[320px] w-full rounded-2xl bg-black/30 object-contain" />
              ) : (
                <div className="rounded-2xl bg-[var(--bg)] p-4">
                  <Waveform
                    waveRef={wave}
                    url={`/api/v1/assets/${first.id}/content`}
                    color="#8295e8"
                    label={touching!.title}
                    height={56}
                    showTimeline
                    region={tool?.part ? part : null}
                    regionBounds={tool?.part}
                    onRegionChange={setPart}
                    onReady={(dur) => setLong(Math.floor(dur * 10) / 10)}
                  />
                </div>
              ))}
            {Boolean(results?.length) && (
              <>
                <h3 className="text-[13px] text-[var(--muted)]">用它做过的</h3>
                <ul className="space-y-5">
                  {results!.map((r) => (
                    <Result key={r.id} item={r} />
                  ))}
                </ul>
              </>
            )}
          </div>
          <div className="relative min-h-0 overflow-y-auto p-6">
            <Dialog.Close aria-label="关闭" className="absolute right-5 top-5 rounded-full p-1.5 text-[var(--muted)] hover:bg-[var(--surface-raised)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </Dialog.Close>
            {tool?.words ? (
              <WordsCut key={tool.id} tool={tool} onBack={() => setTool(null)} onStarted={started} onSeek={seek} />
            ) : tool ? (
              <Form key={`${tool.id}${long}`} tool={tool} long={long} part={part} onPartChange={setPart} onLook={look} onSeek={seek} onBack={() => setTool(null)} onStarted={started} />
            ) : (
              <div className="space-y-6">
                {groups.map((g) => {
                  const fit = g.items.filter((t) => kinds.every((k) => t.takes.includes(k)) && !((t.words || t.part) && touching!.assets.length > 1));
                  return fit.length ? (
                    <section key={g.name}>
                      <h3 className="mb-2.5 text-[14.5px] font-semibold">{g.name}</h3>
                      <ul className="grid grid-cols-2 gap-2.5">
                        {fit.map((t) => (
                          <li key={t.id}>
                            <button type="button" data-testid={`tool-${t.id}`} onClick={() => setTool(t)} className="flex h-full w-full flex-col rounded-2xl border border-[var(--border-subtle)] px-4 py-3 text-left hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]">
                              <span className="block text-[14px]">{t.name}</span>
                              {t.what && <span className="mt-0.5 block text-[12.5px] leading-relaxed text-[var(--muted)]">{t.what}</span>}
                            </button>
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null;
                })}
              </div>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

