import React, { useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { draggable, dropTargetForElements } from '@atlaskit/pragmatic-drag-and-drop/element/adapter';
import * as Dialog from '@radix-ui/react-dialog';
import * as Popover from '@radix-ui/react-popover';
import { keepPreviousData, useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { AlertTriangle, Check, Download as DownloadIcon, Eye, FilePlus2, FolderInput, Gauge, GitBranch, Import, LayoutGrid, List, Music, Pencil, RotateCcw, ScanSearch, Scissors, Search, Send, SlidersHorizontal, Star, Tag, Timer, Trash2, Upload, WandSparkles, X } from 'lucide-react';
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
import { useConfirm } from '@/components/ConfirmDialog';
import { HoverMedia } from '@/components/HoverMedia';
import { OpenverseDialogButton } from '@/components/OpenverseDialog';
import { MediaVideoPlayer } from '@/components/ShotPlayer';
import { StudioSwitch } from '@/components/StudioControls';
import { Waveform } from '@/components/WaveformTrack';
import { narralumeApi } from '@/lib/api';
import { sanitizeVisibleText } from '@/lib/studioExtTypes';
import type { AssetRecord, LibraryFind, TusUploadControl, UploadProgressInfo } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';
import { RoughCut } from './RoughCut';
import { Finders, PutInCollection, Shelves, SuggestTags } from './Shelves';
import { clock, PILL, PRIMARY, Spin } from './ui';

const KINDS = [['', '全部'], ['video', '视频'], ['image', '图片'], ['audio', '声音']] as const;
const content = (a: AssetRecord) => `/api/v1/assets/${a.id}/content`;
const proxySrcOf = (a: AssetRecord) => a.proxy_url ?? (a.proxy_ids?.[0] ? `/api/v1/assets/${a.proxy_ids[0]}/content` : content(a));
const staleReasonOf = (a: AssetRecord) => (!a.stale ? null : typeof a.stale === 'object' ? (a.stale.stale === false ? null : (a.stale.reason || a.stale_reason || '上游素材已变更')) : (a.stale_reason || '上游素材已变更'));
const isKind = (a: AssetRecord, kind: string) => a.mime.startsWith(kind);
const GAP = 16;
const VIEW_KEY = 'narralume-asset-view';

const DraggableAssetWrap: React.FC<{ asset: AssetRecord; className?: string; children: React.ReactNode }> = ({ asset, className = '', children }) => {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current) return;
    return draggable({ element: ref.current, getInitialData: () => ({ assetId: asset.id, mime: asset.mime }) });
  }, [asset.id, asset.mime]);
  return (
    <div ref={ref} draggable onDragStart={(e) => { e.dataTransfer.setData('application/x-narralume-asset', asset.id); e.dataTransfer.effectAllowed = 'copy'; }} className={className}>
      {children}
    </div>
  );
};

/** 一段声音：WaveSurfer 完整交互波形，支持点击跳转与内置播放控制。 */
const Sound: React.FC<{ asset: AssetRecord }> = ({ asset }) => (
  <div className="flex h-24 items-center bg-[var(--surface-raised)] px-3.5">
    <Waveform url={content(asset)} label={asset.original_name} height={48} />
  </div>
);

/** 我的素材：自己传的、生成出来的都在一面墙上，拖进来就上传，选几个就能放进片子或另开一部。 */
export const Library: React.FC<{ find?: string; onStudy: (referenceId: string) => void }> = ({ find = '', onStudy }) => {
  const { projects, setToast, setTouching, setPublishing, createProjectFromPrompt } = useStudioStore();
  const { confirm, dialog: confirmDialog } = useConfirm();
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
  const [sending, setSending] = useState<{ done: number; all: number; name?: string; progress?: UploadProgressInfo } | null>(null);
  const [resumableMode, setResumableMode] = useState(false);
  const tusCtrlRef = useRef<TusUploadControl | null>(null);
  const tusCapQuery = useQuery({ queryKey: ['tus-capabilities'], queryFn: narralumeApi.probeTusCapabilities, staleTime: 60_000, retry: false });
  const [busy, setBusy] = useState(false);
  const [dropPreview, setDropPreview] = useState<AssetRecord | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const previewZoneRef = useRef<HTMLDivElement>(null);
  const [extOpen, setExtOpen] = useState(false);
  const [ext, setExt] = useState({ provider: '', url: '', consent: false, file: null as File | null });
  const [highlightedIds, setHighlightedIds] = useState<string[]>([]);
  const [lineageAsset, setLineageAsset] = useState<AssetRecord | null>(null);
  const depsQuery = useQuery({
    queryKey: ['asset-deps', lineageAsset?.id ?? ''],
    queryFn: () => narralumeApi.assetDependencies(lineageAsset!.id),
    enabled: Boolean(lineageAsset),
  });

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

  useEffect(() => {
    if (!previewZoneRef.current) return;
    return dropTargetForElements({
      element: previewZoneRef.current,
      onDragEnter: () => setDragOver(true),
      onDragLeave: () => setDragOver(false),
      onDrop: ({ source }) => {
        setDragOver(false);
        const hit = shown.find((a) => a.id === String(source.data.assetId ?? ''));
        if (hit) setDropPreview(hit);
      },
    });
  }, [shown]);

  const ackStale = useMutation({
    mutationFn: (assetId: string) => narralumeApi.acknowledgeAssetStale(assetId),
    onSuccess: () => { void cache.invalidateQueries({ queryKey: ['assets'] }); setToast('已标为已处理'); },
    onError: (err: Error) => setToast(err.message),
  });
  const importExternal = useMutation({
    mutationFn: async () => {
      const localIds = [...chosen];
      let uploadedId = '';
      if (ext.file) {
        uploadedId = (await narralumeApi.uploadAssetFile(ext.file, undefined, { rightsBasis: 'owned' })).id;
        localIds.push(uploadedId);
      }
      const res = await narralumeApi.importProviderOutput({ provider_name: ext.provider.trim(), local_asset_ids: Array.from(new Set(localIds)), source_url: ext.url.trim() || null, consent: ext.consent, confirmation_token: crypto.randomUUID(), idempotency_key: crypto.randomUUID() });
      return { ...res, uploadedId };
    },
    onSuccess: (res) => {
      const freshIds = Array.from(new Set([...(res.asset_refs ?? []), ...(res.uploadedId ? [res.uploadedId] : [])]));
      if (freshIds.length) setHighlightedIds(freshIds);
      setExtOpen(false);
      setExt({ provider: '', url: '', consent: false, file: null });
      void cache.invalidateQueries({ queryKey: ['assets'] });
      void cache.refetchQueries({ queryKey: ['assets', 'wall'] });
      setToast(`已导入来自“${res.provider}”的外部产出${freshIds.length ? `（已高亮 ${freshIds.length} 项新入库素材）` : ''}`);
    },
    onError: (err: Error) => setToast(err.message),
  });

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
    let cancelled = false;
    for (const [i, file] of files.entries()) {
      setSending({ done: i, all: files.length, name: file.name, progress: { bytesSent: 0, bytesTotal: file.size, percent: 0, uploadId: null, viaTus: resumableMode } });
      await narralumeApi
        .uploadAssetFile(file, undefined, {
          resumable: resumableMode ? true : undefined,
          rightsBasis: 'owned',
          onTusStart: (ctrl) => { tusCtrlRef.current = ctrl; },
          onProgress: (info) => setSending({ done: i, all: files.length, name: file.name, progress: info }),
        })
        .catch((err: Error) => {
          if (err.message.includes('已取消')) cancelled = true;
          else failed.push(`${file.name}（${err.message}）`);
        });
      tusCtrlRef.current = null;
      await cache.invalidateQueries({ queryKey: ['assets'] });
      if (cancelled) break;
    }
    setSending(null);
    setToast(cancelled ? '已取消上传' : failed.length ? `没有传上去：${failed.join('、')}` : `${files.length} 个素材传好了`);
  };
  const cancelActiveUpload = async () => {
    const ctrl = tusCtrlRef.current;
    if (ctrl) {
      await ctrl.abort(true);
      return;
    }
    const uid = sending?.progress?.uploadId;
    if (uid) await narralumeApi.cancelTusUpload(uid).catch(() => undefined);
    setSending(null);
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
  const makeProxy = (a: AssetRecord) =>
    attempt('生成轻量化代理', async () => {
      await narralumeApi.createAssetProxy(a.id);
      await cache.invalidateQueries({ queryKey: ['assets'] });
      setToast(`已为《${a.original_name}》排入轻量化代理生成队列，完成后悬停预览与剪辑更流畅`);
    });
  const normalizeVideo = (a: AssetRecord) =>
    attempt('帧率与时间轴规整', async () => {
      const res = await narralumeApi.normalizeAsset(a.id);
      await cache.invalidateQueries({ queryKey: ['assets'] });
      if (res.already_cfr || res.status === 'already_cfr') {
        setToast(res.message ? sanitizeVisibleText(res.message) : `《${a.original_name}》已是恒定帧率，无需重复规整`);
      } else if (res.normalized || res.status === 'normalized') {
        setToast(res.message ? sanitizeVisibleText(res.message) : `《${a.original_name}》帧率与时间轴规整已完成`);
      } else {
        setToast(res.message ? sanitizeVisibleText(res.message) : `已为《${a.original_name}》排入帧率与时间轴规整任务，完成后自动更新`);
      }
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
      if (!(await confirm({ title: '彻底删掉素材', description: `彻底删掉这 ${ids.length} 个文件？删了找不回来。片子里正在用的会自动留下。`, confirmLabel: '彻底删掉', danger: true }))) return;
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
          { label: '查看引用关系', icon: GitBranch, run: () => setLineageAsset(a) },
          { label: '到画布上改', icon: WandSparkles, off: isKind(a, 'audio/'), run: () => void retouch([a]) },
          ...(isKind(a, 'video/') ? [{ label: '逐镜拆解', icon: ScanSearch, run: () => void study(a) }] : []),
          ...(isKind(a, 'video/') ? [{ label: '生成轻量化代理', icon: Gauge, run: () => void makeProxy(a) }] : []),
          ...(isKind(a, 'video/') ? [{ label: '帧率与时间轴规整', icon: Timer, run: () => void normalizeVideo(a) }] : []),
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
        <OpenverseDialogButton onImported={(aid) => setHighlightedIds((prev) => Array.from(new Set([aid, ...prev])))} />
        <button type="button" data-testid="library-provider-import" onClick={() => setExtOpen(true)} className={PILL}><Import className="h-4 w-4" />导入外部产出</button>
        {tusCapQuery.data?.available && (
          <label className="inline-flex items-center gap-1.5 text-[12px] text-[var(--muted)]" title="大于 2MB 的文件自动启用断点续传，也可强制全部开启">
            <StudioSwitch testId="library-tus-switch" ariaLabel="大文件断点续传" checked={resumableMode} onCheckedChange={setResumableMode} />
            <span>断点续传</span>
          </label>
        )}
        <button type="button" disabled={Boolean(sending)} onClick={drop.open} className={PRIMARY}>
          {sending ? <Spin /> : <Upload className="h-4 w-4" />}
          {sending ? `正在传第 ${sending.done + 1} 个，共 ${sending.all} 个` : '上传'}
        </button>
      </div>
      {sending && (
        <div role="status" data-testid="tus-upload-progress" className="flex flex-wrap items-center gap-3 rounded-2xl border border-[var(--accent)]/50 bg-[var(--surface)] px-4 py-2.5 text-[12.5px]">
          <Spin className="h-3.5 w-3.5 text-[var(--accent)]" />
          <span className="truncate font-medium text-[var(--text)]">{sending.name || '正在上传'}</span>
          <span className="metric-num text-[var(--muted)]">{sending.progress?.percent ?? 0}%{sending.progress?.viaTus ? ' · 断点续传中' : ''}</span>
          <div className="h-1.5 min-w-[120px] flex-1 overflow-hidden rounded-full bg-[var(--border)]">
            <div className="h-full rounded-full bg-[var(--accent)] transition-opacity" style={{ width: `${sending.progress?.percent ?? 0}%` }} />
          </div>
          <button type="button" data-testid="tus-cancel-btn" onClick={() => void cancelActiveUpload()} className={PILL}>取消上传</button>
        </div>
      )}
      {!bin && (
        <div
          ref={previewZoneRef}
          data-testid="library-drop-preview"
          onDragOver={(e) => { if (e.dataTransfer.types.includes('application/x-narralume-asset')) { e.preventDefault(); setDragOver(true); } }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => { const aid = e.dataTransfer.getData('application/x-narralume-asset'); if (!aid) return; e.preventDefault(); e.stopPropagation(); setDragOver(false); const hit = shown.find((x) => x.id === aid); if (hit) setDropPreview(hit); }}
          className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-dashed px-4 py-2.5 text-[12.5px] ${dragOver ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text)]' : 'border-[var(--border)] bg-[var(--surface)] text-[var(--muted)]'}`}
        >
          <span className="flex items-center gap-2"><Eye className="h-4 w-4 text-[var(--accent)]" />{dropPreview ? `正在预览：${dropPreview.original_name}` : '把素材卡片拖到这里快速预览'}</span>
          {dropPreview && (
            <div className="flex items-center gap-2">
              {!isKind(dropPreview, 'audio/') && <button type="button" onClick={() => setViewing(pictures.indexOf(dropPreview))} className={PILL}>大图查看</button>}
              <button type="button" onClick={() => setDropPreview(null)} className={PILL}>收起</button>
            </div>
          )}
          {dropPreview && (
            <div className="w-full pt-2">
              {isKind(dropPreview, 'video/') ? <MediaVideoPlayer src={proxySrcOf(dropPreview)} autoPlay muted playsInline className="max-h-[240px] w-full rounded-xl" /> : isKind(dropPreview, 'audio/') ? <Sound asset={dropPreview} /> : <img src={content(dropPreview)} alt={dropPreview.original_name} className="max-h-[240px] rounded-xl object-contain" />}
            </div>
          )}
        </div>
      )}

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
          const fresh = highlightedIds.includes(a.id);
          const size = a.media_info.video;
          const staleReason = staleReasonOf(a);
          if (!grid)
            return (
              <RightClick key={v.key} actions={actionsOf(a)}>
                <li ref={virtual.measureElement} data-index={v.index} className={`group absolute left-0 top-0 flex h-[60px] w-full items-center gap-4 border-b border-[var(--border-subtle)] px-2 ${on || fresh ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--surface)]'}`} style={{ transform: `translateY(${v.start - box.top}px)` }}>
                  <input type="checkbox" checked={on} aria-label={`选中 ${a.original_name}`} onChange={() => toggle(a)} className="h-4 w-4 accent-[var(--accent)]" />
                  <DraggableAssetWrap asset={a} className="shrink-0">
                    <button type="button" data-testid="asset-card" aria-label={`打开 ${a.original_name}`} onClick={() => !isKind(a, 'audio/') && setViewing(pictures.indexOf(a))} className="h-11 w-[78px] shrink-0 overflow-hidden rounded-lg bg-[var(--surface-raised)]">
                      {isKind(a, 'audio/') ? <Music className="mx-auto h-4 w-4 text-[var(--muted)]" /> : <img src={`/api/v1/assets/${a.id}/thumbnail`} alt="" loading="lazy" className="h-full w-full object-cover" />}
                    </button>
                  </DraggableAssetWrap>
                  <span className="min-w-0 flex-1 text-[13.5px] text-[var(--text)]">
                    {title(a)}
                    {staleReason && <span className="mt-0.5 flex items-center gap-2 text-[11px] text-[var(--warning)]" title={staleReason}><span>已过期/上游已变</span><button type="button" data-testid="ack-stale" onClick={() => ackStale.mutate(a.id)} className="underline">标为已处理</button></span>}
                  </span>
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
              <DraggableAssetWrap asset={a} className={`relative overflow-hidden rounded-2xl border ${on || fresh ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]' : 'border-[var(--border-subtle)] group-hover:border-[var(--accent)]'}`}>
                {fresh && <span data-testid="fresh-import-badge" className="absolute right-10 top-2 z-10 rounded-full bg-[var(--accent)] px-2 py-0.5 text-[11px] font-medium text-[var(--on-accent)]">新导入</span>}
                {isKind(a, 'audio/') ? <Sound asset={a} /> : (
                  <button type="button" data-testid="asset-card" aria-label={`打开 ${a.original_name}`} onClick={() => (chosen.length ? toggle(a) : setViewing(pictures.indexOf(a)))} className="block w-full">
                    {size ? <div style={{ aspectRatio: `${size.width} / ${size.height}` }}><HoverMedia asset={a} className="h-full w-full" /></div> : <img src={`/api/v1/assets/${a.id}/thumbnail`} alt="" className="w-full" />}
                    {size && <span className="timecode absolute bottom-2 right-2 rounded-md bg-black/70 px-1.5 text-[11.5px] text-white">{clock(a.media_info.duration_s)}</span>}
                  </button>
                )}
                {staleReason && <span title={staleReason} className="absolute bottom-2 left-2 flex items-center gap-1 rounded-md bg-black/75 px-1.5 py-0.5 text-[11px] text-[var(--warning)]"><AlertTriangle className="h-3 w-3" />已过期/上游已变<button type="button" data-testid="ack-stale" onClick={(e) => { e.stopPropagation(); ackStale.mutate(a.id); }} className="ml-1 text-white underline">标为已处理</button></span>}
                <button type="button" role="checkbox" aria-checked={on} aria-label={`选中 ${a.original_name}`} onClick={() => toggle(a)} className={`absolute left-2 top-2 flex h-7 w-7 items-center justify-center rounded-full border ${on ? 'border-transparent bg-[var(--accent)] text-[var(--on-accent)]' : 'border-white/70 bg-black/45 text-white opacity-0 focus-visible:opacity-100 group-hover:opacity-100'}`}>{on && <Check className="h-4 w-4" />}</button>
                {!isKind(a, 'audio/') && <MoreButton label={`${a.original_name} 的操作`} actions={actionsOf(a)} className="absolute right-2 top-2 bg-black/55 text-white opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100" />}
              </DraggableAssetWrap>
              <div title={a.original_name} className="mt-1.5 pb-1 text-[12.5px] text-[var(--muted)]">{title(a)}</div>
            </li>
            </RightClick>
          );
        })}
      </ul>
      {data && shown.length === 0 && (
        <div className="flex flex-col items-center gap-4 py-16 text-center">
          <p className="text-[15px] text-[var(--text)]">{bin ? '回收站是空的' : head?.any ? '没有找到这样的素材' : '把视频、图片、声音拖到这里'}</p>
          {!bin && head?.any && (
            <div className="flex flex-wrap justify-center gap-2.5">
              <button type="button" data-testid="library-clear-filters" onClick={() => { setFilter({}); setKind(''); setQuery(''); }} className={PILL}>清空筛选条件</button>
              <button type="button" data-testid="library-empty-upload" onClick={drop.open} className={PRIMARY}>上传新素材</button>
            </div>
          )}
          {!bin && !head?.any && <button type="button" onClick={drop.open} className={PRIMARY}>从电脑里选</button>}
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
            <>
              <button type="button" disabled={busy} onClick={() => void study(picked[0])} className={PILL}>
                <ScanSearch className="h-4 w-4" />
                逐镜拆解
              </button>
              <button type="button" data-testid="asset-create-proxy" disabled={busy} onClick={() => void makeProxy(picked[0])} className={PILL}>
                <Gauge className="h-4 w-4" />
                生成轻量化代理
              </button>
              <button type="button" data-testid="asset-normalize-cfr" disabled={busy} onClick={() => void normalizeVideo(picked[0])} className={PILL}>
                <Timer className="h-4 w-4" />
                帧率与时间轴规整
              </button>
            </>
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
      <Dialog.Root open={extOpen} onOpenChange={setExtOpen}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/60" />
          <Dialog.Content data-testid="provider-import-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] w-[min(460px,92vw)] -translate-x-1/2 -translate-y-1/2 space-y-3.5 rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[13px] text-[var(--text)] shadow-2xl">
            <div className="flex items-center justify-between"><Dialog.Title className="text-[16px] font-semibold">导入外部产出</Dialog.Title><Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)]"><X className="h-4 w-4" /></Dialog.Close></div>
            <input value={ext.provider} onChange={(e) => setExt({ ...ext, provider: e.target.value })} aria-label="来源名称" placeholder="外部平台或工具名称" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2" />
            <input type="url" value={ext.url} onChange={(e) => setExt({ ...ext, url: e.target.value })} aria-label="来源链接" placeholder="来源链接（可选）" className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2" />
            <label className="block space-y-1 text-[12.5px] text-[var(--muted)]"><span>附带本地文件（可选，已选素材 {chosen.length} 个将一并登记）</span><input type="file" accept="video/*,image/*,audio/*" onChange={(e) => setExt({ ...ext, file: e.target.files?.[0] ?? null })} className="block w-full text-[12.5px]" /></label>
            <label className="flex items-start gap-2 text-[12.5px]"><input type="checkbox" checked={ext.consent} onChange={(e) => setExt({ ...ext, consent: e.target.checked })} className="mt-0.5 accent-[var(--accent)]" /><span>我已确认拥有该外部产出的合法使用授权与隐私同意。</span></label>
            <div className="flex justify-end gap-2 pt-1"><Dialog.Close className={PILL}>取消</Dialog.Close><button type="button" disabled={!ext.provider.trim() || !ext.consent || importExternal.isPending} onClick={() => importExternal.mutate()} className={PRIMARY}>{importExternal.isPending && <Spin />}确认导入</button></div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      <Dialog.Root open={Boolean(lineageAsset)} onOpenChange={(open) => !open && setLineageAsset(null)}>
        <Dialog.Portal>
          <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/60" />
          <Dialog.Content data-testid="asset-dependencies-dialog" aria-describedby={undefined} className="fixed left-1/2 top-1/2 z-[81] flex max-h-[82vh] w-[min(560px,92vw)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border border-[var(--border)] bg-[var(--surface)] p-6 text-[13px] text-[var(--text)] shadow-2xl">
            <div className="mb-3 flex items-center justify-between gap-2">
              <Dialog.Title className="flex items-center gap-1.5 truncate text-[16px] font-semibold">
                <GitBranch className="h-4 w-4 text-[var(--accent)]" />
                引用与血缘关系：{lineageAsset?.original_name}
              </Dialog.Title>
              <Dialog.Close aria-label="关闭" className="rounded-full p-1 text-[var(--muted)] hover:text-[var(--text)]"><X className="h-4 w-4" /></Dialog.Close>
            </div>
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
              {depsQuery.isLoading && <Spin />}
              {depsQuery.error && <p role="alert" className="text-[var(--error)]">{(depsQuery.error as Error).message}</p>}
              {depsQuery.data && (
                <>
                  <section className="space-y-1.5">
                    <h4 className="font-medium text-[var(--muted)]">上游来源素材（{depsQuery.data.upstreams.length}）</h4>
                    {depsQuery.data.upstreams.length === 0 ? (
                      <p className="text-[12.5px] text-[var(--muted)]">无上游派生依赖（原始上传或独立生成素材）。</p>
                    ) : (
                      <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3">
                        {depsQuery.data.upstreams.map((e) => (
                          <li key={e.edge_id} className="flex items-center justify-between gap-2 py-2 text-[12.5px]">
                            <span className="truncate">{e.asset?.original_name ?? '未知素材'}</span>
                            <span className="shrink-0 text-[11.5px] text-[var(--muted)]">{e.relation}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                  <section className="space-y-1.5">
                    <h4 className="font-medium text-[var(--muted)]">下游派生与引用（{depsQuery.data.downstreams.length}，累计影响 {depsQuery.data.all_downstream_ids.length} 项）</h4>
                    {depsQuery.data.downstreams.length === 0 ? (
                      <p className="text-[12.5px] text-[var(--muted)]">目前还没有其他派生素材依赖它。</p>
                    ) : (
                      <ul className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)] px-3">
                        {depsQuery.data.downstreams.map((e) => (
                          <li key={e.edge_id} className="flex items-center justify-between gap-2 py-2 text-[12.5px]">
                            <span className="truncate">{e.asset?.original_name ?? '未知素材'}</span>
                            <span className="shrink-0 text-[11.5px] text-[var(--muted)]">{e.relation}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </section>
                </>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Portal>
      </Dialog.Root>
      {confirmDialog}
    </div>
  );
};
