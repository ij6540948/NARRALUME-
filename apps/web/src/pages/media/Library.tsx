import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { keepPreviousData, useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { Check, Download as DownloadIcon, FilePlus2, FolderInput, LayoutGrid, List, Music, Pencil, Play, RotateCcw, ScanSearch, Scissors, Search, Send, SlidersHorizontal, Star, Tag, Trash2, Upload, WandSparkles, X } from 'lucide-react';
import { useDropzone } from 'react-dropzone';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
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

import { MoreButton, RightClick, type Action } from '@/components/Actions';
import { Waveform } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import type { AssetRecord, LibraryFind } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { RoughCut } from './RoughCut';
import { Finders, PutInCollection, Shelves, SuggestTags } from './Shelves';
import { clock, HoverVideo, PILL, PRIMARY, Spin } from './ui';

const KINDS = [
  ['', '全部'],
  ['video', '视频'],
  ['image', '图片'],
  ['audio', '声音'],
] as const;
const content = (a: AssetRecord) => `/api/v1/assets/${a.id}/content`;
const isKind = (a: AssetRecord, kind: string) => a.mime.startsWith(kind);
const GAP = 16;
const VIEW_KEY = 'narralume-asset-view';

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
  const { projects, setToast, setTouching, setPublishing, createProjectFromPrompt } = useStudioStore();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [bin, setBin] = useState(false);
  const [filter, setFilter] = useState<LibraryFind>({});
  const [grid, setGrid] = useState(() => window.localStorage.getItem(VIEW_KEY) !== 'list');
  const [naming, setNaming] = useState('');
  const [tagging, setTagging] = useState(false);
  const [kind, setKind] = useState('');
  const [query, setQuery] = useState(find);
  const [picked, setPicked] = useState<AssetRecord[]>([]);
  const chosen = picked.map((a) => a.id);
  const [viewing, setViewing] = useState(-1);
  const [at, setAt] = useState(0);
  const [sending, setSending] = useState<{ done: number; all: number } | null>(null);
  const [busy, setBusy] = useState(false);

  const now = useDeferredValue(query.trim());
  const wanted: LibraryFind = { ...filter, kind, query: now, trashed: bin };
  const { data, error, isLoading, hasNextPage, isFetchingNextPage, fetchNextPage } = useInfiniteQuery({
    queryKey: ['assets', 'wall', wanted],
    queryFn: ({ pageParam }) => narralumeApi.findAssets(wanted, pageParam),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor,
    placeholderData: keepPreviousData,
  });
  const shown = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data]);
  const head = data?.pages[0];
  const count = (id: string) => (id ? (head?.counts[id] ?? 0) : Object.values(head?.counts ?? {}).reduce((a, b) => a + b, 0));
  const pictures = useMemo(() => shown.filter((a) => !isKind(a, 'audio/')), [shown]);
  const toggle = (a: AssetRecord) => setPicked((had) => (had.some((x) => x.id === a.id) ? had.filter((x) => x.id !== a.id) : [...had, a]));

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
  const lanes = grid ? Math.max(2, Math.floor((box.width + GAP) / 250)) : 1;
  const width = (box.width - GAP * (lanes - 1)) / lanes;
  const virtual = useVirtualizer({
    count: shown.length,
    lanes,
    gap: grid ? GAP : 0,
    overscan: 8,
    scrollMargin: box.top,
    getScrollElement: () => wall.current?.closest('main') ?? null,
    getItemKey: (i) => shown[i].id,
    estimateSize: (i) => {
      if (!grid) return 60;
      const v = shown[i].media_info.video;
      return (v ? (width * v.height) / v.width : isKind(shown[i], 'audio/') ? 96 : width * 0.66) + 34;
    },
  });
  useLayoutEffect(() => virtual.measure(), [virtual, lanes, width, grid]);
  const end = virtual.getVirtualItems().at(-1)?.index ?? 0;
  useEffect(() => {
    if (hasNextPage && !isFetchingNextPage && end >= shown.length - lanes * 3) void fetchNextPage();
  }, [end, lanes, shown.length, hasNextPage, isFetchingNextPage, fetchNextPage]);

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
      setPicked([]);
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

  const arrange = (ids: string[], change: Parameters<typeof narralumeApi.arrangeAssets>[1], done = '') =>
    attempt('整理', async () => {
      await narralumeApi.arrangeAssets(ids, change);
      await cache.invalidateQueries({ queryKey: ['assets'] });
      if (done) toast(done, { id: 'undo', duration: 8000, action: { label: '撤回', onClick: () => void arrange(ids, { trashed: !change.trashed }) } });
      setPicked([]);
    });
  const purge = (ids: string[]) =>
    attempt('彻底删掉', async () => {
      if (!window.confirm(`彻底删掉这 ${ids.length} 个文件？删了找不回来。片子里正在用的会自动留下。`)) return;
      const { deleted, kept } = await narralumeApi.purgeAssets(ids);
      await cache.invalidateQueries({ queryKey: ['assets'] });
      setPicked([]);
      setToast(kept.length ? `删掉了 ${deleted} 个；${kept.map((k) => `“${k.name}”${k.used_in}正在用`).join('，')}，留着了` : `删掉了 ${deleted} 个`);
    });
  const [cutting, setCutting] = useState<AssetRecord[]>([]);
  const touch = (assets: AssetRecord[]) => setTouching({ title: assets[0].original_name, assets });
  const actionsOf = (a: AssetRecord): Action[] =>
    bin
      ? [
          { label: '拿回来', icon: RotateCcw, run: () => void arrange([a.id], { trashed: false }) },
          { label: '彻底删掉', icon: Trash2, danger: true, run: () => void purge([a.id]) },
        ]
      : [
          { label: '处理', icon: SlidersHorizontal, run: () => touch([a]) },
          { label: '到画布上改', icon: WandSparkles, off: isKind(a, 'audio/'), run: () => void retouch([a]) },
          ...(isKind(a, 'video/') ? [{ label: '逐镜拆解', icon: ScanSearch, run: () => void study(a) }] : []),
          ...(isKind(a, 'video/') ? [{ label: '发布到平台', icon: Send, run: () => setPublishing({ title: a.original_name.replace(/\.\w+$/, ''), assetId: a.id, projectId: projects.find((p) => p.id === a.project_id)?.id }) }] : []),
          { label: a.starred ? '取消收藏' : '收藏', icon: Star, run: () => void arrange([a.id], { starred: !a.starred }) },
          { label: '改名', icon: Pencil, run: () => setNaming(a.id) },
          { label: '存到电脑', icon: DownloadIcon, run: () => Object.assign(document.createElement('a'), { href: content(a), download: a.original_name }).click() },
          { label: '删除', icon: Trash2, danger: true, run: () => void arrange([a.id], { trashed: true }, '进了回收站') },
        ];
  const title = (a: AssetRecord) =>
    naming === a.id ? (
      <input
        autoFocus
        defaultValue={a.original_name}
        aria-label="新名字"
        onKeyDown={(e) => (e.key === 'Enter' ? e.currentTarget.blur() : e.key === 'Escape' && setNaming(''))}
        onBlur={(e) => {
          setNaming('');
          const name = e.target.value.trim();
          if (name && name !== a.original_name) void arrange([a.id], { name });
        }}
        className="w-full rounded-md border border-[var(--accent)] bg-[var(--bg)] px-1.5 text-[12.5px] text-[var(--text)]"
      />
    ) : (
      <span className="flex items-center gap-1.5">
        {a.starred && <Star className="h-3 w-3 shrink-0 fill-[var(--accent)] text-[var(--accent)]" />}
        <span className="truncate">{a.original_name}</span>
      </span>
    );

  return (
    <div {...drop.getRootProps()} data-testid="library" className="relative min-h-[60vh] space-y-6 outline-none">
      <input {...drop.getInputProps()} data-testid="assets-upload" />
      <div className="flex flex-wrap items-center gap-3">
        <div role="group" aria-label="看哪一类" className="flex gap-2">
          {KINDS.map(([id, label]) => (
            <button key={label} type="button" aria-pressed={kind === id} onClick={() => setKind(id)} className={PILL}>
              {label}
              <span className="text-[var(--muted)]">{count(id)}</span>
            </button>
          ))}
          <button type="button" data-testid="asset-bin" aria-pressed={bin} onClick={() => (setBin(!bin), setPicked([]), setFilter({}))} className={PILL}>
            回收站
          </button>
        </div>
        <label className="relative ml-auto w-[240px]">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--muted-dim)]" />
          <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="在素材里找" placeholder="在素材里找" className="w-full rounded-full border border-[var(--border)] bg-[var(--surface)] py-1.5 pl-10 pr-4 text-[13px] text-[var(--text)] placeholder:text-[var(--muted-dim)]" />
        </label>
        <div className="flex rounded-full border border-[var(--border)] p-0.5">
          {([[true, '网格', LayoutGrid], [false, '列表', List]] as const).map(([v, label, Icon]) => (
            <button key={label} type="button" aria-label={label} title={label} aria-pressed={grid === v} onClick={() => (setGrid(v), window.localStorage.setItem(VIEW_KEY, v ? 'grid' : 'list'))} className="rounded-full p-1.5 text-[var(--muted)] aria-pressed:bg-[var(--accent-soft)] aria-pressed:text-[var(--text)]">
              <Icon className="h-4 w-4" />
            </button>
          ))}
        </div>
        <button type="button" disabled={Boolean(sending)} onClick={drop.open} className={PRIMARY}>
          {sending ? <Spin /> : <Upload className="h-4 w-4" />}
          {sending ? `正在传第 ${sending.done + 1} 个，共 ${sending.all} 个` : '上传'}
        </button>
      </div>

      {!bin && head?.any && (
        <>
          <Finders find={filter} origins={head.origins} people={head.people} onChange={(next) => setFilter({ ...filter, ...next })} />
          <Shelves find={filter} tags={head.tags} onChange={(next) => setFilter({ ...filter, ...next })} />
        </>
      )}
      {error && <p role="alert">{(error as Error).message}</p>}
      <ul ref={wall} data-testid="asset-wall" className="relative" style={{ height: virtual.getTotalSize() }}>
        {isLoading && Array.from({ length: lanes }, (_, i) => <li key={i} aria-hidden="true" style={{ left: i * (width + GAP), width }} className="absolute top-0 aspect-[4/3] animate-pulse rounded-2xl bg-[var(--surface-raised)] motion-reduce:animate-none" />)}
        {virtual.getVirtualItems().map((v) => {
          const a = shown[v.index];
          const on = chosen.includes(a.id);
          const size = a.media_info.video;
          if (!grid)
            return (
              <RightClick key={v.key} actions={actionsOf(a)}>
                <li ref={virtual.measureElement} data-index={v.index} className={`group absolute left-0 top-0 flex h-[60px] w-full items-center gap-4 border-b border-[var(--border-subtle)] px-2 ${on ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface)]'}`} style={{ transform: `translateY(${v.start - box.top}px)` }}>
                  <input type="checkbox" checked={on} aria-label={`选中 ${a.original_name}`} onChange={() => toggle(a)} className="h-4 w-4 accent-[var(--accent)]" />
                  <button type="button" data-testid="asset-card" aria-label={`打开 ${a.original_name}`} onClick={() => !isKind(a, 'audio/') && setViewing(pictures.indexOf(a))} className="h-11 w-[78px] shrink-0 overflow-hidden rounded-lg bg-[var(--surface-raised)]">
                    {isKind(a, 'audio/') ? <Music className="mx-auto h-4 w-4 text-[var(--muted)]" /> : <img src={`/api/v1/assets/${a.id}/thumbnail`} alt="" loading="lazy" className="h-full w-full object-cover" />}
                  </button>
                  <span className="min-w-0 flex-1 text-[13.5px] text-[var(--text)]">{title(a)}</span>
                  <span className="w-[200px] truncate text-[12.5px] text-[var(--muted)]">{a.tags.join('、')}</span>
                  <span className="w-[110px] text-[12.5px] text-[var(--muted)]">{size ? `${size.width}×${size.height}` : ''}</span>
                  <span className="timecode w-[60px] text-[12.5px] text-[var(--muted)]">{clock(a.media_info.duration_s)}</span>
                  <span className="w-[80px] text-right text-[12.5px] text-[var(--muted)]">{(a.size / 1048576).toFixed(1)} MB</span>
                  <MoreButton label={`${a.original_name} 的操作`} actions={actionsOf(a)} className="text-[var(--muted)] hover:bg-[var(--surface-hover)]" />
                </li>
              </RightClick>
            );
          return (
            <RightClick key={v.key} actions={actionsOf(a)}>
            <li ref={virtual.measureElement} data-index={v.index} className="group absolute left-0 top-0" style={{ width, transform: `translate(${v.lane * (width + GAP)}px, ${v.start - box.top}px)` }}>
              <div className={`relative overflow-hidden rounded-2xl border ${on ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]' : 'border-[var(--border-subtle)] group-hover:border-[var(--accent)]'}`}>
                {isKind(a, 'audio/') ? (
                  <Sound asset={a} />
                ) : (
                  <button type="button" data-testid="asset-card" aria-label={`打开 ${a.original_name}`} onClick={() => (chosen.length ? toggle(a) : setViewing(pictures.indexOf(a)))} className="block w-full">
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
                <button type="button" role="checkbox" aria-checked={on} aria-label={`选中 ${a.original_name}`} onClick={() => toggle(a)} className={`absolute left-2 top-2 flex h-7 w-7 items-center justify-center rounded-full border text-white ${on ? 'border-transparent bg-[var(--accent)]' : 'border-white/70 bg-black/45 opacity-0 focus-visible:opacity-100 group-hover:opacity-100'}`}>
                  {on && <Check className="h-4 w-4" />}
                </button>
                {!isKind(a, 'audio/') && <MoreButton label={`${a.original_name} 的操作`} actions={actionsOf(a)} className="absolute right-2 top-2 bg-black/55 text-white opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100" />}
              </div>
              <div title={a.original_name} className="mt-1.5 pb-1 text-[12.5px] text-[var(--muted)]">
                {title(a)}
              </div>
            </li>
            </RightClick>
          );
        })}
      </ul>
      {data && shown.length === 0 && (
        <div className="flex flex-col items-center gap-4 py-16 text-center">
          <p className="text-[15px] text-[var(--text)]">{bin ? '回收站是空的' : head?.any ? '没有找到这样的素材' : '把视频、图片、声音拖到这里'}</p>
          {!bin && !head?.any && (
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

      {cutting.length > 0 && <RoughCut assets={cutting} onClose={() => setCutting([])} />}
      {picked.length > 0 && (
        <div data-testid="asset-bar" className="fixed bottom-6 left-1/2 z-40 flex w-max max-w-[96vw] -translate-x-1/2 whitespace-nowrap items-center gap-2.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] p-2 pl-5 text-[13px] text-[var(--text)] shadow-2xl">
          <span className="mr-2">选了 {picked.length} 个</span>
          {bin ? (
            <>
              <button type="button" disabled={busy} onClick={() => void arrange(chosen, { trashed: false })} className={PILL}>
                <RotateCcw className="h-4 w-4" />
                拿回来
              </button>
              <button type="button" disabled={busy} onClick={() => void purge(chosen)} className={`${PILL} text-[var(--error)]`}>
                彻底删掉
              </button>
            </>
          ) : (
            <>
              <button type="button" data-testid="asset-touchup" disabled={busy} onClick={() => touch(picked)} className={PILL}>
                <SlidersHorizontal className="h-4 w-4" />
                处理
              </button>
              <button type="button" data-testid="asset-rough" disabled={busy} onClick={() => setCutting(picked)} className={PILL}>
                <Scissors className="h-4 w-4" />
                剪成片子
              </button>
          {picked.length === 1 && isKind(picked[0], 'video/') && (
            <button type="button" disabled={busy} onClick={() => void study(picked[0])} className={PILL}>
              <ScanSearch className="h-4 w-4" />
              逐镜拆解
            </button>
          )}
          <button type="button" data-testid="asset-retouch" disabled={busy} onClick={() => void retouch(picked)} className={PILL}>
            <WandSparkles className="h-4 w-4" />
            到画布上改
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
              {tagging ? (
                <input
                  autoFocus
                  aria-label="贴什么标签"
                  placeholder="标签，回车贴上"
                  list="asset-tags"
                  onKeyDown={(e) => {
                    const v = e.currentTarget.value.trim();
                    if (e.key === 'Escape') setTagging(false);
                    if (e.key === 'Enter' && v) (setTagging(false), void arrange(chosen, picked.every((a) => a.tags.includes(v)) ? { remove_tags: [v] } : { add_tags: [v] }));
                  }}
                  onBlur={() => setTagging(false)}
                  className="w-[130px] rounded-full border border-[var(--accent)] bg-[var(--bg)] px-3.5 py-1.5"
                />
              ) : (
                <button type="button" data-testid="asset-tag" onClick={() => setTagging(true)} className={PILL}>
                  <Tag className="h-4 w-4" />
                  标签
                </button>
              )}
              <datalist id="asset-tags">{head?.tags.map((x) => <option key={x} value={x} />)}</datalist>
              <SuggestTags picked={picked} onDone={() => setPicked([])} />
              <PutInCollection chosen={chosen} current={filter.collection_id} onDone={(say) => (setPicked([]), setToast(say))} />
              <button type="button" data-testid="asset-trash" disabled={busy} aria-label="删除" title="删除" onClick={() => void arrange(chosen, { trashed: true }, `${chosen.length} 个进了回收站`)} className={PILL}>
                <Trash2 className="h-4 w-4" />
              </button>
            </>
          )}
          <button type="button" aria-label="都不选了" onClick={() => setPicked([])} className="p-2 text-[var(--muted)] hover:text-[var(--text)]">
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
            <button key="touchup" type="button" className="yarl__button flex items-center gap-2 text-[14px]" onClick={() => (setViewing(-1), touch([pictures[at]]))}>
              <SlidersHorizontal className="h-5 w-5" />
              处理
            </button>,
            <button key="retouch" type="button" className="yarl__button flex items-center gap-2 text-[14px]" onClick={() => void retouch([pictures[at]])}>
              <WandSparkles className="h-5 w-5" />
              到画布上改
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
