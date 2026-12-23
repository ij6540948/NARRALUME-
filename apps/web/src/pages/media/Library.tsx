import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, FilePlus2, FolderInput, Play, ScanSearch, Search, Upload, WandSparkles, X } from 'lucide-react';
import { useDropzone } from 'react-dropzone';
import { useNavigate } from 'react-router-dom';
import Lightbox from 'yet-another-react-lightbox';
import Counter from 'yet-another-react-lightbox/plugins/counter';
import Download from 'yet-another-react-lightbox/plugins/download';
import Fullscreen from 'yet-another-react-lightbox/plugins/fullscreen';
import Thumbnails from 'yet-another-react-lightbox/plugins/thumbnails';
import Video from 'yet-another-react-lightbox/plugins/video';
import Zoom from 'yet-another-react-lightbox/plugins/zoom';
import 'yet-another-react-lightbox/styles.css';
import 'yet-another-react-lightbox/plugins/counter.css';
import 'yet-another-react-lightbox/plugins/thumbnails.css';

import { Waveform } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import type { AssetRecord } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { clock, HoverVideo, PILL, PRIMARY, Spin } from './ui';

const KINDS = [
  ['', '全部'],
  ['video/', '视频'],
  ['image/', '图片'],
  ['audio/', '声音'],
] as const;
const content = (a: AssetRecord) => `/api/v1/assets/${a.id}/content`;
const isKind = (a: AssetRecord, kind: string) => a.mime.startsWith(kind);
const GAP = 16;

/** 一段声音：真波形，点一下就听。 */
const Sound: React.FC<{ asset: AssetRecord }> = ({ asset }) => {
  const player = useRef<HTMLAudioElement>(null);
  const [on, setOn] = useState(false);
  return (
    <div className="flex h-24 items-center gap-3 bg-[var(--surface-raised)] px-3.5">
      <button
        type="button"
        aria-label={`${on ? '停下' : '听'} ${asset.original_name}`}
        onClick={(e) => {
          e.stopPropagation();
          if (on) player.current!.pause();
          else void player.current!.play();
        }}
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-[var(--accent)] text-white"
      >
        {on ? <span className="h-3 w-3 rounded-[2px] bg-white" /> : <Play className="ml-0.5 h-4 w-4" />}
      </button>
      <div className="h-12 min-w-0 flex-1">
        <Waveform url={content(asset)} color="#8295e8" label={asset.original_name} />
      </div>
      <audio ref={player} src={content(asset)} preload="none" onPlay={() => setOn(true)} onPause={() => setOn(false)} />
    </div>
  );
};

/** 我的素材：自己传的、生成出来的都在一面墙上，拖进来就上传，选几个就能放进片子或另开一部。 */
export const Library: React.FC<{ find?: string; onStudy: (referenceId: string) => void }> = ({ find = '', onStudy }) => {
  const { projects, setToast, createProjectFromPrompt } = useStudioStore();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const { data, error, isLoading } = useQuery({ queryKey: ['assets'], queryFn: () => narralumeApi.listAssets() });
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState(find);
  const [chosen, setChosen] = useState<string[]>([]);
  const [viewing, setViewing] = useState(-1);
  const [at, setAt] = useState(0);
  const [sending, setSending] = useState<{ done: number; all: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const all = useMemo(() => (data?.items ?? []).filter((a) => !/^(library$|cast-)/.test(a.project_id ?? '') && /^(video|image|audio)\//.test(a.mime)), [data]);
  const shown = useMemo(() => all.filter((a) => isKind(a, kind) && a.original_name.toLowerCase().includes(query.trim().toLowerCase())), [all, kind, query]);
  const pictures = useMemo(() => shown.filter((a) => !isKind(a, 'audio/')), [shown]);
  const picked = all.filter((a) => chosen.includes(a.id));
  const toggle = (id: string) => setChosen((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]));

  const attempt = async (what: string, action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (err) {
      setToast(`${what}没有成功：${(err as Error).message}`);
    } finally {
      setBusy(false);
    }
  };
  const upload = async (files: File[]) => {
    const failed: string[] = [];
    for (const [i, file] of files.entries()) {
      setSending({ done: i, all: files.length });
      await narralumeApi.uploadAssetFile(file).catch((err: Error) => failed.push(`${file.name}（${err.message}）`));
      await cache.invalidateQueries({ queryKey: ['assets'] });
    }
    setSending(null);
    setToast(failed.length ? `没有传上去：${failed.join('、')}` : `${files.length} 个素材传好了`);
  };
  const drop = useDropzone({ onDrop: (files) => void upload(files), accept: { 'video/*': [], 'image/*': [], 'audio/*': [] }, noClick: true, noKeyboard: true, onDropRejected: (r) => setToast(`这些不是视频、图片或声音：${r.map((x) => x.file.name).join('、')}`) });

  // 瀑布墙：每列各自往下排，只画看得见的
  const wall = useRef<HTMLUListElement>(null);
  const [box, setBox] = useState({ width: 0, top: 0 });
  useLayoutEffect(() => {
    const el = wall.current!;
    const measure = () => setBox({ width: el.clientWidth, top: el.offsetTop });
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const lanes = Math.max(2, Math.floor((box.width + GAP) / 250));
  const width = (box.width - GAP * (lanes - 1)) / lanes;
  const virtual = useVirtualizer({
    count: shown.length,
    lanes,
    gap: GAP,
    overscan: 8,
    scrollMargin: box.top,
    getScrollElement: () => wall.current?.closest('main') ?? null,
    getItemKey: (i) => shown[i].id,
    estimateSize: (i) => {
      const v = shown[i].media_info.video;
      return (v ? (width * v.height) / v.width : isKind(shown[i], 'audio/') ? 96 : width * 0.66) + 34;
    },
  });
  useLayoutEffect(() => virtual.measure(), [virtual, lanes, width]);

  const study = (a: AssetRecord) =>
    attempt('拆解', async () => {
      const id = await narralumeApi.addReference({ asset_id: a.id, title: a.original_name }, 'owned');
      await cache.invalidateQueries({ queryKey: ['references'] });
      onStudy(id);
    });
  const putIn = (projectId: string, title: string) =>
    attempt('放进项目', async () => {
      await narralumeApi.linkAssets(projectId, chosen);
      setToast(`${chosen.length} 个素材放进了《${title}》`);
      setChosen([]);
    });
  /** 拿到画布上改：同一部片子里的就回那部片子，别的放进专门修素材的项目。 */
  const retouch = (assets: AssetRecord[]) =>
    attempt('打开画布', async () => {
      const homes = new Set(assets.map((a) => a.project_id));
      const home = homes.size === 1 && projects.find((p) => homes.has(p.id));
      const bench = home || projects.find((p) => p.settings.workbench) || (await createProjectFromPrompt('修改素材', 'guided', { workbench: true }));
      if (bench) navigate(`/projects/${bench.id}/canvas?asset=${assets.map((a) => a.id).join(',')}`);
    });
  const begin = () =>
    attempt('新开一部', async () => {
      const project = await createProjectFromPrompt(`用这些素材做一部片子：${picked.map((a) => a.original_name.replace(/\.[^.]+$/, '')).join('、')}`, 'guided');
      if (!project) return;
      await narralumeApi.linkAssets(project.id, chosen);
      navigate(`/projects/${project.id}/guided`);
    });

  return (
    <div {...drop.getRootProps()} data-testid="library" className="relative min-h-[60vh] space-y-6 outline-none">
      <input {...drop.getInputProps()} data-testid="assets-upload" />
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="看哪一类" className="flex gap-2">
          {KINDS.map(([id, label]) => (
            <button key={label} type="button" aria-pressed={kind === id} onClick={() => setKind(id)} className={PILL}>
              {label}
              <span className="text-[var(--muted)]">{all.filter((a) => isKind(a, id)).length}</span>
            </button>
          ))}
        </div>
        <label className="relative ml-auto w-[240px]">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted-dim)]" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="在素材里找" placeholder="在素材里找" className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-10 pr-4 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
        </label>
        <button type="button" disabled={Boolean(sending)} onClick={drop.open} className={PRIMARY}>
          {sending ? <Spin /> : <Upload className="h-4 w-4" />}
          {sending ? `正在传第 ${sending.done + 1} 个，共 ${sending.all} 个` : '上传'}
        </button>
      </div>

      {error && <p role="alert">{(error as Error).message}</p>}
      <ul ref={wall} data-testid="asset-wall" className="relative" style={{ height: virtual.getTotalSize() }}>
        {isLoading && Array.from({ length: lanes }, (_, i) => <li key={i} aria-hidden="true" style={{ left: i * (width + GAP), width }} className="absolute top-0 aspect-[4/3] animate-pulse rounded-2xl bg-[var(--surface-raised)] motion-reduce:animate-none" />)}
        {virtual.getVirtualItems().map((v) => {
          const a = shown[v.index];
          const on = chosen.includes(a.id);
          const size = a.media_info.video;
          return (
            <li key={v.key} ref={virtual.measureElement} data-index={v.index} className="group absolute left-0 top-0" style={{ width, transform: `translate(${v.lane * (width + GAP)}px, ${v.start - box.top}px)` }}>
              <div className={`relative overflow-hidden rounded-2xl border ${on ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]' : 'border-[var(--border-subtle)] group-hover:border-[var(--accent)]'}`}>
                {isKind(a, 'audio/') ? (
                  <Sound asset={a} />
                ) : (
                  <button type="button" data-testid="asset-card" aria-label={`打开 ${a.original_name}`} onClick={() => (chosen.length ? toggle(a.id) : setViewing(pictures.indexOf(a)))} className="block w-full">
                    {size ? (
                      <div style={{ aspectRatio: `${size.width} / ${size.height}` }}>
                        <HoverVideo assetId={a.id} className="h-full w-full" />
                      </div>
                    ) : (
                      <img src={`/api/v1/assets/${a.id}/thumbnail`} alt="" className="w-full" />
                    )}
                    {size && <span className="timecode absolute bottom-2 right-2 rounded-md bg-black/70 px-1.5 text-[11.5px] text-white">{clock(a.media_info.duration_s)}</span>}
                  </button>
                )}
                <button type="button" role="checkbox" aria-checked={on} aria-label={`选中 ${a.original_name}`} onClick={() => toggle(a.id)} className={`absolute left-2 top-2 flex h-7 w-7 items-center justify-center rounded-full border text-white ${on ? 'border-transparent bg-[var(--accent)]' : 'border-white/70 bg-black/45 opacity-0 focus-visible:opacity-100 group-hover:opacity-100'}`}>
                  {on && <Check className="h-4 w-4" />}
                </button>
              </div>
              <p title={a.original_name} className="mt-1.5 truncate pb-1 text-[12.5px] text-[var(--muted)]">
                {a.original_name}
              </p>
            </li>
          );
        })}
      </ul>
      {data && shown.length === 0 && (
        <div className="flex flex-col items-center gap-4 py-16 text-center">
          <p className="text-[15px] text-[var(--text)]">{all.length ? '没有找到这样的素材' : '把视频、图片、声音拖到这里'}</p>
          {all.length === 0 && (
            <button type="button" onClick={drop.open} className={PRIMARY}>
              从电脑里选
            </button>
          )}
        </div>
      )}
      {drop.isDragActive && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60">
          <p className="rounded-2xl border-2 border-dashed border-[var(--accent)] bg-[var(--surface)] px-14 py-10 text-[17px] text-[var(--text)]">松手就上传</p>
        </div>
      )}

      {picked.length > 0 && (
        <div data-testid="asset-bar" className="fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-2.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] p-2 pl-5 text-[13px] text-[var(--text)] shadow-2xl">
          <span className="mr-2">选了 {picked.length} 个</span>
          {picked.length === 1 && isKind(picked[0], 'video/') && (
            <button type="button" disabled={busy} onClick={() => void study(picked[0])} className={PILL}>
              <ScanSearch className="h-4 w-4" />
              逐镜拆解
            </button>
          )}
          <button type="button" data-testid="asset-retouch" disabled={busy} onClick={() => void retouch(picked)} className={PILL}>
            <WandSparkles className="h-4 w-4" />
            拿去修改
          </button>
          <Popover.Root>
            <Popover.Trigger disabled={busy || projects.length === 0} className={PILL}>
              <FolderInput className="h-4 w-4" />
              放进项目
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Content side="top" sideOffset={12} className="z-50 max-h-[320px] w-[260px] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-2 text-[13.5px] text-[var(--text)] shadow-2xl">
                {projects.map((p) => (
                  <Popover.Close key={p.id} onClick={() => void putIn(p.id, p.title)} className="block w-full truncate rounded-xl px-3 py-2 text-left hover:bg-[var(--surface-hover)]">
                    {p.title}
                  </Popover.Close>
                ))}
              </Popover.Content>
            </Popover.Portal>
          </Popover.Root>
          <button type="button" disabled={busy} onClick={() => void begin()} className={PRIMARY}>
            {busy ? <Spin /> : <FilePlus2 className="h-4 w-4" />}
            用它们新开一部
          </button>
          <button type="button" aria-label="都不选了" onClick={() => setChosen([])} className="p-2 text-[var(--muted)] hover:text-[var(--text)]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      <Lightbox
        open={viewing >= 0}
        close={() => setViewing(-1)}
        index={viewing}
        plugins={[Video, Zoom, Thumbnails, Counter, Download, Fullscreen]}
        labels={{ Previous: '上一个', Next: '下一个', Close: '关闭', Download: '存到电脑', 'Enter Fullscreen': '全屏', 'Exit Fullscreen': '退出全屏', 'Zoom in': '放大', 'Zoom out': '缩小' }}
        toolbar={{
          buttons: [
            <button key="retouch" type="button" className="yarl__button flex items-center gap-2 text-[14px]" onClick={() => void retouch([pictures[at]])}>
              <WandSparkles className="h-5 w-5" />
              拿去修改
            </button>,
            'close',
          ],
        }}
        on={{ view: ({ index }) => setAt(index) }}
        carousel={{ finite: true }}
        video={{ autoPlay: true, controls: true }}
        slides={pictures.map((a) => {
          const v = a.media_info.video;
          const download = { url: content(a), filename: a.original_name };
          return v ? { type: 'video' as const, width: v.width, height: v.height, poster: `/api/v1/assets/${a.id}/thumbnail`, sources: [{ src: content(a), type: a.mime }], download } : { src: content(a), alt: a.original_name, download };
        })}
      />
    </div>
  );
};
