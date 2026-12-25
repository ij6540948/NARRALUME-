import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import * as Slider from '@radix-ui/react-slider';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Copy, Film, ImageIcon, Music, Plus, RefreshCw, Search, ShieldCheck, Sparkles, Upload, X } from 'lucide-react';
import { useDropzone } from 'react-dropzone';

import { Frame } from '@/components/Frame';
import { MediaVideoPlayer } from '@/components/ShotPlayer';
import { WordsCut } from '@/components/WordsCut';
import { Waveform, type WaveformHandle } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import type { AssetRecord, TouchupResult, TouchupTool } from '@/lib/types';
import { usePlatformOptions } from '@/lib/usePlatformOptions';
import { Choice, HoverVideo, Option, PILL, PRIMARY, Ring, Spin } from '@/pages/media/ui';
import { JOB_ENDED, useStudioStore } from '@/store/useStudioStore';

const FIELD =
  'studio-well w-full px-3.5 py-2.5 text-[13.5px] leading-[1.55] text-[var(--text)] placeholder:text-[var(--muted)] transition-colors focus:border-[var(--accent)] focus:outline-none';
const FILTER_CHIP =
  'inline-flex h-7 cursor-pointer items-center whitespace-nowrap rounded-md border border-transparent bg-[var(--surface-well)] px-2.5 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] aria-pressed:border-[var(--accent)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--text)]';
const kindOf = (mime: string) => mime.split('/')[0];
const KIND_LABEL: Record<string, string> = { video: '视频', image: '图片', audio: '音频' };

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
              <Waveform url={`/api/v1/assets/${m.id}/content`} label={m.name} height={36} />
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
  const [text, setText] = useState((touching?.tool === tool.id || touching?.focusTool === tool.id) ? (touching.text ?? '') : '');
  const [more, setMore] = useState('');
  const [other, setOther] = useState('');
  const [choices, setChoices] = useState<Record<string, number>>({});
  const [ratio, setRatio] = useState('');
  const [seconds, setSeconds] = useState(tool.lengths?.[1] ?? 0);
  const [busy, setBusy] = useState(false);
  const [writing, setWriting] = useState(false);
  const assetIds = touching?.assets.map((a) => a.id) ?? [];
  const write = async () => {
    if (!assetIds.length) return;
    setWriting(true);
    await narralumeApi.writeScript(assetIds, text).then((r) => setText(r.script), (err: Error) => setToast(err.message));
    setWriting(false);
  };
  const lacking = Boolean(!assetIds.length || (tool.text && !tool.text.optional && !text.trim()) || (tool.more?.required && !more.trim()) || (tool.with && !other) || (tool.part && long < tool.part.least));
  const start = async () => {
    if (!assetIds.length) return;
    setBusy(true);
    try {
      await narralumeApi.touchUp({ id: tool.id, asset_ids: assetIds, with_id: other, text, more, choices, ratio, seconds: seconds || null, part: tool.part ? part : null, project_id: touching!.projectId ?? '', shot_id: touching!.shotId ?? '' });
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

/** 无预选素材时的第 1 步选材面板：从素材库挑选或显式确认权属后上传，防止空 asset_ids 提交。 */
const EmptyAssetStep: React.FC<{ projectId?: string; pendingTool: TouchupTool | null; onPicked: (asset: AssetRecord) => void }> = ({ projectId, pendingTool, onPicked }) => {
  const setToast = useStudioStore((s) => s.setToast);
  const cache = useQueryClient();
  const allowedKinds = useMemo(() => (pendingTool?.takes.length ? pendingTool.takes : ['video', 'image', 'audio']), [pendingTool]);
  const [kindFilter, setKindFilter] = useState('all');
  const [scope, setScope] = useState<'project' | 'all'>(projectId ? 'project' : 'all');
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [uploading, setUploading] = useState(false);

  useEffect(() => {
    if (kindFilter !== 'all' && !allowedKinds.includes(kindFilter)) setKindFilter('all');
  }, [allowedKinds, kindFilter]);

  const allQuery = useQuery({ queryKey: ['assets'], queryFn: () => narralumeApi.listAssets() });
  const projQuery = useQuery({ queryKey: ['assets', projectId], queryFn: () => narralumeApi.listAssets(projectId), enabled: Boolean(projectId) });
  const projItems = useMemo(() => (projQuery.data?.items ?? []).filter((a) => allowedKinds.includes(kindOf(a.mime))), [projQuery.data?.items, allowedKinds]);
  const allItems = useMemo(() => (allQuery.data?.items ?? []).filter((a) => allowedKinds.includes(kindOf(a.mime))), [allQuery.data?.items, allowedKinds]);
  const effectiveScope = projectId && scope === 'project' && projItems.length > 0 ? 'project' : 'all';
  const items = useMemo(() => {
    const base = effectiveScope === 'project' ? projItems : allItems;
    return (kindFilter === 'all' ? base : base.filter((a) => kindOf(a.mime) === kindFilter)).slice(0, 60);
  }, [effectiveScope, projItems, allItems, kindFilter]);

  const drop = useDropzone({
    accept: Object.fromEntries(allowedKinds.map((k) => [`${k}/*`, [] as string[]])),
    multiple: false,
    disabled: !rightsConfirmed || uploading,
    onDrop: ([file]) => {
      if (!file || !rightsConfirmed) return;
      setUploading(true);
      void narralumeApi.uploadAssetFile(file, projectId || undefined, { rightsBasis: 'owned' })
        .then(async (a) => { await cache.invalidateQueries({ queryKey: ['assets'] }); onPicked(a); }, (err: Error) => setToast(err.message))
        .finally(() => setUploading(false));
    },
  });

  return (
    <div data-testid="touchup-empty-picker" className="space-y-4">
      <div>
        <p className="text-[13.5px] font-medium text-[var(--text)]">{pendingTool ? `第 1 步：为「${pendingTool.name}」选一件素材` : '第 1 步：先选一件要精修的素材'}</p>
        <p className="mt-1 text-[12px] leading-[1.5] text-[var(--muted)]">支持：{allowedKinds.map((k) => KIND_LABEL[k] ?? k).join(' / ')}。选好后自动进入对应工具，原素材不动。</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {projectId && projItems.length > 0 && (
          <>
            <button type="button" aria-pressed={effectiveScope === 'project'} onClick={() => setScope('project')} className={FILTER_CHIP}>本项目（{projItems.length}）</button>
            <button type="button" aria-pressed={effectiveScope === 'all'} onClick={() => setScope('all')} className={FILTER_CHIP}>全部素材</button>
          </>
        )}
        {allowedKinds.length > 1 && ['all', ...allowedKinds].map((k) => (
          <button key={k} type="button" aria-pressed={kindFilter === k} onClick={() => setKindFilter(k)} className={FILTER_CHIP}>{k === 'all' ? '全部类型' : (KIND_LABEL[k] ?? k)}</button>
        ))}
      </div>
      {items.length > 0 ? (
        <ul className="grid max-h-[270px] grid-cols-3 gap-2 overflow-y-auto pr-1">
          {items.map((a) => {
            const k = kindOf(a.mime);
            return (
              <li key={a.id}>
                <button type="button" data-testid={`touchup-pick-asset-${a.id}`} title={a.original_name} aria-label={`选择 ${a.original_name}`} onClick={() => onPicked(a)} className="flex w-full flex-col overflow-hidden rounded-xl border border-transparent bg-[var(--surface)] text-left transition-colors hover:border-[var(--accent)]">
                  <span className="relative flex aspect-video w-full items-center justify-center overflow-hidden bg-[var(--stage-bg)]">
                    {k === 'audio' ? <Music className="h-5 w-5 text-[var(--muted)]" aria-hidden="true" /> : <img src={`/api/v1/assets/${a.id}/thumbnail`} alt="" loading="lazy" className="h-full w-full object-cover" />}
                    <span className="absolute bottom-1 right-1 rounded bg-black/70 px-1.5 py-0.5 text-[10px] text-white">{KIND_LABEL[k] ?? k}</span>
                  </span>
                  <span className="truncate px-2 py-1.5 text-[11.5px] text-[var(--text)]">{a.original_name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="rounded-xl bg-[var(--surface)] px-4 py-6 text-center text-[12.5px] leading-[1.5] text-[var(--muted)]">素材库里暂无可用的{allowedKinds.map((k) => KIND_LABEL[k] ?? k).join('或')}，可在下方确认使用权后直接上传。</p>
      )}
      <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3.5">
        <label className="flex cursor-pointer items-start gap-2 text-[12px] leading-[1.45] text-[var(--text)]">
          <input type="checkbox" data-testid="touchup-upload-rights" checked={rightsConfirmed} onChange={(e) => setRightsConfirmed(e.target.checked)} className="mt-0.5 h-3.5 w-3.5 shrink-0 accent-[var(--accent)]" />
          <span><ShieldCheck className="mr-1 inline h-3.5 w-3.5 text-[var(--accent)]" aria-hidden="true" />我确认上传的本机文件为原创或已获合法使用授权</span>
        </label>
        <div {...drop.getRootProps()} aria-disabled={!rightsConfirmed || uploading} className={`flex items-center justify-center gap-2 rounded-xl border border-dashed px-3 py-2.5 text-[12.5px] transition-colors ${rightsConfirmed && !uploading ? 'cursor-pointer border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)]' : 'cursor-not-allowed border-[var(--border-subtle)] bg-[var(--surface)]/50 text-[var(--muted)] opacity-65'}`}>
          <input {...drop.getInputProps()} data-testid="touchup-empty-upload-input" />
          {uploading ? <Spin className="h-4 w-4" /> : <Upload className="h-4 w-4" aria-hidden="true" />}
          <span>{uploading ? '正在上传…' : rightsConfirmed ? '点击或拖入本机素材直接精修' : '勾选上方授权确认后可上传本机文件'}</span>
        </div>
      </div>
    </div>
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
  const [activeGroup, setActiveGroup] = useState('all');
  const [query, setQuery] = useState('');
  const optionsQuery = useQuery({ queryKey: ['touchup-options'], queryFn: narralumeApi.touchupOptions, enabled: Boolean(touching), staleTime: 60_000 });
  const groups = optionsQuery.data?.groups ?? [];
  const allTools = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const hasAssets = Boolean(touching && touching.assets.length > 0);
  const first = touching?.assets[0];
  const kinds = useMemo(() => [...new Set(touching?.assets.map((a) => kindOf(a.mime)) ?? [])], [touching?.assets]);
  const requestedToolId = touching?.tool || touching?.focusTool || '';
  const pendingTool = useMemo(() => (requestedToolId ? allTools.find((t) => t.id === requestedToolId) ?? null : null), [allTools, requestedToolId]);
  const fits = (t: TouchupTool) => hasAssets && kinds.every((k) => t.takes.includes(k)) && !((t.words || t.part) && (touching?.assets.length ?? 0) > 1);

  useEffect(() => {
    if (!touching) { setTool(null); setActiveGroup('all'); setQuery(''); return; }
    if (hasAssets && requestedToolId) {
      const matched = allTools.find((t) => t.id === requestedToolId) ?? null;
      setTool(matched && fits(matched) ? matched : null);
    } else if (!hasAssets) setTool(null);
  }, [touching, hasAssets, requestedToolId, groups.length]);

  useEffect(() => {
    if (!touching?.focusGroup || !groups.length) { setActiveGroup('all'); return; }
    const matched = groups.find((g) => g.name === touching.focusGroup || g.name.includes(touching.focusGroup!));
    setActiveGroup(matched && (hasAssets ? matched.items.some(fits) : matched.items.length > 0) ? matched.name : 'all');
  }, [touching?.focusGroup, hasAssets, groups.length, kinds.join(',')]);

  useEffect(() => {
    if (long > 0) setPart([0, Math.min(long, tool?.part ? Math.max(tool.part.least, Math.min(3, tool.part.most)) : 3)]);
  }, [long, tool?.id]);

  const results = useQuery({
    queryKey: ['touchup-results', first?.id],
    queryFn: () => narralumeApi.touchupResults(first!.id),
    enabled: Boolean(first),
    refetchInterval: (q) => (q.state.data?.items.some((j) => !JOB_ENDED.includes(j.state)) ? 3000 : false),
  }).data?.items;

  const clearTool = () => {
    setTool(null);
    if (touching && (touching.tool || touching.focusTool)) setTouching({ ...touching, tool: undefined, focusTool: undefined });
  };
  const started = () => { clearTool(); void cache.invalidateQueries({ queryKey: ['touchup-results'] }); };
  const close = () => { setTouching(null); setTool(null); setActiveGroup('all'); setQuery(''); void cache.invalidateQueries({ queryKey: ['assets'] }); };
  const onAssetPicked = (asset: AssetRecord) => {
    if (!touching) return;
    setLong(0);
    setTouching({ ...touching, title: asset.original_name || touching.title, assets: [{ id: asset.id, mime: asset.mime }] });
  };

  const qLower = query.trim().toLowerCase();
  const visibleGroups = useMemo(
    () => groups.map((g) => {
      const compatible = hasAssets ? g.items.filter(fits) : g.items;
      const items = qLower ? compatible.filter((t) => t.name.toLowerCase().includes(qLower) || (t.what || '').toLowerCase().includes(qLower) || g.name.toLowerCase().includes(qLower)) : compatible;
      return { name: g.name, total: compatible.length, items };
    }).filter((g) => g.total > 0),
    [groups, hasAssets, kinds.join(','), touching?.assets.length, qLower],
  );
  const shownGroups = activeGroup === 'all' ? visibleGroups : visibleGroups.filter((g) => g.name === activeGroup);
  const totalCompatible = visibleGroups.reduce((n, g) => n + g.total, 0);
  const dialogTitle = touching ? (hasAssets ? (touching.assets.length > 1 ? `${touching.assets.length} 个素材一起处理` : touching.title) : pendingTool?.name || touching.title || 'AI 画面与声音精修') : '';

  return (
    <Dialog.Root open={Boolean(touching)} onOpenChange={(v) => !v && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/65 backdrop-blur-[2px]" />
        <Dialog.Content aria-describedby={undefined} data-testid="touchup" className="fixed left-1/2 top-1/2 z-[61] grid h-[min(790px,90vh)] w-[min(1100px,94vw)] -translate-x-1/2 -translate-y-1/2 grid-cols-[minmax(0,380px)_minmax(0,1fr)] overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <div className="min-h-0 space-y-4 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--surface-well)] p-5">
            <div className="flex items-center justify-between gap-2">
              <Dialog.Title className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.01em] text-[var(--text)]">{dialogTitle}</Dialog.Title>
              {hasAssets && !touching?.shotId && (
                <button type="button" data-testid="touchup-change-asset" onClick={() => { setTool(null); setLong(0); setTouching({ ...touching!, assets: [], focusTool: tool?.id || touching?.focusTool }); }} className="inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                  <RefreshCw className="h-3 w-3" aria-hidden="true" />换素材
                </button>
              )}
            </div>
            {!hasAssets && touching ? (
              <EmptyAssetStep projectId={touching.projectId} pendingTool={pendingTool} onPicked={onAssetPicked} />
            ) : first && (kinds[0] === 'video' ? (
              <div className="overflow-hidden rounded-xl bg-[var(--stage-bg)]">
                <MediaVideoPlayer videoRef={player} src={`/api/v1/assets/${first.id}/content`} ariaLabel={touching!.title} onLoadedMetadata={(e) => setLong(Math.floor(e.currentTarget.duration * 10) / 10)} onTimeUpdate={stopAt} className="max-h-[320px] w-full" />
              </div>
            ) : kinds[0] === 'image' ? (
              <img src={`/api/v1/assets/${first.id}/content`} alt={touching!.title} className="max-h-[320px] w-full rounded-xl bg-[var(--stage-bg)] object-contain" />
            ) : (
              <div className="rounded-xl bg-[var(--surface)] p-4">
                <Waveform waveRef={wave} url={`/api/v1/assets/${first.id}/content`} label={touching!.title} height={56} showTimeline region={tool?.part ? part : null} regionBounds={tool?.part} onRegionChange={setPart} onReady={(dur) => setLong(Math.floor(dur * 10) / 10)} />
              </div>
            ))}
            {hasAssets && Boolean(results?.length) && (
              <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                <h3 className="text-[12.5px] font-medium text-[var(--muted)]">用它做过的</h3>
                <ul className="divide-y divide-[var(--border-subtle)] [&>li]:py-3.5 [&>li:first-child]:pt-0">{results!.map((r) => <Result key={r.id} item={r} />)}</ul>
              </div>
            )}
          </div>
          <div className="relative flex min-h-0 flex-col bg-[var(--surface)]">
            {hasAssets && tool?.words ? (
              <div className="min-h-0 flex-1 overflow-y-auto p-6">
                <Dialog.Close aria-label="关闭" className="absolute right-5 top-5 rounded-lg p-1.5 text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
                <WordsCut key={tool.id} tool={tool} onBack={clearTool} onStarted={started} onSeek={seek} />
              </div>
            ) : hasAssets && tool ? (
              <div className="min-h-0 flex-1 overflow-y-auto p-6">
                <Dialog.Close aria-label="关闭" className="absolute right-5 top-5 rounded-lg p-1.5 text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
                <Form key={`${tool.id}${long}`} tool={tool} long={long} part={part} onPartChange={setPart} onLook={look} onSeek={seek} onBack={clearTool} onStarted={started} />
              </div>
            ) : (
              <>
                <div className="shrink-0 space-y-3 border-b border-[var(--border-subtle)] px-6 pb-3.5 pt-5">
                  <div className="flex items-start justify-between gap-4">
                    {!hasAssets ? (
                      <div data-testid="touchup-catalog-header" className="min-w-0 space-y-0.5">
                        <h3 className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--text)]">
                          {allTools.length > 0 ? `全部 ${allTools.length} 项 AI 精修能力一览` : 'AI 画面与声音精修能力一览'}
                        </h3>
                        <p className="text-[12.5px] leading-[1.45] text-[var(--muted)]">
                          先点选想实现的效果，或在左侧挑好素材后直接开始精修，原素材全程保留不动。
                        </p>
                      </div>
                    ) : (
                      <div className="min-w-0">
                        <h3 className="text-[15.5px] font-semibold tracking-[-0.01em] text-[var(--text)]">选择精修项目</h3>
                        <p className="mt-0.5 text-[12px] text-[var(--muted)]">已按当前素材类型筛出 {totalCompatible} 项可用能力，原素材保留不动。</p>
                      </div>
                    )}
                    <Dialog.Close aria-label="关闭" className="shrink-0 rounded-lg p-1.5 text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                      <X className="h-4 w-4" />
                    </Dialog.Close>
                  </div>

                  {visibleGroups.length > 0 && (
                    <div className="space-y-2.5">
                      <div className="relative">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted)]" aria-hidden="true" />
                        <input
                          value={query}
                          onChange={(e) => setQuery(e.target.value)}
                          aria-label="筛选精修项目"
                          placeholder={`在 ${totalCompatible} 项精修中按效果筛选…`}
                          className="studio-well h-9 w-full pl-9 pr-8 text-[13px] text-[var(--text)] placeholder:text-[var(--muted)] transition-colors focus:border-[var(--accent)] focus:outline-none"
                        />
                        {query && (
                          <button type="button" aria-label="清空筛选" onClick={() => setQuery('')} className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--muted)] hover:text-[var(--text)]">
                            <X className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button type="button" aria-pressed={activeGroup === 'all'} onClick={() => setActiveGroup('all')} className={FILTER_CHIP}>全部（{totalCompatible}）</button>
                        {visibleGroups.map((g) => (
                          <button key={g.name} type="button" aria-pressed={activeGroup === g.name} onClick={() => setActiveGroup(g.name)} className={FILTER_CHIP}>{g.name}（{g.total}）</button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>

                <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-5">
                  {!hasAssets && pendingTool && (
                    <div data-testid="touchup-pending-tool" className="space-y-2 rounded-xl border border-[var(--accent)] bg-[var(--accent-soft)] px-4 py-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[13px] font-semibold text-[var(--text)]">
                          已选目标效果：{pendingTool.name} — 在左侧挑好素材后立即打开
                        </p>
                        <button type="button" onClick={clearTool} className="shrink-0 rounded-md px-2 py-0.5 text-[11.5px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)]">
                          取消锁定
                        </button>
                      </div>
                      {pendingTool.what && <p className="text-[12px] leading-[1.45] text-[var(--muted)]">{pendingTool.what}</p>}
                      <div className="flex flex-wrap gap-1.5 text-[11.5px] text-[var(--text)]">
                        {pendingTool.takes.map((k) => (
                          <span key={k} className="inline-flex items-center gap-1 rounded-md bg-[var(--surface)] px-2 py-0.5">
                            {k === 'video' ? <Film className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" /> : k === 'image' ? <ImageIcon className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" /> : <Music className="h-3 w-3 text-[var(--accent)]" aria-hidden="true" />}
                            适用{KIND_LABEL[k] ?? k}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {shownGroups.map((g) => g.items.length ? (
                    <section key={g.name}>
                      <h3 className="mb-2 flex items-baseline justify-between gap-2 text-[13.5px] font-semibold text-[var(--text)]">
                        <span>{g.name}</span>
                        <span className="metric-num text-[11.5px] font-normal text-[var(--muted)]">{g.items.length} 项</span>
                      </h3>
                      <ul className="grid grid-cols-2 gap-2">
                        {g.items.map((t) => {
                          const isPending = !hasAssets && pendingTool?.id === t.id;
                          return (
                            <li key={t.id}>
                              <button
                                type="button"
                                data-testid={`tool-${t.id}`}
                                aria-pressed={isPending || undefined}
                                onClick={() => (hasAssets ? setTool(t) : touching && setTouching({ ...touching, title: t.name, focusTool: t.id }))}
                                className={`flex h-full w-full flex-col rounded-xl border px-3.5 py-2.5 text-left transition-colors ${
                                  isPending
                                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                                    : 'border-transparent bg-[var(--surface-well)] hover:border-[var(--border)] hover:bg-[var(--surface-raised)]'
                                }`}
                              >
                                <span className="flex items-center justify-between gap-2 text-[13.5px] font-medium text-[var(--text)]">
                                  <span className="truncate">{t.name}</span>
                                  {!hasAssets && (
                                    <span className={`shrink-0 text-[11px] ${isPending ? 'font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}>
                                      {isPending ? '已选目标' : t.takes.map((k) => KIND_LABEL[k] ?? k).join('/')}
                                    </span>
                                  )}
                                </span>
                                {t.what && <span className="mt-0.5 line-clamp-2 block text-[12px] leading-[1.45] text-[var(--muted)]">{t.what}</span>}
                              </button>
                            </li>
                          );
                        })}
                      </ul>
                    </section>
                  ) : null)}
                  {qLower && shownGroups.every((g) => g.items.length === 0) && (
                    <p className="py-10 text-center text-[13px] text-[var(--muted)]">没有匹配「{query.trim()}」的精修项目，换个关键词试试。</p>
                  )}
                  {!qLower && visibleGroups.length === 0 && (
                    <p className="flex items-center justify-center gap-2 py-12 text-center text-[13px] text-[var(--muted)]">
                      {optionsQuery.isLoading ? <><Spin className="h-4 w-4" />正在加载可用精修项目…</> : '连接主控后将加载全部画面与声音特种精修项目。'}
                    </p>
                  )}
                </div>
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};

