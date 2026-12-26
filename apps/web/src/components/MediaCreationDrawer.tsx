import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Film,
  Image as ImageIcon,
  Loader2,
  Mic,
  Music,
  Play,
  RotateCcw,
  Save,
  Scissors,
  Sparkles,
  Volume2,
  Wand2,
  X,
  Zap,
} from 'lucide-react';

import { AssetMentionInput } from './AssetMentionInput';
import { BeforeAfterCompare } from './BeforeAfterCompare';
import { ContextualActionBar } from './ContextualActionBar';
import { DigitalHumanPanel } from './DigitalHumanPanel';
import { LayerDecomposePanel } from './LayerDecomposePanel';
import { MediaPreview } from './MediaPreview';
import { StudioSlider } from './StudioControls';
import { StudioPrevisTools, type Camera3DConfig, type CropBoxPayload } from './StudioPrevisTools';
import { VisualAssetPicker, formatFriendlyAssetName, type VisualPickerAsset } from './VisualAssetPicker';
import { VoiceDictationButton } from './VoiceDictationButton';
import { WorkstationAgentStrip } from './WorkstationAgentStrip';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { ShotItem } from '@/lib/types';

interface MediaCreationDrawerProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  activeShot?: ShotItem;
  initialTab?: 'image' | 'video' | 'audio' | 'camera';
  initialSubMode?: string;
  onCameraApplied?: (cam: Camera3DConfig) => void;
}

interface StudioOutputItem {
  id: string;
  jobId?: string;
  kind: 'image' | 'video' | 'audio';
  label: string;
  state: 'queued' | 'leased' | 'running' | 'WAITING_DEVICE' | 'succeeded' | 'failed' | 'cancelled' | 'retry_wait';
  progress?: number | null;
  waitReason?: string | null;
  errorMessage?: string | null;
  previewUrl?: string;
  assetId?: string;
}

const TERMINAL_JOB_STATES = new Set(['succeeded', 'failed', 'cancelled']);

const IMAGE_EDIT_OPS: Array<{ id: string; label: string }> = [
  { id: 'natural_edit', label: '自然语言改图' },
  { id: 'inpaint', label: '局部涂抹重绘' },
  { id: 'add_object', label: '画面添加物体' },
  { id: 'remove_object', label: '画面删除物体' },
  { id: 'replace_object', label: '替换指定物体' },
  { id: 'replace_bg', label: '背景替换' },
  { id: 'wardrobe', label: '人物服装修改' },
  { id: 'pose_expression', label: '姿势与表情调整' },
  { id: 'lighting_color', label: '光照与色彩重构' },
  { id: 'style_transfer', label: '画面风格转换' },
  { id: 'outpaint', label: '画幅智能扩展' },
  { id: 'crop', label: '非破坏精准裁剪' },
  { id: 'upscale', label: '高清细节放大' },
];

const VIDEO_EDIT_OPS: Array<{ id: string; label: string }> = [
  { id: 'retake_range', label: '指定时间段局部重拍' },
  { id: 'add_object', label: '视频添加物体' },
  { id: 'remove_object', label: '视频智能去除物体' },
  { id: 'replace_object', label: '视频替换物体' },
  { id: 'replace_bg', label: '视频背景替换' },
  { id: 'replace_person', label: '视频人物替换' },
  { id: 'replace_wardrobe', label: '视频服装替换' },
  { id: 'motion_transfer', label: '人物动作跟随迁移' },
  { id: 'replace_text', label: '视频文字精准替换' },
  { id: 'lighting_weather', label: '视频光照与天气修改' },
  { id: 'style_transfer', label: '视频风格转换' },
];

const MUSIC_STYLE_TAGS = ['史诗电影', '悬疑紧张', '温暖治愈', '赛博电子', '轻松幽默'] as const;

function sanitizePlainText(raw?: string | null): string {
  if (!raw) return '';
  return String(raw)
    .replace(/6×16GB\s*RTX\s*50\s*系显卡节点/gi, '本地视频算力机')
    .replace(/6×16GB\s*RTX\s*50\s*系算力机/gi, '本地视频算力机')
    .replace(/RTX\s*50\s*系算力机/gi, '本地视频算力机')
    .replace(/50\s*系算力机/gi, '本地视频算力机')
    .replace(/16GB\s*卡/gi, '主力显卡')
    .replace(/50\s*系/gi, '本地主力')
    .replace(/14B\s*LightX2V/gi, '')
    .replace(/LightX2V/gi, '')
    .replace(/WanGP/gi, '轻量')
    .replace(/Google\s*订阅出片/gi, '云端协作出片')
    .replace(/生成遮罩资产/g, '保存局部选区')
    .replace(/PNG\s*遮罩资产/g, '局部涂抹选区')
    .replace(/\bT1\s*字幕轨/g, '主字幕轨')
    .replace(/\s*\[[^\]]*受限[^\]]*\]/g, '')
    .replace(/\s*\([^)]*(?:ComfyUI|WanGP|轻量)[^)]*\)/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

function formatPlainVideoEngineName(eng: Record<string, unknown>): string {
  const rawName = String(eng.name || eng.label || eng.id || '').trim();
  const cleaned = sanitizePlainText(rawName)
    .replace(/\s*\([^)]*\/[^)]*\)\s*$/g, '')
    .replace(/^Wan\s*2\.2$/i, '电影质感主力视频引擎')
    .replace(/轻量\s*独立推理引擎/g, '轻量省显存视频引擎')
    .replace(/独立推理引擎/g, '轻量视频引擎')
    .replace(/商用许可视频引擎/g, '视频生成引擎')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return cleaned || '推荐视频生成引擎';
}

function extractAgentText(
  data: { summary: string; suggestions: string[]; structured_data: Record<string, unknown> },
  preferredKeys: string[],
): string {
  const sd = data.structured_data || {};
  for (const key of preferredKeys) {
    const val = sd[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  if (Array.isArray(data.suggestions) && data.suggestions.length > 0 && typeof data.suggestions[0] === 'string' && data.suggestions[0].trim()) {
    return data.suggestions[0].trim();
  }
  return (data.summary || '').trim();
}

function extractJobErrorMessage(job: Record<string, unknown>): string {
  if (typeof job.wait_reason === 'string' && job.wait_reason.trim()) {
    return sanitizePlainText(job.wait_reason);
  }
  if (typeof job.error === 'string' && job.error.trim()) {
    return sanitizePlainText(job.error);
  }
  if (Array.isArray(job.events)) {
    for (let i = job.events.length - 1; i >= 0; i -= 1) {
      const ev = job.events[i] as Record<string, unknown> | null;
      if (!ev || typeof ev !== 'object') continue;
      for (const k of ['error', 'message', 'reason', 'detail']) {
        const v = ev[k];
        if (typeof v === 'string' && v.trim()) return sanitizePlainText(v);
      }
    }
  }
  return '任务执行失败，请检查算力机状态或输入素材后重试';
}

function extractAssetIdFromUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const match = url.match(/\/api\/v1\/assets\/([^/?#]+)/);
  if (!match || !match[1]) return undefined;
  try {
    return decodeURIComponent(match[1]).trim() || undefined;
  } catch {
    return match[1].trim() || undefined;
  }
}

function extractJobOutputAssetId(job: Record<string, unknown>): string | undefined {
  if (Array.isArray(job.outputs) && job.outputs.length > 0) {
    const first = job.outputs[0];
    if (typeof first === 'string' && first.trim()) return first.trim();
    if (first && typeof first === 'object') {
      const obj = first as Record<string, unknown>;
      const aid = obj.asset_id || obj.id;
      if (typeof aid === 'string' && aid.trim()) return aid.trim();
    }
  }
  if (typeof job.output_asset_id === 'string' && job.output_asset_id.trim()) {
    return job.output_asset_id.trim();
  }
  return undefined;
}

function jobStateLabel(state: StudioOutputItem['state'], progress?: number | null): string {
  switch (state) {
    case 'queued':
      return '排队中';
    case 'leased':
      return '已派发算力';
    case 'running':
      return typeof progress === 'number' && progress > 0 ? `生成中 · ${Math.round(progress * 100)}%` : '生成中…';
    case 'WAITING_DEVICE':
      return '等待算力机';
    case 'succeeded':
      return '已完成';
    case 'failed':
      return '生成失败';
    case 'cancelled':
      return '已取消';
    case 'retry_wait':
      return '等待重试';
    default:
      return '处理中';
  }
}

/**
 * Progressive-Disclosure Commercial Media Creation & Edit Studio Modal (A04–A08).
 * Keeps main canvas clean while giving creators 1-click access to:
 * - Image Generation & Edit (multi-ref packs, batch, mask/crop, outpaint, before/after)
 * - Video Generation, Localized Edit & Direct 4K Upscale / 60fps Interpolation
 * - Audio Studio (TTS, Voice Clone, Lip-Sync, Music/SFX, Subtitle/Denoise)
 * - 3D Director Camera Previs & 2D Subject Motion Trajectory
 */
export const MediaCreationDrawer: React.FC<MediaCreationDrawerProps> = ({
  open,
  onOpenChange,
  projectId,
  activeShot,
  initialTab,
  initialSubMode,
  onCameraApplied,
}) => {
  const { backendOnline, setToast, studioDrawerContext, liveAvailability, projects, selectProject, bumpStudioObjectsVersion } = useStudioStore();
  const projectAspect = String(projects.find((p) => p.id === projectId)?.settings?.aspect || '16:9');
  const [studioTab, setStudioTab] = useState<'image' | 'video' | 'audio' | 'camera'>(initialTab || 'image');
  const [audioOp, setAudioOp] = useState<'tts' | 'clone' | 'lipsync' | 'music_sfx' | 'asr_clean'>('tts');
  const [audioLang, setAudioLang] = useState('zh-CN');
  const [audioEmotion, setAudioEmotion] = useState('neutral');
  const [cloneVoiceAssetId, setCloneVoiceAssetId] = useState('');
  const [lipVideoAssetId, setLipVideoAssetId] = useState('');
  const [lipAudioAssetId, setLipAudioAssetId] = useState('');
  const [musicStyleTag, setMusicStyleTag] = useState<string>('史诗电影');
  const [musicDurationS, setMusicDurationS] = useState<number>(30);
  const [musicRefVideoId, setMusicRefVideoId] = useState('');
  const [audioCleanMode, setAudioCleanMode] = useState<'asr' | 'denoise'>('asr');
  const [vocalSeparation, setVocalSeparation] = useState(true);
  const [cleanMediaAssetId, setCleanMediaAssetId] = useState('');
  const [recentOutputs, setRecentOutputs] = useState<StudioOutputItem[]>([]);
  const [cameraSubView, setCameraSubView] = useState<'3d' | 'track'>('3d');
  const [imageMode, setImageMode] = useState<'generate' | 'edit' | 'layers'>('generate');
  const [videoMode, setVideoMode] = useState<'generate' | 'edit' | 'extend' | 'enhance' | 'digital_human'>('generate');
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [optimizingPrompt, setOptimizingPrompt] = useState(false);
  const [promptUndoText, setPromptUndoText] = useState<string | null>(null);
  const [aspect, setAspect] = useState('16:9');
  const [resolution, setResolution] = useState('hd');
  const [videoResolution, setVideoResolution] = useState('draft');
  const [batchCount, setBatchCount] = useState(1);
  const [qualityTier, setQualityTier] = useState<'quality' | 'fast'>('fast');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [seedInput, setSeedInput] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presets, setPresets] = useState<Array<{ id: string; name: string; kind: string; config: Record<string, unknown> }>>([]);
  const [refPacks, setRefPacks] = useState<Array<Record<string, unknown>>>([]);
  const [selectedPackIds, setSelectedPackIds] = useState<string[]>([]);
  const [projectAssets, setProjectAssets] = useState<Array<Record<string, unknown>>>([]);
  const [videoCapEngines, setVideoCapEngines] = useState<Array<Record<string, unknown>>>([]);

  // Image Edit controls
  const [imageOp, setImageOp] = useState('natural_edit');
  const [sourceImageAssetId, setSourceImageAssetId] = useState('');
  const [maskAssetId, setMaskAssetId] = useState<string | null>(null);
  const [cropBox, setCropBox] = useState<CropBoxPayload>({ x: 80, y: 40, w: 320, h: 180, canvas_w: 960, canvas_h: 540 });
  const [outpaintDir, setOutpaintDir] = useState({ left: 128, right: 128, top: 0, bottom: 0 });
  const [compareAfterUrl, setCompareAfterUrl] = useState<string | null>(null);
  const [batchImageIds, setBatchImageIds] = useState<string[]>([]);
  const [batchVideoIds, setBatchVideoIds] = useState<string[]>([]);
  const [editSessionId, setEditSessionId] = useState<string | null>(null);
  const [editTurnHistory, setEditTurnHistory] = useState<Array<{ turn: number; instruction: string; operation: string }>>([]);
  const [multiKeyframes, setMultiKeyframes] = useState<string[]>([]);
  const [controlSignalType, setControlSignalType] = useState<'' | 'canny_edge' | 'depth_proxy' | 'pose_silhouette'>('');
  const [controlSignalAssetId, setControlSignalAssetId] = useState<string>('');
  const [maskKeyframes, setMaskKeyframes] = useState<Array<{ time_s: number; x: number; y: number; w: number; h: number }>>([]);
  const [motionRanking, setMotionRanking] = useState<Array<Record<string, unknown>>>([]);

  // Video Gen & Edit controls
  const [videoEngine, setVideoEngine] = useState('auto');
  const [syncAudio, setSyncAudio] = useState(false);
  const [durationS, setDurationS] = useState(5);
  const [firstFrameId, setFirstFrameId] = useState('');
  const [lastFrameId, setLastFrameId] = useState('');
  const [motionTrackPts, setMotionTrackPts] = useState<Array<{ x: number; y: number }>>([]);
  const [trackRefImageId, setTrackRefImageId] = useState('');
  const [videoEditOp, setVideoEditOp] = useState('retake_range');
  const [sourceVideoAssetId, setSourceVideoAssetId] = useState('');
  const [driveVideoAssetId, setDriveVideoAssetId] = useState('');
  const [refImageAssetId, setRefImageAssetId] = useState('');
  const [editStartS, setEditStartS] = useState(0.5);
  const [editEndS, setEditEndS] = useState(2.5);
  const [replacementText, setReplacementText] = useState('');
  const [extractTimeS, setExtractTimeS] = useState(0.5);
  const [enhanceMode, setEnhanceMode] = useState<'upscale' | 'interpolate' | 'both'>('upscale');
  const [enhanceScale, setEnhanceScale] = useState<2 | 4>(2);
  const [enhanceFps, setEnhanceFps] = useState<48 | 60>(60);
  const [cameraConfig, setCameraConfig] = useState<Camera3DConfig>({
    shot_size: 'medium',
    movement: 'push_in',
    lens_mm: 35,
    dof: 'medium',
    speed: 1.0,
    structural_engine: 'wan_camera_embedding',
  });
  const [busy, setBusy] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);
  const prevProjectIdRef = useRef(projectId);
  const trackCanvasWrapRef = useRef<HTMLDivElement | null>(null);

  const reportError = (prefix: string, err: unknown) => {
    const msg = `${prefix}：${formatApiError(err)}`;
    setInlineError(msg);
    setToast(msg, 'error');
  };

  const reportValidation = (msg: string) => {
    setInlineError(msg);
    setToast(msg, 'warning');
  };

  const pushOutputs = (items: StudioOutputItem[]) => {
    if (items.length === 0) return;
    setRecentOutputs((prev) => [...items, ...prev].slice(0, 6));
  };

  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    setSourceImageAssetId('');
    setSourceVideoAssetId('');
    setDriveVideoAssetId('');
    setRefImageAssetId('');
    setFirstFrameId('');
    setLastFrameId('');
    setLipVideoAssetId('');
    setLipAudioAssetId('');
    setCloneVoiceAssetId('');
    setMusicRefVideoId('');
    setCleanMediaAssetId('');
    setTrackRefImageId('');
    setEditSessionId(null);
    setEditTurnHistory([]);
    setBatchImageIds([]);
    setBatchVideoIds([]);
    setMultiKeyframes([]);
    setSelectedPackIds([]);
    setProjectAssets([]);
    setRecentOutputs([]);
    setPrompt('');
    setInlineError(null);
  }, [projectId]);

  useEffect(() => {
    if (!open) {
      setCompareAfterUrl(null);
      setMaskAssetId(null);
      setMotionRanking([]);
      setInlineError(null);
      setSelectedPackIds([]);
      setFirstFrameId('');
      setLastFrameId('');
      return;
    }
    setInlineError(null);
    setAspect(projectAspect || '16:9');
    if (initialTab) setStudioTab(initialTab);
    const sub = studioDrawerContext?.subMode || initialSubMode;
    const ctxAid = studioDrawerContext?.assetId || extractAssetIdFromUrl(studioDrawerContext?.previewUrl);

    if (Array.isArray(studioDrawerContext?.packIds) && studioDrawerContext.packIds.length > 0) {
      const validPacks = studioDrawerContext.packIds.filter((id) => typeof id === 'string' && id.trim().length > 0);
      setSelectedPackIds(validPacks);
    } else {
      setSelectedPackIds([]);
    }
    if (!ctxAid) {
      setFirstFrameId('');
      setLastFrameId('');
    }

    if (studioDrawerContext?.cameraPreset && typeof studioDrawerContext.cameraPreset === 'object') {
      const cp = studioDrawerContext.cameraPreset;
      const validSizes = new Set(['wide', 'medium', 'closeup', 'overhead', 'fpv']);
      const validDofs = new Set(['shallow', 'medium', 'deep']);
      setCameraConfig((prev) => ({
        ...prev,
        ...(typeof cp.shot_size === 'string' && validSizes.has(cp.shot_size) ? { shot_size: cp.shot_size } : {}),
        ...(typeof cp.movement === 'string' && cp.movement.trim() ? { movement: cp.movement.trim() } : {}),
        ...(typeof cp.lens_mm === 'number' && cp.lens_mm > 0 ? { lens_mm: cp.lens_mm } : {}),
        ...(typeof cp.dof === 'string' && validDofs.has(cp.dof) ? { dof: cp.dof as 'shallow' | 'medium' | 'deep' } : {}),
        ...(typeof cp.speed === 'number' && cp.speed >= 0.3 && cp.speed <= 2.0 ? { speed: cp.speed } : {}),
      }));
    }

    if (sub || ctxAid) {
      if (sub === 'image_layers' || sub === 'layers' || sub === 'decompose_layers' || sub === 'layer_decompose') {
        setStudioTab('image');
        setImageMode('layers');
      } else if (sub === 'image_edit') {
        setStudioTab('image');
        setImageMode('edit');
        setImageOp('wardrobe');
      } else if (sub === 'image_upscale') {
        setStudioTab('image');
        setImageMode('edit');
        setImageOp('upscale');
      } else if (sub === 'image') {
        setStudioTab('image');
        setImageMode('generate');
      } else if (sub === 'digital_human' || sub === 'video_digital_human' || sub === 'talking_head') {
        setStudioTab('video');
        setVideoMode('digital_human');
      } else if (sub === 'video_enhance' || sub === 'enhance_video' || sub === 'video_upscale') {
        setStudioTab('video');
        setVideoMode('enhance');
      } else if (sub === 'extend') {
        setStudioTab('video');
        setVideoMode('extend');
      } else if (sub === 'video_edit' || sub === 'extract_frame') {
        setStudioTab('video');
        setVideoMode('edit');
      } else if (sub === 'video') {
        setStudioTab('video');
        setVideoMode('generate');
      } else if (sub === 'audio_tts') {
        setStudioTab('audio');
        setAudioOp('tts');
      } else if (sub === 'audio_lipsync') {
        setStudioTab('audio');
        setAudioOp('lipsync');
      } else if (sub === 'audio_clean') {
        setStudioTab('audio');
        setAudioOp('asr_clean');
      } else if (sub === 'audio') {
        setStudioTab('audio');
        if (ctxAid) {
          const matchedAudioCtx = projectAssets.find((a) => String(a.id) === ctxAid);
          const audioCtxMime = String(matchedAudioCtx?.mime || '').toLowerCase();
          if (!audioCtxMime.startsWith('image/')) {
            setAudioOp('lipsync');
          }
        }
      }
      if (ctxAid) {
        const matched = projectAssets.find((a) => String(a.id) === ctxAid);
        const mime = String(matched?.mime || '');
        if (sub === 'digital_human' || sub === 'video_digital_human' || sub === 'talking_head') {
          if (mime.startsWith('audio/')) {
            setLipAudioAssetId(ctxAid);
          } else {
            setSourceImageAssetId(ctxAid);
          }
        } else if (sub?.startsWith('image') || sub === 'layers' || sub === 'decompose_layers' || sub === 'layer_decompose' || initialTab === 'image') {
          setSourceImageAssetId(ctxAid);
        } else if (
          sub === 'video_edit' ||
          sub === 'video_enhance' ||
          sub === 'enhance_video' ||
          sub === 'video_upscale' ||
          sub === 'extract_frame' ||
          sub === 'extend'
        ) {
          setSourceVideoAssetId(ctxAid);
        } else if (sub === 'audio_clean') {
          setCleanMediaAssetId(ctxAid);
        } else if (sub === 'audio_tts') {
          // TTS voice generation takes prompt/pack context rather than binding an image into lip-sync slots
        } else if (sub === 'audio' || sub === 'audio_lipsync' || initialTab === 'audio') {
          const lowerMime = mime.toLowerCase();
          const previewLooksImage = /\.(png|jpe?g|webp|gif|bmp|avif|svg)(\?.*)?$/i.test(
            String(studioDrawerContext?.previewUrl || ''),
          );
          if (lowerMime.startsWith('image/') || previewLooksImage) {
            // Never route a portrait PNG/JPG into audio or video lip-sync slots
          } else if (lowerMime.startsWith('audio/')) {
            setLipAudioAssetId(ctxAid);
            setLipVideoAssetId((prev) => (prev === ctxAid ? '' : prev));
          } else {
            setLipVideoAssetId(ctxAid);
            setSourceVideoAssetId(ctxAid);
            setLipAudioAssetId((prev) => (prev === ctxAid ? '' : prev));
          }
        } else if (sub === 'video' || initialTab === 'video') {
          if (mime.startsWith('video/')) {
            setSourceVideoAssetId(ctxAid);
          } else if (mime.startsWith('audio/')) {
            setLipAudioAssetId(ctxAid);
          } else {
            setVideoMode('generate');
            setFirstFrameId(ctxAid);
          }
        } else {
          setSourceVideoAssetId(ctxAid);
        }
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, initialSubMode, studioDrawerContext, projectAspect]);

  // Prevent cross-project prompt leakage when opened from HomePage or standalone quick tools
  useEffect(() => {
    if (!open) return;
    const isStandaloneRoute =
      typeof window !== 'undefined' && !window.location.pathname.startsWith('/projects/');
    if (studioDrawerContext?.promptPrefill && studioDrawerContext.promptPrefill.trim()) {
      setPrompt(studioDrawerContext.promptPrefill);
    } else if (studioDrawerContext?.prompt !== undefined) {
      setPrompt(studioDrawerContext.prompt);
    } else if (studioDrawerContext?.shotId && activeShot) {
      setPrompt(activeShot.prompt || '');
    } else if (isStandaloneRoute || !activeShot) {
      setPrompt('');
    } else if (studioDrawerContext?.subMode === 'video_enhance') {
      setPrompt('');
    } else {
      setPrompt(activeShot.prompt || '');
    }
    if (!backendOnline) {
      setEditSessionId(null);
      setEditTurnHistory([]);
      return;
    }
    Promise.all([
      narralumeApi.listReferencePacks(projectId).catch(() => ({ items: [] })),
      narralumeApi.listAssets(projectId).catch(() => ({ items: [] })),
      narralumeApi.listCreationPresets(projectId).catch(() => ({ items: [] })),
      narralumeApi.listCapabilityEngines().catch(() => null),
      narralumeApi.listMediaEditSessions(projectId).catch(() => ({ items: [] })),
    ]).then(([pks, asts, prs, caps, sessRes]) => {
      setRefPacks(pks.items || []);
      const aItems = asts.items || [];
      setProjectAssets(aItems);
      const ctxAid = studioDrawerContext?.assetId || extractAssetIdFromUrl(studioDrawerContext?.previewUrl);
      const ctxAsset = ctxAid ? aItems.find((a) => String(a.id) === ctxAid) : undefined;
      const ctxMime = String(ctxAsset?.mime || '');
      const isAudioCtx =
        studioDrawerContext?.subMode === 'audio' ||
        studioDrawerContext?.subMode === 'audio_lipsync' ||
        studioDrawerContext?.subMode === 'audio_clean' ||
        initialTab === 'audio';
      if (ctxAid && studioDrawerContext?.subMode === 'audio_clean') {
        setCleanMediaAssetId(ctxAid);
      } else if (ctxAid && isAudioCtx && ctxMime) {
        if (ctxMime.startsWith('audio/')) {
          setLipAudioAssetId(ctxAid);
          setLipVideoAssetId((prev) => (prev === ctxAid ? '' : prev));
        } else if (ctxMime.startsWith('video/')) {
          setLipVideoAssetId(ctxAid);
          setSourceVideoAssetId(ctxAid);
          setLipAudioAssetId((prev) => (prev === ctxAid ? '' : prev));
        }
      }
      const firstImg = aItems.find((a) => String(a.mime || '').startsWith('image/'));
      const firstVid = aItems.find((a) => String(a.mime || '').startsWith('video/'));
      if (firstImg) {
        setSourceImageAssetId((prev) => prev || String(firstImg.id));
        setTrackRefImageId((prev) => prev || String(firstImg.id));
      }
      if (firstVid && !(ctxAid && isAudioCtx && ctxMime.startsWith('video/'))) {
        setSourceVideoAssetId((prev) => prev || String(firstVid.id));
        setLipVideoAssetId((prev) => prev || String(firstVid.id));
      }
      setPresets(prs.items || []);
      setVideoCapEngines(caps?.engines_by_capability?.['video.generate'] || []);
      const sessions = Array.isArray(sessRes?.items) ? sessRes.items : [];
      const matchingSess =
        sessions.find((s) => s.media_kind === 'image' && ctxAid && String(s.root_asset_id || '') === ctxAid) ||
        sessions.find((s) => s.media_kind === 'image') ||
        null;
      if (matchingSess && typeof matchingSess.id === 'string') {
        setEditSessionId(matchingSess.id);
        const rawTurns = Array.isArray(matchingSess.turns) ? (matchingSess.turns as Array<Record<string, unknown>>) : [];
        setEditTurnHistory(
          rawTurns.map((t, idx) => ({
            turn: Number(t.turn || idx + 1),
            instruction: String(t.instruction || ''),
            operation: String(t.operation || 'natural_edit'),
          })),
        );
      } else {
        setEditSessionId(null);
        setEditTurnHistory([]);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, backendOnline, projectId, activeShot?.id, studioDrawerContext]);

  // Auto-switch Konva 2D canvas into 'track' mode when opening 2D Motion Trajectory sub-tab
  useEffect(() => {
    if (!open || studioTab !== 'camera' || cameraSubView !== 'track') return;
    const raf = window.requestAnimationFrame(() => {
      const btn = trackCanvasWrapRef.current?.querySelector<HTMLButtonElement>('[data-testid="konva-mode-track"]');
      btn?.click();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, studioTab, cameraSubView]);

  // Real polling of /api/v1/jobs/{id} for all active recentOutputs (zero fake completion!)
  const hasActivePollingJobs = recentOutputs.some(
    (item) => Boolean(item.jobId) && !TERMINAL_JOB_STATES.has(item.state),
  );

  useEffect(() => {
    if (!open || !backendOnline || !hasActivePollingJobs) return;
    let cancelled = false;

    const pollOnce = async () => {
      const targets = recentOutputs.filter(
        (item) => Boolean(item.jobId) && !TERMINAL_JOB_STATES.has(item.state),
      );
      if (targets.length === 0) return;
      let anyNewlySucceeded = false;

      const updates = await Promise.all(
        targets.map(async (item) => {
          try {
            const resp = await fetch(`/api/v1/jobs/${encodeURIComponent(item.jobId!)}`, {
              credentials: 'same-origin',
              headers: { 'X-Narralume-Csrf': '1' },
            });
            if (!resp.ok) return null;
            const job = (await resp.json()) as Record<string, unknown>;
            const nextState = String(job.state || item.state) as StudioOutputItem['state'];
            const nextProgress = typeof job.progress === 'number' ? job.progress : item.progress ?? null;
            const nextWaitReason =
              typeof job.wait_reason === 'string' && job.wait_reason.trim() ? sanitizePlainText(job.wait_reason) : null;
            let nextAssetId = item.assetId;
            let nextPreviewUrl = item.previewUrl;
            let nextError: string | null = item.errorMessage ?? null;

            if (nextState === 'succeeded') {
              const outAid = extractJobOutputAssetId(job);
              if (outAid) {
                nextAssetId = outAid;
                nextPreviewUrl = `/api/v1/assets/${outAid}/content`;
              }
              if (item.state !== 'succeeded') anyNewlySucceeded = true;
              nextError = null;
            } else if (nextState === 'failed') {
              nextError = extractJobErrorMessage(job);
            }
            return {
              id: item.id,
              state: nextState,
              progress: nextProgress,
              waitReason: nextWaitReason,
              assetId: nextAssetId,
              previewUrl: nextPreviewUrl,
              errorMessage: nextError,
            };
          } catch {
            return null;
          }
        }),
      );

      if (cancelled) return;
      const updateMap = new Map(updates.filter(Boolean).map((u) => [u!.id, u!]));
      if (updateMap.size > 0) {
        setRecentOutputs((prev) =>
          prev.map((item) => {
            const u = updateMap.get(item.id);
            return u ? { ...item, ...u } : item;
          }),
        );
      }
      if (anyNewlySucceeded) {
        narralumeApi
          .listAssets(projectId)
          .then((asts) => {
            if (!cancelled) setProjectAssets(asts.items || []);
          })
          .catch(() => {});
        void selectProject(projectId);
        bumpStudioObjectsVersion();
      }
    };

    const initTimer = window.setTimeout(() => void pollOnce(), 700);
    const interval = window.setInterval(() => void pollOnce(), 2500);
    return () => {
      cancelled = true;
      window.clearTimeout(initTimer);
      window.clearInterval(interval);
    };
  }, [open, backendOnline, hasActivePollingJobs, recentOutputs, projectId]);

  const imageAssets = projectAssets.filter((a) => String(a.mime || '').startsWith('image/'));
  const videoAssets = projectAssets.filter((a) => String(a.mime || '').startsWith('video/'));
  const audioAssets = projectAssets.filter((a) => String(a.mime || '').startsWith('audio/'));
  const mediaAvAssets = projectAssets.filter((a) => {
    const m = String(a.mime || '');
    return m.startsWith('video/') || m.startsWith('audio/');
  });

  const handleAuditionVoice = () => {
    const sample = prompt.trim() || '您好，这是叙光智能配音试听效果，可按情感和语种实时微调。';
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(sample);
        u.lang = audioLang;
        u.rate = audioEmotion === 'excited' ? 1.15 : audioEmotion === 'tense' ? 0.92 : 1.0;
        u.pitch = audioEmotion === 'tense' ? 0.85 : audioEmotion === 'excited' ? 1.12 : 1.0;
        window.speechSynthesis.speak(u);
        setToast(`正在本地试听语气效果（${audioLang}）`, 'info');
        return;
      } catch {
        // fallback below
      }
    }
    setToast('当前浏览器未开启本地朗读预览，请直接提交生成配音文件', 'info');
  };

  const handleRunAudioAction = async () => {
    setInlineError(null);
    if (!backendOnline) {
      reportValidation('主控端未连接，启动主控服务后即可提交配音、口型同步、配乐或字幕任务');
      return;
    }
    setBusy(true);
    try {
      if (audioOp === 'tts' || audioOp === 'clone') {
        const cloneAssetIds = audioOp === 'clone' && cloneVoiceAssetId ? [cloneVoiceAssetId] : [];
        if (audioOp === 'clone' && cloneAssetIds.length === 0) {
          reportValidation('请先上传或选择一段 5–15 秒授权人物原声参考后再执行声音克隆');
          return;
        }
        const speakText = prompt.trim() || activeShot?.title || '';
        if (!speakText) {
          reportValidation('请先在上方输入角色配音台词，再开始生成配音');
          return;
        }
        const res = await narralumeApi.createJob(
          projectId,
          'audio.tts',
          {
            text: speakText,
            language: audioLang,
            emotion: audioEmotion,
            voice_clone_ref_asset_id: audioOp === 'clone' ? cloneVoiceAssetId || undefined : undefined,
            source_asset_id: audioOp === 'clone' ? cloneVoiceAssetId || undefined : undefined,
            shot_id: activeShot?.id,
          },
          cloneAssetIds,
        );
        const jid = String(res.id || '');
        pushOutputs([
          {
            id: jid || `tts-${Date.now()}`,
            jobId: jid || undefined,
            kind: 'audio',
            label: `${audioOp === 'clone' ? '授权音色克隆配音' : '角色情绪配音'} (${audioLang})`,
            state: String(res.state || 'queued') as StudioOutputItem['state'],
            waitReason: sanitizePlainText(res.wait_reason as string | undefined) || null,
          },
        ]);
        setToast(
          audioOp === 'clone'
            ? '已提交授权声音克隆配音任务，正在追踪生成进度'
            : `已提交角色情绪配音任务（${audioLang}），正在追踪生成进度`,
          'success',
        );
      } else if (audioOp === 'lipsync') {
        const targetLipVideoId = lipVideoAssetId || sourceVideoAssetId;
        const lipAssetIds = [targetLipVideoId, lipAudioAssetId].filter((id): id is string => Boolean(id && id.trim()));
        if (!targetLipVideoId) {
          reportValidation('请先上传或选择一段人物出镜视频，再执行人物口型同步');
          return;
        }
        if (!lipAudioAssetId && !prompt.trim()) {
          reportValidation('请选择驱动对白音频，或在上方输入对白台词自动合成后再同步口型');
          return;
        }
        const res = await narralumeApi.createJob(
          projectId,
          'audio.lip',
          {
            video_asset_id: targetLipVideoId,
            source_asset_id: targetLipVideoId,
            audio_asset_id: lipAudioAssetId || undefined,
            text: prompt.trim() || undefined,
            shot_id: activeShot?.id,
          },
          lipAssetIds,
        );
        const jid = String(res.id || '');
        pushOutputs([
          {
            id: jid || `lip-${Date.now()}`,
            jobId: jid || undefined,
            kind: 'video',
            label: '人物口型同步',
            state: String(res.state || 'queued') as StudioOutputItem['state'],
            waitReason: sanitizePlainText(res.wait_reason as string | undefined) || null,
          },
        ]);
        setToast('已提交人物口型同步任务，完成后将自动展示成品预览', 'success');
      } else if (audioOp === 'music_sfx') {
        const sfxAssetIds = musicRefVideoId ? [musicRefVideoId] : [];
        const baseDesc = prompt.trim();
        const combinedPrompt = baseDesc
          ? `${musicStyleTag}风格：${baseDesc}`
          : `${musicStyleTag}风格原创电影配乐与氛围音效`;
        const res = await narralumeApi.createJob(
          projectId,
          musicRefVideoId ? 'audio.sfx' : 'audio.music',
          {
            prompt: combinedPrompt,
            style: musicStyleTag,
            duration_seconds: musicDurationS,
            source_asset_id: musicRefVideoId || undefined,
            shot_id: activeShot?.id,
          },
          sfxAssetIds,
        );
        const jid = String(res.id || '');
        pushOutputs([
          {
            id: jid || `mus-${Date.now()}`,
            jobId: jid || undefined,
            kind: 'audio',
            label: musicRefVideoId
              ? `画面拟音音效（${musicStyleTag} · ${musicDurationS}s）`
              : `原创场景配乐（${musicStyleTag} · ${musicDurationS}s）`,
            state: String(res.state || 'queued') as StudioOutputItem['state'],
            waitReason: sanitizePlainText(res.wait_reason as string | undefined) || null,
          },
        ]);
        setToast(
          musicRefVideoId ? '已提交画面同步拟音音效任务，正在追踪进度' : `已提交 ${musicDurationS} 秒原创配乐任务，正在追踪进度`,
          'success',
        );
      } else {
        if (!cleanMediaAssetId) {
          reportValidation(
            audioCleanMode === 'denoise'
              ? '请先上传或选择一段视频或音频素材，再执行人声降噪与分离'
              : '请先上传或选择一段视频或音频素材，再执行语音自动转字幕',
          );
          return;
        }
        if (audioCleanMode === 'denoise') {
          const res = await narralumeApi.createJob(
            projectId,
            'audio.mix',
            {
              mode: vocalSeparation ? 'roformer' : 'denoise',
              denoise: !vocalSeparation,
              vocal_separation: vocalSeparation,
              notes: prompt.trim() || undefined,
              source_asset_id: cleanMediaAssetId,
              shot_id: activeShot?.id,
            },
            [cleanMediaAssetId],
          );
          const jid = String(res.id || '');
          pushOutputs([
            {
              id: jid || `denoise-${Date.now()}`,
              jobId: jid || undefined,
              kind: 'audio',
              label: '人声降噪与分离',
              state: String(res.state || 'queued') as StudioOutputItem['state'],
              waitReason: sanitizePlainText(res.wait_reason as string | undefined) || null,
            },
          ]);
          setToast('已提交人声降噪与分离任务，正在追踪处理进度', 'success');
        } else {
          const res = await narralumeApi.createJob(
            projectId,
            'asr.transcribe',
            {
              language: audioLang.split('-')[0],
              hint_terms: prompt.trim() || undefined,
              source_asset_id: cleanMediaAssetId,
              shot_id: activeShot?.id,
            },
            [cleanMediaAssetId],
          );
          const jid = String(res.id || '');
          pushOutputs([
            {
              id: jid || `asr-${Date.now()}`,
              jobId: jid || undefined,
              kind: 'audio',
              label: `自动提取字幕 (${audioLang})`,
              state: String(res.state || 'queued') as StudioOutputItem['state'],
              waitReason: sanitizePlainText(res.wait_reason as string | undefined) || null,
            },
          ]);
          setToast('已提交语音自动转字幕任务，完成后将自动同步至主字幕轨', 'success');
        }
      }
    } catch (err) {
      reportError('声音工坊提交失败', err);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickEnhanceVideo = async (explicitMode?: 'upscale' | 'interpolate' | 'both') => {
    setInlineError(null);
    if (!backendOnline) {
      reportValidation('主控端未连接，启动主控服务后即可提交 4K 超分与 60fps 补帧任务');
      return;
    }
    const targetVideoId = sourceVideoAssetId || String(videoAssets[0]?.id || '');
    if (!targetVideoId) {
      reportValidation('请先上传或选择一段视频素材，再执行 4K 超分或 60fps 补帧');
      return;
    }
    const modeChoice = explicitMode || enhanceMode;
    setBusy(true);
    try {
      if (modeChoice === 'upscale') {
        const res = await narralumeApi.createJob(
          projectId,
          'enhance.video',
          {
            mode: 'upscale',
            scale_factor: enhanceScale,
            notes: prompt.trim() || undefined,
            source_asset_id: targetVideoId,
            shot_id: activeShot?.id,
          },
          [targetVideoId],
        );
        const jid = String(res.id || '');
        pushOutputs([
          {
            id: jid || `up-${Date.now()}`,
            jobId: jid || undefined,
            kind: 'video',
            label: `4K 超清画质放大 (${enhanceScale}×)`,
            state: String(res.state || 'queued') as StudioOutputItem['state'],
            waitReason: sanitizePlainText(res.wait_reason as string | undefined) || null,
          },
        ]);
        setToast(`已提交 ${enhanceScale}× 超清画质放大任务，正在追踪进度`, 'success');
      } else if (modeChoice === 'interpolate') {
        const res = await narralumeApi.createJob(
          projectId,
          'enhance.video',
          {
            mode: 'interpolate',
            target_fps: enhanceFps,
            multiplier: 2,
            notes: prompt.trim() || undefined,
            source_asset_id: targetVideoId,
            shot_id: activeShot?.id,
          },
          [targetVideoId],
        );
        const jid = String(res.id || '');
        pushOutputs([
          {
            id: jid || `fps-${Date.now()}`,
            jobId: jid || undefined,
            kind: 'video',
            label: `${enhanceFps}fps 丝滑运动补帧`,
            state: String(res.state || 'queued') as StudioOutputItem['state'],
            waitReason: sanitizePlainText(res.wait_reason as string | undefined) || null,
          },
        ]);
        setToast(`已提交 ${enhanceFps}fps 丝滑补帧任务，正在追踪进度`, 'success');
      } else {
        const [upRes, interpRes] = await Promise.all([
          narralumeApi.createJob(
            projectId,
            'enhance.video',
            {
              mode: 'upscale',
              scale_factor: enhanceScale,
              source_asset_id: targetVideoId,
              shot_id: activeShot?.id,
            },
            [targetVideoId],
          ),
          narralumeApi.createJob(
            projectId,
            'enhance.video',
            {
              mode: 'interpolate',
              target_fps: enhanceFps,
              multiplier: 2,
              source_asset_id: targetVideoId,
              shot_id: activeShot?.id,
            },
            [targetVideoId],
          ),
        ]);
        const upId = String(upRes.id || '');
        const fpsId = String(interpRes.id || '');
        pushOutputs([
          {
            id: fpsId || `fps-${Date.now()}`,
            jobId: fpsId || undefined,
            kind: 'video',
            label: `${enhanceFps}fps 丝滑运动补帧`,
            state: String(interpRes.state || 'queued') as StudioOutputItem['state'],
            waitReason: sanitizePlainText(interpRes.wait_reason as string | undefined) || null,
          },
          {
            id: upId || `up-${Date.now()}`,
            jobId: upId || undefined,
            kind: 'video',
            label: `4K 超清画质放大 (${enhanceScale}×)`,
            state: String(upRes.state || 'queued') as StudioOutputItem['state'],
            waitReason: sanitizePlainText(upRes.wait_reason as string | undefined) || null,
          },
        ]);
        setToast(`已提交 ${enhanceScale}× 超清放大与 ${enhanceFps}fps 丝滑补帧两项画质增强任务`, 'success');
      }
    } catch (err) {
      reportError('画质增强提交失败', err);
    } finally {
      setBusy(false);
    }
  };

  const handleUploadKonvaMask = async (dataUrl: string, bbox: CropBoxPayload) => {
    setInlineError(null);
    setCropBox(bbox);
    if (!backendOnline) {
      setMaskAssetId(`local-mask-${Date.now()}`);
      setToast('已保存局部涂抹选区，未涂抹区域将自动保持原貌', 'success');
      return;
    }
    try {
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      const file = new File([blob], `mask_${Date.now()}.png`, { type: 'image/png' });
      const uploaded = await narralumeApi.uploadAssetFile(file, projectId);
      setMaskAssetId(String(uploaded.id));
      setToast('已保存局部涂抹选区，未涂抹区域将自动保持原貌', 'success');
    } catch (err) {
      reportError('保存局部涂抹选区失败', err);
    }
  };

  const handleRunImageAction = async () => {
    setInlineError(null);
    if (!backendOnline) {
      reportValidation('主控端未连接，启动主控服务后即可提交图像生成或精修任务');
      return;
    }
    if (imageMode === 'generate' && !prompt.trim()) {
      reportValidation('请先输入想生成的画面描述，或点击上方 AI 提示词精修师协助扩写');
      return;
    }
    setBusy(true);
    try {
      if (imageMode === 'generate') {
        const res = await narralumeApi.studioGenerateImages(projectId, {
          prompt,
          negative_prompt: negativePrompt || undefined,
          aspect,
          resolution,
          batch_count: batchCount,
          seed: seedInput.trim() ? Number(seedInput) : undefined,
          quality_tier: qualityTier,
          reference_pack_ids: selectedPackIds,
          shot_id: activeShot?.id,
        });
        const createdJobs = Array.isArray(res.jobs) ? res.jobs : [];
        if (createdJobs.length > 0) {
          pushOutputs(
            createdJobs.slice(0, 4).map((j, idx) => {
              const jid = String(j.job_id || j.id || `img-${Date.now()}-${idx}`);
              return {
                id: jid,
                jobId: j.job_id || j.id ? jid : undefined,
                kind: 'image' as const,
                label: createdJobs.length > 1 ? `AI 图像生成 #${idx + 1}` : 'AI 图像生成',
                state: String(j.state || 'queued') as StudioOutputItem['state'],
              };
            }),
          );
        }
        setToast(`已提交 ${res.queued_count} 组图像生成任务（已绑定 ${res.resolved_refs.length} 项参考素材）`, 'success');
      } else {
        if (!sourceImageAssetId) {
          reportValidation('请先上传或选择一张待精修的原图片');
          return;
        }
        if (imageOp !== 'crop' && imageOp !== 'outpaint' && batchImageIds.length === 0) {
          const turnRes = await narralumeApi.submitMediaEditTurn(projectId, {
            media_kind: 'image',
            session_id: editSessionId || undefined,
            source_asset_id: sourceImageAssetId,
            operation: imageOp,
            instruction: prompt,
            mask_asset_id: maskAssetId || undefined,
            shot_id: activeShot?.id,
          });
          setEditSessionId(String(turnRes.session.id || ''));
          const nextTurnNum = Number(turnRes.turn?.turn || editTurnHistory.length + 1);
          setEditTurnHistory((prev) => [...prev, { turn: nextTurnNum, instruction: prompt, operation: imageOp }]);
          const dJobs = Array.isArray(turnRes.dispatch?.jobs)
            ? (turnRes.dispatch.jobs as Array<Record<string, unknown>>)
            : [];
          if (dJobs[0]?.job_id) {
            const jid = String(dJobs[0].job_id);
            pushOutputs([
              {
                id: jid,
                jobId: jid,
                kind: 'image',
                label: `连续改图第 ${nextTurnNum} 轮`,
                state: String(dJobs[0].state || 'queued') as StudioOutputItem['state'],
              },
            ]);
          }
          setToast(`已提交连续对话式改图第 ${nextTurnNum} 轮`, 'success');
        } else {
          const res = await narralumeApi.studioEditImage(projectId, {
            operation: imageOp,
            source_asset_id: sourceImageAssetId,
            batch_asset_ids: batchImageIds,
            mask_asset_id: maskAssetId || undefined,
            prompt,
            negative_prompt: negativePrompt || undefined,
            crop_box: imageOp === 'crop' ? cropBox : undefined,
            outpaint_pad: imageOp === 'outpaint' ? { ...outpaintDir, feathering: 40 } : undefined,
            protect_unmasked: true,
            shot_id: activeShot?.id,
          });
          if (res.preview_url) {
            const outAid = typeof res.output_asset_id === 'string' ? res.output_asset_id : undefined;
            setCompareAfterUrl(String(res.preview_url));
            pushOutputs([
              {
                id: outAid || `crop-${Date.now()}`,
                kind: 'image',
                label: '非破坏精准裁剪结果',
                state: 'succeeded',
                assetId: outAid,
                previewUrl: String(res.preview_url),
              },
            ]);
            void selectProject(projectId);
            bumpStudioObjectsVersion();
            setToast('已完成非破坏裁剪，原图完好保留，可在下方滑块前后对比', 'success');
          } else {
            const opLabel = IMAGE_EDIT_OPS.find((o) => o.id === imageOp)?.label || '图像精修';
            const eJobs = Array.isArray(res.jobs) ? (res.jobs as Array<Record<string, unknown>>) : [];
            if (eJobs.length > 0) {
              pushOutputs(
                eJobs.slice(0, 4).map((j, idx) => {
                  const jid = String(j.job_id || j.id || `imgedit-${Date.now()}-${idx}`);
                  return {
                    id: jid,
                    jobId: j.job_id || j.id ? jid : undefined,
                    kind: 'image' as const,
                    label: eJobs.length > 1 ? `${opLabel} #${idx + 1}` : opLabel,
                    state: String(j.state || 'queued') as StudioOutputItem['state'],
                  };
                }),
              );
            }
            setEditTurnHistory((prev) => [...prev, { turn: prev.length + 1, instruction: prompt, operation: imageOp }]);
            setToast(`已提交 ${String(res.queued_count ?? 1)} 项图像编辑任务（${opLabel}）`, 'success');
          }
        }
      }
    } catch (err) {
      reportError('图像任务提交失败', err);
    } finally {
      setBusy(false);
    }
  };

  const handleRunVideoAction = async () => {
    setInlineError(null);
    if (!backendOnline) {
      reportValidation('主控端未连接，启动主控服务后即可提交视频生成或局部编辑任务');
      return;
    }
    if (videoMode === 'generate' && !prompt.trim() && !firstFrameId) {
      reportValidation('请先输入镜头画面描述，或上传一张首帧参考图再开始生成视频');
      return;
    }
    setBusy(true);
    try {
      if (videoMode === 'generate') {
        const res = await narralumeApi.studioGenerateVideos(projectId, {
          prompt: prompt.trim() || '根据首帧参考图自然延展电影动态镜头',
          engine: videoEngine,
          sync_audio: syncAudio,
          aspect,
          resolution: videoResolution,
          duration_seconds: durationS,
          batch_count: batchCount,
          seed: seedInput.trim() ? Number(seedInput) : undefined,
          quality_tier: qualityTier,
          first_frame_asset_id: firstFrameId || undefined,
          last_frame_asset_id: lastFrameId || undefined,
          keyframe_asset_ids: multiKeyframes,
          control_signal_type: controlSignalType || undefined,
          control_signal_asset_id: controlSignalAssetId || undefined,
          reference_pack_ids: selectedPackIds,
          camera: cameraConfig,
          motion_track_coords: motionTrackPts,
          shot_id: activeShot?.id,
        });
        const createdJobs = Array.isArray(res.jobs) ? res.jobs : [];
        if (createdJobs.length > 0) {
          pushOutputs(
            createdJobs.slice(0, 4).map((j, idx) => {
              const jid = String(j.job_id || j.id || `vid-${Date.now()}-${idx}`);
              return {
                id: jid,
                jobId: j.job_id || j.id ? jid : undefined,
                kind: 'video' as const,
                label: createdJobs.length > 1 ? `AI 视频镜头 #${idx + 1}` : 'AI 视频镜头生成',
                state: String(j.state || 'queued') as StudioOutputItem['state'],
              };
            }),
          );
        }
        setToast(`已提交 ${res.queued_count} 组视频生成任务，正在实时追踪进度`, 'success');
      } else if (videoMode === 'extend') {
        if (!sourceVideoAssetId) {
          reportValidation('请先上传或选择一段原视频，再执行末帧续写延长');
          return;
        }
        const res = await narralumeApi.createJob(
          projectId,
          'video.extend',
          {
            prompt: prompt.trim() || '自然顺滑承接原视频末帧动态继续延展',
            source_asset_id: sourceVideoAssetId,
            source_video_asset_id: sourceVideoAssetId,
            duration_seconds: durationS,
            engine: videoEngine,
            aspect,
            resolution: videoResolution,
            shot_id: activeShot?.id,
          },
          [sourceVideoAssetId],
        );
        const jid = String(res.id || '');
        pushOutputs([
          {
            id: jid || `ext-${Date.now()}`,
            jobId: jid || undefined,
            kind: 'video',
            label: `末帧续写延长 (+${durationS}s)`,
            state: String(res.state || 'queued') as StudioOutputItem['state'],
            waitReason: sanitizePlainText(res.wait_reason as string | undefined) || null,
          },
        ]);
        setToast(`已提交末帧续写延长任务（+${durationS}秒），正在追踪进度`, 'success');
      } else {
        if (!sourceVideoAssetId) {
          reportValidation('请先上传或选择一段待精修的原视频素材');
          return;
        }
        const res = await narralumeApi.studioEditVideo(projectId, {
          edit_mode: videoEditOp,
          source_video_asset_id: sourceVideoAssetId,
          drive_video_asset_id: videoEditOp === 'motion_transfer' && driveVideoAssetId ? driveVideoAssetId : undefined,
          ref_image_asset_id: videoEditOp === 'replace_person' && refImageAssetId ? refImageAssetId : undefined,
          batch_video_asset_ids: batchVideoIds,
          mask_asset_id: maskAssetId || undefined,
          mask_keyframes: maskKeyframes,
          prompt,
          replacement_text: videoEditOp === 'replace_text' ? replacementText : undefined,
          edit_start_s: editStartS,
          edit_end_s: editEndS,
          bbox: cropBox,
          session_id: editSessionId || undefined,
          conversation_turn: editTurnHistory.length + 1,
          shot_id: activeShot?.id,
        });
        const opLabel = VIDEO_EDIT_OPS.find((o) => o.id === videoEditOp)?.label || '视频局部精修';
        const eJobs = Array.isArray(res.jobs) ? (res.jobs as Array<Record<string, unknown>>) : [];
        if (eJobs.length > 0) {
          pushOutputs(
            eJobs.slice(0, 4).map((j, idx) => {
              const jid = String(j.job_id || j.id || `videdit-${Date.now()}-${idx}`);
              return {
                id: jid,
                jobId: j.job_id || j.id ? jid : undefined,
                kind: 'video' as const,
                label: eJobs.length > 1 ? `${opLabel} #${idx + 1}` : opLabel,
                state: String(j.state || 'queued') as StudioOutputItem['state'],
              };
            }),
          );
        }
        setEditTurnHistory((prev) => [...prev, { turn: prev.length + 1, instruction: prompt || videoEditOp, operation: videoEditOp }]);
        setToast(`已提交 ${String(res.queued_count ?? 1)} 项视频局部编辑任务（${opLabel}），未修改区间与原音轨受保护`, 'success');
      }
    } catch (err) {
      reportError('视频任务提交失败', err);
    } finally {
      setBusy(false);
    }
  };

  const handleExtractFrame = async () => {
    setInlineError(null);
    if (!backendOnline) {
      reportValidation('主控端未连接，启动主控服务后即可从视频提取高清关键帧');
      return;
    }
    if (!sourceVideoAssetId) {
      reportValidation('请先上传或选择一段视频素材，再提取静态关键帧');
      return;
    }
    try {
      const res = await narralumeApi.extractVideoFrame(projectId, sourceVideoAssetId, extractTimeS);
      setCompareAfterUrl(res.preview_url);
      pushOutputs([
        {
          id: res.asset_id || `frm-${Date.now()}`,
          kind: 'image',
          label: `视频提取关键帧 (${extractTimeS.toFixed(2)}s)`,
          state: 'succeeded',
          previewUrl: res.preview_url,
          assetId: res.asset_id,
        },
      ]);
      void selectProject(projectId);
      bumpStudioObjectsVersion();
      setToast(`已在 ${extractTimeS.toFixed(2)}s 处精准提取静止帧并入库，可直接用作下镜首帧或改图`, 'success');
    } catch (err) {
      reportError('提取静态关键帧失败', err);
    }
  };

  const handleSavePreset = async () => {
    setInlineError(null);
    if (!presetName.trim()) {
      reportValidation('请先输入预设名称，再点击保存');
      return;
    }
    if (!backendOnline) {
      reportValidation('主控端未连接，启动主控服务后即可保存参数预设');
      return;
    }
    try {
      const nameToSave = presetName.trim();
      const saved = await narralumeApi.saveCreationPreset(projectId, {
        name: nameToSave,
        kind: studioTab === 'image' ? 'image' : 'video',
        config: { aspect, resolution, videoResolution, qualityTier, videoEngine, syncAudio, durationS, negativePrompt },
      });
      setPresets((prev) => [saved as unknown as { id: string; name: string; kind: string; config: Record<string, unknown> }, ...prev]);
      setPresetName('');
      setToast(`已保存参数预设「${nameToSave}」，后续创作一键复用`, 'success');
    } catch (err) {
      reportError('保存参数预设失败', err);
    }
  };

  const handleRetryOutputJob = async (item: StudioOutputItem) => {
    if (!item.jobId || !backendOnline) return;
    setInlineError(null);
    try {
      await narralumeApi.retryJob(item.jobId);
      setRecentOutputs((prev) =>
        prev.map((x) =>
          x.id === item.id ? { ...x, state: 'queued', errorMessage: null, waitReason: null, progress: 0 } : x,
        ),
      );
      setToast('已重新入队执行该任务', 'success');
    } catch (err) {
      reportError('重试任务失败', err);
    }
  };

  const selectedSourceImgUrl =
    imageAssets.find((a) => String(a.id) === sourceImageAssetId)
      ? `/api/v1/assets/${sourceImageAssetId}/content`
      : activeShot?.preview_url || '';

  const selectedTrackRefImgUrl =
    imageAssets.find((a) => String(a.id) === trackRefImageId)
      ? `/api/v1/assets/${trackRefImageId}/content`
      : selectedSourceImgUrl;

  // Dynamic input heading & placeholder per tab / sub-mode
  const inputGuide = (() => {
    if (studioTab === 'audio') {
      if (audioOp === 'music_sfx') {
        return {
          title: '配乐风格 / 画面音效情绪描述',
          placeholder: '输入角色配音台词 / 配乐风格情绪描述（例如：雨夜悬疑钢琴与低沉大提琴、远处海浪与汽笛声）…',
        };
      }
      if (audioOp === 'asr_clean') {
        return {
          title: audioCleanMode === 'denoise' ? '降噪处理备注（选填）' : '字幕识别补充词（选填，人名/专有名词）',
          placeholder:
            audioCleanMode === 'denoise'
              ? '选填：记录处理说明，直接点击右下角按钮即可开始人声降噪与分离…'
              : '选填：可输入角色姓名或专业术语帮助语音识别更准确，留空也可直接提取字幕…',
        };
      }
      if (audioOp === 'lipsync') {
        return {
          title: '角色配音台词（若下方未选音频，将先据此合成配音再同步口型）',
          placeholder: '输入角色配音台词 / 配乐风格情绪描述（若已上传驱动音频，此处可留空）…',
        };
      }
      return {
        title: '角色配音台词',
        placeholder: '输入角色配音台词 / 配乐风格情绪描述，点击右下角麦克风可直接口述…',
      };
    }
    if (studioTab === 'image') {
      return imageMode === 'edit'
        ? {
            title: '局部改图 / 换装指令',
            placeholder: '描述你想修改的内容（如：把外套换成米白色风衣、去除右下角路人），输入 @ 可引用参考素材…',
          }
        : {
            title: '画面描述',
            placeholder: '描述你想生成的画面主体、构图、光线与氛围，点击右下角麦克风可直接口述，输入 @ 引用素材或参考包…',
          };
    }
    if (videoMode === 'enhance') {
      return {
        title: '画质增强偏好说明（选填）',
        placeholder: '上传下方视频即可直接超分或补帧；也可补充需要重点保真的细节（如：保留自然肤质与电影质感）…',
      };
    }
    if (videoMode === 'extend') {
      return {
        title: '末帧续写后续动作描述',
        placeholder: '描述原视频结束后希望延展的新动作、运镜与光影变化（如：人物缓缓转身走向霓虹街口）…',
      };
    }
    if (videoMode === 'edit') {
      return {
        title: '视频局部精修指令',
        placeholder: '描述选定时间段内需要修改的内容（如：移除画面中的广告牌、改为雨夜灯光氛围）…',
      };
    }
    return {
      title: '镜头画面与动作描述',
      placeholder: '描述镜头动作变化、人物神态、运镜节奏与光线氛围，输入 @ 可引用角色/场景参考包…',
    };
  })();

  const isSelfContainedSubPanel =
    (studioTab === 'image' && imageMode === 'layers') ||
    (studioTab === 'video' && videoMode === 'digital_human');

  const handleSubPanelAssetsChanged = (created?: VisualPickerAsset) => {
    if (created) {
      setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
      void selectProject(projectId);
      bumpStudioObjectsVersion();
      return;
    }
    if (!backendOnline) return;
    narralumeApi
      .listAssets(projectId)
      .then((asts) => setProjectAssets(asts.items || []))
      .catch(() => {});
    void selectProject(projectId);
    bumpStudioObjectsVersion();
  };

  const showRefPacksBar =
    refPacks.length > 0 &&
    studioTab !== 'audio' &&
    !isSelfContainedSubPanel &&
    !(studioTab === 'video' && videoMode === 'enhance');

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="media-creation-studio-modal"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[94vw] max-w-[1040px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl"
        >
          {/* Header */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
            <div className="flex items-center gap-2.5">
              <Sparkles className="h-4 w-4 text-[var(--accent)]" />
              <Dialog.Title className="text-[15.5px] font-semibold text-[var(--text)]">
                叙光全能创作工坊（图像 · 视频 · 声音口型 · 3D 运镜）
              </Dialog.Title>
            </div>
            <div className="flex flex-wrap items-center gap-1 rounded-full bg-[var(--bg)] p-1 text-[12px]">
              {[
                { id: 'image', label: '图像与换装', icon: ImageIcon },
                { id: 'video', label: '视频与超分', icon: Film },
                { id: 'audio', label: '配音·克隆·口型', icon: Mic },
                { id: 'camera', label: '3D 导演运镜', icon: Camera },
              ].map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`studio-tab-${t.id}`}
                    onClick={() => {
                      setStudioTab(t.id as 'image' | 'video' | 'audio' | 'camera');
                      setInlineError(null);
                    }}
                    className={`flex items-center gap-1.5 rounded-full px-3 py-1 font-medium ${
                      studioTab === t.id ? 'btn-iris' : 'text-[var(--muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
            <button type="button" onClick={() => onOpenChange(false)} aria-label="关闭工坊弹窗" className="text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Prominent Inline Error Strip */}
          {inlineError && (
            <div
              role="alert"
              data-testid="studio-inline-error"
              className="mx-5 mt-3 flex shrink-0 items-start justify-between gap-2.5 rounded-xl border border-rose-500/55 bg-rose-500/10 px-3.5 py-2.5 text-[12px] text-rose-700 dark:text-rose-200"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                <span className="leading-relaxed">{inlineError}</span>
              </div>
              <button
                type="button"
                onClick={() => setInlineError(null)}
                className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium hover:bg-rose-500/15"
              >
                关闭
              </button>
            </div>
          )}

          {/* Scrollable Body */}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5 text-[12.5px]">
            {/* Shared Input Area (Adapts title & placeholder cleanly to each tab!) */}
            {studioTab !== 'camera' && !isSelfContainedSubPanel && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                  <span className="font-medium text-[var(--text)]">{inputGuide.title}</span>
                  <div className="flex items-center gap-2">
                    {studioTab !== 'audio' && !(studioTab === 'video' && videoMode === 'enhance') && (
                      <span className="hidden text-[11px] text-[var(--muted)] sm:inline">输入 @ 可快捷引用项目素材或参考包</span>
                    )}
                    {!(studioTab === 'video' && videoMode === 'enhance') && (
                      <button
                        type="button"
                        data-testid="studio-optimize-prompt-btn"
                        disabled={optimizingPrompt}
                        title="由「提示词精修师」按当前工坊模式一键润色提示词，并自动补充防崩坏反向约束"
                        onClick={async () => {
                          const raw = prompt.trim();
                          if (!raw) {
                            reportValidation('请先输入一段简单描述，再使用 AI 一键润色提示词');
                            return;
                          }
                          if (!backendOnline) {
                            reportValidation('主控端离线，暂无法调用 AI 提示词优化器');
                            return;
                          }
                          setOptimizingPrompt(true);
                          setInlineError(null);
                          try {
                            const targetEngine =
                              studioTab === 'video'
                                ? videoEngine !== 'auto'
                                  ? videoEngine
                                  : videoMode === 'extend'
                                    ? 'video.extend'
                                    : videoMode === 'edit'
                                      ? 'video.retake'
                                      : 'video.generate'
                                : studioTab === 'image'
                                  ? imageMode === 'edit'
                                    ? 'image.edit'
                                    : 'image.generate'
                                  : audioOp === 'music_sfx'
                                    ? 'audio.music'
                                    : 'audio.tts';
                            const res = await narralumeApi.optimizePrompt(projectId, {
                              prompt: raw,
                              shot_id: activeShot?.id,
                              target_engine: targetEngine,
                            });
                            const nextPrompt = (res.optimized_prompt || '').trim();
                            if (nextPrompt) {
                              setPromptUndoText(raw);
                              setPrompt(nextPrompt);
                              if (typeof res.negative_prompt === 'string' && res.negative_prompt.trim()) {
                                setNegativePrompt(res.negative_prompt.trim());
                              }
                              const isLive = res.mode === 'live_llm' || (Boolean(res.route_source) && res.route_source !== 'local_template_fallback');
                              setToast(
                                isLive
                                  ? '已完成 AI 提示词精修，并自动补充防崩坏反向约束'
                                  : '已生成基础润色提示词（未接在线 AI · 可到设置接入云端 AI 解锁深度精修）',
                                isLive ? 'success' : 'info',
                              );
                            }
                          } catch (err) {
                            reportError('提示词润色失败', err);
                          } finally {
                            setOptimizingPrompt(false);
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] disabled:opacity-50"
                      >
                        <Sparkles className={`h-3 w-3 ${optimizingPrompt ? 'animate-spin' : ''}`} />
                        <span>{optimizingPrompt ? '精修中…' : 'AI 润色提示词'}</span>
                      </button>
                    )}
                    {promptUndoText && (
                      <button
                        type="button"
                        onClick={() => {
                          setPrompt(promptUndoText);
                          setPromptUndoText(null);
                          setToast('已撤回至优化前提示词', 'info');
                        }}
                        className="text-[11px] text-[var(--muted)] underline hover:text-[var(--text)]"
                      >
                        撤回原文
                      </button>
                    )}
                  </div>
                </div>
                <div className="relative">
                  <AssetMentionInput
                    projectId={projectId}
                    value={prompt}
                    onChange={setPrompt}
                    multiline
                    rows={2}
                    backendOnline={backendOnline}
                    placeholder={inputGuide.placeholder}
                    className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 pr-11 text-[13px] text-[var(--text)]"
                  />
                  <div className="absolute bottom-2 right-2">
                    <VoiceDictationButton
                      value={prompt}
                      onChange={setPrompt}
                      variant="icon"
                      tone="surface"
                      testId="studio-voice-dictation-btn"
                    />
                  </div>
                </div>
                {showRefPacksBar && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[var(--muted)]">绑定参考资产包（锁定人物/商品/场景/风格一致）：</span>
                    {refPacks.map((pk) => {
                      const id = String(pk.id);
                      const active = selectedPackIds.includes(id);
                      return (
                        <button
                          key={id}
                          type="button"
                          onClick={() =>
                            setSelectedPackIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                          }
                          className={`rounded-full border px-2.5 py-0.5 text-[11px] ${
                            active
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                              : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)]'
                          }`}
                        >
                          {String(pk.name)}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Workstation Multi-Agent Specialist Strip (Tailored per Tab) */}
            {studioTab === 'image' && imageMode !== 'layers' && (
              <WorkstationAgentStrip
                compact
                station="media_studio_image"
                projectId={projectId}
                agents={[
                  {
                    role: 'prompt_engineer',
                    label: '提示词精修师',
                    actionLabel: 'AI 画面提示词精修',
                    hint: '把简短构想扩写为更具光影、构图与电影质感的生图描述',
                  },
                  {
                    role: 'vfx_inpaint_director',
                    label: '改图修图指导',
                    actionLabel: 'AI 改图/修图指导',
                    hint: '为局部涂抹重绘、服装换装与背景融合提供修改指令建议',
                  },
                ]}
                applyLabel="一键填入提示词"
                buildPrompt={(role) =>
                  prompt.trim() ||
                  (role === 'vfx_inpaint_director'
                    ? `当前处于图像精修模式（${IMAGE_EDIT_OPS.find((o) => o.id === imageOp)?.label || '局部改图'}），请给出清晰准确的局部修改指令模板。`
                    : '')
                }
                buildContext={() => ({
                  image_mode: imageMode,
                  image_op: imageOp,
                  aspect,
                  resolution,
                })}
                onApplyResult={(_role, data) => {
                  const text = extractAgentText(data, ['optimized_prompt', 'refined_prompt', 'prompt', 'instruction']);
                  if (text) setPrompt(text);
                }}
              />
            )}

            {studioTab === 'video' && videoMode !== 'digital_human' && (
              <WorkstationAgentStrip
                compact
                station="media_studio_video"
                projectId={projectId}
                agents={[
                  {
                    role: 'prompt_engineer',
                    label: '提示词精修师',
                    actionLabel: 'AI 视频提示词精修',
                    hint: '强化动态动作描写、镜头运动节奏与光影层次',
                  },
                  {
                    role: 'vfx_inpaint_director',
                    label: '视频精修指导',
                    actionLabel: 'AI 改图/修图指导',
                    hint: '针对视频局部去物、换装重拍与画质增强提供专业建议',
                  },
                ]}
                applyLabel="一键填入提示词"
                buildPrompt={(role) =>
                  prompt.trim() ||
                  (videoMode === 'enhance'
                    ? `准备对视频执行 ${enhanceMode === 'upscale' ? `${enhanceScale}× 超分` : enhanceMode === 'interpolate' ? `${enhanceFps}fps 补帧` : '超分+补帧'}，请给出画面细节保真建议。`
                    : role === 'vfx_inpaint_director'
                      ? `当前处于视频局部精修模式（${VIDEO_EDIT_OPS.find((o) => o.id === videoEditOp)?.label || '局部重拍'}），请给出精准修改指令。`
                      : '')
                }
                buildContext={() => ({
                  video_mode: videoMode,
                  video_edit_op: videoEditOp,
                  duration_seconds: durationS,
                  aspect,
                  enhance_mode: enhanceMode,
                })}
                onApplyResult={(_role, data) => {
                  const text = extractAgentText(data, ['optimized_prompt', 'refined_prompt', 'prompt', 'instruction']);
                  if (text) setPrompt(text);
                }}
              />
            )}

            {studioTab === 'camera' && (
              <WorkstationAgentStrip
                compact
                station="media_studio_camera"
                projectId={projectId}
                agents={[
                  {
                    role: 'camera_3d_previs',
                    label: '3D 运镜导演',
                    actionLabel: 'AI 推荐运镜与景别',
                    hint: '根据当前镜头剧情自动推荐景别、推拉摇移与焦段',
                  },
                ]}
                applyLabel="一键应用推荐运镜"
                buildPrompt={() =>
                  prompt.trim() ||
                  activeShot?.prompt ||
                  activeShot?.title ||
                  '请为当前电影镜头推荐最合适的景别（wide/medium/closeup/overhead/fpv）、运镜方式与焦距参数'
                }
                buildContext={() => ({
                  camera_sub_view: cameraSubView,
                  current_camera: cameraConfig,
                  motion_track_points: motionTrackPts.length,
                })}
                onApplyResult={(_role, data) => {
                  const sd = data.structured_data || {};
                  const validSizes = new Set(['wide', 'medium', 'closeup', 'overhead', 'fpv']);
                  const validDofs = new Set(['shallow', 'medium', 'deep']);
                  const nextCam: Camera3DConfig = {
                    ...cameraConfig,
                    ...(typeof sd.shot_size === 'string' && validSizes.has(sd.shot_size) ? { shot_size: sd.shot_size } : {}),
                    ...(typeof sd.movement === 'string' && sd.movement.trim() ? { movement: sd.movement.trim() } : {}),
                    ...(typeof sd.lens_mm === 'number' && sd.lens_mm > 0 ? { lens_mm: sd.lens_mm } : {}),
                    ...(typeof sd.dof === 'string' && validDofs.has(sd.dof) ? { dof: sd.dof as 'shallow' | 'medium' | 'deep' } : {}),
                    ...(typeof sd.speed === 'number' && sd.speed >= 0.3 && sd.speed <= 2.0 ? { speed: sd.speed } : {}),
                  };
                  setCameraConfig(nextCam);
                  onCameraApplied?.(nextCam);
                }}
              />
            )}

            {studioTab === 'audio' && (
              <WorkstationAgentStrip
                compact
                station="media_studio_audio"
                projectId={projectId}
                agents={[
                  {
                    role: 'voice_casting_director',
                    label: '配音导演',
                    actionLabel: 'AI 配音情绪指导',
                    hint: '分析台词情绪与停顿节奏，推荐最合适的声线语气',
                  },
                  {
                    role: 'music_sfx_supervisor',
                    label: '音乐音效总监',
                    actionLabel: 'AI 配乐音效策划',
                    hint: '策划贴合画面氛围的背景配乐风格、乐器编排与拟音点',
                  },
                ]}
                applyLabel="一键填入建议"
                buildPrompt={(role) => {
                  if (prompt.trim()) return prompt.trim();
                  if (role === 'music_sfx_supervisor') {
                    return `请为一段 ${musicDurationS} 秒、${musicStyleTag}风格的影视片段策划背景配乐与关键环境拟音描述。`;
                  }
                  return activeShot?.prompt
                    ? `请结合镜头内容「${activeShot.prompt}」设计角色配音台词与情绪语气建议。`
                    : '';
                }}
                buildContext={() => ({
                  audio_op: audioOp,
                  language: audioLang,
                  emotion: audioEmotion,
                  music_style: musicStyleTag,
                  music_duration_s: musicDurationS,
                })}
                onApplyResult={(role, data) => {
                  const sd = data.structured_data || {};
                  if (role === 'voice_casting_director') {
                    const emo = typeof sd.emotion === 'string' ? sd.emotion : '';
                    if (['neutral', 'warm', 'tense', 'excited', 'sad'].includes(emo)) {
                      setAudioEmotion(emo);
                    }
                  }
                  if (role === 'music_sfx_supervisor') {
                    const st = typeof sd.music_style === 'string' ? sd.music_style : '';
                    if ((MUSIC_STYLE_TAGS as readonly string[]).includes(st)) {
                      setMusicStyleTag(st);
                    }
                  }
                  const text = extractAgentText(data, ['optimized_prompt', 'script_line', 'music_prompt', 'prompt', 'dialogue']);
                  if (text) setPrompt(text);
                }}
              />
            )}

            {/* TAB 1: IMAGE GENERATION, EDITING & LAYER DECOMPOSITION (A04, A05 & 补15) */}
            {studioTab === 'image' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1 rounded-full bg-[var(--bg)] p-0.5 text-[12px]">
                    <button
                      type="button"
                      onClick={() => {
                        setImageMode('generate');
                        setInlineError(null);
                      }}
                      className={`rounded-full px-3 py-1 ${imageMode === 'generate' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      新建出图（文生图 / 多参考）
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setImageMode('edit');
                        setInlineError(null);
                      }}
                      className={`rounded-full px-3 py-1 ${imageMode === 'edit' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      图像精修（局部涂抹 / 换装 / 扩图 / 裁剪）
                    </button>
                    <button
                      type="button"
                      data-testid="drawer-image-submode-layers"
                      onClick={() => {
                        setImageMode('layers');
                        setInlineError(null);
                      }}
                      className={`rounded-full px-3 py-1 ${imageMode === 'layers' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
                    >
                      图片拆图层
                    </button>
                  </div>
                  {imageMode !== 'layers' && (
                    <div className="flex flex-wrap items-center gap-2">
                      <select value={aspect} onChange={(e) => setAspect(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px]">
                        <option value="16:9">16:9 横屏</option>
                        <option value="9:16">9:16 竖屏短剧</option>
                        <option value="1:1">1:1 方图</option>
                        <option value="4:3">4:3 复古电影</option>
                      </select>
                      <select value={resolution} onChange={(e) => setResolution(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px]">
                        <option value="draft">标准草稿 (768p)</option>
                        <option value="hd">高清 1080p</option>
                        <option value="4k">超清 2K / 4K</option>
                      </select>
                      <select value={qualityTier} onChange={(e) => setQualityTier(e.target.value as 'quality' | 'fast')} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px]">
                        <option value="quality">高画质档</option>
                        <option value="fast">极速预览档</option>
                      </select>
                      <select value={batchCount} onChange={(e) => setBatchCount(Number(e.target.value))} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px]">
                        {[1, 2, 3, 4].map((n) => (
                          <option key={n} value={n}>
                            批量 {n} 张
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>

                {imageMode === 'layers' && (
                  <LayerDecomposePanel
                    projectId={projectId}
                    libraryAssets={projectAssets as unknown as VisualPickerAsset[]}
                    initialSourceAssetId={sourceImageAssetId || undefined}
                    onAssetsChanged={handleSubPanelAssetsChanged}
                  />
                )}

                {imageMode === 'edit' && (
                  <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-[var(--text)]">选择编辑方式与待精修原图</span>
                        <select
                          value={imageOp}
                          onChange={(e) => setImageOp(e.target.value)}
                          className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px]"
                        >
                          {IMAGE_EDIT_OPS.map((op) => (
                            <option key={op.id} value={op.id}>
                              {op.label}
                            </option>
                          ))}
                        </select>
                      </div>
                      <VisualAssetPicker
                        assets={imageAssets as unknown as VisualPickerAsset[]}
                        selectedIds={sourceImageAssetId ? [sourceImageAssetId] : []}
                        onChange={(ids) => setSourceImageAssetId(ids[0] || '')}
                        mode="single"
                        filterMime="image/"
                        compact
                        maxItems={10}
                        projectId={projectId}
                        allowUpload
                        uploadLabel="上传待精修原图"
                        emptyHint="点此上传或拖入需要修改的图片"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setSourceImageAssetId(created.id);
                        }}
                      />
                    </div>

                    {imageOp === 'outpaint' && (
                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                        <span className="text-[var(--muted)]">扩画方向：</span>
                        {[
                          { label: '左右拓宽（适合横屏）', val: { left: 160, right: 160, top: 0, bottom: 0 } },
                          { label: '上下延展（适合竖屏）', val: { left: 0, right: 0, top: 160, bottom: 160 } },
                          { label: '四周均匀扩展', val: { left: 128, right: 128, top: 128, bottom: 128 } },
                        ].map((preset) => {
                          const active =
                            outpaintDir.left === preset.val.left &&
                            outpaintDir.right === preset.val.right &&
                            outpaintDir.top === preset.val.top &&
                            outpaintDir.bottom === preset.val.bottom;
                          return (
                            <button
                              key={preset.label}
                              type="button"
                              onClick={() => setOutpaintDir(preset.val)}
                              className={`rounded-full border px-3 py-1 transition ${
                                active
                                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                                  : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                              }`}
                            >
                              {preset.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    <StudioPrevisTools
                      activeTool="2d"
                      sourceImageUrl={selectedSourceImgUrl}
                      onExportMaskPng={handleUploadKonvaMask}
                      onCropBoxChange={(box) => {
                        setCropBox(box);
                        setImageOp('crop');
                        const pctW = box.nw != null ? Math.round(box.nw * 100) : box.canvas_w ? Math.round((box.w / box.canvas_w) * 100) : null;
                        const pctH = box.nh != null ? Math.round(box.nh * 100) : box.canvas_h ? Math.round((box.h / box.canvas_h) * 100) : null;
                        setToast(
                          pctW !== null && pctH !== null
                            ? `已锁定裁剪框（${pctW}%×${pctH}% · 将按原图分辨率等比裁剪），点击下方执行裁剪`
                            : `已锁定裁剪框 ${box.w}×${box.h}，点击下方执行裁剪`,
                          'info',
                        );
                      }}
                    />
                    {maskAssetId && (
                      <div className="text-[11px] text-[var(--success)]">已绑定局部涂抹选区（未涂抹区域自动保持原图不变）</div>
                    )}
                    {imageAssets.length > 1 && (
                      <details className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/65 px-3 py-2">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-2 text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--text)] [&::-webkit-details-marker]:hidden">
                          <span className="flex items-center gap-1.5">
                            <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
                            <span>多图批量套用（可选：同时应用本次编辑到其他图片）</span>
                          </span>
                          {batchImageIds.length > 0 && (
                            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                              已选 {batchImageIds.length} 张
                            </span>
                          )}
                        </summary>
                        <div className="mt-2.5">
                          <VisualAssetPicker
                            assets={imageAssets as unknown as VisualPickerAsset[]}
                            selectedIds={batchImageIds}
                            onChange={setBatchImageIds}
                            mode="multiple"
                            filterMime="image/"
                            compact
                            maxItems={8}
                            allowUpload={false}
                          />
                        </div>
                      </details>
                    )}
                    {editTurnHistory.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2 text-[11px] text-[var(--muted)]">
                        <span>连续对话精修记录：{editTurnHistory.map((t) => `第${t.turn}轮`).join(' → ')}</span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditSessionId(null);
                            setEditTurnHistory([]);
                            setToast('已重置为新改图会话，下次提交将从原图重新开始', 'info');
                          }}
                          className="text-[11px] text-[var(--accent)] underline hover:opacity-80"
                        >
                          开启新轮次
                        </button>
                      </div>
                    )}
                  </div>
                )}

                {compareAfterUrl && (
                  <BeforeAfterCompare
                    beforeUrl={selectedSourceImgUrl}
                    afterUrl={compareAfterUrl}
                    beforeLabel="原始图片"
                    afterLabel="最新编辑版本"
                    mediaType="image"
                  />
                )}
              </div>
            )}

            {/* TAB 2: VIDEO GENERATION, EDITING, ENHANCE & DIGITAL HUMAN (A06, A07 & 补21) */}
            {studioTab === 'video' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1 rounded-full bg-[var(--bg)] p-0.5 text-[12px]">
                    <button
                      type="button"
                      onClick={() => {
                        setVideoMode('generate');
                        setInlineError(null);
                      }}
                      className={`rounded-full px-3 py-1 ${videoMode === 'generate' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      视频生成（首尾帧 / 音画同步 / 轨迹）
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVideoMode('edit');
                        setInlineError(null);
                      }}
                      className={`rounded-full px-3 py-1 ${videoMode === 'edit' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      视频局部编辑（去物 / 换字 / 动作迁移 / 提帧）
                    </button>
                    <button
                      type="button"
                      data-testid="video-tab-extend"
                      onClick={() => {
                        setVideoMode('extend');
                        setInlineError(null);
                      }}
                      className={`rounded-full px-3 py-1 ${videoMode === 'extend' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      末帧续写延长
                    </button>
                    <button
                      type="button"
                      data-testid="video-tab-enhance"
                      onClick={() => {
                        setVideoMode('enhance');
                        setInlineError(null);
                      }}
                      className={`rounded-full px-3 py-1 ${videoMode === 'enhance' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      4K 超分 / 60fps 补帧（直传视频）
                    </button>
                    <button
                      type="button"
                      data-testid="drawer-video-submode-digital-human"
                      onClick={() => {
                        setVideoMode('digital_human');
                        setInlineError(null);
                      }}
                      className={`rounded-full px-3 py-1 ${videoMode === 'digital_human' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)] hover:text-[var(--text)]'}`}
                    >
                      数字人口播
                    </button>
                  </div>
                </div>

                {videoMode === 'digital_human' ? (
                  <DigitalHumanPanel
                    projectId={projectId}
                    libraryAssets={projectAssets as unknown as VisualPickerAsset[]}
                    initialPortraitAssetId={sourceImageAssetId || firstFrameId || undefined}
                    initialAudioAssetId={lipAudioAssetId || undefined}
                    onAssetsChanged={handleSubPanelAssetsChanged}
                  />
                ) : videoMode === 'enhance' ? (
                  <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-4">
                    <div className="space-y-1">
                      <div className="text-[13px] font-semibold text-[var(--text)]">上传或选择已有视频，一键变高清 / 变流畅</div>
                      <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
                        视频超分用于把偏糊或低分辨率视频 AI 重绘成 4K 超清成片；补帧用于把低帧率画面补成丝滑 48/60fps。直接上传原视频即可，不需要首尾帧图片。
                      </p>
                    </div>
                    <VisualAssetPicker
                      assets={videoAssets as unknown as VisualPickerAsset[]}
                      selectedIds={sourceVideoAssetId ? [sourceVideoAssetId] : []}
                      onChange={(ids) => setSourceVideoAssetId(ids[0] || '')}
                      mode="single"
                      filterMime="video/"
                      compact
                      maxItems={8}
                      projectId={projectId}
                      allowUpload
                      uploadLabel="上传待超分/补帧的视频"
                      emptyHint="点此上传电脑里的 MP4 / MOV 视频，或直接点选当前素材库中的视频"
                      onUploaded={(created) => {
                        setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                        setSourceVideoAssetId(created.id);
                      }}
                    />
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                      {[
                        { id: 'upscale' as const, title: 'AI 4K 高清超分', desc: '提高画面清晰度、修复发糊与压缩噪点，输出超清质感' },
                        { id: 'interpolate' as const, title: 'AI 60fps 丝滑补帧', desc: '智能补齐运动过渡帧，消除低帧率画面卡顿感' },
                        { id: 'both' as const, title: '超分 + 补帧一步到位', desc: '同时提交高清放大与高帧率补帧两项画质增强任务' },
                      ].map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setEnhanceMode(opt.id)}
                          className={`rounded-xl border p-3 text-left transition ${
                            enhanceMode === opt.id
                              ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                              : 'border-[var(--border-subtle)] bg-[var(--surface)] hover:border-[var(--border)]'
                          }`}
                        >
                          <div className={`text-[12.5px] font-semibold ${enhanceMode === opt.id ? 'text-[var(--accent)]' : 'text-[var(--text)]'}`}>
                            {opt.title}
                          </div>
                          <div className="mt-1 text-[11px] leading-relaxed text-[var(--muted)]">{opt.desc}</div>
                        </button>
                      ))}
                    </div>
                    <div className="flex flex-wrap items-center gap-4 text-[12px]">
                      {(enhanceMode === 'upscale' || enhanceMode === 'both') && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[var(--muted)]">放大倍率：</span>
                          {([2, 4] as const).map((sc) => (
                            <button
                              key={sc}
                              type="button"
                              onClick={() => setEnhanceScale(sc)}
                              className={`rounded-full px-2.5 py-0.5 transition ${
                                enhanceScale === sc ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'bg-[var(--surface)] text-[var(--muted)]'
                              }`}
                            >
                              {sc}× 超清
                            </button>
                          ))}
                        </div>
                      )}
                      {(enhanceMode === 'interpolate' || enhanceMode === 'both') && (
                        <div className="flex items-center gap-1.5">
                          <span className="text-[var(--muted)]">目标帧率：</span>
                          {([48, 60] as const).map((fps) => (
                            <button
                              key={fps}
                              type="button"
                              onClick={() => setEnhanceFps(fps)}
                              className={`rounded-full px-2.5 py-0.5 transition ${
                                enhanceFps === fps ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'bg-[var(--surface)] text-[var(--muted)]'
                              }`}
                            >
                              {fps}fps
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : videoMode === 'generate' ? (
                  <div className="space-y-3.5">
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                      <label className="space-y-1">
                        <span className="text-[11.5px] text-[var(--muted)]">视频生成方案（按画面风格自由切换）</span>
                        <select value={videoEngine} onChange={(e) => setVideoEngine(e.target.value)} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
                          <option value="auto">智能推荐默认引擎（省心首选）</option>
                          {videoCapEngines
                            .filter((eng) => eng.enabled !== false)
                            .map((eng) => (
                              <option key={String(eng.id)} value={String(eng.id)}>
                                {formatPlainVideoEngineName(eng)}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11.5px] text-[var(--muted)]">清晰度与出片速度</span>
                        <select value={videoResolution} onChange={(e) => setVideoResolution(e.target.value)} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
                          <option value="draft">极速预览 + 后期高清放大（推荐）</option>
                          <option value="480p">标准清晰度预览</option>
                          <option value="direct_hd">直接高清输出（耗时较长）</option>
                        </select>
                      </label>
                    </div>

                    {/* Visual First-Frame Picker (Clean First Screen) */}
                    <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
                      <div className="text-[12px] font-medium text-[var(--text)]">首帧参考图（选填，留空则纯文生视频）</div>
                      <VisualAssetPicker
                        assets={imageAssets as unknown as VisualPickerAsset[]}
                        selectedIds={firstFrameId ? [firstFrameId] : []}
                        onChange={(ids) => setFirstFrameId(ids[0] || '')}
                        mode="single"
                        filterMime="image/"
                        compact
                        maxItems={6}
                        projectId={projectId}
                        allowUpload
                        allowClear
                        clearLabel="纯文生视频"
                        uploadLabel="上传首帧图"
                        emptyHint="上传首帧参考图以图生视频"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setFirstFrameId(created.id);
                        }}
                      />
                    </div>

                    {/* Friendly Segmented Pills for Duration, Batch Count & Sync Audio */}
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 px-3.5 py-2.5 text-[12px]">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[var(--muted)]">镜头时长：</span>
                        {[3, 5, 8, 10].map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setDurationS(sec)}
                            className={`rounded-full px-2.5 py-0.5 transition ${
                              durationS === sec ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {sec} 秒
                          </button>
                        ))}
                      </div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[var(--muted)]">一次出片：</span>
                        {[1, 2, 3, 4].map((n) => (
                          <button
                            key={n}
                            type="button"
                            onClick={() => setBatchCount(n)}
                            className={`rounded-full px-2.5 py-0.5 transition ${
                              batchCount === n ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {n} 条
                          </button>
                        ))}
                      </div>
                      <label className="flex cursor-pointer items-center gap-2">
                        <input type="checkbox" checked={syncAudio} onChange={(e) => setSyncAudio(e.target.checked)} className="accent-[var(--accent)]" />
                        <span>同步生成画面音效</span>
                      </label>
                    </div>

                    {motionTrackPts.length > 0 && (
                      <div className="flex items-center justify-between rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 px-3.5 py-2 text-[11.5px]">
                        <span className="text-[var(--text)]">
                          已绑定 <strong>{motionTrackPts.length}</strong> 个 2D 主体动作轨迹点，生成视频时将沿路线运动
                        </span>
                        <button
                          type="button"
                          onClick={() => setMotionTrackPts([])}
                          className="text-[11px] text-[var(--muted)] underline hover:text-[var(--text)]"
                        >
                          清除轨迹
                        </button>
                      </div>
                    )}

                    {/* Progressive Disclosure: Last-Frame Anchor, Multi-Keyframes & Control/Camera Signals */}
                    <details className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 px-3.5 py-2.5">
                      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 text-[12px] font-medium text-[var(--muted)] hover:text-[var(--text)] [&::-webkit-details-marker]:hidden">
                        <span className="flex items-center gap-1.5">
                          <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" />
                          <span>高阶画面与运镜控制（尾帧图 · 多关键帧锚点 · 构图 / 运镜参考信号）</span>
                        </span>
                        <span className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                          {lastFrameId && (
                            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--accent)]">
                              已设尾帧
                            </span>
                          )}
                          {multiKeyframes.length > 0 && (
                            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--accent)]">
                              {multiKeyframes.length} 关键帧
                            </span>
                          )}
                          {controlSignalType && (
                            <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--accent)]">
                              已绑构图信号
                            </span>
                          )}
                        </span>
                      </summary>
                      <div className="mt-3 space-y-3 border-t border-[var(--border-subtle)] pt-3">
                        <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/65 p-3">
                          <div className="text-[12px] font-medium text-[var(--text)]">尾帧画面锚点（选填，用于精准收尾过渡）</div>
                          <VisualAssetPicker
                            assets={imageAssets as unknown as VisualPickerAsset[]}
                            selectedIds={lastFrameId ? [lastFrameId] : []}
                            onChange={(ids) => setLastFrameId(ids[0] || '')}
                            mode="single"
                            filterMime="image/"
                            compact
                            maxItems={6}
                            projectId={projectId}
                            allowUpload
                            allowClear
                            clearLabel="自由发挥收尾"
                            uploadLabel="上传尾帧图"
                            emptyHint="可选上传结束帧画面"
                            onUploaded={(created) => {
                              setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                              setLastFrameId(created.id);
                            }}
                          />
                        </div>

                        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/65 px-3 py-2.5 text-[11.5px]">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-[var(--muted)]">
                              多关键帧锚点与构图 / 运镜参考信号（已选 {multiKeyframes.length} 帧 · 当前机位 {cameraConfig.shot_size}/{cameraConfig.movement}）
                            </span>
                            <div className="flex flex-wrap items-center gap-2">
                              <select
                                value={controlSignalType}
                                onChange={(e) => setControlSignalType(e.target.value as '' | 'canny_edge' | 'depth_proxy' | 'pose_silhouette')}
                                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px]"
                              >
                                <option value="">构图参考：自动</option>
                                <option value="canny_edge">按线条轮廓生成</option>
                                <option value="depth_proxy">按空间景深生成</option>
                                <option value="pose_silhouette">按人物姿态生成</option>
                              </select>
                              {controlSignalType && (firstFrameId || sourceImageAssetId || imageAssets[0]) && backendOnline && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    setInlineError(null);
                                    const srcId = firstFrameId || sourceImageAssetId || String(imageAssets[0]?.id || '');
                                    if (!srcId) {
                                      reportValidation('请先上传或选择一张参考图后再提取构图参考');
                                      return;
                                    }
                                    try {
                                      const cs = await narralumeApi.extractControlSignal(projectId, srcId, controlSignalType);
                                      setControlSignalAssetId(cs.asset_id);
                                      setCompareAfterUrl(cs.preview_url);
                                      setToast('已提取构图参考图并绑定', 'success');
                                    } catch (err) {
                                      reportError('构图提取失败', err);
                                    }
                                  }}
                                  className="rounded-lg border border-[var(--accent)] px-2.5 py-1 text-[11.5px] text-[var(--accent)]"
                                >
                                  提取参考图
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setStudioTab('camera')}
                                className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[11.5px] text-[var(--text)] hover:border-[var(--accent)]"
                              >
                                调整 3D 运镜 / 轨迹
                              </button>
                            </div>
                          </div>
                          {imageAssets.length > 1 && (
                            <VisualAssetPicker
                              assets={imageAssets as unknown as VisualPickerAsset[]}
                              selectedIds={multiKeyframes}
                              onChange={setMultiKeyframes}
                              mode="multiple"
                              filterMime="image/"
                              compact
                              maxItems={8}
                              allowUpload={false}
                              emptyHint="可多选关键帧作为连续画面过渡锚点"
                            />
                          )}
                        </div>
                      </div>
                    </details>
                  </div>
                ) : videoMode === 'extend' ? (
                  <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-4">
                    <div className="rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)]/55 px-3 py-2 text-[11.5px] text-[var(--text)]">
                      末帧续写延长模式：承接原视频最后一帧的画面构图、角色外观与光影节奏，自然续写后续镜头动作。
                    </div>
                    <VisualAssetPicker
                      assets={videoAssets as unknown as VisualPickerAsset[]}
                      selectedIds={sourceVideoAssetId ? [sourceVideoAssetId] : []}
                      onChange={(ids) => setSourceVideoAssetId(ids[0] || '')}
                      mode="single"
                      filterMime="video/"
                      compact
                      maxItems={8}
                      projectId={projectId}
                      allowUpload
                      uploadLabel="上传待续写的原视频"
                      emptyHint="选择或上传一段视频，系统将从其末帧自然向后续写"
                      onUploaded={(created) => {
                        setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                        setSourceVideoAssetId(created.id);
                        void selectProject(projectId);
                        bumpStudioObjectsVersion();
                      }}
                    />
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--surface)]/70 px-3.5 py-2.5 text-[12px]">
                      <div className="flex items-center gap-1.5">
                        <span className="text-[var(--muted)]">续写时长：</span>
                        {[3, 5, 8, 10].map((sec) => (
                          <button
                            key={sec}
                            type="button"
                            onClick={() => setDurationS(sec)}
                            className={`rounded-full px-2.5 py-0.5 transition ${
                              durationS === sec ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]' : 'bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            +{sec} 秒
                          </button>
                        ))}
                      </div>
                      <select value={videoEngine} onChange={(e) => setVideoEngine(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1 text-[12px]">
                        <option value="auto">智能推荐默认引擎</option>
                        {videoCapEngines
                          .filter((eng) => eng.enabled !== false)
                          .map((eng) => (
                            <option key={String(eng.id)} value={String(eng.id)}>
                              {formatPlainVideoEngineName(eng)}
                            </option>
                          ))}
                      </select>
                    </div>
                  </div>
                ) : (
                  <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[12px] font-medium text-[var(--text)]">选择视频精修方式与原视频</span>
                      <select value={videoEditOp} onChange={(e) => setVideoEditOp(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px]">
                        {VIDEO_EDIT_OPS.map((op) => (
                          <option key={op.id} value={op.id}>
                            {op.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <VisualAssetPicker
                      assets={videoAssets as unknown as VisualPickerAsset[]}
                      selectedIds={sourceVideoAssetId ? [sourceVideoAssetId] : []}
                      onChange={(ids) => setSourceVideoAssetId(ids[0] || '')}
                      mode="single"
                      filterMime="video/"
                      compact
                      maxItems={8}
                      projectId={projectId}
                      allowUpload
                      uploadLabel="上传待编辑视频"
                      emptyHint="点此上传或拖入一段视频进行局部精修"
                      onUploaded={(created) => {
                        setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                        setSourceVideoAssetId(created.id);
                        void selectProject(projectId);
                        bumpStudioObjectsVersion();
                      }}
                    />
                    {videoEditOp === 'motion_transfer' && (
                      <div className="space-y-1.5 rounded-xl border border-[var(--accent)]/35 bg-[var(--surface)]/75 p-3">
                        <div className="text-[12px] font-medium text-[var(--text)]">选择动作驱动参考视频（让目标人物跟随其动作）</div>
                        <VisualAssetPicker
                          assets={videoAssets as unknown as VisualPickerAsset[]}
                          selectedIds={driveVideoAssetId ? [driveVideoAssetId] : []}
                          onChange={(ids) => setDriveVideoAssetId(ids[0] || '')}
                          mode="single"
                          filterMime="video/"
                          compact
                          maxItems={6}
                          projectId={projectId}
                          allowUpload
                          allowClear
                          clearLabel="不指定驱动视频"
                          uploadLabel="上传动作驱动视频"
                          emptyHint="上传或选择一段包含清晰人物动作的参考视频"
                          onUploaded={(created) => {
                            setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                            setDriveVideoAssetId(created.id);
                            void selectProject(projectId);
                            bumpStudioObjectsVersion();
                          }}
                        />
                      </div>
                    )}
                    {videoEditOp === 'replace_person' && (
                      <div className="space-y-1.5 rounded-xl border border-[var(--accent)]/35 bg-[var(--surface)]/75 p-3">
                        <div className="text-[12px] font-medium text-[var(--text)]">选择替换目标人物正面参考图</div>
                        <VisualAssetPicker
                          assets={imageAssets as unknown as VisualPickerAsset[]}
                          selectedIds={refImageAssetId ? [refImageAssetId] : []}
                          onChange={(ids) => setRefImageAssetId(ids[0] || '')}
                          mode="single"
                          filterMime="image/"
                          compact
                          maxItems={6}
                          projectId={projectId}
                          allowUpload
                          allowClear
                          clearLabel="使用文字描述替换"
                          uploadLabel="上传目标人物参考图"
                          emptyHint="上传或选择一张清晰人物肖像图作为替换主角"
                          onUploaded={(created) => {
                            setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                            setRefImageAssetId(created.id);
                            void selectProject(projectId);
                            bumpStudioObjectsVersion();
                          }}
                        />
                      </div>
                    )}
                    <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted)]">修改起点（秒）</span>
                        <input type="number" step={0.1} min={0} value={editStartS} onChange={(e) => setEditStartS(Number(e.target.value))} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted)]">修改终点（秒）</span>
                        <input type="number" step={0.1} min={0.2} value={editEndS} onChange={(e) => setEditEndS(Number(e.target.value))} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted)]">截取静态帧（秒）</span>
                        <div className="flex gap-1">
                          <input type="number" step={0.1} min={0} value={extractTimeS} onChange={(e) => setExtractTimeS(Number(e.target.value))} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1" />
                          <button type="button" onClick={handleExtractFrame} title="提取该时间点高清图片" className="shrink-0 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--accent)]">
                            <Scissors className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </label>
                      {videoEditOp === 'replace_text' && (
                        <label className="space-y-1">
                          <span className="text-[11px] text-[var(--muted)]">替换后的文字</span>
                          <input type="text" value={replacementText} onChange={(e) => setReplacementText(e.target.value)} placeholder="输入新的文字内容…" className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1" />
                        </label>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11.5px]">
                      <button
                        type="button"
                        onClick={() => {
                          const pt = { time_s: editStartS + maskKeyframes.length * 0.5, x: cropBox.x, y: cropBox.y, w: cropBox.w, h: cropBox.h };
                          setMaskKeyframes((prev) => [...prev, pt]);
                          setToast(`已记录第 ${maskKeyframes.length + 1} 处区域跟踪点`, 'info');
                        }}
                        className="rounded-lg border border-[var(--border)] px-2.5 py-1 hover:border-[var(--accent)]"
                      >
                        + 添加追踪关键帧 ({maskKeyframes.length})
                      </button>
                      {backendOnline && (
                        <button
                          type="button"
                          onClick={async () => {
                            setInlineError(null);
                            const ids = Array.from(new Set([sourceVideoAssetId, ...batchVideoIds].filter(Boolean)));
                            if (ids.length < 2) {
                              reportValidation('请先上传或选择至少 2 段视频，再智能选出最流畅版本');
                              return;
                            }
                            try {
                              const res = await narralumeApi.compareVideosMotion(projectId, ids);
                              setMotionRanking(res.candidates || []);
                              setToast('已完成动作流畅度智能评分', 'success');
                            } catch (err) {
                              reportError('动作流畅度对比失败', err);
                            }
                          }}
                          className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[var(--accent)] hover:border-[var(--accent)]"
                        >
                          智能选出最流畅版本
                        </button>
                      )}
                    </div>
                    {videoAssets.length > 1 && (
                      <div className="space-y-1.5 pt-1">
                        <div className="text-[11.5px] text-[var(--muted)]">可选：多选其他视频批量执行本次编辑或参与流畅度对比（已选 {batchVideoIds.length} 条）</div>
                        <VisualAssetPicker
                          assets={videoAssets as unknown as VisualPickerAsset[]}
                          selectedIds={batchVideoIds}
                          onChange={setBatchVideoIds}
                          mode="multiple"
                          filterMime="video/"
                          compact
                          maxItems={8}
                          allowUpload={false}
                        />
                      </div>
                    )}
                    {motionRanking.length > 0 && (
                      <div className="space-y-1 rounded-lg bg-[var(--bg)]/60 p-2 text-[11px] text-[var(--muted)]">
                        {motionRanking.map((m) => (
                          <div key={String(m.asset_id)} className="flex justify-between">
                            <span>{formatFriendlyAssetName({ original_name: String(m.original_name || ''), mime: 'video/mp4' })}</span>
                            <span className="timecode text-[var(--accent)]">流畅度 {Math.round(Number(m.smoothness_score || 0) * 100)}%</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: 3D DIRECTOR CAMERA & 2D MOTION TRAJECTORY PREVIS (A08 & A06-12) */}
            {studioTab === 'camera' && (
              <div className="space-y-3">
                <div className="flex w-fit items-center gap-1 rounded-full bg-[var(--bg)] p-0.5 text-[12px]">
                  <button
                    type="button"
                    data-testid="camera-subtab-3d"
                    onClick={() => {
                      setCameraSubView('3d');
                      setInlineError(null);
                    }}
                    className={`rounded-full px-3 py-1 transition ${
                      cameraSubView === '3d' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'
                    }`}
                  >
                    3D 导演运镜与景别
                  </button>
                  <button
                    type="button"
                    data-testid="camera-subtab-track"
                    onClick={() => {
                      setCameraSubView('track');
                      setInlineError(null);
                    }}
                    className={`rounded-full px-3 py-1 transition ${
                      cameraSubView === 'track' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'
                    }`}
                  >
                    2D 主体动作轨迹绘制 {motionTrackPts.length > 0 ? `(${motionTrackPts.length}点)` : ''}
                  </button>
                </div>
                {cameraSubView === '3d' ? (
                  <StudioPrevisTools
                    activeTool="3d"
                    onCameraPresetChange={(_p, cfg) => {
                      if (cfg) {
                        setCameraConfig(cfg);
                        onCameraApplied?.(cfg);
                      }
                    }}
                  />
                ) : (
                  <div className="space-y-3">
                    <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <span className="font-medium text-[var(--text)]">选择或上传一张参考图作为轨迹底图（选填）</span>
                        <span className="text-[11px] text-[var(--muted)]">
                          在下方画布依次点击，即可连线绘制主体运动路线
                        </span>
                      </div>
                      <VisualAssetPicker
                        assets={imageAssets as unknown as VisualPickerAsset[]}
                        selectedIds={trackRefImageId ? [trackRefImageId] : []}
                        onChange={(ids) => setTrackRefImageId(ids[0] || '')}
                        mode="single"
                        filterMime="image/"
                        compact
                        maxItems={6}
                        projectId={projectId}
                        allowUpload
                        allowClear
                        clearLabel="使用空白网格"
                        uploadLabel="上传轨迹参考图"
                        emptyHint="上传或选择一张首帧图，方便精准标出人物/物体的移动路线"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setTrackRefImageId(created.id);
                          setFirstFrameId((prev) => prev || created.id);
                        }}
                      />
                    </div>
                    <div ref={trackCanvasWrapRef}>
                      <StudioPrevisTools
                        key="studio-2d-motion-track-canvas"
                        activeTool="2d"
                        sourceImageUrl={selectedTrackRefImgUrl}
                        onMotionTrackChange={(pts) => {
                          setMotionTrackPts(pts);
                          setToast(`已记录 ${pts.length} 个主体动作轨迹控制点`, 'info');
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 4: AUDIO · VOICE CLONE · LIP-SYNC · MUSIC · FOLEY · SUBTITLE/DENOISE */}
            {studioTab === 'audio' && (
              <div data-testid="studio-audio-panel" className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3.5 py-2.5 text-[11.5px]">
                  <span className="text-[var(--text)]">
                    <strong>声音引擎状态：</strong>
                    {sanitizePlainText(liveAvailability.audio_studio?.label) || '本机基础配音与离线语音转字幕已就绪'}
                  </span>
                  <span className="text-[var(--muted)]">
                    {sanitizePlainText(liveAvailability.audio_studio?.detail) || '声音克隆、口型同步与原创配乐需确保声音算力在线'}
                  </span>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {[
                    { id: 'tts', label: '角色情绪配音' },
                    { id: 'clone', label: '授权声音克隆' },
                    { id: 'lipsync', label: '人物口型同步' },
                    { id: 'music_sfx', label: '原创配乐 / 画面音效' },
                    { id: 'asr_clean', label: '语音自动转字幕 / 降噪' },
                  ].map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      data-testid={`audio-subtab-${m.id}`}
                      onClick={() => {
                        setAudioOp(m.id as 'tts' | 'clone' | 'lipsync' | 'music_sfx' | 'asr_clean');
                        setInlineError(null);
                      }}
                      className={`rounded-full border px-3 py-1 text-[12px] font-medium transition ${
                        audioOp === m.id
                          ? 'border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]'
                          : 'border-[var(--border-subtle)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--text)]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {(audioOp === 'tts' || audioOp === 'clone') && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <label className="space-y-1">
                      <span className="text-[11.5px] text-[var(--muted)]">配音语种</span>
                      <select value={audioLang} onChange={(e) => setAudioLang(e.target.value)} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
                        <option value="zh-CN">中文普通话</option>
                        <option value="en-US">美式英语 (English)</option>
                        <option value="ja-JP">日语 (日本語)</option>
                        <option value="ko-KR">韩语 (한국어)</option>
                        <option value="es-ES">西班牙语 (Español)</option>
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11.5px] text-[var(--muted)]">说话情绪与语气</span>
                      <select value={audioEmotion} onChange={(e) => setAudioEmotion(e.target.value)} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
                        <option value="neutral">自然叙述（平稳克制）</option>
                        <option value="warm">温暖柔和（情感/品牌故事）</option>
                        <option value="tense">悬疑低沉（短剧反转）</option>
                        <option value="excited">高燃有力（3 秒开场/带货）</option>
                        <option value="sad">克制伤感（回忆/离别）</option>
                      </select>
                    </label>
                    <div className="flex items-end">
                      <button
                        type="button"
                        onClick={handleAuditionVoice}
                        className="flex w-full items-center justify-center gap-1.5 rounded-xl border border-[var(--border)] bg-[var(--surface-raised)] px-3 py-2 text-[12px] font-medium text-[var(--text)] hover:border-[var(--accent)]"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>即时试听语气效果</span>
                      </button>
                    </div>
                  </div>
                )}

                {audioOp === 'clone' && (
                  <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
                    <div className="text-[12px] font-medium text-[var(--text)]">上传或选择 5–15 秒授权人物原声参考（仅限本人或已授权声源）</div>
                    <VisualAssetPicker
                      assets={audioAssets as unknown as VisualPickerAsset[]}
                      selectedIds={cloneVoiceAssetId ? [cloneVoiceAssetId] : []}
                      onChange={(ids) => setCloneVoiceAssetId(ids[0] || '')}
                      mode="single"
                      filterMime="audio/"
                      compact
                      maxItems={6}
                      projectId={projectId}
                      allowUpload
                      uploadLabel="上传参考人声"
                      emptyHint="上传清晰干声 WAV / MP3 以克隆音色"
                      onUploaded={(created) => {
                        setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                        setCloneVoiceAssetId(created.id);
                      }}
                    />
                  </div>
                )}

                {audioOp === 'lipsync' && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
                      <div className="text-[12px] font-medium text-[var(--text)]">1. 选择人物出镜视频</div>
                      <VisualAssetPicker
                        assets={videoAssets as unknown as VisualPickerAsset[]}
                        selectedIds={lipVideoAssetId ? [lipVideoAssetId] : []}
                        onChange={(ids) => setLipVideoAssetId(ids[0] || '')}
                        mode="single"
                        filterMime="video/"
                        compact
                        maxItems={6}
                        projectId={projectId}
                        allowUpload
                        uploadLabel="上传人物视频"
                        emptyHint="选择或上传包含人物正脸的视频片段"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setLipVideoAssetId(created.id);
                          void selectProject(projectId);
                          bumpStudioObjectsVersion();
                        }}
                      />
                    </div>
                    <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
                      <div className="text-[12px] font-medium text-[var(--text)]">2. 选择驱动对白音频（留空则按上方台词先合成）</div>
                      <VisualAssetPicker
                        assets={audioAssets as unknown as VisualPickerAsset[]}
                        selectedIds={lipAudioAssetId ? [lipAudioAssetId] : []}
                        onChange={(ids) => setLipAudioAssetId(ids[0] || '')}
                        mode="single"
                        filterMime="audio/"
                        compact
                        maxItems={6}
                        projectId={projectId}
                        allowUpload
                        allowClear
                        clearLabel="按上方台词自动合成"
                        uploadLabel="上传对白音频"
                        emptyHint="选择已有配音或人声 WAV / MP3"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setLipAudioAssetId(created.id);
                        }}
                      />
                    </div>
                  </div>
                )}

                {audioOp === 'music_sfx' && (
                  <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
                    <div className="space-y-2">
                      <div className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--text)]">
                        <Music className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>选择音乐情绪风格标签</span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {MUSIC_STYLE_TAGS.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => setMusicStyleTag(tag)}
                            className={`rounded-full border px-3 py-1 text-[12px] transition ${
                              musicStyleTag === tag
                                ? 'border-[var(--accent)] bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
                                : 'border-[var(--border-subtle)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                            }`}
                          >
                            {tag}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <span className="font-medium text-[var(--text)]">配乐目标时长</span>
                        <div className="flex items-center gap-1.5">
                          {[10, 30, 60].map((sec) => (
                            <button
                              key={sec}
                              type="button"
                              onClick={() => setMusicDurationS(sec)}
                              className={`timecode rounded-full px-2.5 py-0.5 text-[11.5px] transition ${
                                musicDurationS === sec
                                  ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                                  : 'bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                              }`}
                            >
                              {sec}s
                            </button>
                          ))}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <StudioSlider
                          min={10}
                          max={60}
                          step={5}
                          defaultValue={30}
                          value={musicDurationS}
                          onValueChange={setMusicDurationS}
                          ariaLabel="配乐时长（秒）"
                          className="flex-1"
                        />
                        <span className="timecode w-10 text-right text-[12px] font-semibold text-[var(--text)]">
                          {musicDurationS}s
                        </span>
                      </div>
                    </div>

                    <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
                      <div className="text-[12px] font-medium text-[var(--text)]">
                        可选参考视频（绑定后自动根据画面动作配拟音音效，不选则生成纯原创配乐）
                      </div>
                      <VisualAssetPicker
                        assets={videoAssets as unknown as VisualPickerAsset[]}
                        selectedIds={musicRefVideoId ? [musicRefVideoId] : []}
                        onChange={(ids) => setMusicRefVideoId(ids[0] || '')}
                        mode="single"
                        filterMime="video/"
                        compact
                        maxItems={6}
                        projectId={projectId}
                        allowUpload
                        allowClear
                        clearLabel="纯原创配乐"
                        uploadLabel="上传参考视频"
                        emptyHint="可选上传视频片段以自动生成贴合画面的环境拟音音效"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setMusicRefVideoId(created.id);
                        }}
                      />
                    </div>
                  </div>
                )}

                {audioOp === 'asr_clean' && (
                  <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <button
                        type="button"
                        data-testid="audio-clean-mode-asr"
                        onClick={() => setAudioCleanMode('asr')}
                        className={`rounded-xl border p-3 text-left transition ${
                          audioCleanMode === 'asr'
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-subtle)] bg-[var(--surface)] hover:border-[var(--border)]'
                        }`}
                      >
                        <div className={`text-[12.5px] font-semibold ${audioCleanMode === 'asr' ? 'text-[var(--accent)]' : 'text-[var(--text)]'}`}>
                          提取视频 / 音频字幕
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                          自动识别对白语音并生成带精准时间码的字幕，直接回流时间线
                        </div>
                      </button>
                      <button
                        type="button"
                        data-testid="audio-clean-mode-denoise"
                        onClick={() => setAudioCleanMode('denoise')}
                        className={`rounded-xl border p-3 text-left transition ${
                          audioCleanMode === 'denoise'
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-subtle)] bg-[var(--surface)] hover:border-[var(--border)]'
                        }`}
                      >
                        <div className={`text-[12.5px] font-semibold ${audioCleanMode === 'denoise' ? 'text-[var(--accent)]' : 'text-[var(--text)]'}`}>
                          人声降噪与分离
                        </div>
                        <div className="mt-0.5 text-[11px] text-[var(--muted)]">
                          智能消除环境底噪、电流声，或将人声与背景伴奏纯净分离
                        </div>
                      </button>
                    </div>

                    {audioCleanMode === 'denoise' && (
                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                        <span className="text-[var(--muted)]">处理方式：</span>
                        <button
                          type="button"
                          onClick={() => setVocalSeparation(true)}
                          className={`rounded-full px-3 py-1 text-[11.5px] transition ${
                            vocalSeparation
                              ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                              : 'bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          人声伴奏智能分离
                        </button>
                        <button
                          type="button"
                          onClick={() => setVocalSeparation(false)}
                          className={`rounded-full px-3 py-1 text-[11.5px] transition ${
                            !vocalSeparation
                              ? 'bg-[var(--accent)] font-medium text-[var(--on-accent)]'
                              : 'bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]'
                          }`}
                        >
                          纯环境底噪消除
                        </button>
                      </div>
                    )}

                    {audioCleanMode === 'asr' && (
                      <div className="flex flex-wrap items-center gap-2 text-[12px]">
                        <span className="text-[var(--muted)]">识别语言：</span>
                        <select
                          value={audioLang}
                          onChange={(e) => setAudioLang(e.target.value)}
                          className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[12px]"
                        >
                          <option value="zh-CN">中文普通话</option>
                          <option value="en-US">英语 (English)</option>
                          <option value="ja-JP">日语 (日本語)</option>
                          <option value="ko-KR">韩语 (한국어)</option>
                          <option value="es-ES">西班牙语 (Español)</option>
                        </select>
                      </div>
                    )}

                    <div className="space-y-1.5">
                      <div className="text-[12px] font-medium text-[var(--text)]">
                        选择或上传一段待处理的视频或音频文件
                      </div>
                      <VisualAssetPicker
                        assets={mediaAvAssets as unknown as VisualPickerAsset[]}
                        selectedIds={cleanMediaAssetId ? [cleanMediaAssetId] : []}
                        onChange={(ids) => setCleanMediaAssetId(ids[0] || '')}
                        mode="single"
                        filterMime="all"
                        compact
                        maxItems={8}
                        projectId={projectId}
                        allowUpload
                        uploadLabel="上传视频 / 音频"
                        emptyHint="拖入或点击上传 MP4 / MOV / WAV / MP3 文件"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setCleanMediaAssetId(created.id);
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Honest Live Output & Job Progress Strip (Polls /api/v1/jobs/{id} — activates ContextualActionBar ONLY after real output asset_id!) */}
            {(compareAfterUrl || recentOutputs.length > 0) && studioTab !== 'camera' && (
              <div data-testid="studio-recent-outputs-rail" className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/65 p-3.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-[var(--text)]">
                    本次任务进度与真实产出
                  </span>
                  {hasActivePollingJobs && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--muted)]">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      <span>实时同步任务状态中…</span>
                    </span>
                  )}
                </div>

                {compareAfterUrl && studioTab === 'video' && (
                  <div className="flex items-center gap-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] p-2">
                    <img src={compareAfterUrl} alt="提取帧预览" className="h-14 w-24 rounded object-cover" />
                    <div className="min-w-0 flex-1 text-[11.5px] text-[var(--muted)]">
                      已提取清晰静帧，可直接作为下镜首帧、改图换装或存入参考包。
                    </div>
                  </div>
                )}

                {recentOutputs.slice(0, 3).map((out) => {
                  const isDone = out.state === 'succeeded';
                  const isFailed = out.state === 'failed';
                  const isRunning = out.state === 'running';
                  const pct = typeof out.progress === 'number' ? Math.max(0, Math.min(100, Math.round(out.progress * 100))) : null;
                  return (
                    <div
                      key={out.id}
                      data-testid={`studio-output-item-${out.state}`}
                      className={`space-y-2 rounded-lg border bg-[var(--surface)] p-3 ${
                        isFailed
                          ? 'border-rose-500/50'
                          : isDone
                            ? 'border-emerald-500/45'
                            : 'border-[var(--border-subtle)]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                        <span className="font-medium text-[var(--text)]">{out.label}</span>
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium ${
                            isFailed
                              ? 'bg-rose-500/12 text-rose-600 dark:text-rose-300'
                              : isDone
                                ? 'bg-emerald-500/12 text-emerald-600 dark:text-emerald-300'
                                : 'bg-[var(--surface-raised)] text-[var(--muted)]'
                          }`}
                        >
                          {isDone ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : isFailed ? (
                            <AlertCircle className="h-3 w-3" />
                          ) : (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          )}
                          <span>{jobStateLabel(out.state, out.progress)}</span>
                        </span>
                      </div>

                      {isRunning && (
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-raised)]">
                          <div
                            className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                            style={{ width: `${pct !== null && pct > 0 ? pct : 18}%` }}
                          />
                        </div>
                      )}

                      {!isDone && !isFailed && out.waitReason && (
                        <div className="text-[11px] text-[var(--muted)]">{out.waitReason}</div>
                      )}

                      {isFailed && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/35 bg-rose-500/10 px-2.5 py-2 text-[11.5px] text-rose-700 dark:text-rose-200">
                          <span>{out.errorMessage || '任务执行失败，请检查算力或输入后重试'}</span>
                          {out.jobId && backendOnline && (
                            <button
                              type="button"
                              onClick={() => void handleRetryOutputJob(out)}
                              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-rose-500/45 bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-rose-600 hover:bg-rose-500/10 dark:text-rose-200"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>重试</span>
                            </button>
                          )}
                        </div>
                      )}

                      {isDone && out.previewUrl && (
                        <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2">
                          {out.kind === 'audio' ? (
                            <audio controls src={out.previewUrl} className="h-9 w-full" />
                          ) : (
                            <div className="h-32 w-full overflow-hidden rounded-md bg-black">
                              <MediaPreview
                                src={out.previewUrl}
                                mime={out.kind === 'video' ? 'video/mp4' : 'image/png'}
                                alt={out.label}
                                className="h-full w-full object-contain"
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {isDone && out.assetId && (
                        <ContextualActionBar
                          objectType={out.kind}
                          projectId={projectId}
                          assetId={out.assetId}
                          previewUrl={out.previewUrl}
                          shotId={activeShot?.id}
                          label={out.label}
                          compact
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* Progressive Disclosure Professional Parameters & Presets */}
            {studioTab !== 'camera' && !isSelfContainedSubPanel && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/40 p-3">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--muted)] hover:text-[var(--text)]"
                >
                  {showAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  <span>专业技术参数与预设管理（随机编号 / 排除元素 / 参数预设保存复用）</span>
                </button>
                {showAdvanced && (
                  <div className="mt-3 space-y-3">
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
                      <input
                        type="text"
                        value={seedInput}
                        onChange={(e) => setSeedInput(e.target.value)}
                        placeholder="锁定随机编号（留空则自动随机）"
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px]"
                      />
                      <input
                        type="text"
                        value={negativePrompt}
                        onChange={(e) => setNegativePrompt(e.target.value)}
                        placeholder="画面不希望出现的元素（如：水印、模糊）"
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px] md:col-span-2"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={presetName}
                        onChange={(e) => setPresetName(e.target.value)}
                        placeholder="预设名称（如：冷调海岸电影档）"
                        className="w-[210px] rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1 text-[12px]"
                      />
                      <button type="button" onClick={handleSavePreset} className="flex items-center gap-1 rounded-lg border border-[var(--border)] px-3 py-1 text-[11.5px] hover:border-[var(--accent)]">
                        <Save className="h-3 w-3" />
                        <span>存为预设</span>
                      </button>
                      {presets.map((pr) => (
                        <button
                          key={pr.id}
                          type="button"
                          onClick={() => {
                            const cfg = pr.config || {};
                            if (cfg.aspect) setAspect(String(cfg.aspect));
                            if (cfg.resolution) setResolution(String(cfg.resolution));
                            if (cfg.videoResolution) setVideoResolution(String(cfg.videoResolution));
                            if (cfg.qualityTier === 'quality' || cfg.qualityTier === 'fast') setQualityTier(cfg.qualityTier);
                            if (cfg.videoEngine) setVideoEngine(String(cfg.videoEngine));
                            if (typeof cfg.syncAudio === 'boolean') setSyncAudio(cfg.syncAudio);
                            if (typeof cfg.durationS === 'number' && Number.isFinite(cfg.durationS)) setDurationS(cfg.durationS);
                            if (typeof cfg.negativePrompt === 'string') setNegativePrompt(cfg.negativePrompt);
                            setToast(`已一键套用预设「${pr.name}」`, 'success');
                          }}
                          className="rounded-full bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] text-[var(--accent)]"
                        >
                          {pr.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Footer CTA */}
          <div className="flex shrink-0 items-center justify-between gap-3 border-t border-[var(--border-subtle)] px-5 py-3">
            <span className="truncate text-[11.5px] text-[var(--muted)]">
              结果安全保存至素材库，原件受保护，随时可继续精修或加入时间线
            </span>
            <div className="flex shrink-0 items-center gap-2">
              <button type="button" onClick={() => onOpenChange(false)} className="rounded-full border border-[var(--border)] px-4 py-1.5 text-[12.5px] text-[var(--muted)] hover:text-[var(--text)]">
                关闭
              </button>
              {isSelfContainedSubPanel ? null : studioTab !== 'camera' ? (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="studio-submit-action-btn"
                  onClick={
                    studioTab === 'image'
                      ? handleRunImageAction
                      : studioTab === 'audio'
                        ? handleRunAudioAction
                        : videoMode === 'enhance'
                          ? () => void handleQuickEnhanceVideo()
                          : handleRunVideoAction
                  }
                  className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[12.5px] font-medium disabled:opacity-50"
                >
                  {studioTab === 'audio' ? <Volume2 className="h-3.5 w-3.5" /> : videoMode === 'enhance' && studioTab === 'video' ? <Zap className="h-3.5 w-3.5" /> : <Wand2 className="h-3.5 w-3.5" />}
                  <span>
                    {busy
                      ? '提交中…'
                      : studioTab === 'image'
                        ? imageMode === 'generate'
                          ? '开始生成图像'
                          : '执行图像精修'
                        : studioTab === 'audio'
                          ? audioOp === 'lipsync'
                            ? '开始口型同步'
                            : audioOp === 'asr_clean'
                              ? audioCleanMode === 'denoise'
                                ? '开始人声降噪与分离'
                                : '开始提取字幕'
                              : audioOp === 'music_sfx'
                                ? musicRefVideoId
                                  ? '生成画面同步音效'
                                  : '生成原创配乐'
                                : '生成角色配音'
                          : videoMode === 'enhance'
                            ? enhanceMode === 'upscale'
                              ? `开始 ${enhanceScale}× 4K 超分`
                              : enhanceMode === 'interpolate'
                                ? `开始 ${enhanceFps}fps 补帧`
                                : '开始超分 + 补帧'
                            : videoMode === 'generate'
                              ? '开始生成视频'
                              : videoMode === 'extend'
                                ? '开始末帧续写延长'
                                : '执行视频局部编辑'}
                  </span>
                </button>
              ) : cameraSubView === 'track' ? (
                <button
                  type="button"
                  data-testid="studio-apply-camera-btn"
                  onClick={() => {
                    setInlineError(null);
                    if (motionTrackPts.length < 2) {
                      reportValidation('请先在上方参考图上依次点击至少 2 个点，绘制动作轨迹后再去生成视频');
                      return;
                    }
                    if (trackRefImageId && !firstFrameId) {
                      setFirstFrameId(trackRefImageId);
                    }
                    setToast(`已保存 2D 主体动作轨迹（共 ${motionTrackPts.length} 个轨迹点），已切至「视频生成」`, 'success');
                    setStudioTab('video');
                    setVideoMode('generate');
                  }}
                  className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[12.5px] font-medium"
                >
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>保存 2D 动作轨迹并去生成视频</span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="studio-apply-camera-btn"
                  onClick={() => {
                    onCameraApplied?.(cameraConfig);
                    setToast(
                      `已锁定 3D 导演机位（${cameraConfig.shot_size} · ${cameraConfig.movement} · ${cameraConfig.lens_mm}mm${motionTrackPts.length ? ` · ${motionTrackPts.length} 个轨迹点` : ''}），可直接切至「视频生成」出片`,
                      'success',
                    );
                    setStudioTab('video');
                    setVideoMode('generate');
                  }}
                  className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[12.5px] font-medium"
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>应用 3D 机位并去生成视频</span>
                </button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
