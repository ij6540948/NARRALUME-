import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Box,
  Check,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Film,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  Scissors,
  Sparkles,
  Undo2,
  Upload,
  VolumeX,
  X,
} from 'lucide-react';

import { MediaPreview } from '@/components/MediaPreview';
import { StudioSelect } from '@/components/StudioControls';
import { formatFriendlyAssetName } from '@/components/VisualAssetPicker';
import { formatApiError, narralumeApi } from '@/lib/api';
import { formatFriendlyEngineLabel } from '@/lib/friendlyErrors';
import { useStudioStore } from '@/store/useStudioStore';
import type { ProjectRecord } from '@/lib/types';

export type ReinforceSectionId = 'transcript' | 'rough_cut' | 'previs';
export type SmartRoughCutModeId = 'talking_head' | 'montage_mix' | 'movie_recap' | 'batch_ad';

export interface ReinforceLibraryAsset {
  id: string;
  label: string;
  meta?: string;
  thumb?: string;
  targetTrack?: 'V1' | 'A1' | 'A2';
  kind?: 'video' | 'audio' | 'image';
  mime?: string;
}

export interface ReinforceEditingPanelsProps {
  project: ProjectRecord;
  libraryAssets: ReinforceLibraryAsset[];
  onTimelineUpdated: (timelineData: Record<string, unknown>, revisionId?: string) => void;
  onProjectRefresh: () => Promise<void> | void;
  initialSection?: ReinforceSectionId;
  activeSection?: ReinforceSectionId;
  onSectionChange?: (section: ReinforceSectionId) => void;
  onClose?: () => void;
}

interface TranscriptSegment {
  segment_id: string;
  start_s: number;
  end_s: number;
  text: string;
  is_silence?: boolean;
  confidence?: number | null;
}

interface RoughCutPresetMeta {
  label: string;
  description: string;
  upstream_reference?: string;
}

interface PrevisBridgeStatus {
  toonflow: { url: string; reachable: boolean; launch_hint: string; upstream_repo: string };
  blender_mcp: { endpoint: string; reachable: boolean; launch_hint: string; upstream_repo: string };
}

interface PrevisCompareEntry {
  key: string;
  label: string;
  depthUrl?: string;
  whiteboxUrl?: string;
  renderUrl?: string;
  extraAssets: Array<{ label: string; kind: string; url: string }>;
}

const DEFAULT_ROUGH_CUT_PRESETS: Record<SmartRoughCutModeId, RoughCutPresetMeta> = {
  talking_head: {
    label: '口播精简粗剪',
    description: '自动切除气口停顿、卡壳静音与重复口误，保留核心口播节奏并自动对齐字幕',
  },
  montage_mix: {
    label: '高燃混剪快切',
    description: '自动识别镜头切点并按高节奏节拍精简冗长片段，写入可编辑多轨时间线',
  },
  movie_recap: {
    label: '影视解说粗剪',
    description: '切分镜头并过滤空白过场，按叙事推进自动匹配解说字幕轨，保留全部切点可微调',
  },
  batch_ad: {
    label: '批量带货广告粗剪',
    description: '前 3 秒强动作开场 + 快切产品卖点 + 去停顿口播字幕，输出可替换镜头的广告时间线',
  },
};

const ROUGH_CUT_ORDER: SmartRoughCutModeId[] = ['talking_head', 'montage_mix', 'movie_recap', 'batch_ad'];

const IMAGE_OR_KEYFRAME_EXT_RE = /\.(png|jpe?g|webp|gif|bmp|avif|tiff?|svg)(\?|#|$)/i;
const NON_MEDIA_EXT_RE = /\.(json|zip|otio|mlt|srt|vtt|txt|pdf|xml|cube)(\?|#|$)/i;
const KEYFRAME_NAME_RE = /(^|[\s/_-])(ref_kf|narralume_keyframe|keyframe|kf_|mask_|still_|poster_|thumb_)/i;

function isEditableVideoOrAudioCandidate(opts: {
  kind?: string;
  mime?: string;
  label?: string;
  meta?: string;
  url?: string;
}): boolean {
  if (opts.kind === 'image') return false;
  const mime = String(opts.mime || '').trim().toLowerCase();
  if (
    mime.startsWith('image/') ||
    mime.includes('json') ||
    mime.includes('zip') ||
    mime.startsWith('text/') ||
    mime.startsWith('application/')
  ) {
    return false;
  }
  const meta = String(opts.meta || '').trim().toLowerCase();
  if (meta.includes('image/') || meta.includes('图片素材') || meta.includes('json') || meta.includes('zip')) {
    return false;
  }
  const label = String(opts.label || '').trim();
  const url = String(opts.url || '').trim();
  if (/^(AI\s*关键帧|局部编辑遮罩|参考图片|图片素材)/i.test(label)) return false;
  const haystack = `${label} ${url}`;
  if (IMAGE_OR_KEYFRAME_EXT_RE.test(haystack) || NON_MEDIA_EXT_RE.test(haystack) || KEYFRAME_NAME_RE.test(haystack)) {
    return false;
  }
  if (/\/thumbnail(\?|#|$)/i.test(url)) return false;
  return true;
}

function sanitizeRoughCutCopy(raw: string): string {
  return String(raw || '')
    .replace(/基于\s*PySceneDetect\s*自动切镜/gi, '智能识别镜头切点')
    .replace(/PySceneDetect/gi, '智能分镜切点识别')
    .replace(/WyattBlue\/auto[-_]?editor|auto[-_]?editor/gi, '智能节奏粗剪引擎')
    .replace(/faster[-_]?whisper|whisper/gi, '语音识别字幕引擎')
    .replace(/ffmpeg[_-]?silencedetect/gi, '智能静音识别')
    .replace(/OpenMontage[^\s，。]*/gi, '智能剪辑模板')
    .trim();
}

function formatCompareShotLabel(title: string | undefined | null, idx: number): string {
  const clean = String(title || '').trim();
  if (!clean) return `镜 ${String(idx + 1).padStart(2, '0')}`;
  if (/^(?:镜|第)/.test(clean)) return clean;
  return `镜 ${String(idx + 1).padStart(2, '0')} · ${clean}`;
}

function isRealBackendAssetId(id?: string | null): id is string {
  return Boolean(id && id.trim() && !id.startsWith('local-') && !id.startsWith('sub-') && id !== 'clip');
}

function extractAssetIdFromUrl(url?: string | null): string | null {
  if (!url) return null;
  const m = url.match(/\/api\/v1\/assets\/([^/?#]+)\/content/i);
  return m ? m[1] : null;
}

function toAssetContentUrl(assetId?: string | null): string | undefined {
  if (!isRealBackendAssetId(assetId)) return undefined;
  return `/api/v1/assets/${encodeURIComponent(assetId)}/content`;
}

function formatSec(sec: number): string {
  const safe = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const mins = Math.floor(safe / 60);
  const rem = safe - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

function isSilenceSegment(seg: TranscriptSegment): boolean {
  if (seg.is_silence) return true;
  const t = (seg.text || '').trim();
  return !t || /^\[?(静音|停顿|silence|pause|blank)\]?$/i.test(t);
}

function triggerJsonDownload(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function extractBundleMediaFromObj(obj: Record<string, unknown> | undefined): {
  depthUrl?: string;
  whiteboxUrl?: string;
  extraAssets: Array<{ label: string; kind: string; url: string }>;
} {
  if (!obj || typeof obj !== 'object') return { extraAssets: [] };
  const depthId = typeof obj.depth_asset_id === 'string' ? obj.depth_asset_id : undefined;
  const whiteboxId = typeof obj.whitebox_asset_id === 'string' ? obj.whitebox_asset_id : undefined;
  let depthUrl =
    (typeof obj.depth_url === 'string' && obj.depth_url) ||
    toAssetContentUrl(depthId);
  let whiteboxUrl =
    (typeof obj.whitebox_url === 'string' && obj.whitebox_url) ||
    toAssetContentUrl(whiteboxId);
  const extraAssets: Array<{ label: string; kind: string; url: string }> = [];

  const maybeAddNamedId = (key: string, label: string, kind: string) => {
    const val = obj[key];
    if (typeof val === 'string' && isRealBackendAssetId(val)) {
      const u = toAssetContentUrl(val);
      if (u) extraAssets.push({ label, kind, url: u });
    }
  };
  maybeAddNamedId('lineart_asset_id', '线稿参考', 'lineart');
  maybeAddNamedId('normal_asset_id', '法线贴图', 'normal');
  maybeAddNamedId('keyframe_asset_id', '关键帧参考', 'keyframe');

  // Support backend `toonflow_previs_bridge.py` `by_kind` structure (`depth_video`, `whitebox_video`, `lineart_video`, `normal_video`, `keyframes`)
  const byKind = obj.by_kind as Record<string, unknown> | undefined;
  if (byKind && typeof byKind === 'object') {
    const firstId = (arr: unknown): string | undefined =>
      Array.isArray(arr) && typeof arr[0] === 'string' && isRealBackendAssetId(arr[0]) ? arr[0] : undefined;
    if (!depthUrl) depthUrl = toAssetContentUrl(firstId(byKind.depth_video));
    if (!whiteboxUrl) whiteboxUrl = toAssetContentUrl(firstId(byKind.whitebox_video));
    const lineartId = firstId(byKind.lineart_video);
    const normalId = firstId(byKind.normal_video);
    const kfId = firstId(byKind.keyframes);
    if (lineartId) {
      const u = toAssetContentUrl(lineartId);
      if (u) extraAssets.push({ label: '线稿视频', kind: 'lineart', url: u });
    }
    if (normalId) {
      const u = toAssetContentUrl(normalId);
      if (u) extraAssets.push({ label: '法线视频', kind: 'normal', url: u });
    }
    if (kfId) {
      const u = toAssetContentUrl(kfId);
      if (u) extraAssets.push({ label: '预演关键帧', kind: 'keyframe', url: u });
    }
  }

  const rawAssets = Array.isArray(obj.assets) ? (obj.assets as Array<Record<string, unknown>>) : [];
  for (const item of rawAssets) {
    if (!item || typeof item !== 'object') continue;
    const aid = String(item.asset_id || item.id || '');
    const u =
      (typeof item.url === 'string' && item.url) ||
      (typeof item.download_url === 'string' && item.download_url) ||
      toAssetContentUrl(aid);
    if (!u) continue;
    const kind = String(item.role || item.kind || item.pass_type || item.category || '').toLowerCase();
    const name = String(item.filename || item.name || item.original_name || kind || aid);
    const haystack = `${kind} ${name}`.toLowerCase();
    if (!depthUrl && haystack.includes('depth')) {
      depthUrl = u;
    } else if (!whiteboxUrl && (haystack.includes('whitebox') || haystack.includes('clay') || haystack.includes('previs') || haystack.includes('blocking'))) {
      whiteboxUrl = u;
    } else {
      extraAssets.push({ label: name, kind: kind || 'previs', url: u });
    }
  }
  return { depthUrl, whiteboxUrl, extraAssets };
}

export const ReinforceEditingPanels: React.FC<ReinforceEditingPanelsProps> = ({
  project,
  libraryAssets,
  onTimelineUpdated,
  onProjectRefresh,
  initialSection = 'transcript',
  activeSection,
  onSectionChange,
  onClose,
}) => {
  const { backendOnline, setToast } = useStudioStore();
  const [internalSection, setInternalSection] = useState<ReinforceSectionId>(initialSection);

  useEffect(() => {
    if (initialSection) setInternalSection(initialSection);
  }, [initialSection]);

  const currentSection = activeSection ?? internalSection;
  const switchSection = (next: ReinforceSectionId) => {
    setInternalSection(next);
    onSectionChange?.(next);
  };

  // Deduplicated playable video/audio asset candidates (strictly excludes image keyframes / ref_kf_* / .png/.jpg/.webp)
  const videoAssets = useMemo(() => {
    const map = new Map<string, { id: string; label: string; thumb?: string }>();
    const libraryById = new Map(libraryAssets.map((a) => [a.id, a]));
    const tracks = project.timeline_data?.tracks ?? [];
    const v1 = tracks.find((t) => t.id === 'V1') || tracks.find((t) => t.kind === 'video');
    for (const c of v1?.clips ?? []) {
      const aid = isRealBackendAssetId(c.asset_id) ? c.asset_id : extractAssetIdFromUrl(c.preview_url);
      if (!aid || map.has(aid)) continue;
      const libRef = libraryById.get(aid);
      if (
        libRef &&
        !isEditableVideoOrAudioCandidate({
          kind: libRef.kind,
          mime: libRef.mime,
          label: libRef.label,
          meta: libRef.meta,
          url: libRef.thumb,
        })
      ) {
        continue;
      }
      if (!isEditableVideoOrAudioCandidate({ label: c.label, url: c.preview_url || undefined })) continue;
      map.set(aid, {
        id: aid,
        label: formatFriendlyAssetName({ original_name: c.label || aid, mime: libRef?.mime || 'video/mp4' }),
        thumb: c.preview_url || toAssetContentUrl(aid),
      });
    }
    for (const s of project.shots ?? []) {
      const aid = isRealBackendAssetId(s.asset_id) ? s.asset_id : extractAssetIdFromUrl(s.preview_url);
      if (!aid || map.has(aid)) continue;
      const libRef = libraryById.get(aid);
      if (
        libRef &&
        !isEditableVideoOrAudioCandidate({
          kind: libRef.kind,
          mime: libRef.mime,
          label: libRef.label,
          meta: libRef.meta,
          url: libRef.thumb,
        })
      ) {
        continue;
      }
      if (!isEditableVideoOrAudioCandidate({ label: s.title, url: s.preview_url || undefined })) continue;
      map.set(aid, {
        id: aid,
        label: formatFriendlyAssetName({ original_name: s.title || aid, mime: libRef?.mime || 'video/mp4' }),
        thumb: s.preview_url || toAssetContentUrl(aid),
      });
    }
    const orderedLibAssets = [
      ...libraryAssets.filter((a) => a.kind !== 'audio'),
      ...libraryAssets.filter((a) => a.kind === 'audio'),
    ];
    for (const a of orderedLibAssets) {
      if (!isRealBackendAssetId(a.id) || map.has(a.id)) continue;
      if (
        !isEditableVideoOrAudioCandidate({
          kind: a.kind,
          mime: a.mime,
          label: a.label,
          meta: a.meta,
          url: a.thumb,
        })
      ) {
        continue;
      }
      map.set(a.id, {
        id: a.id,
        label: formatFriendlyAssetName({ original_name: a.label || a.id, mime: a.mime }),
        thumb: a.thumb || toAssetContentUrl(a.id),
      });
    }
    return Array.from(map.values());
  }, [project.timeline_data, project.shots, libraryAssets]);

  // ---------------------------------------------------------------------------
  // Tab 1: 按文字剪视频 (补18)
  // ---------------------------------------------------------------------------
  const [transcriptAssetId, setTranscriptAssetId] = useState<string>('');
  const [transcriptSegments, setTranscriptSegments] = useState<TranscriptSegment[]>([]);
  const [transcriptEngine, setTranscriptEngine] = useState<string>('');
  const [transcriptDurationS, setTranscriptDurationS] = useState<number>(0);
  const [extractedAssetId, setExtractedAssetId] = useState<string | null>(null);
  const [deletedSegmentIds, setDeletedSegmentIds] = useState<Set<string>>(() => new Set());
  const [transcriptLoading, setTranscriptLoading] = useState(false);
  const [transcriptApplying, setTranscriptApplying] = useState(false);
  const [transcriptUndoing, setTranscriptUndoing] = useState(false);
  const [undoRevisionId, setUndoRevisionId] = useState<string | null>(null);
  const [transcriptNotice, setTranscriptNotice] = useState<string | null>(null);
  const [transcriptError, setTranscriptError] = useState<string | null>(null);

  useEffect(() => {
    if (!transcriptAssetId && videoAssets.length > 0) {
      setTranscriptAssetId(videoAssets[0].id);
    } else if (transcriptAssetId && videoAssets.length > 0 && !videoAssets.some((v) => v.id === transcriptAssetId)) {
      setTranscriptAssetId(videoAssets[0].id);
    }
  }, [videoAssets, transcriptAssetId]);

  useEffect(() => {
    setTranscriptSegments([]);
    setDeletedSegmentIds(new Set());
    setUndoRevisionId(null);
    setTranscriptNotice(null);
    setTranscriptError(null);
  }, [project.id]);

  const transcriptStats = useMemo(() => {
    let kept = 0;
    let deleted = 0;
    let savedSec = 0;
    let silenceCount = 0;
    for (const seg of transcriptSegments) {
      if (isSilenceSegment(seg)) silenceCount += 1;
      if (deletedSegmentIds.has(seg.segment_id)) {
        deleted += 1;
        savedSec += Math.max(0, Number(seg.end_s || 0) - Number(seg.start_s || 0));
      } else {
        kept += 1;
      }
    }
    return { kept, deleted, savedSec, silenceCount };
  }, [transcriptSegments, deletedSegmentIds]);

  const handleExtractTranscript = async () => {
    if (!backendOnline) {
      const msg = '主控服务未连接，请先启动主控服务后再提取字幕台词稿';
      setTranscriptError(msg);
      setToast(msg, 'warning');
      return;
    }
    setTranscriptLoading(true);
    setTranscriptError(null);
    setTranscriptNotice(null);
    try {
      const res = await narralumeApi.extractProjectTranscript(
        project.id,
        transcriptAssetId ? { asset_id: transcriptAssetId } : {},
      );
      setTranscriptSegments(res.segments || []);
      setTranscriptEngine(res.engine || 'asr');
      setTranscriptDurationS(Number(res.duration_s || 0));
      setExtractedAssetId(res.asset_id || transcriptAssetId || null);
      setDeletedSegmentIds(new Set());
      if ((res.segments || []).length === 0) {
        setTranscriptNotice('未识别到语音台词片段，请确认素材包含有效音轨或先导入带配音视频。');
      } else {
        setToast(`已提取 ${res.segments.length} 段字幕台词（${formatFriendlyEngineLabel(res.engine)}），点击任意句子即可标记删减`, 'success');
      }
    } catch (err) {
      const friendly = formatApiError(err);
      setTranscriptError(`提取台词稿失败：${friendly}`);
      setToast(`提取台词稿失败：${friendly}`, 'error');
    } finally {
      setTranscriptLoading(false);
    }
  };

  const toggleSegmentDeleted = (segId: string) => {
    setDeletedSegmentIds((prev) => {
      const next = new Set(prev);
      if (next.has(segId)) next.delete(segId);
      else next.add(segId);
      return next;
    });
  };

  const handleSelectAllSilences = () => {
    const silences = transcriptSegments.filter(isSilenceSegment).map((s) => s.segment_id);
    if (silences.length === 0) {
      setToast('当前台词稿中未检测到静音停顿片段', 'info');
      return;
    }
    setDeletedSegmentIds((prev) => {
      const next = new Set(prev);
      silences.forEach((id) => next.add(id));
      return next;
    });
    setToast(`已一键勾选 ${silences.length} 处静音停顿片段`, 'success');
  };

  const handleApplyTranscriptCuts = async () => {
    if (!backendOnline) {
      setToast('主控服务未连接，请先启动主控服务后再应用文字剪辑', 'warning');
      return;
    }
    if (deletedSegmentIds.size === 0) {
      setToast('请先点击勾选至少一条待删台词或静音停顿', 'warning');
      return;
    }
    setTranscriptApplying(true);
    setTranscriptError(null);
    try {
      const res = await narralumeApi.applyTranscriptCuts(project.id, {
        asset_id: extractedAssetId || transcriptAssetId || undefined,
        segments: transcriptSegments.map((s) => ({ ...s })),
        deleted_segment_ids: Array.from(deletedSegmentIds),
        ripple_subtitles: true,
        expected_revision: project.current_revision,
      });
      const savedUndo = res.undo_revision_id || project.current_revision || null;
      setUndoRevisionId(savedUndo);
      onTimelineUpdated(res.timeline_data, res.revision_id);
      const summary = `已按文字剪辑波纹同步 V1/A1/T1：保留 ${res.kept_intervals?.length ?? transcriptStats.kept} 段连续区间，精简约 ${transcriptStats.savedSec.toFixed(1)}s`;
      setTranscriptNotice(summary);
      setToast(summary, 'success');
    } catch (err) {
      const friendly = formatApiError(err);
      setTranscriptError(`应用文字剪辑失败：${friendly}`);
      setToast(`应用文字剪辑失败：${friendly}`, 'error');
    } finally {
      setTranscriptApplying(false);
    }
  };

  const handleUndoTranscriptCuts = async () => {
    if (!undoRevisionId) return;
    if (!backendOnline) {
      setToast('主控服务未连接，无法回退版本', 'warning');
      return;
    }
    setTranscriptUndoing(true);
    setTranscriptError(null);
    try {
      await narralumeApi.restoreProject(project.id, undoRevisionId, project.current_revision);
      await onProjectRefresh();
      setUndoRevisionId(null);
      setDeletedSegmentIds(new Set());
      setTranscriptNotice('已撤销上次文字剪辑，V1/A1/T1 多轨时间线已精确恢复至剪辑前状态。');
      setToast('已撤销上次文字剪辑，V1/A1/T1 多轨时间线已恢复', 'success');
    } catch (err) {
      const friendly = formatApiError(err);
      setTranscriptError(`撤销文字剪辑失败：${friendly}`);
      setToast(`撤销文字剪辑失败：${friendly}`, 'error');
    } finally {
      setTranscriptUndoing(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Tab 2: 智能粗剪 (补17)
  // ---------------------------------------------------------------------------
  const [roughPresets, setRoughPresets] = useState<Record<SmartRoughCutModeId, RoughCutPresetMeta>>(DEFAULT_ROUGH_CUT_PRESETS);
  const [roughMode, setRoughMode] = useState<SmartRoughCutModeId>('talking_head');
  const [selectedRoughAssets, setSelectedRoughAssets] = useState<string[]>([]);
  const [roughRunning, setRoughRunning] = useState(false);
  const [roughError, setRoughError] = useState<string | null>(null);
  const [roughResult, setRoughResult] = useState<{
    clips_created: number;
    removed_silence_s: number;
    original_duration_s: number;
    rough_cut_duration_s: number;
    engine: string;
    mode: string;
    editable: boolean;
  } | null>(null);

  useEffect(() => {
    if (!backendOnline) return;
    let alive = true;
    narralumeApi
      .getSmartRoughCutPresets()
      .then((res) => {
        if (!alive || !res) return;
        const raw = res as unknown as Record<string, unknown>;
        const mapCandidate =
          raw.modes_map && typeof raw.modes_map === 'object' && !Array.isArray(raw.modes_map)
            ? (raw.modes_map as Record<string, Partial<RoughCutPresetMeta>>)
            : !Array.isArray(raw.modes) && raw.modes && typeof raw.modes === 'object'
              ? (raw.modes as Record<string, Partial<RoughCutPresetMeta>>)
              : {};
        const arrCandidate = Array.isArray(raw.modes) ? (raw.modes as Array<Record<string, unknown>>) : [];
        setRoughPresets((prev) => {
          const merged = { ...prev };
          for (const key of ROUGH_CUT_ORDER) {
            const fromMap = mapCandidate[key];
            const fromArr = arrCandidate.find((item) => String(item.id || '') === key);
            const src = fromMap || (fromArr as Partial<RoughCutPresetMeta> | undefined);
            if (src) {
              merged[key] = {
                ...prev[key],
                ...(typeof src.label === 'string' && src.label ? { label: sanitizeRoughCutCopy(src.label) } : {}),
                ...(typeof src.description === 'string' && src.description
                  ? { description: sanitizeRoughCutCopy(src.description) }
                  : {}),
                ...(typeof src.upstream_reference === 'string' ? { upstream_reference: src.upstream_reference } : {}),
              };
            }
          }
          return merged;
        });
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [backendOnline]);

  useEffect(() => {
    setSelectedRoughAssets((prev) => {
      const validPrev = prev.filter((id) => videoAssets.some((a) => a.id === id));
      if (validPrev.length > 0) return validPrev;
      return videoAssets.slice(0, 6).map((a) => a.id);
    });
  }, [videoAssets]);

  const toggleRoughAsset = (id: string) => {
    setSelectedRoughAssets((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const handleRunSmartRoughCut = async () => {
    if (!backendOnline) {
      const msg = '主控服务未连接，请先启动主控服务后再生成智能粗剪时间线';
      setRoughError(msg);
      setToast(msg, 'warning');
      return;
    }
    if (selectedRoughAssets.length === 0) {
      const msg = '请至少勾选 1 个视频素材再执行智能粗剪';
      setRoughError(msg);
      setToast(msg, 'warning');
      return;
    }
    setRoughRunning(true);
    setRoughError(null);
    try {
      const res = await narralumeApi.runSmartRoughCut(project.id, {
        mode: roughMode,
        asset_ids: selectedRoughAssets,
        apply_to_timeline: true,
        expected_revision: project.current_revision,
      });
      const rawRes = res as unknown as Record<string, unknown>;
      const engineName =
        (typeof res.engine === 'string' && res.engine) ||
        (typeof rawRes.engine_used === 'string' && rawRes.engine_used) ||
        'auto-editor';
      setRoughResult({
        clips_created: res.clips_created,
        removed_silence_s: res.removed_silence_s,
        original_duration_s: res.original_duration_s,
        rough_cut_duration_s: res.rough_cut_duration_s,
        engine: engineName,
        mode: res.mode,
        editable: res.editable,
      });
      onTimelineUpdated(res.timeline_data, res.revision_id);
      setToast(
        `智能粗剪完成：生成 ${res.clips_created} 段可编辑片段 · 去除 ${Number(res.removed_silence_s || 0).toFixed(1)} 秒停顿`,
        'success',
      );
    } catch (err) {
      const friendly = formatApiError(err);
      setRoughError(`智能粗剪失败：${friendly}`);
      setToast(`智能粗剪失败：${friendly}`, 'error');
    } finally {
      setRoughRunning(false);
    }
  };

  // ---------------------------------------------------------------------------
  // Tab 3: 三维白模预演台 (补02)
  // ---------------------------------------------------------------------------
  const [previsStatus, setPrevisStatus] = useState<PrevisBridgeStatus | null>(null);
  const [previsProbing, setPrevisProbing] = useState(false);
  const [previsExporting, setPrevisExporting] = useState(false);
  const [previsImporting, setPrevisImporting] = useState(false);
  const [previsDirPath, setPrevisDirPath] = useState('');
  const [previsDragOver, setPrevisDragOver] = useState(false);
  const [previsError, setPrevisError] = useState<string | null>(null);
  const [previsImportResult, setPrevisImportResult] = useState<{
    imported_count: number;
    bound_shots: number;
    assets: Array<Record<string, unknown>>;
  } | null>(null);
  const [compareShotKey, setCompareShotKey] = useState<string>('');
  const [compareRefMode, setCompareRefMode] = useState<'depth' | 'whitebox'>('depth');
  const [comparePlaying, setComparePlaying] = useState(false);
  const [compareSeekSec, setCompareSeekSec] = useState(0);
  const zipInputRef = useRef<HTMLInputElement | null>(null);

  const probePrevisBridge = async () => {
    if (!backendOnline) return;
    setPrevisProbing(true);
    try {
      const res = await narralumeApi.getPrevisBridgeStatus();
      setPrevisStatus(res);
    } catch {
      // Keep graceful offline guidance if status endpoint is unreachable
    } finally {
      setPrevisProbing(false);
    }
  };

  useEffect(() => {
    if (backendOnline && currentSection === 'previs' && !previsStatus) {
      void probePrevisBridge();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backendOnline, currentSection]);

  const handleExportPrevisPacket = async () => {
    if (!backendOnline) {
      setToast('主控服务未连接，已本地导出剧本预演包 (.json)', 'info');
      triggerJsonDownload('previs_script_packet.json', {
        project_id: project.id,
        title: project.title,
        prompt: project.prompt,
        script_data: project.script_data || {},
        shots: project.shots || [],
      });
      return;
    }
    setPrevisExporting(true);
    setPrevisError(null);
    try {
      const res = await narralumeApi.exportPrevisScriptPacket(project.id);
      if (res.download_url) {
        const a = document.createElement('a');
        a.href = res.download_url;
        a.download = 'previs_script_packet.json';
        document.body.appendChild(a);
        a.click();
        a.remove();
      } else {
        triggerJsonDownload('previs_script_packet.json', res.packet || {});
      }
      setToast('已导出剧本预演包 (.json)，可直接导入本地三维白模预演台', 'success');
    } catch (err) {
      const friendly = formatApiError(err);
      setPrevisError(`导出剧本预演包失败：${friendly}`);
      setToast(`导出剧本预演包失败：${friendly}`, 'error');
    } finally {
      setPrevisExporting(false);
    }
  };

  const handleUploadPrevisZip = async (file: File | undefined | null) => {
    if (!file) return;
    if (!backendOnline) {
      setToast('主控服务未连接，请先启动主控服务后再上传预演导出包', 'warning');
      return;
    }
    setPrevisImporting(true);
    setPrevisError(null);
    try {
      const res = await narralumeApi.uploadPrevisBundleZip(project.id, file);
      const rawRes = res as unknown as Record<string, unknown>;
      const boundCount =
        typeof res.bound_shots === 'number'
          ? res.bound_shots
          : Object.keys((rawRes.shot_bindings as Record<string, unknown>) || {}).length;
      setPrevisImportResult({
        imported_count: res.imported_count,
        bound_shots: boundCount,
        assets: res.assets || [],
      });
      await onProjectRefresh();
      setToast(`已将 ${res.imported_count} 份三维预演素材回写至同一项目（已绑定 ${boundCount} 个分镜）`, 'success');
    } catch (err) {
      const friendly = formatApiError(err);
      setPrevisError(`上传预演导出包失败：${friendly}`);
      setToast(`上传预演导出包失败：${friendly}`, 'error');
    } finally {
      setPrevisImporting(false);
    }
  };

  const handleImportPrevisDir = async () => {
    const trimmed = previsDirPath.trim();
    if (!trimmed) {
      setToast('请先输入本机预演导出目录路径', 'warning');
      return;
    }
    if (!backendOnline) {
      setToast('主控服务未连接，请先启动主控服务后再读取本机预演目录', 'warning');
      return;
    }
    setPrevisImporting(true);
    setPrevisError(null);
    try {
      const res = await narralumeApi.importPrevisBundleDir(project.id, { bundle_dir: trimmed });
      const rawRes = res as unknown as Record<string, unknown>;
      const boundCount =
        typeof res.bound_shots === 'number'
          ? res.bound_shots
          : Object.keys((rawRes.shot_bindings as Record<string, unknown>) || {}).length;
      setPrevisImportResult({
        imported_count: res.imported_count,
        bound_shots: boundCount,
        assets: res.assets || [],
      });
      await onProjectRefresh();
      setToast(`已从本机目录回写 ${res.imported_count} 份预演素材并绑定至 ${boundCount} 个分镜`, 'success');
    } catch (err) {
      const friendly = formatApiError(err);
      setPrevisError(`读取本机预演目录失败：${friendly}`);
      setToast(`读取本机预演目录失败：${friendly}`, 'error');
    } finally {
      setPrevisImporting(false);
    }
  };

  // Discover previs_bundle references across shots, project.script_data, and latest import response
  const previsCompareEntries = useMemo<PrevisCompareEntry[]>(() => {
    const entries: PrevisCompareEntry[] = [];
    const v1Clips = project.timeline_data?.tracks?.find((t) => t.id === 'V1')?.clips ?? [];
    const rawScript = (project.script_data || {}) as Record<string, unknown>;
    const projectBundle = rawScript.previs_bundle as Record<string, unknown> | undefined;
    const projectShotBindings =
      projectBundle && typeof projectBundle.shot_bindings === 'object'
        ? (projectBundle.shot_bindings as Record<string, Record<string, unknown>>)
        : {};

    for (const [idx, shot] of (project.shots ?? []).entries()) {
      const rawShot = shot as unknown as Record<string, unknown>;
      const cam = (shot.camera || {}) as Record<string, unknown>;
      const bundle =
        (rawShot.previs_bundle as Record<string, unknown> | undefined) ||
        (cam.previs_bundle as Record<string, unknown> | undefined) ||
        projectShotBindings[shot.id] ||
        (cam.depth_asset_id || cam.whitebox_asset_id ? cam : undefined);
      const parsed = extractBundleMediaFromObj(bundle);
      if (parsed.depthUrl || parsed.whiteboxUrl || parsed.extraAssets.length > 0) {
        const matchedClip = v1Clips.find((c) => c.shot_id === shot.id);
        const renderUrl =
          shot.preview_url ||
          toAssetContentUrl(shot.asset_id) ||
          matchedClip?.preview_url ||
          toAssetContentUrl(matchedClip?.asset_id);
        entries.push({
          key: shot.id,
          label: formatCompareShotLabel(shot.title, idx),
          depthUrl: parsed.depthUrl,
          whiteboxUrl: parsed.whiteboxUrl,
          renderUrl,
          extraAssets: parsed.extraAssets,
        });
      }
    }

    if (projectBundle && typeof projectBundle === 'object') {
      const parsed = extractBundleMediaFromObj(projectBundle);
      if (parsed.depthUrl || parsed.whiteboxUrl || parsed.extraAssets.length > 0) {
        const firstRenderShot = (project.shots ?? []).find((s) => Boolean(s.preview_url || s.asset_id));
        const firstClip = v1Clips[0];
        const renderUrl =
          firstRenderShot?.preview_url ||
          toAssetContentUrl(firstRenderShot?.asset_id) ||
          firstClip?.preview_url ||
          toAssetContentUrl(firstClip?.asset_id);
        entries.push({
          key: 'project-previs-bundle',
          label: '项目级预演包（全局对比）',
          depthUrl: parsed.depthUrl,
          whiteboxUrl: parsed.whiteboxUrl,
          renderUrl,
          extraAssets: parsed.extraAssets,
        });
      }
    }

    if (entries.length === 0 && previsImportResult && previsImportResult.assets.length > 0) {
      const parsed = extractBundleMediaFromObj({ assets: previsImportResult.assets });
      if (parsed.depthUrl || parsed.whiteboxUrl || parsed.extraAssets.length > 0) {
        const firstRenderShot = (project.shots ?? []).find((s) => Boolean(s.preview_url || s.asset_id));
        const firstClip = v1Clips[0];
        entries.push({
          key: 'latest-previs-import',
          label: '刚刚导入的三维预演包',
          depthUrl: parsed.depthUrl,
          whiteboxUrl: parsed.whiteboxUrl,
          renderUrl:
            firstRenderShot?.preview_url ||
            toAssetContentUrl(firstRenderShot?.asset_id) ||
            firstClip?.preview_url ||
            toAssetContentUrl(firstClip?.asset_id),
          extraAssets: parsed.extraAssets,
        });
      }
    }

    return entries;
  }, [project.shots, project.script_data, project.timeline_data, previsImportResult]);

  const activeCompareEntry = useMemo(
    () => previsCompareEntries.find((e) => e.key === compareShotKey) || previsCompareEntries[0],
    [previsCompareEntries, compareShotKey],
  );

  useEffect(() => {
    if (!activeCompareEntry) return;
    if (compareRefMode === 'depth' && !activeCompareEntry.depthUrl && activeCompareEntry.whiteboxUrl) {
      setCompareRefMode('whitebox');
    } else if (compareRefMode === 'whitebox' && !activeCompareEntry.whiteboxUrl && activeCompareEntry.depthUrl) {
      setCompareRefMode('depth');
    }
  }, [activeCompareEntry, compareRefMode]);

  const leftPrevisUrl = activeCompareEntry
    ? compareRefMode === 'depth'
      ? activeCompareEntry.depthUrl || activeCompareEntry.whiteboxUrl
      : activeCompareEntry.whiteboxUrl || activeCompareEntry.depthUrl
    : undefined;

  return (
    <div
      data-testid="nle-reinforce-panels"
      className="flex h-full min-h-0 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] text-[var(--text)] shadow-[var(--shadow-float)]"
    >
      {/* Top Drawer Header & Tab Strip (compact & non-clipping on small viewports) */}
      <div className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--surface)] px-3 py-2">
        <div
          role="tablist"
          aria-label="智能剪辑与预演工具"
          className="flex min-w-0 items-center gap-1 overflow-x-auto rounded-xl bg-[var(--bg)] p-1 text-[11.5px] [scrollbar-width:none]"
        >
          {(
            [
              { id: 'transcript', label: '文字剪辑', icon: FileText },
              { id: 'rough_cut', label: '智能粗剪', icon: Sparkles },
              { id: 'previs', label: '三维预演', icon: Box },
            ] as const
          ).map((tab) => {
            const Icon = tab.icon;
            const active = currentSection === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`reinforce-tab-${tab.id}`}
                onClick={() => switchSection(tab.id)}
                className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 font-medium transition-colors ${
                  active
                    ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                    : 'text-[var(--muted)] hover:text-[var(--text)]'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>
        {onClose && (
          <button
            type="button"
            data-testid="reinforce-panel-close-btn"
            onClick={onClose}
            aria-label="收起智能剪辑与预演面板"
            className="shrink-0 rounded-full p-1 text-[var(--muted)] transition-colors hover:bg-[var(--surface-raised)] hover:text-[var(--text)]"
          >
            <X className="h-4 w-4" />
          </button>
        )}
      </div>

      {/* Scrollable Body */}
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-3.5 py-3 text-[12px]">
        {/* ==================== TAB 1: 按文字剪视频 (补18) ==================== */}
        {currentSection === 'transcript' && (
          <div data-testid="nle-transcript-edit-panel" className="space-y-3">
            <div className="space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[13.5px] font-semibold text-[var(--text)]">按文字剪视频</span>
                {transcriptEngine && (
                  <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2 py-0.5 text-[10.5px] text-[var(--muted)]">
                    识别引擎：{formatFriendlyEngineLabel(transcriptEngine)}
                  </span>
                )}
              </div>
              <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
                点击任意台词句子或一键勾选静音停顿即可划删，应用后将按帧边界波纹联动裁剪 V1 视频、A1 对白与 T1 字幕轨。
              </p>
            </div>

            {/* Video Asset Selector + Extract Trigger */}
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-2.5">
              <div className="min-w-[180px] flex-1">
                <div className="mb-1 text-[10.5px] text-[var(--muted)]">选择要提取台词的视频素材</div>
                {videoAssets.length > 0 ? (
                  <StudioSelect
                    value={transcriptAssetId}
                    onValueChange={setTranscriptAssetId}
                    ariaLabel="选择要提取台词的视频素材"
                    className="w-full"
                    options={videoAssets.map((a) => ({ value: a.id, label: a.label }))}
                  />
                ) : (
                  <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px] text-[var(--muted)]">
                    自动检测当前工程主轨视频（或先在左侧媒体库导入视频）
                  </div>
                )}
              </div>
              <button
                type="button"
                data-testid="transcript-extract-btn"
                disabled={transcriptLoading}
                onClick={() => void handleExtractTranscript()}
                className="btn-iris mt-4 inline-flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium disabled:opacity-50"
              >
                <FileText className="h-3.5 w-3.5" />
                <span>{transcriptLoading ? '提取中…' : '提取字幕台词稿'}</span>
              </button>
            </div>

            {transcriptError && (
              <div className="flex items-start gap-2 rounded-xl border border-[var(--error)]/45 bg-[var(--error)]/10 px-3 py-2 text-[11.5px] text-[var(--error)]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{transcriptError}</span>
              </div>
            )}

            {transcriptNotice && (
              <div className="flex items-start gap-2 rounded-xl border border-[var(--success)]/45 bg-[var(--success)]/10 px-3 py-2 text-[11.5px] text-[var(--text)]">
                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[var(--success)]" />
                <span>{transcriptNotice}</span>
              </div>
            )}

            {/* Interactive Transcript List */}
            {transcriptSegments.length > 0 ? (
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface-raised)] px-2.5 py-0.5 text-[11px] text-[var(--text)]">
                      保留 <strong>{transcriptStats.kept}</strong> 段 · 待删{' '}
                      <strong className="text-[var(--error)]">{transcriptStats.deleted}</strong> 段
                    </span>
                    <span className="timecode rounded-full border border-[var(--border-subtle)] bg-[var(--bg)] px-2.5 py-0.5 text-[11px] text-[var(--muted)]">
                      预计精简 {transcriptStats.savedSec.toFixed(1)}s
                      {transcriptDurationS > 0 ? ` / 总长 ${transcriptDurationS.toFixed(1)}s` : ''}
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      data-testid="transcript-select-silences-btn"
                      onClick={handleSelectAllSilences}
                      className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                    >
                      <VolumeX className="h-3 w-3 text-[var(--warning)]" />
                      <span>一键勾选全部静音停顿 ({transcriptStats.silenceCount})</span>
                    </button>
                    {deletedSegmentIds.size > 0 && (
                      <button
                        type="button"
                        onClick={() => setDeletedSegmentIds(new Set())}
                        className="rounded-full border border-[var(--border-subtle)] px-2 py-1 text-[11px] text-[var(--muted)] hover:text-[var(--text)]"
                      >
                        清空勾选
                      </button>
                    )}
                  </div>
                </div>

                <div className="max-h-[260px] space-y-1.5 overflow-y-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-2">
                  {transcriptSegments.map((seg) => {
                    const isDeleted = deletedSegmentIds.has(seg.segment_id);
                    const silence = isSilenceSegment(seg);
                    return (
                      <button
                        key={seg.segment_id}
                        type="button"
                        data-testid={`transcript-seg-${seg.segment_id}`}
                        onClick={() => toggleSegmentDeleted(seg.segment_id)}
                        className={`flex w-full items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-all ${
                          isDeleted
                            ? 'border-[var(--error)]/45 bg-[var(--error)]/10 text-[var(--muted)] line-through opacity-75'
                            : silence
                              ? 'border-dashed border-[var(--warning)]/45 bg-[var(--warning)]/8 text-[var(--muted)] hover:border-[var(--warning)]'
                              : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)]'
                        }`}
                      >
                        <span className="timecode mt-0.5 shrink-0 rounded bg-[var(--surface-raised)] px-1.5 py-0.5 text-[10px] text-[var(--muted)] no-underline">
                          {formatSec(seg.start_s)}–{formatSec(seg.end_s)}
                        </span>
                        <span className="min-w-0 flex-1 text-[12px] leading-snug">
                          {silence ? `[静音停顿 · ${(Math.max(0, seg.end_s - seg.start_s)).toFixed(1)}s]` : seg.text}
                        </span>
                        <span
                          className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] no-underline ${
                            isDeleted
                              ? 'bg-[var(--error)]/15 text-[var(--error)]'
                              : silence
                                ? 'bg-[var(--warning)]/15 text-[var(--warning)]'
                                : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                          }`}
                        >
                          {isDeleted ? '已删' : silence ? '停顿' : '保留'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--bg)]/40 px-4 py-6 text-center text-[11.5px] text-[var(--muted)]">
                点击上方「提取字幕台词稿」后，即可像编辑文档一样划删冗余句子与气口停顿，实时同步时间线多轨。
              </div>
            )}

            {/* Apply & 1-Click Undo Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
              <button
                type="button"
                data-testid="transcript-undo-cuts-btn"
                disabled={!undoRevisionId || transcriptUndoing}
                onClick={() => void handleUndoTranscriptCuts()}
                title={undoRevisionId ? '恢复剪辑前的 V1/A1/T1 完整时间线' : '应用文字剪辑后可一键撤销'}
                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span>{transcriptUndoing ? '正在恢复…' : '撤销上次文字剪辑'}</span>
              </button>
              <button
                type="button"
                data-testid="transcript-apply-cuts-btn"
                disabled={transcriptApplying || transcriptSegments.length === 0 || deletedSegmentIds.size === 0}
                onClick={() => void handleApplyTranscriptCuts()}
                className="btn-iris inline-flex items-center gap-1.5 rounded-full px-4 py-1.5 text-[12px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Scissors className="h-3.5 w-3.5" />
                <span>{transcriptApplying ? '正在波纹同步…' : '应用文字剪辑到时间线 (V1/A1/T1同步)'}</span>
              </button>
            </div>
          </div>
        )}

        {/* ==================== TAB 2: 智能粗剪 (补17) ==================== */}
        {currentSection === 'rough_cut' && (
          <div data-testid="nle-smart-rough-cut-panel" className="space-y-3">
            <div className="space-y-1">
              <div className="text-[13.5px] font-semibold text-[var(--text)]">智能粗剪（一键写入可编辑多轨时间线）</div>
              <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
                选择剪辑模式并勾选素材，自动切除静音停顿与冗长过场并输出标准多轨时间线，每段切点与字幕均可在下方继续精剪。
              </p>
            </div>

            {/* 4 Selectable Mode Cards */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {ROUGH_CUT_ORDER.map((modeId) => {
                const meta = roughPresets[modeId];
                const selected = roughMode === modeId;
                return (
                  <button
                    key={modeId}
                    type="button"
                    data-testid={`rough-cut-mode-${modeId}`}
                    onClick={() => setRoughMode(modeId)}
                    className={`flex flex-col items-start gap-1 rounded-xl border p-2.5 text-left transition-all ${
                      selected
                        ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-subtle)] bg-[var(--bg)]/55 hover:border-[var(--border)]'
                    }`}
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-[12.5px] font-semibold text-[var(--text)]">{meta.label}</span>
                      {selected && (
                        <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent)] text-[var(--on-accent)]">
                          <Check className="h-2.5 w-2.5" />
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] leading-snug text-[var(--muted)]">{meta.description}</p>
                  </button>
                );
              })}
            </div>

            {/* Multi-Select Video Asset Chips */}
            <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-medium text-[var(--text)]">
                  参与粗剪的视频素材（已选 {selectedRoughAssets.length} / {videoAssets.length}）
                </span>
                {videoAssets.length > 0 && (
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setSelectedRoughAssets(videoAssets.map((a) => a.id))}
                      className="text-[var(--accent)] hover:underline"
                    >
                      全选
                    </button>
                    <span className="text-[var(--border)]">|</span>
                    <button
                      type="button"
                      onClick={() => setSelectedRoughAssets([])}
                      className="text-[var(--muted)] hover:text-[var(--text)]"
                    >
                      清空
                    </button>
                  </div>
                )}
              </div>

              {videoAssets.length > 0 ? (
                <div className="flex max-h-[120px] flex-wrap gap-1.5 overflow-y-auto">
                  {videoAssets.map((asset) => {
                    const checked = selectedRoughAssets.includes(asset.id);
                    return (
                      <button
                        key={asset.id}
                        type="button"
                        data-testid={`rough-cut-asset-${asset.id}`}
                        onClick={() => toggleRoughAsset(asset.id)}
                        className={`inline-flex max-w-[220px] items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                          checked
                            ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                            : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
                        }`}
                      >
                        <Film className="h-3 w-3 shrink-0" />
                        <span className="truncate">{asset.label}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-3 text-center text-[11px] text-[var(--muted)]">
                  当前工程暂无已入库视频素材，请先在左侧媒体库导入本地视频或生成分镜画面。
                </div>
              )}
            </div>

            {roughError && (
              <div className="flex items-start gap-2 rounded-xl border border-[var(--error)]/45 bg-[var(--error)]/10 px-3 py-2 text-[11.5px] text-[var(--error)]">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{roughError}</span>
              </div>
            )}

            <button
              type="button"
              data-testid="rough-cut-run-btn"
              disabled={roughRunning || selectedRoughAssets.length === 0}
              onClick={() => void handleRunSmartRoughCut()}
              className="btn-iris flex w-full items-center justify-center gap-1.5 rounded-full py-2 text-[12.5px] font-medium disabled:cursor-not-allowed disabled:opacity-45"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>{roughRunning ? '正在分析切点并装配时间线…' : '生成可编辑粗剪时间线'}</span>
            </button>

            {roughResult && (
              <div
                data-testid="rough-cut-result-summary"
                className="space-y-1.5 rounded-xl border border-[var(--success)]/45 bg-[var(--success)]/10 p-3 text-[11.5px] text-[var(--text)]"
              >
                <div className="flex items-center gap-1.5 font-semibold text-[var(--text)]">
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" />
                  <span>
                    生成 {roughResult.clips_created} 段可编辑片段 · 去除 {Number(roughResult.removed_silence_s || 0).toFixed(1)} 秒停顿 · {formatFriendlyEngineLabel(roughResult.engine)}
                  </span>
                </div>
                <div className="timecode text-[11px] text-[var(--muted)]">
                  总时长压缩：{Number(roughResult.original_duration_s || 0).toFixed(1)}s → {Number(roughResult.rough_cut_duration_s || 0).toFixed(1)}s
                </div>
                <div className="text-[11px] text-[var(--muted)]">
                  粗剪结果已直接写入下方多轨时间线（V1/A1/T1），所有视频切片、转场与字幕仍可自由拖拽微调或按 Ctrl+Z 撤销。
                </div>
              </div>
            )}
          </div>
        )}

        {/* ==================== TAB 3: 三维白模预演台 (补02) ==================== */}
        {currentSection === 'previs' && (
          <div data-testid="nle-previs-bridge-panel" className="space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="text-[13.5px] font-semibold text-[var(--text)]">三维白模预演台</div>
                <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
                  导出当前剧本至本地三维预演台摆位演镜，再将白模、深度图、线稿与关键帧一键回写到同一项目进行对照出片。
                </p>
              </div>
              <button
                type="button"
                data-testid="previs-refresh-status-btn"
                disabled={previsProbing}
                onClick={() => void probePrevisBridge()}
                className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1 text-[11px] text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${previsProbing ? 'animate-spin' : ''}`} />
                <span>刷新状态</span>
              </button>
            </div>

            {/* Honest Bridge Probe Cards */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-2.5">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-semibold text-[var(--text)]">本地三维白模预演台 (Toonflow)</span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      previsStatus?.toonflow?.reachable
                        ? 'bg-[var(--success)]/15 text-[var(--success)]'
                        : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                    }`}
                  >
                    {previsStatus?.toonflow?.reachable ? '在线就绪' : '未连接'}
                  </span>
                </div>
                <div className="text-[10.5px] text-[var(--muted)]">三维白模摆位与机位运动预演</div>
                {previsStatus?.toonflow?.reachable ? (
                  <a
                    href={previsStatus.toonflow.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)] hover:underline"
                  >
                    <span>打开本地三维白模预演台</span>
                    <ExternalLink className="h-3 w-3" />
                  </a>
                ) : (
                  <p className="text-[10.5px] leading-snug text-[var(--muted)]">
                    请在本机启动本地三维白模预演台（默认端口 3000），完成机位预演后导出预演导出包 (.zip) 回传即可。
                  </p>
                )}
              </div>

              <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/55 p-2.5">
                <div className="flex items-center justify-between gap-1.5">
                  <span className="font-semibold text-[var(--text)]">本地 3D 搭景桥接 (Blender)</span>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                      previsStatus?.blender_mcp?.reachable
                        ? 'bg-[var(--success)]/15 text-[var(--success)]'
                        : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                    }`}
                  >
                    {previsStatus?.blender_mcp?.reachable ? '在线就绪' : '未连接'}
                  </span>
                </div>
                <div className="text-[10.5px] text-[var(--muted)]">外部 3D 自动搭景与摄影机路径同步</div>
                <p className="text-[10.5px] leading-snug text-[var(--muted)]">
                  {previsStatus?.blender_mcp?.reachable
                    ? '本地 3D 搭景桥接服务已就绪，可直接协同外部搭景与摄影机路径导入。'
                    : '如需在 Blender 内自动搭景或同步镜头路径，启动本地 3D 搭景桥接服务后刷新状态即可。'}
                </p>
              </div>
            </div>

            {/* Step 1: Export Script Packet */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="text-[12px] font-medium text-[var(--text)]">1. 导出当前剧本结构到预演台</div>
                <div className="text-[10.5px] text-[var(--muted)]">生成剧本预演包 (.json)，含分场、镜头号与机位描述</div>
              </div>
              <button
                type="button"
                data-testid="previs-export-script-btn"
                disabled={previsExporting}
                onClick={() => void handleExportPrevisPacket()}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-1.5 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5 text-[var(--accent)]" />
                <span>{previsExporting ? '导出中…' : '导出当前剧本到预演台'}</span>
              </button>
            </div>

            {/* Step 2: Upload ZIP Dropzone + Optional Local Dir Import */}
            <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
              <div className="text-[12px] font-medium text-[var(--text)]">2. 回写预演导出包 (.zip) 到同一项目</div>
              <input
                ref={zipInputRef}
                type="file"
                accept=".zip"
                data-testid="previs-upload-zip-input"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = '';
                  void handleUploadPrevisZip(f);
                }}
              />
              <div
                role="button"
                tabIndex={0}
                onClick={() => !previsImporting && zipInputRef.current?.click()}
                onKeyDown={(e) => {
                  if ((e.key === 'Enter' || e.key === ' ') && !previsImporting) {
                    e.preventDefault();
                    zipInputRef.current?.click();
                  }
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  setPrevisDragOver(true);
                }}
                onDragLeave={() => setPrevisDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setPrevisDragOver(false);
                  const f = e.dataTransfer.files?.[0];
                  if (f) void handleUploadPrevisZip(f);
                }}
                className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border border-dashed px-3 py-4 text-center transition-colors ${
                  previsDragOver
                    ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                    : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)]'
                }`}
              >
                <Upload className="h-4 w-4 text-[var(--accent)]" />
                <span className="text-[12px] font-medium text-[var(--text)]">
                  {previsImporting ? '正在导入并绑定项目分镜…' : '上传预演导出包 (.zip)'}
                </span>
                <span className="text-[10.5px] text-[var(--muted)]">
                  拖拽或点击选择预演导出包 (.zip)，自动解析白模视频、深度视频、线稿、法线贴图与关键帧
                </span>
              </div>

              {/* Local Directory Path Optional Input */}
              <div className="space-y-1 pt-1">
                <label className="block text-[11px] text-[var(--muted)]">或读取本机预演目录</label>
                <div className="flex items-center gap-1.5">
                  <input
                    type="text"
                    data-testid="previs-import-dir-input"
                    value={previsDirPath}
                    onChange={(e) => setPrevisDirPath(e.target.value)}
                    placeholder="输入本机预演导出目录路径（如 D:\Previs\Export）"
                    className="min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11.5px] text-[var(--text)] placeholder:text-[var(--muted)]"
                  />
                  <button
                    type="button"
                    data-testid="previs-import-dir-btn"
                    disabled={previsImporting || !previsDirPath.trim()}
                    onClick={() => void handleImportPrevisDir()}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[var(--border)] bg-[var(--surface-raised)] px-2.5 py-1.5 text-[11.5px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-45"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    <span>读取目录</span>
                  </button>
                </div>
              </div>

              {previsError && (
                <div className="flex items-start gap-2 rounded-lg border border-[var(--error)]/45 bg-[var(--error)]/10 px-2.5 py-1.5 text-[11px] text-[var(--error)]">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{previsError}</span>
                </div>
              )}

              {previsImportResult && (
                <div className="flex items-center gap-1.5 rounded-lg border border-[var(--success)]/45 bg-[var(--success)]/10 px-2.5 py-1.5 text-[11px] text-[var(--text)]">
                  <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--success)]" />
                  <span>
                    已回写 <strong>{previsImportResult.imported_count}</strong> 份预演素材并绑定至{' '}
                    <strong>{previsImportResult.bound_shots}</strong> 个镜头（同一项目真源）。
                  </span>
                </div>
              )}
            </div>

            {/* Step 3: Side-by-Side Depth/Whitebox vs Rendered Shot Comparison */}
            <div
              data-testid="previs-compare-section"
              className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/50 p-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-[12px] font-semibold text-[var(--text)]">预演深度视频 vs 成片并排对比</span>
                {activeCompareEntry && (
                  <div className="flex items-center gap-1.5">
                    {previsCompareEntries.length > 1 && (
                      <StudioSelect
                        value={activeCompareEntry.key}
                        onValueChange={setCompareShotKey}
                        ariaLabel="选择对比镜头"
                        className="max-w-[180px]"
                        options={previsCompareEntries.map((e) => ({ value: e.key, label: e.label }))}
                      />
                    )}
                    {activeCompareEntry.depthUrl && activeCompareEntry.whiteboxUrl && (
                      <div className="flex items-center rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] p-0.5 text-[10.5px]">
                        <button
                          type="button"
                          onClick={() => setCompareRefMode('depth')}
                          className={`rounded-full px-2 py-0.5 ${
                            compareRefMode === 'depth'
                              ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                              : 'text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          深度图
                        </button>
                        <button
                          type="button"
                          onClick={() => setCompareRefMode('whitebox')}
                          className={`rounded-full px-2 py-0.5 ${
                            compareRefMode === 'whitebox'
                              ? 'bg-[var(--accent)] text-[var(--on-accent)]'
                              : 'text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          白模
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {activeCompareEntry ? (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-[var(--muted)]">左侧：三维预演深度/白模参考</div>
                      <div className="aspect-[16/9] w-full overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--preview)]">
                        <MediaPreview
                          src={leftPrevisUrl}
                          alt="三维预演深度/白模参考"
                          playing={comparePlaying}
                          muted
                          seekTimeSec={compareSeekSec}
                          className="h-full w-full object-contain"
                        />
                      </div>
                    </div>
                    <div className="space-y-1">
                      <div className="text-[11px] font-medium text-[var(--muted)]">右侧：当前镜头出片结果</div>
                      <div className="aspect-[16/9] w-full overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--preview)]">
                        <MediaPreview
                          src={activeCompareEntry.renderUrl}
                          alt="当前镜头待生成出片"
                          playing={comparePlaying}
                          muted
                          seekTimeSec={compareSeekSec}
                          className="h-full w-full object-contain"
                        />
                      </div>
                    </div>
                  </div>

                  {/* Synced Playback & Scrub Controls */}
                  <div className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] px-2.5 py-1.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => setComparePlaying((p) => !p)}
                      className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--surface-raised)] text-[var(--text)] hover:bg-[var(--accent)] hover:text-[var(--on-accent)]"
                      title={comparePlaying ? '暂停同步对比' : '同步播放对比'}
                    >
                      {comparePlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                    </button>
                    <input
                      type="range"
                      min={0}
                      max={10}
                      step={0.1}
                      value={compareSeekSec}
                      aria-label="预演与成片同步时间轴"
                      onChange={(e) => setCompareSeekSec(Number(e.target.value))}
                      className="flex-1 accent-[var(--accent)]"
                    />
                    <span className="timecode text-[10.5px] text-[var(--muted)]">{compareSeekSec.toFixed(1)}s</span>
                  </div>

                  {activeCompareEntry.extraAssets.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span className="text-[10.5px] text-[var(--muted)]">附带通道参考：</span>
                      {activeCompareEntry.extraAssets.slice(0, 6).map((ex, i) => (
                        <a
                          key={`${ex.url}-${i}`}
                          href={ex.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="rounded-full border border-[var(--border-subtle)] bg-[var(--surface)] px-2 py-0.5 text-[10.5px] text-[var(--text)] hover:border-[var(--accent)]"
                        >
                          {ex.label}
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-[var(--border)] bg-[var(--surface)]/70 px-3 py-4 text-center text-[11px] text-[var(--muted)]">
                  当前项目尚未回写三维预演包。上传预演导出包 (.zip) 或读取本机目录后，此处将自动呈现「三维预演深度/白模参考」与「当前镜头出片结果」并排同步对比。
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
