import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CheckSquare,
  Copy,
  ExternalLink,
  Film,
  FolderInput,
  Grid,
  HardDrive,
  Image as ImageIcon,
  Layers,
  List,
  Maximize2,
  Mic,
  MoreHorizontal,
  Music,
  Scissors,
  Search,
  SlidersHorizontal,
  Sparkles,
  SplitSquareHorizontal,
  Square,
  Star,
  Tag,
  Trash2,
  Upload,
  UserCheck,
  UserSquare2,
  Wand2,
  Zap,
} from 'lucide-react';

import { ContextualActionBar } from './ContextualActionBar';
import { MediaLightboxModal, type LightboxAssetItem } from './MediaLightboxModal';
import { MediaPreview } from './MediaPreview';
import {
  StudioConfirmDialog,
  StudioDropdownMenu,
  type StudioDropdownMenuItem,
} from './StudioControls';
import { formatFriendlyAssetName, getAssetMediaKindLabel } from './VisualAssetPicker';
import { WorkstationAgentStrip } from './WorkstationAgentStrip';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

function formatCleanAssetTitle(asset: { original_name?: string; mime?: string; id?: string }): string {
  const raw = String(asset.original_name || '').trim();
  const mime = String(asset.mime || '');
  const noExt = raw.replace(/\.[a-zA-Z0-9]{2,5}$/, '');
  const internalPrefixed = noExt.match(/^(?:wfd|wf|prun|run|job|plan|art|ref|dag|variant)[\s_-]+([0-9a-z]{4,})/i);
  if (internalPrefixed) {
    const pfx = noExt.split(/[\s_-]+/)[0].toLowerCase();
    const tag = internalPrefixed[1].slice(0, 4).toUpperCase();
    if (pfx === 'variant') return `批量变体成片 #${tag}`;
    if (pfx === 'dag') return `流程节点产物 #${tag}`;
    if (mime.startsWith('video/')) return `自动生成视频 #${tag}`;
    if (mime.startsWith('audio/')) return `自动生成音频 #${tag}`;
    return `自动生成图片 #${tag}`;
  }
  if (/^narralume[\s_-]+localized/i.test(noExt)) {
    return mime.startsWith('audio/') ? '多语本土化配音' : '多语本土化素材';
  }
  const friendly = formatFriendlyAssetName(asset);
  if (/^(?:wfd|wf|prun|run|job|plan|art|ref|dag|variant)\s+[0-9a-z]{4,}/i.test(friendly)) {
    const pfx = friendly.split(/\s+/)[0].toLowerCase();
    const tag = friendly.replace(/^[a-z]+\s+/i, '').slice(0, 4).toUpperCase();
    if (pfx === 'variant') return `批量变体成片 #${tag}`;
    if (pfx === 'dag') return `流程节点产物 #${tag}`;
    if (mime.startsWith('video/')) return `自动生成视频 #${tag}`;
    if (mime.startsWith('audio/')) return `自动生成音频 #${tag}`;
    return `自动生成图片 #${tag}`;
  }
  if (/^narralume\s+localized/i.test(friendly)) {
    return mime.startsWith('audio/') ? '多语本土化配音' : '多语本土化素材';
  }
  return friendly;
}

function getAssetKind(asset: { mime?: string }): 'image' | 'video' | 'audio' {
  const m = String(asset.mime || '').toLowerCase();
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('audio/')) return 'audio';
  return 'image';
}

function getAssetMediaUrl(asset: { id: string; content_url?: string }): string {
  return asset.content_url || `/api/v1/assets/${asset.id}/content`;
}

interface AssetActionEntry {
  id: string;
  label: string;
  desc?: string;
  icon: React.ReactNode;
  danger?: boolean;
  run: () => void;
}

export interface LibraryAsset extends LightboxAssetItem {
  project_id?: string | null;
  sha256?: string;
  deduplicated?: boolean;
  created_at?: string;
}

interface AssetLibraryPanelProps {
  projectId: string;
  onAssetsLoaded?: (assets: LibraryAsset[]) => void;
  onAddToRefPack?: (asset: LibraryAsset) => void;
}

/**
 * Commercial Asset Library Panel (A01-03/05/06/07/11, A02-04/07, A03-01..07/15/16, A26-03/05/06, A29-04).
 * Object-First UX: hover quick-creation actions on every card + categorized right-click & dropdown menus.
 */
export const AssetLibraryPanel: React.FC<AssetLibraryPanelProps> = ({
  projectId,
  onAssetsLoaded,
  onAddToRefPack,
}) => {
  const navigate = useNavigate();
  const {
    projects,
    backendOnline,
    setToast,
    openStudioDrawer,
    appendClipToTrack,
    selectedStudioObject,
    inspectStudioObject,
    closeObjectInspector,
    studioObjectsVersion,
  } = useStudioStore();
  const [assets, setAssets] = useState<LibraryAsset[]>([]);
  const [knownCollections, setKnownCollections] = useState<string[]>([]);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [searchText, setSearchText] = useState('');
  const [semanticMode, setSemanticMode] = useState(false);
  const [semanticBusy, setSemanticBusy] = useState(false);
  const [semanticHitScores, setSemanticHitScores] = useState<Record<string, number> | null>(null);
  const [semanticNotice, setSemanticNotice] = useState<string | null>(null);
  const [mimeFilter, setMimeFilter] = useState<'all' | 'image/' | 'video/' | 'audio/'>('all');
  const [collectionFilter, setCollectionFilter] = useState<string>('all');
  const [onlyFavorites, setOnlyFavorites] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [lightboxAsset, setLightboxAsset] = useState<LibraryAsset | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; asset: LibraryAsset } | null>(null);
  const [openMenuAssetId, setOpenMenuAssetId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<
    { mode: 'single'; asset: LibraryAsset } | { mode: 'batch'; count: number } | null
  >(null);
  const [batchTagInput, setBatchTagInput] = useState('');
  const [batchCollectionInput, setBatchCollectionInput] = useState('');
  const [copyTargetProjectId, setCopyTargetProjectId] = useState('');
  const [quotaInfo, setQuotaInfo] = useState<Record<string, unknown> | null>(null);
  const [showQuota, setShowQuota] = useState(false);
  const [dupSummary, setDupSummary] = useState<{ total_groups: number; duplicate_groups: Array<Record<string, unknown>> } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(24);

  const loadAssets = async (skipQueryFilter = false, queryOverride?: string) => {
    if (!backendOnline) {
      setAssets([]);
      onAssetsLoaded?.([]);
      return;
    }
    const effectiveQuery = queryOverride !== undefined ? queryOverride : searchText;
    try {
      const res = await narralumeApi.listAssets(undefined, {
        query: skipQueryFilter ? undefined : effectiveQuery.trim() || undefined,
        mime_prefix: mimeFilter === 'all' ? undefined : mimeFilter,
        collection: collectionFilter === 'all' ? undefined : collectionFilter,
        favorite: onlyFavorites ? true : undefined,
      });
      const items = (res.items || []) as unknown as LibraryAsset[];
      setAssets(items);
      const nextCols = Array.from(new Set(items.map((a) => a.collection || '未分类素材'))).filter(Boolean);
      if (collectionFilter === 'all' && !effectiveQuery.trim() && mimeFilter === 'all' && !onlyFavorites) {
        setKnownCollections(nextCols);
      } else if (nextCols.length > 0) {
        setKnownCollections((prev) => Array.from(new Set([...prev, ...nextCols])));
      }
      onAssetsLoaded?.(items);
    } catch (err) {
      setToast(`加载素材库失败：${formatApiError(err)}`, 'error');
    }
  };

  const runSemanticSearch = async (rawQuery: string) => {
    const q = rawQuery.trim();
    if (!q) {
      setSemanticHitScores(null);
      setSemanticNotice(null);
      if (backendOnline) await loadAssets(true);
      return;
    }
    if (!backendOnline) {
      setSemanticHitScores(null);
      setSemanticNotice('主控未连接，已自动回退为文件名与标签检索');
      return;
    }
    setSemanticBusy(true);
    setSemanticNotice(null);
    try {
      const [semRes] = await Promise.all([
        narralumeApi.searchAssetsSemantic(q, projectId, { kind: 'asset', top_k: 40 }),
        loadAssets(true),
      ]);
      const scoreMap: Record<string, number> = {};
      for (const row of semRes.results || []) {
        const aid =
          row.metadata?.asset_id ||
          row.meta?.asset_id ||
          row.asset_id ||
          (typeof row.id === 'string' && row.id.startsWith('asset:') ? row.id.slice(6) : '');
        if (aid) {
          scoreMap[String(aid)] = typeof row.score === 'number' ? row.score : 1;
        }
      }
      const hitCount = Object.keys(scoreMap).length;
      if (hitCount > 0) {
        setSemanticHitScores(scoreMap);
        setSemanticNotice(`语义智能检索命中 ${hitCount} 项相关素材（按相关度降序排列）`);
      } else {
        setSemanticHitScores(null);
        setSemanticNotice('语义检索暂无高相关结果，已自动回退为文件名与标签匹配');
      }
    } catch {
      setSemanticHitScores(null);
      setSemanticNotice('语义检索服务暂不可用，已自动回退为文件名与标签匹配');
    } finally {
      setSemanticBusy(false);
    }
  };

  useEffect(() => {
    loadAssets(semanticMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, mimeFilter, collectionFilter, onlyFavorites, studioObjectsVersion]);

  useEffect(() => {
    const closeMenu = () => setContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('click', closeMenu);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('click', closeMenu);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const visibleAssets = (() => {
    const filtered = assets.filter((a) => {
      const mimeLow = String(a.mime || '').toLowerCase();
      const nameLow = String(a.original_name || '').toLowerCase();
      // Hide raw internal text/json/zip/timeline sidecars from visual media library grid
      const isNonVisualSidecar =
        mimeLow.startsWith('text/') ||
        mimeLow === 'application/json' ||
        mimeLow === 'application/zip' ||
        /\.(srt|vtt|json|zip|otio|mlt|fcpxml)$/i.test(nameLow);
      if (isNonVisualSidecar) return false;
      const matchMime = mimeFilter === 'all' || mimeLow.startsWith(mimeFilter);
      const matchCol = collectionFilter === 'all' || (a.collection || '未分类素材') === collectionFilter;
      const matchFav = !onlyFavorites || Boolean(a.favorite);
      if (!matchMime || !matchCol || !matchFav) return false;
      if (semanticMode && semanticHitScores !== null) {
        return Object.prototype.hasOwnProperty.call(semanticHitScores, a.id);
      }
      const q = searchText.trim().toLowerCase();
      if (!q) return true;
      const friendly = formatCleanAssetTitle(a).toLowerCase();
      return (
        friendly.includes(q) ||
        (a.original_name || '').toLowerCase().includes(q) ||
        (a.tags || []).some((t) => t.toLowerCase().includes(q)) ||
        (a.collection || '').toLowerCase().includes(q)
      );
    });
    if (semanticMode && semanticHitScores !== null) {
      return [...filtered].sort((a, b) => (semanticHitScores[b.id] ?? 0) - (semanticHitScores[a.id] ?? 0));
    }
    return filtered;
  })();

  const collections = Array.from(
    new Set([...knownCollections, ...assets.map((a) => a.collection || '未分类素材')]),
  ).filter(Boolean);

  const uploadFiles = async (files: FileList | File[]) => {
    const list = Array.from(files);
    if (list.length === 0) return;
    for (const file of list) {
      if (backendOnline) {
        try {
          setUploadPct(5);
          const created = (await narralumeApi.uploadAssetFile(file, projectId, (p) => setUploadPct(p))) as unknown as LibraryAsset;
          setAssets((prev) => [created, ...prev]);
          setToast(
            created.deduplicated
              ? `已秒传去重入库（复用既有原件）：${file.name}`
              : `已分片校验入库并生成缩略图：${file.name}`,
          );
        } catch (err) {
          setToast(`上传失败：${formatApiError(err)}`);
        } finally {
          setUploadPct(null);
        }
      } else {
        const url = URL.createObjectURL(file);
        const local: LibraryAsset = {
          id: `local-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          original_name: file.name,
          mime: file.type || 'application/octet-stream',
          size: file.size,
          content_url: url,
          thumb_url: file.type.startsWith('image/') ? url : null,
          tags: [],
          collection: file.type.startsWith('video/') ? '分镜视频' : file.type.startsWith('audio/') ? '配音与音乐' : '视觉参考图',
        };
        setAssets((prev) => [local, ...prev]);
        setToast(`已导入本地素材：${file.name}`);
      }
    }
  };

  const handleInspectAsset = (asset: LibraryAsset) => {
    inspectStudioObject({
      kind: 'asset',
      id: asset.id,
      mediaKind: getAssetKind(asset),
      name: formatCleanAssetTitle(asset),
      previewUrl: getAssetMediaUrl(asset),
      mime: asset.mime,
      projectId: asset.project_id || projectId,
      tags: asset.tags,
      collection: asset.collection,
      favorite: asset.favorite,
    });
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const executeBatch = async (action: 'tag' | 'move_collection' | 'copy_to_project' | 'delete') => {
    if (selectedIds.length === 0) {
      setToast('请先勾选至少一项素材后再执行批量操作', 'warning');
      return;
    }
    if (action === 'tag' && !batchTagInput.trim()) {
      setToast('请先填写需要批量添加的标签内容', 'warning');
      return;
    }
    if (!backendOnline) {
      if (action === 'delete') {
        if (selectedStudioObject?.kind === 'asset' && selectedIds.includes(selectedStudioObject.id)) {
          closeObjectInspector();
        }
        setAssets((prev) => prev.filter((a) => !selectedIds.includes(a.id)));
        setSelectedIds([]);
        setToast('已删除选中素材', 'success');
      } else {
        setToast('请先连接主控服务后再执行批量归集与复用', 'warning');
      }
      return;
    }
    try {
      const res = await narralumeApi.batchAssets({
        asset_ids: selectedIds,
        action,
        tags: action === 'tag' ? batchTagInput.split(/[,，]/).map((s) => s.trim()).filter(Boolean) : undefined,
        collection: action === 'move_collection' ? batchCollectionInput.trim() || '精选集合' : undefined,
        target_project_id: action === 'copy_to_project' ? copyTargetProjectId || projects[0]?.id : undefined,
      });
      setToast(
        action === 'copy_to_project'
          ? `已跨项目零拷贝复用 ${res.affected_count} 项素材`
          : action === 'delete'
            ? `已批量删除 ${res.affected_count} 项素材`
            : `已批量更新 ${res.affected_count} 项素材`,
        'success',
      );
      if (action === 'delete' && selectedStudioObject?.kind === 'asset' && selectedIds.includes(selectedStudioObject.id)) {
        closeObjectInspector();
      }
      setSelectedIds([]);
      setBatchTagInput('');
      setBatchCollectionInput('');
      await loadAssets();
    } catch (err) {
      setToast(`批量操作失败：${formatApiError(err)}`, 'error');
    }
  };

  const runBatch = (action: 'tag' | 'move_collection' | 'copy_to_project' | 'delete') => {
    if (selectedIds.length === 0) {
      setToast('请先勾选至少一项素材后再执行批量操作', 'warning');
      return;
    }
    if (action === 'delete') {
      setPendingDelete({ mode: 'batch', count: selectedIds.length });
      return;
    }
    void executeBatch(action);
  };

  const handleConfirmDelete = async () => {
    if (!pendingDelete) return;
    if (pendingDelete.mode === 'batch') {
      await executeBatch('delete');
      return;
    }
    const target = pendingDelete.asset;
    if (!backendOnline) {
      if (selectedStudioObject?.kind === 'asset' && selectedStudioObject.id === target.id) {
        closeObjectInspector();
      }
      setAssets((prev) => prev.filter((x) => x.id !== target.id));
      setSelectedIds((prev) => prev.filter((id) => id !== target.id));
      setToast('已移除本地预览素材', 'success');
      return;
    }
    try {
      await narralumeApi.batchAssets({ asset_ids: [target.id], action: 'delete' });
      if (selectedStudioObject?.kind === 'asset' && selectedStudioObject.id === target.id) {
        closeObjectInspector();
      }
      setSelectedIds((prev) => prev.filter((id) => id !== target.id));
      setToast('已删除素材记录', 'success');
      await loadAssets();
    } catch (err) {
      setToast(`删除素材失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleSendToTimeline = (asset: LibraryAsset, lane: 'V1' | 'A1') => {
    appendClipToTrack(projectId, lane, {
      asset_id: asset.id,
      label: formatCleanAssetTitle(asset),
      duration_frames: 96,
      preview_url: getAssetMediaUrl(asset),
    });
    setToast(
      lane === 'A1' ? '已加入多轨时间线（A1 音轨）' : '已加入多轨时间线（V1 视频轨）',
      'success',
      { label: '前往精剪', route: `/projects/${projectId}/manual` },
    );
  };

  const handleAutoTagAsset = async (asset: LibraryAsset) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法执行 AI 自动打标', 'warning');
      return;
    }
    try {
      const res = await narralumeApi.autoTagAsset(asset.id);
      setToast(`AI 已打标：${((res.asset.tags as string[]) || []).join('、')}`, 'success');
      await loadAssets();
    } catch (err) {
      setToast(`AI 自动打标失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleCopyMention = (asset: LibraryAsset) => {
    const token = `@[${asset.original_name}](${asset.id})`;
    navigator.clipboard?.writeText(token).catch(() => {});
    setToast(`已复制引用：${token}`, 'success');
  };

  const handleSaveToRefPack = (asset: LibraryAsset) => {
    if (onAddToRefPack) {
      onAddToRefPack(asset);
      return;
    }
    navigate('/media?tab=packs');
  };

  const buildAssetActionGroups = (asset: LibraryAsset): {
    creation: AssetActionEntry[];
    management: AssetActionEntry[];
  } => {
    const kind = getAssetKind(asset);
    const previewUrl = getAssetMediaUrl(asset);

    let creation: AssetActionEntry[];
    if (kind === 'image') {
      creation = [
        {
          id: 'img-to-video',
          label: '以此图生视频',
          desc: '设为首帧直接生成动态镜头',
          icon: <Film className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('video', { subMode: 'video', assetId: asset.id, previewUrl }),
        },
        {
          id: 'img-edit',
          label: '局部改图与换装',
          desc: '涂抹改服装、换背景或重绘细节',
          icon: <Wand2 className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('image', { subMode: 'image_edit', assetId: asset.id, previewUrl }),
        },
        {
          id: 'img-layers',
          label: '一键拆透明图层',
          desc: '自动分离主体、前景与背景图层',
          icon: <Layers className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('image', { subMode: 'image_layers', assetId: asset.id, previewUrl }),
        },
        {
          id: 'img-digital-human',
          label: '数字人口播',
          desc: '以本图人物驱动口播视频与唇形同步',
          icon: <UserSquare2 className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('video', { subMode: 'digital_human', assetId: asset.id, previewUrl }),
        },
        {
          id: 'img-refpack',
          label: '存入角色/场景/道具参考包',
          desc: '锁定外观特征，跨镜 @ 直接调用',
          icon: <UserCheck className="h-3.5 w-3.5" />,
          run: () => handleSaveToRefPack(asset),
        },
      ];
    } else if (kind === 'video') {
      creation = [
        {
          id: 'vid-enhance',
          label: '4K 超分与 60fps 补帧',
          desc: '画质放大与高帧率运动平滑',
          icon: <Zap className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('video', { subMode: 'video_enhance', assetId: asset.id, previewUrl }),
        },
        {
          id: 'vid-edit',
          label: '局部精修与去物',
          desc: '局部重拍、消除杂物或替换文字',
          icon: <Wand2 className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('video', { subMode: 'video_edit', assetId: asset.id, previewUrl }),
        },
        {
          id: 'vid-shorts',
          label: '智能切竖屏',
          desc: '自动识别高光切 9:16 短视频',
          icon: <Scissors className="h-3.5 w-3.5" />,
          run: () =>
            navigate(
              `/viral?view=shorts&assetId=${encodeURIComponent(asset.id)}&projectId=${encodeURIComponent(projectId)}`,
            ),
        },
        {
          id: 'vid-timeline',
          label: '加入多轨时间线',
          desc: '放入 V1 视频轨，不中断当前浏览',
          icon: <Film className="h-3.5 w-3.5" />,
          run: () => handleSendToTimeline(asset, 'V1'),
        },
        {
          id: 'vid-breakdown',
          label: '送入爆款拆解',
          desc: '拉片提取节奏骨架并支持本土改编',
          icon: <SplitSquareHorizontal className="h-3.5 w-3.5" />,
          run: () =>
            navigate(
              `/viral?view=breakdown&assetId=${encodeURIComponent(asset.id)}&projectId=${encodeURIComponent(projectId)}`,
            ),
        },
      ];
    } else {
      creation = [
        {
          id: 'aud-clean',
          label: '降噪与语音转字幕',
          desc: '清理环境底噪并自动生成时间码字幕',
          icon: <Mic className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('audio', { subMode: 'audio_clean', assetId: asset.id, previewUrl }),
        },
        {
          id: 'aud-digital-human',
          label: '驱动数字人口播',
          desc: '以本音频驱动人物形象生成口播视频',
          icon: <UserSquare2 className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('video', { subMode: 'digital_human', assetId: asset.id, previewUrl }),
        },
        {
          id: 'aud-lipsync',
          label: '驱动人物口型同步',
          desc: '将本音轨对口型同步至既有视频镜头',
          icon: <Sparkles className="h-3.5 w-3.5" />,
          run: () => openStudioDrawer('audio', { subMode: 'audio_lipsync', assetId: asset.id, previewUrl }),
        },
        {
          id: 'aud-timeline',
          label: '加入多轨时间线',
          desc: '挂载到 A1 音轨，不中断当前浏览',
          icon: <Music className="h-3.5 w-3.5" />,
          run: () => handleSendToTimeline(asset, 'A1'),
        },
      ];
    }

    const inspectEntry: AssetActionEntry = {
      id: 'open-inspector',
      label: '打开专属操控台',
      desc: '在右侧原地展开精修、超分、转存对象与时间线调度',
      icon: <SlidersHorizontal className="h-3.5 w-3.5" />,
      run: () => handleInspectAsset(asset),
    };

    const management: AssetActionEntry[] = [
      {
        id: 'mgr-lightbox',
        label: '高清预览灯箱',
        icon: <Maximize2 className="h-3.5 w-3.5" />,
        run: () => setLightboxAsset(asset),
      },
      {
        id: 'mgr-popout',
        label: '独立窗口打开监看',
        icon: <ExternalLink className="h-3.5 w-3.5" />,
        run: () =>
          window.open(
            `/preview/${encodeURIComponent(asset.id)}`,
            '_blank',
            'width=1180,height=720,noopener',
          ),
      },
      {
        id: 'mgr-autotag',
        label: 'AI 自动打标',
        icon: <Sparkles className="h-3.5 w-3.5" />,
        run: () => void handleAutoTagAsset(asset),
      },
      {
        id: 'mgr-copy',
        label: '复制 @ 引用',
        icon: <Copy className="h-3.5 w-3.5" />,
        run: () => handleCopyMention(asset),
      },
      {
        id: 'mgr-delete',
        label: '删除该素材',
        icon: <Trash2 className="h-3.5 w-3.5" />,
        danger: true,
        run: () => setPendingDelete({ mode: 'single', asset }),
      },
    ];

    return { creation: [inspectEntry, ...creation], management };
  };

  const buildDropdownItems = (asset: LibraryAsset): StudioDropdownMenuItem[] => {
    const { creation, management } = buildAssetActionGroups(asset);
    const items: StudioDropdownMenuItem[] = [];
    creation.forEach((entry, idx) => {
      items.push({
        id: entry.id,
        label: entry.label,
        desc: entry.desc,
        icon: entry.icon,
        separatorBefore: idx === 1,
        onSelect: entry.run,
      });
    });
    management.forEach((entry, idx) => {
      items.push({
        id: entry.id,
        label: entry.label,
        icon: entry.icon,
        danger: entry.danger,
        separatorBefore: idx === 0 || Boolean(entry.danger),
        onSelect: entry.run,
      });
    });
    return items;
  };

  const getPrimaryHoverActions = (asset: LibraryAsset): Array<{
    id: string;
    label: string;
    title: string;
    icon: React.ReactNode;
    run: () => void;
  }> => {
    const kind = getAssetKind(asset);
    const previewUrl = getAssetMediaUrl(asset);
    if (kind === 'image') {
      return [
        {
          id: 'quick-i2v',
          label: '图生视频',
          title: '以此图作为首帧直接生成动态视频',
          icon: <Film className="h-3 w-3" />,
          run: () => openStudioDrawer('video', { subMode: 'video', assetId: asset.id, previewUrl }),
        },
        {
          id: 'quick-edit-layers',
          label: '改图/拆图层',
          title: '局部改图、换装或一键拆透明图层',
          icon: <Wand2 className="h-3 w-3" />,
          run: () => openStudioDrawer('image', { subMode: 'image_edit', assetId: asset.id, previewUrl }),
        },
      ];
    }
    if (kind === 'video') {
      return [
        {
          id: 'quick-4k',
          label: '4K 超分',
          title: '4K 超分放大与 60fps 丝滑补帧',
          icon: <Zap className="h-3 w-3" />,
          run: () => openStudioDrawer('video', { subMode: 'video_enhance', assetId: asset.id, previewUrl }),
        },
        {
          id: 'quick-timeline',
          label: '加入时间线',
          title: '加入多轨时间线（V1 视频轨，不中断当前浏览）',
          icon: <Scissors className="h-3 w-3" />,
          run: () => handleSendToTimeline(asset, 'V1'),
        },
      ];
    }
    return [
      {
        id: 'quick-asr',
        label: '转字幕',
        title: '降噪并自动识别生成精准时间码字幕',
        icon: <Mic className="h-3 w-3" />,
        run: () => openStudioDrawer('audio', { subMode: 'audio_clean', assetId: asset.id, previewUrl }),
      },
      {
        id: 'quick-lipsync',
        label: '对口型',
        title: '以本音频驱动人物口型同步或数字人口播',
        icon: <UserSquare2 className="h-3 w-3" />,
        run: () => openStudioDrawer('audio', { subMode: 'audio_lipsync', assetId: asset.id, previewUrl }),
      },
    ];
  };

  const handleLoadQuota = async () => {
    const nextOpen = !showQuota;
    setShowQuota(nextOpen);
    if (!nextOpen || !backendOnline) return;
    try {
      const q = await narralumeApi.getStorageQuota();
      setQuotaInfo(q);
    } catch (err) {
      setToast(`查询存储空间配额失败：${formatApiError(err)}`, 'error');
    }
  };

  const handleSafeGc = async (dryRun: boolean) => {
    if (!backendOnline) {
      setToast('主控服务未连接，无法扫描或回收本地存储缓存', 'warning');
      return;
    }
    try {
      const res = await narralumeApi.runStorageGc(dryRun);
      setToast(
        dryRun
          ? `安全扫描完成：发现 ${String(res.reclaimed_blobs_count)} 个无引用孤儿文件（受保护引用 ${String(res.protected_referenced_count)} 项）`
          : `已安全回收 ${String(res.reclaimed_blobs_count)} 个孤儿缓存，受引用素材零损失`,
        'success',
      );
      const q = await narralumeApi.getStorageQuota();
      setQuotaInfo(q);
    } catch (err) {
      setToast(`存储清理失败：${formatApiError(err)}`, 'error');
    }
  };

  return (
    <div
      className={`space-y-4 rounded-2xl transition-colors ${dragOver ? 'ring-2 ring-[var(--accent)]' : ''}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragOver(true);
      }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragOver(false);
        if (e.dataTransfer.files?.length) uploadFiles(e.dataTransfer.files);
      }}
    >
      {/* Top Toolbar: Upload + Search + Filters + Grid/List View Toggle */}
      <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <label className="btn-iris flex cursor-pointer items-center gap-2 rounded-full px-4 py-2 text-[13px] font-medium">
            <Upload className="h-4 w-4" />
            <span>{uploadPct !== null ? `分片校验上传 ${uploadPct}%` : '上传视频 / 图片 / 音频'}</span>
            <input
              type="file"
              multiple
              onChange={(e) => {
                if (e.target.files) uploadFiles(e.target.files);
                e.target.value = '';
              }}
              className="hidden"
            />
          </label>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--muted-dim)]" />
            <input
              type="text"
              data-testid="asset-search-input"
              value={searchText}
              onChange={(e) => {
                const next = e.target.value;
                setSearchText(next);
                if (!next.trim()) {
                  setSemanticHitScores(null);
                  setSemanticNotice(null);
                  void loadAssets(true, '');
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  if (semanticMode) {
                    void runSemanticSearch(searchText);
                  } else {
                    void loadAssets(false, searchText);
                  }
                }
              }}
              placeholder={semanticMode ? '描述画面、氛围或标签进行语义检索...' : '搜索文件名、标签或集合...'}
              className="w-[220px] rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] py-1.5 pl-8 pr-7 text-[12.5px]"
            />
            {searchText && (
              <button
                type="button"
                aria-label="清空搜索词并恢复全部素材"
                title="清空搜索词并恢复全部素材"
                onClick={() => {
                  setSearchText('');
                  setSemanticHitScores(null);
                  setSemanticNotice(null);
                  void loadAssets(true, '');
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[12px] text-[var(--muted)] hover:text-[var(--text)]"
              >
                ×
              </button>
            )}
          </div>

          <button
            type="button"
            data-testid="asset-semantic-search-toggle"
            disabled={semanticBusy}
            onClick={() => {
              if (!semanticMode) {
                setSemanticMode(true);
                if (searchText.trim()) {
                  void runSemanticSearch(searchText);
                }
              } else if (searchText.trim() && semanticHitScores === null) {
                void runSemanticSearch(searchText);
              } else {
                setSemanticMode(false);
                setSemanticHitScores(null);
                setSemanticNotice(null);
                void loadAssets(false);
              }
            }}
            title={
              semanticMode
                ? '已开启语义智能检索（输入描述后回车即可按语义匹配，再次点击切回文件名检索）'
                : '开启语义智能检索（跨项目按画面语义、标签与描述匹配素材）'
            }
            className={`flex items-center gap-1 rounded-full border px-3 py-1.5 text-[12px] transition disabled:opacity-50 ${
              semanticMode
                ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{semanticBusy ? '检索中…' : '语义智能检索'}</span>
          </button>

          {semanticMode && searchText.trim() && (
            <button
              type="button"
              data-testid="asset-semantic-search-run"
              disabled={semanticBusy}
              onClick={() => void runSemanticSearch(searchText)}
              className="rounded-full border border-[var(--accent)] bg-[var(--accent)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--on-accent)] hover:opacity-90 disabled:opacity-50"
            >
              立即检索
            </button>
          )}

          <div className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-0.5 text-[11.5px]">
            {(
              [
                ['all', '全部'],
                ['image/', '图片'],
                ['video/', '视频'],
                ['audio/', '音频'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setMimeFilter(k)}
                className={`rounded-full px-2.5 py-1 ${mimeFilter === k ? 'bg-[var(--surface-raised)] font-medium text-[var(--text)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
              >
                {lbl}
              </button>
            ))}
          </div>

          <select
            value={collectionFilter}
            onChange={(e) => setCollectionFilter(e.target.value)}
            aria-label="按集合筛选"
            className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--text)]"
          >
            <option value="all">全部集合</option>
            {collections.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => setOnlyFavorites((v) => !v)}
            className={`flex items-center gap-1 rounded-full border px-3 py-1.5 text-[12px] ${
              onlyFavorites ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]' : 'border-[var(--border-subtle)] text-[var(--muted)]'
            }`}
          >
            <Star className="h-3.5 w-3.5" />
            <span>收藏</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {backendOnline && (
            <>
              <button
                type="button"
                data-testid="asset-duplicates-btn"
                onClick={async () => {
                  try {
                    const res = await narralumeApi.listAssetDuplicates();
                    setDupSummary(res);
                    setToast(
                      res.total_groups > 0
                        ? `检测到 ${res.total_groups} 组重复素材（内容指纹完全一致），可勾选清理冗余项`
                        : '扫描完成：素材库无重复文件，已全部内容寻址去重',
                    );
                  } catch (err) {
                    setToast(`查重失败：${formatApiError(err)}`, 'error');
                  }
                }}
                className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                <Copy className="h-3.5 w-3.5" />
                <span>查找重复</span>
              </button>
              <button
                type="button"
                data-testid="asset-storage-quota-btn"
                onClick={handleLoadQuota}
                className="flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1.5 text-[12px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                <HardDrive className="h-3.5 w-3.5" />
                <span>空间与回收</span>
              </button>
            </>
          )}
          <div className="flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] p-0.5">
            <button
              type="button"
              data-testid="asset-view-grid"
              onClick={() => setViewMode('grid')}
              title="网格视图"
              aria-label="网格视图"
              className={`rounded-full p-1.5 ${viewMode === 'grid' ? 'bg-[var(--surface-raised)] text-[var(--text)]' : 'text-[var(--muted)]'}`}
            >
              <Grid className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              data-testid="asset-view-list"
              onClick={() => setViewMode('list')}
              title="列表视图"
              aria-label="列表视图"
              className={`rounded-full p-1.5 ${viewMode === 'list' ? 'bg-[var(--surface-raised)] text-[var(--text)]' : 'text-[var(--muted)]'}`}
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </div>

      <WorkstationAgentStrip
        compact
        station="asset-library"
        projectId={projectId}
        agents={[
          {
            role: 'asset_librarian',
            label: '素材归档管理官',
            actionLabel: 'AI 归类与标签规划',
            hint: '分析当前素材库分布并生成清晰的集合命名、标签体系与跨项目复用建议',
          },
        ]}
        buildPrompt={() => {
          const sampleNames = visibleAssets.slice(0, 12).map((a) => formatCleanAssetTitle(a)).join('、');
          return `当前素材库共有 ${assets.length} 项素材（当前视图显示 ${visibleAssets.length} 项，已有集合：${collections.join('、') || '暂无'}，代表素材：${sampleNames || '暂无'}）。请给出清晰的集合分类方案、推荐标签体系与防重复用建议。`;
        }}
        buildContext={() => ({
          total_assets: assets.length,
          visible_assets: visibleAssets.length,
          collections,
          selected_count: selectedIds.length,
        })}
        onApplyResult={(_role, data) => {
          if (data.suggestions.length > 0 && selectedIds.length > 0) {
            setBatchTagInput(data.suggestions.slice(0, 3).map((s) => s.slice(0, 10)).join(', '));
          }
        }}
        applyLabel="填入批量标签草稿"
      />

      {/* Optional Storage Quota & Safe Reference-Counted GC Drawer (A26-05/06) */}
      {showQuota && quotaInfo && (
        <div className="surface-card flex flex-wrap items-center justify-between gap-3 p-4 text-[12.5px]">
          <div className="space-y-0.5">
            <div className="font-medium text-[var(--text)]">
              本地素材存储空间：已用 {String(quotaInfo.used_mb)} MB / 上限 {String(quotaInfo.quota_gb)} GB（磁盘剩余 {String(quotaInfo.disk_free_gb)} GB）
            </div>
            <div className="text-[11.5px] text-[var(--muted)]">
              项目正在使用的素材 {String(quotaInfo.referenced_objects)} 项 · 可安全清理的闲置缓存 {String(quotaInfo.orphan_objects_count)} 项
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleSafeGc(true)}
              className="rounded-lg border border-[var(--border)] px-3 py-1.5 text-[12px] hover:border-[var(--accent)]"
            >
              安全预检
            </button>
            <button
              type="button"
              onClick={() => handleSafeGc(false)}
              className="btn-iris rounded-lg px-3 py-1.5 text-[12px]"
            >
              清理无引用缓存
            </button>
          </div>
        </div>
      )}

      {semanticNotice && (
        <div
          data-testid="asset-semantic-notice"
          className="surface-card flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-[12px]"
        >
          <span className="flex items-center gap-1.5 text-[var(--text)]">
            <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
            <span>{semanticNotice}</span>
          </span>
          <button
            type="button"
            data-testid="asset-reset-all-btn"
            onClick={() => {
              setSearchText('');
              setSemanticMode(false);
              setSemanticHitScores(null);
              setSemanticNotice(null);
              void loadAssets(true, '');
            }}
            className="text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
          >
            切回全部素材
          </button>
        </div>
      )}

      {dupSummary && (
        <div className="surface-card flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-[12px]">
          <span className="text-[var(--text)]">
            {dupSummary.total_groups > 0
              ? `发现 ${dupSummary.total_groups} 组完全相同的重复素材，可结合下方多选栏批量清理`
              : '素材库去重检查通过：当前无冗余重复文件'}
          </span>
          <button type="button" onClick={() => setDupSummary(null)} className="text-[11px] text-[var(--muted)] hover:text-[var(--text)]">
            关闭提示
          </button>
        </div>
      )}

      {/* Multi-Select Batch Action Toolbar (A01-07, A02-07) */}
      {selectedIds.length > 0 && (() => {
        const singleSelected = selectedIds.length === 1 ? assets.find((a) => a.id === selectedIds[0]) : undefined;
        return (
          <div
            data-testid="asset-batch-bar"
            className="surface-card space-y-2.5 border-[var(--accent)]/60 bg-[var(--accent-soft)]/50 px-4 py-3 text-[12px]"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-medium text-[var(--text)]">
                <CheckSquare className="h-4 w-4 text-[var(--accent)]" />
                <span>已选中 {selectedIds.length} 项素材</span>
                <button type="button" onClick={() => setSelectedIds([])} className="text-[11px] text-[var(--muted)] underline">
                  取消全选
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={batchTagInput}
                  onChange={(e) => setBatchTagInput(e.target.value)}
                  placeholder="批量打标（逗号分隔）"
                  className="w-[140px] rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
                />
                <button type="button" onClick={() => runBatch('tag')} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 hover:border-[var(--accent)]">
                  <Tag className="mr-1 inline h-3 w-3" />打标
                </button>

                <input
                  type="text"
                  value={batchCollectionInput}
                  onChange={(e) => setBatchCollectionInput(e.target.value)}
                  placeholder="移入集合名"
                  className="w-[110px] rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
                />
                <button type="button" onClick={() => runBatch('move_collection')} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 hover:border-[var(--accent)]">
                  <FolderInput className="mr-1 inline h-3 w-3" />归集
                </button>

                {projects.length > 0 && (
                  <>
                    <select
                      value={copyTargetProjectId || projects[0]?.id || ''}
                      onChange={(e) => setCopyTargetProjectId(e.target.value)}
                      className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1 text-[11.5px]"
                    >
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                    <button type="button" onClick={() => runBatch('copy_to_project')} className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 hover:border-[var(--accent)]">
                      <Copy className="mr-1 inline h-3 w-3" />跨项目复用
                    </button>
                  </>
                )}

                <button
                  type="button"
                  onClick={() => runBatch('delete')}
                  className="rounded-lg border border-[var(--error)]/50 px-2.5 py-1 text-[var(--error)] hover:bg-[var(--error)]/10"
                >
                  <Trash2 className="mr-1 inline h-3 w-3" />删除
                </button>
              </div>
            </div>
            {singleSelected && (
              <div className="border-t border-[var(--border-subtle)] pt-2">
                <ContextualActionBar
                  compact
                  objectType={getAssetKind(singleSelected)}
                  projectId={projectId}
                  assetId={singleSelected.id}
                  previewUrl={getAssetMediaUrl(singleSelected)}
                  label={singleSelected.original_name}
                />
              </div>
            )}
          </div>
        );
      })()}

      {/* Grid or List View (A01-03) */}
      {visibleAssets.length === 0 ? (
        <div className="surface-card flex flex-col items-center justify-center gap-2 py-14 text-center text-[13px] text-[var(--muted)]">
          <Layers className="h-7 w-7 text-[var(--muted-dim)]" />
          <div>当前筛选下暂无素材，可将视频、图片或音频文件直接拖入此处入库。</div>
        </div>
      ) : viewMode === 'grid' ? (
        <div className="space-y-4">
          <div data-testid="asset-grid-view" className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {visibleAssets.slice(0, visibleLimit).map((a) => {
              const checked = selectedIds.includes(a.id);
              const isInspected = selectedStudioObject?.kind === 'asset' && selectedStudioObject.id === a.id;
              const isVisual = a.mime.startsWith('image/') || a.mime.startsWith('video/');
              const thumb = a.thumb_url || (isVisual && a.content_url ? a.content_url : null);
              const friendlyTitle = formatCleanAssetTitle(a);
              const quickActions = getPrimaryHoverActions(a);
              const isMenuOpen = openMenuAssetId === a.id;

              return (
                <div
                  key={a.id}
                  data-testid={`asset-card-${a.id}`}
                  onClick={() => handleInspectAsset(a)}
                  onDoubleClick={() => setLightboxAsset(a)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setContextMenu({ x: e.clientX, y: e.clientY, asset: a });
                  }}
                  className={`surface-card group relative cursor-pointer overflow-hidden transition-all ${
                    isInspected
                      ? 'border-[var(--accent)] ring-2 ring-[var(--accent)]/25 shadow-sm'
                      : checked
                        ? 'ring-2 ring-[var(--accent)]'
                        : 'hover:border-[var(--accent)]/60'
                  }`}
                >
                  {/* Top-left selection checkbox */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleSelect(a.id);
                    }}
                    onDoubleClick={(e) => e.stopPropagation()}
                    aria-label={`选择 ${friendlyTitle}`}
                    className={`absolute left-2.5 top-2.5 z-20 rounded-md p-1 transition ${
                      checked ? 'bg-white text-[#111318] shadow' : 'bg-black/60 text-white/90 hover:bg-black/80'
                    }`}
                  >
                    {checked ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4" />}
                  </button>

                  {/* Top-right quick lightbox + full Object-First action menu (···) */}
                  <div
                    className={`absolute right-2.5 top-2.5 z-20 flex items-center gap-1 transition-opacity ${
                      isMenuOpen || isInspected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                    }`}
                    onClick={(e) => e.stopPropagation()}
                    onDoubleClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setLightboxAsset(a);
                      }}
                      title="全屏预览与标签编辑（或双击卡片）"
                      aria-label="全屏预览"
                      className="rounded-md bg-black/65 p-1.5 text-white/90 backdrop-blur-xs transition hover:bg-black/85"
                    >
                      <Maximize2 className="h-3.5 w-3.5" />
                    </button>
                    <StudioDropdownMenu
                      open={isMenuOpen}
                      onOpenChange={(v) => setOpenMenuAssetId(v ? a.id : null)}
                      align="end"
                      side="bottom"
                      contentClassName="w-[244px]"
                      testId={`asset-card-menu-${a.id}`}
                      items={buildDropdownItems(a)}
                      trigger={
                        <button
                          type="button"
                          aria-label={`更多操作：${friendlyTitle}`}
                          title="打开专属操控台或展开全部 AI 创作与管理能力"
                          className="rounded-md bg-black/65 p-1.5 text-white/90 backdrop-blur-xs transition hover:bg-black/85"
                        >
                          <MoreHorizontal className="h-3.5 w-3.5" />
                        </button>
                      }
                    />
                  </div>

                  {/* Neutral dark preview stage with hover Object-First quick-creation bar */}
                  <div
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleInspectAsset(a);
                      }
                    }}
                    className="relative flex aspect-[16/10] w-full cursor-pointer items-center justify-center overflow-hidden bg-[#151515]"
                  >
                    {thumb ? (
                      <MediaPreview src={thumb} mime={a.mime} alt={friendlyTitle} className="h-full w-full object-cover" />
                    ) : a.mime.startsWith('video/') ? (
                      <Film className="h-9 w-9 text-[var(--muted-dim)]" />
                    ) : a.mime.startsWith('audio/') ? (
                      <Music className="h-9 w-9 text-[var(--muted-dim)]" />
                    ) : (
                      <ImageIcon className="h-9 w-9 text-[var(--muted-dim)]" />
                    )}

                    {/* Media type pill (idle state) */}
                    <span
                      className={`pointer-events-none absolute bottom-2 left-2 rounded-md bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-white backdrop-blur-sm transition-opacity ${
                        isMenuOpen ? 'opacity-0' : 'group-hover:opacity-0'
                      }`}
                    >
                      {getAssetMediaKindLabel(a.mime)}
                    </span>

                    {/* Hover Object-First Quick Actions Bar (2 primary media-matched actions, no checkbox needed) */}
                    <div
                      data-testid={`asset-card-quick-actions-${a.id}`}
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                      className={`absolute inset-x-0 bottom-0 z-10 flex items-center gap-1.5 bg-gradient-to-t from-black/85 via-black/55 to-transparent px-2.5 pb-2.5 pt-7 transition-opacity ${
                        isMenuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'
                      }`}
                    >
                      {quickActions.map((act, idx) => (
                        <button
                          key={act.id}
                          type="button"
                          title={act.title}
                          onClick={(e) => {
                            e.stopPropagation();
                            act.run();
                          }}
                          className={`flex flex-1 items-center justify-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium whitespace-nowrap backdrop-blur-sm transition ${
                            idx === 0
                              ? 'bg-[var(--accent)] text-[var(--on-accent)] hover:opacity-95'
                              : 'border border-white/25 bg-black/55 text-white hover:border-white/50 hover:bg-black/75'
                          }`}
                        >
                          {act.icon}
                          <span>{act.label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <div className="truncate text-[13px] font-medium text-[var(--text)]" title={a.original_name}>
                        {friendlyTitle}
                      </div>
                      <div className="flex shrink-0 items-center gap-1.5">
                        {isInspected && (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                            <SlidersHorizontal className="h-2.5 w-2.5" />
                            <span>操控台</span>
                          </span>
                        )}
                        {a.favorite ? <Star className="h-3.5 w-3.5 shrink-0 fill-[var(--accent)] text-[var(--accent)]" /> : null}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1 text-[10.5px] text-[var(--muted)]">
                      <span className="rounded-full bg-[var(--bg)] px-2 py-0.5">{a.collection || '未分类素材'}</span>
                      {semanticHitScores && semanticHitScores[a.id] != null && (
                        <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-medium text-[var(--accent)]">
                          相关度 {Math.round(Math.min(1, Math.max(0, semanticHitScores[a.id])) * 100)}%
                        </span>
                      )}
                      {(a.tags || []).slice(0, 3).map((tg) => (
                        <span key={tg} className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--accent)]">
                          {tg}
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {visibleAssets.length > visibleLimit && (
            <div className="flex justify-center">
              <button
                type="button"
                onClick={() => setVisibleLimit((n) => n + 24)}
                className="rounded-full border border-[var(--border)] bg-[var(--surface)] px-5 py-1.5 text-[12.5px] text-[var(--muted)] hover:border-[var(--accent)] hover:text-[var(--text)]"
              >
                加载更多素材（已显示 {visibleLimit} / {visibleAssets.length}）
              </button>
            </div>
          )}
        </div>
      ) : (
        <div data-testid="asset-list-view" className="surface-card overflow-x-auto">
          <table className="w-full min-w-[740px] text-left text-[12.5px]">
            <thead className="border-b border-[var(--border-subtle)] bg-[var(--bg)]/60 text-[11.5px] text-[var(--muted)]">
              <tr>
                <th className="w-10 px-3 py-2.5">选</th>
                <th className="px-3 py-2.5">素材名称</th>
                <th className="px-3 py-2.5">类型</th>
                <th className="px-3 py-2.5">集合</th>
                <th className="px-3 py-2.5">标签</th>
                <th className="px-3 py-2.5 text-right">快捷操作</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-subtle)]">
              {visibleAssets.map((a) => {
                const checked = selectedIds.includes(a.id);
                const isInspected = selectedStudioObject?.kind === 'asset' && selectedStudioObject.id === a.id;
                const quickActions = getPrimaryHoverActions(a);
                return (
                  <tr
                    key={a.id}
                    onClick={() => handleInspectAsset(a)}
                    onDoubleClick={() => setLightboxAsset(a)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setContextMenu({ x: e.clientX, y: e.clientY, asset: a });
                    }}
                    className={`cursor-pointer transition-colors ${
                      isInspected
                        ? 'bg-[var(--accent-soft)]/55 ring-1 ring-inset ring-[var(--accent)]/40'
                        : 'hover:bg-[var(--surface-raised)]/40'
                    }`}
                  >
                    <td
                      className="px-3 py-2.5"
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <input type="checkbox" checked={checked} onChange={() => toggleSelect(a.id)} />
                    </td>
                    <td className="px-3 py-2.5 font-medium text-[var(--text)]">
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleInspectAsset(a);
                          }}
                          title={`${a.original_name}（单击在右侧打开操控台，双击全屏预览）`}
                          className="truncate text-left hover:text-[var(--accent)]"
                        >
                          {formatCleanAssetTitle(a)}
                        </button>
                        {isInspected && (
                          <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)]">
                            <SlidersHorizontal className="h-2.5 w-2.5" />
                            <span>操控台</span>
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-[var(--muted)]">
                      <span className="rounded-full bg-[var(--bg)] px-2 py-0.5 text-[11px]">{getAssetMediaKindLabel(a.mime)}</span>
                    </td>
                    <td className="px-3 py-2.5 text-[var(--muted)]">{a.collection || '未分类素材'}</td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap gap-1">
                        {(a.tags || []).slice(0, 4).map((t) => (
                          <span key={t} className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] text-[var(--accent)]">
                            {t}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td
                      className="px-3 py-2.5 text-right"
                      onClick={(e) => e.stopPropagation()}
                      onDoubleClick={(e) => e.stopPropagation()}
                    >
                      <div className="inline-flex items-center gap-1.5">
                        {quickActions.map((act) => (
                          <button
                            key={act.id}
                            type="button"
                            title={act.title}
                            onClick={act.run}
                            className="inline-flex items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-[11px] text-[var(--text)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                          >
                            {act.icon}
                            <span>{act.label}</span>
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => setLightboxAsset(a)}
                          title="全屏预览与标签编辑"
                          aria-label={`全屏预览：${formatCleanAssetTitle(a)}`}
                          className="rounded-lg border border-[var(--border)] p-1 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                        >
                          <Maximize2 className="h-3.5 w-3.5" />
                        </button>
                        <StudioDropdownMenu
                          align="end"
                          side="bottom"
                          contentClassName="w-[244px]"
                          items={buildDropdownItems(a)}
                          trigger={
                            <button
                              type="button"
                              aria-label={`更多操作：${formatCleanAssetTitle(a)}`}
                              className="rounded-lg border border-[var(--border)] p-1 text-[var(--muted)] transition hover:border-[var(--accent)] hover:text-[var(--text)]"
                            >
                              <MoreHorizontal className="h-3.5 w-3.5" />
                            </button>
                          }
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* Categorized Right-Click Context Menu: AI Creation & Refine + Asset Management */}
      {contextMenu && (() => {
        const { creation, management } = buildAssetActionGroups(contextMenu.asset);
        const menuLeft = Math.max(12, Math.min(contextMenu.x, window.innerWidth - 264));
        const menuTop = Math.max(12, Math.min(contextMenu.y, window.innerHeight - 440));
        return (
          <div
            data-testid="asset-context-menu"
            onClick={(e) => e.stopPropagation()}
            style={{ left: menuLeft, top: menuTop }}
            className="fixed z-[120] max-h-[calc(100vh-24px)] w-[248px] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[12px] shadow-2xl"
          >
            <div className="px-2.5 pb-1 pt-1 text-[10.5px] font-semibold tracking-wide text-[var(--muted)]">
              AI 创作与精修
            </div>
            {creation.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  item.run();
                  setContextMenu(null);
                }}
                className="flex w-full items-start gap-2 rounded-lg px-2.5 py-1.5 text-left text-[var(--text)] transition-colors hover:bg-[var(--surface-raised)]"
              >
                <span className="mt-0.5 shrink-0 text-[var(--accent)]">{item.icon}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12px] font-medium">{item.label}</span>
                  {item.desc && (
                    <span className="block truncate text-[10.5px] text-[var(--muted)]">{item.desc}</span>
                  )}
                </span>
              </button>
            ))}

            <div className="my-1.5 h-px bg-[var(--border-subtle)]" />

            <div className="px-2.5 pb-1 pt-0.5 text-[10.5px] font-semibold tracking-wide text-[var(--muted)]">
              资产管理
            </div>
            {management.map((item) => (
              <React.Fragment key={item.id}>
                {item.danger && <div className="my-1 h-px bg-[var(--border-subtle)]" />}
                <button
                  type="button"
                  onClick={() => {
                    item.run();
                    setContextMenu(null);
                  }}
                  className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors ${
                    item.danger
                      ? 'text-[var(--error)] hover:bg-[var(--error)]/10'
                      : 'text-[var(--text)] hover:bg-[var(--surface-raised)]'
                  }`}
                >
                  <span className="shrink-0">{item.icon}</span>
                  <span className="truncate">{item.label}</span>
                </button>
              </React.Fragment>
            ))}
          </div>
        );
      })()}

      {/* Commercial Confirm Dialog for Single & Batch Asset Deletion */}
      <StudioConfirmDialog
        open={Boolean(pendingDelete)}
        onOpenChange={(v) => !v && setPendingDelete(null)}
        testId="asset-delete-confirm-dialog"
        danger
        title={
          pendingDelete?.mode === 'batch'
            ? `确认删除选中的 ${pendingDelete.count} 项素材？`
            : `确认删除素材「${pendingDelete ? formatCleanAssetTitle(pendingDelete.asset) : ''}」？`
        }
        description="删除后该素材记录将从素材库移除；如已被时间线或参考包引用，请先确认不再需要后再执行。"
        confirmLabel="确认删除"
        cancelLabel="取消"
        onConfirm={handleConfirmDelete}
      />

      <MediaLightboxModal
        asset={lightboxAsset}
        projectId={projectId}
        backendOnline={backendOnline}
        onClose={() => setLightboxAsset(null)}
        onAssetUpdated={(upd) => setAssets((prev) => prev.map((x) => (x.id === upd.id ? { ...x, ...upd } : x)))}
        onToast={setToast}
      />
    </div>
  );
};
