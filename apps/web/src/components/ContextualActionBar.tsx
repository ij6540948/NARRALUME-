import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Camera,
  ChevronDown,
  Clapperboard,
  Film,
  Globe2,
  Image as ImageIcon,
  Layers,
  Mic,
  Scissors,
  Sparkles,
  TrendingUp,
  UserCheck,
  UserSquare2,
  Wand2,
  Zap,
} from 'lucide-react';

import { StudioDropdownMenu, type StudioDropdownMenuItem } from '@/components/StudioControls';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore, type StudioDrawerContext } from '@/store/useStudioStore';

export type ContextObjectType =
  | 'image'
  | 'video'
  | 'audio'
  | 'export'
  | 'shot'
  | 'clip'
  | 'pack'
  | 'viral_shot'
  | 'adapted_scene';

export type RefPackType = 'character' | 'product' | 'scene' | 'style';

interface ContextActionItem {
  id: string;
  label: string;
  desc: string;
  target: string;
  availability_key: string;
  priority: 'primary' | 'secondary' | 'more';
}

export interface ContextualActionBarProps {
  objectType: ContextObjectType;
  projectId?: string;
  assetId?: string;
  previewUrl?: string;
  mime?: string;
  shotId?: string;
  packId?: string;
  packType?: RefPackType;
  prompt?: string;
  cameraPreset?: Record<string, unknown>;
  label?: string;
  compact?: boolean;
  onExtendShot?: () => void;
  onUnderstandResult?: (summary: string) => void;
  className?: string;
}

const REF_PACK_TYPE_OPTIONS: Array<{ type: RefPackType; shortLabel: string; label: string; desc: string }> = [
  { type: 'character', shortLabel: '角色', label: '存入角色参考包', desc: '锁定人物脸型、发型与服装跨镜一致' },
  { type: 'product', shortLabel: '道具商品', label: '存入道具商品参考包', desc: '锁定商品包装、道具细节与材质一致' },
  { type: 'scene', shortLabel: '场景', label: '存入场景参考包', desc: '锁定空间布局、陈设与环境光影一致' },
  { type: 'style', shortLabel: '风格', label: '存入风格参考包', desc: '锁定色调氛围、画风质感与镜头美学' },
];

const IMAGE_LAYERS_ACTION: ContextActionItem = {
  id: 'img-layers',
  label: '图片拆图层',
  desc: '自动拆分主体、前景与背景为独立透明图层',
  target: 'drawer:layers',
  availability_key: 'image_generation',
  priority: 'secondary',
};

const IMAGE_DIGITAL_HUMAN_ACTION: ContextActionItem = {
  id: 'img-digital-human',
  label: '数字人口播',
  desc: '以本图人物驱动口播视频与自然唇形同步',
  target: 'drawer:digital_human',
  availability_key: 'video_generation',
  priority: 'secondary',
};

const BASE_DEFAULT_ACTIONS: Record<'image' | 'video' | 'audio' | 'export', ContextActionItem[]> = {
  image: [
    { id: 'img-to-video', label: '以此图生视频', desc: '直接作为首帧生成动态镜头', target: 'drawer:video', availability_key: 'video_generation', priority: 'primary' },
    { id: 'img-inpaint', label: '局部改图 / 换装', desc: '涂抹修改服装、物体或背景', target: 'drawer:image_edit', availability_key: 'image_generation', priority: 'primary' },
    { id: 'img-save-ref', label: '存入参考包', desc: '按角色 / 道具商品 / 场景 / 风格锁定跨镜一致', target: 'action:add_to_ref_pack', availability_key: 'always_ready', priority: 'primary' },
    IMAGE_LAYERS_ACTION,
    IMAGE_DIGITAL_HUMAN_ACTION,
    { id: 'img-to-timeline', label: '加入多轨时间线', desc: '放入 V1 主轨或 V2 叠加轨，不中断当前操作', target: 'action:send_to_timeline', availability_key: 'always_ready', priority: 'secondary' },
    { id: 'img-understand', label: 'AI 读图分析', desc: '分析构图光线并给出优化建议', target: 'action:understand_media', availability_key: 'always_ready', priority: 'more' },
    { id: 'img-upscale', label: '高清超分放大', desc: '提升图像细节与分辨率', target: 'drawer:image_upscale', availability_key: 'image_generation', priority: 'more' },
  ],
  video: [
    { id: 'vid-edit', label: '视频局部精修 / 去物', desc: '修改局部画面、去物换字或动作迁移', target: 'drawer:video_edit', availability_key: 'video_generation', priority: 'primary' },
    { id: 'vid-extend', label: '末帧续写延长', desc: '衔接尾帧自然延长当前镜头', target: 'action:extend_shot', availability_key: 'video_generation', priority: 'primary' },
    { id: 'vid-audio-lip', label: '配音与口型同步', desc: '生成对白并同步人物嘴型', target: 'drawer:audio', availability_key: 'audio_studio', priority: 'primary' },
    { id: 'vid-enhance', label: '4K 超分放大', desc: '提升成片细节清晰度至 4K 超清', target: 'action:enhance_video', availability_key: 'video_enhance', priority: 'secondary' },
    { id: 'vid-interpolate', label: '60fps 丝滑补帧', desc: '智能插帧提升运动流畅度至 60fps', target: 'action:interpolate_video', availability_key: 'video_enhance', priority: 'more' },
    { id: 'vid-asr', label: '智能识别字幕', desc: '本机离线语音识别生成精准时间码字幕', target: 'action:auto_asr', availability_key: 'asr_local', priority: 'secondary' },
    { id: 'vid-to-timeline', label: '加入多轨时间线', desc: '写入 V1 轨道并保留当前页面心流', target: 'action:send_to_timeline', availability_key: 'always_ready', priority: 'secondary' },
    { id: 'vid-extract-frame', label: '提取关键帧', desc: '截取高清静帧用作下镜首帧', target: 'drawer:extract_frame', availability_key: 'always_ready', priority: 'more' },
    { id: 'vid-reframe', label: '9:16 竖屏智能构图', desc: '自动追踪主体转短视频竖屏版', target: 'action:smart_reframe', availability_key: 'always_ready', priority: 'more' },
    { id: 'vid-breakdown', label: '送入爆款逐镜拆解', desc: '拆解节奏并衍生多语出海变体', target: 'action:send_to_breakdown', availability_key: 'always_ready', priority: 'more' },
  ],
  audio: [
    { id: 'aud-to-timeline', label: '加入时间线音轨', desc: '挂载到 A1 对白或 A2 配乐轨', target: 'action:send_to_timeline_audio', availability_key: 'always_ready', priority: 'primary' },
    { id: 'aud-asr', label: '语音自动转字幕', desc: '自动识别语音并生成精准时间码字幕', target: 'action:auto_asr', availability_key: 'asr_local', priority: 'primary' },
    { id: 'aud-lipsync', label: '驱动人物口型同步', desc: '将本音频同步到指定镜头嘴型', target: 'drawer:audio_lipsync', availability_key: 'audio_studio', priority: 'primary' },
    { id: 'aud-denoise', label: '降噪 / 人声分离', desc: '消除底噪或拆分人声伴奏', target: 'drawer:audio_clean', availability_key: 'always_ready', priority: 'secondary' },
  ],
  export: [
    { id: 'exp-monitor', label: '加入全网浏览量监察', desc: '发布后追踪多平台播放增速', target: 'route:/viral?view=monitor', availability_key: 'always_ready', priority: 'primary' },
    { id: 'exp-localize', label: '制作多语言出海变体', desc: '一键展开英/日/西本土化量产', target: 'route:/viral?view=adapt', availability_key: 'always_ready', priority: 'primary' },
    { id: 'exp-preview', label: '独立全屏审片窗', desc: '在副屏或全屏审看成片细节', target: 'action:open_standalone_preview', availability_key: 'always_ready', priority: 'secondary' },
    { id: 'exp-reframe', label: '9:16 智能竖屏版', desc: '自动保留主体安全构图交付竖屏', target: 'action:smart_reframe', availability_key: 'always_ready', priority: 'secondary' },
    { id: 'exp-audio-only', label: '导出纯音频母版', desc: '48kHz 音频独立导出', target: 'action:export_audio_only', availability_key: 'always_ready', priority: 'more' },
  ],
};

const PACK_ACTIONS: ContextActionItem[] = [
  { id: 'pack-to-image', label: '以此参考包生图', desc: '自动绑定当前参考包生成一致外观关键帧', target: 'drawer:image', availability_key: 'image_generation', priority: 'primary' },
  { id: 'pack-to-video', label: '以此参考包生视频', desc: '锁定当前参考包生成连贯动态镜头', target: 'drawer:video', availability_key: 'video_generation', priority: 'primary' },
  { id: 'pack-digital-human', label: '数字人口播', desc: '使用参考包形象直接制作口播视频', target: 'drawer:digital_human', availability_key: 'video_generation', priority: 'primary' },
  { id: 'pack-inpaint', label: '参考包改图 / 换装', desc: '以参考包外观为基准进行局部换装或重绘', target: 'drawer:image_edit', availability_key: 'image_generation', priority: 'secondary' },
];

const VIRAL_SHOT_ACTIONS: ContextActionItem[] = [
  { id: 'viral-remake-video', label: '复刻同款镜头', desc: '预填分镜提示词与运镜参数一键生成新视频', target: 'drawer:video', availability_key: 'video_generation', priority: 'primary' },
  { id: 'viral-remake-image', label: '生成同款首帧图', desc: '先按拆解构图与光线生成首帧画面', target: 'drawer:image', availability_key: 'image_generation', priority: 'primary' },
  { id: 'viral-camera', label: '3D 复刻运镜', desc: '打开 3D 导演运镜微调景别与轨迹', target: 'drawer:camera', availability_key: 'always_ready', priority: 'primary' },
  { id: 'viral-localize', label: '跨语本土化改编', desc: '送入跨市场改编面板生成多语变体', target: 'route:/viral?view=adapt', availability_key: 'always_ready', priority: 'secondary' },
  { id: 'viral-save-style', label: '存入风格参考包', desc: '将本镜画面质感存入风格参考包复用', target: 'action:add_to_ref_pack:style', availability_key: 'always_ready', priority: 'more' },
  { id: 'viral-understand', label: 'AI 镜头拉片分析', desc: '深度解析本镜构图光影与节奏设计', target: 'action:understand_media', availability_key: 'always_ready', priority: 'more' },
];

const ADAPTED_SCENE_ACTIONS: ContextActionItem[] = [
  { id: 'adapt-gen-image', label: '生成本场分镜图', desc: '预填本土化画面提示词直接出图', target: 'drawer:image', availability_key: 'image_generation', priority: 'primary' },
  { id: 'adapt-gen-video', label: '生成本场视频', desc: '预填改编脚本直接生成本场动态镜头', target: 'drawer:video', availability_key: 'video_generation', priority: 'primary' },
  { id: 'adapt-dub', label: '多语配音与口型', desc: '按改编台词生成目标语种配音并同步口型', target: 'drawer:audio', availability_key: 'audio_studio', priority: 'primary' },
  { id: 'adapt-timeline', label: '加入多轨时间线', desc: '写入多轨时间线等待合流精剪', target: 'action:send_to_timeline', availability_key: 'always_ready', priority: 'secondary' },
  { id: 'adapt-camera', label: '设定 3D 导演运镜', desc: '为本场设定专属景别与运动机位', target: 'drawer:camera', availability_key: 'always_ready', priority: 'more' },
];

function extractAssetIdFromUrl(url?: string | null): string | undefined {
  if (!url) return undefined;
  const match = url.match(/\/api\/v1\/assets\/([^/?#]+)/);
  if (!match || !match[1]) return undefined;
  try {
    const decoded = decodeURIComponent(match[1]).trim();
    return decoded || undefined;
  } catch {
    return match[1].trim() || undefined;
  }
}

function inferMediaKind(
  objectType: 'shot' | 'clip',
  mime?: string,
  previewUrl?: string,
  label?: string,
  shotStatus?: string,
): 'image' | 'video' | 'audio' {
  const m = (mime || '').toLowerCase().trim();
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  if (m.startsWith('image/')) return 'image';

  const url = (previewUrl || '').trim();
  if (/\.(mp3|wav|m4a|aac|flac|ogg|opus)(\?.*)?$/i.test(url)) return 'audio';
  if (/\.(mp4|mov|webm|mkv|avi|m4v)(\?.*)?$/i.test(url)) return 'video';
  if (/\.(png|jpe?g|webp|gif|bmp|avif|svg)(\?.*)?$/i.test(url)) return 'image';

  const st = (shotStatus || '').toLowerCase();
  if (st.includes('video') || st.includes('render')) return 'video';

  const lbl = (label || '').toLowerCase();
  if ((lbl.includes('音频') || lbl.includes('配音') || lbl.includes('配乐') || lbl.includes('audio')) && !lbl.includes('视频')) {
    return 'audio';
  }

  return objectType === 'clip' ? 'video' : 'image';
}

function iconForTarget(target: string): React.ReactNode {
  if (target.includes('layers')) return <Layers className="h-3.5 w-3.5" />;
  if (target.includes('digital_human')) return <UserSquare2 className="h-3.5 w-3.5" />;
  if (target.includes('camera')) return <Camera className="h-3.5 w-3.5" />;
  if (target.includes('audio') || target.includes('asr') || target.includes('lip')) return <Mic className="h-3.5 w-3.5" />;
  if (target.includes('video') || target.includes('extend')) return <Film className="h-3.5 w-3.5" />;
  if (target === 'drawer:image') return <ImageIcon className="h-3.5 w-3.5" />;
  if (target.includes('timeline')) return <Scissors className="h-3.5 w-3.5" />;
  if (target.includes('enhance') || target.includes('upscale')) return <Zap className="h-3.5 w-3.5" />;
  if (target.includes('ref_pack')) return <UserCheck className="h-3.5 w-3.5" />;
  if (target.includes('monitor')) return <TrendingUp className="h-3.5 w-3.5" />;
  if (target.includes('adapt') || target.includes('breakdown')) return <Globe2 className="h-3.5 w-3.5" />;
  if (target.includes('preview') || target.includes('reframe')) return <Clapperboard className="h-3.5 w-3.5" />;
  if (target.includes('understand')) return <Sparkles className="h-3.5 w-3.5" />;
  return <Wand2 className="h-3.5 w-3.5" />;
}

export const ContextualActionBar: React.FC<ContextualActionBarProps> = ({
  objectType,
  projectId,
  assetId,
  previewUrl,
  mime,
  shotId,
  packId,
  packType,
  prompt,
  cameraPreset,
  label,
  compact = false,
  onExtendShot,
  onUnderstandResult,
  className = '',
}) => {
  const navigate = useNavigate();
  const {
    uxMap,
    liveAvailability,
    projects,
    activeProjectId,
    backendOnline,
    openStudioDrawer,
    appendClipToTrack,
    setToast,
  } = useStudioStore();

  const [busyId, setBusyId] = useState<string | null>(null);
  const [analysisNote, setAnalysisNote] = useState<string | null>(null);

  const pid = projectId || activeProjectId;

  const matchedShot = useMemo(() => {
    if (!shotId) return undefined;
    const proj = projects.find((p) => p.id === pid);
    return proj?.shots?.find((s) => s.id === shotId);
  }, [projects, pid, shotId]);

  const effectivePreviewUrl = useMemo(
    () => (previewUrl || matchedShot?.preview_url || '').trim() || undefined,
    [previewUrl, matchedShot?.preview_url],
  );

  const urlExtractedAssetId = useMemo(
    () => extractAssetIdFromUrl(previewUrl) || extractAssetIdFromUrl(matchedShot?.preview_url),
    [previewUrl, matchedShot?.preview_url],
  );

  const resolvedPackIds = useMemo<string[] | undefined>(() => {
    if (packId && packId.trim()) return [packId.trim()];
    if (objectType === 'pack' && assetId && assetId.trim()) {
      return [assetId.trim()];
    }
    return undefined;
  }, [packId, objectType, assetId]);

  const resolvedAssetId = useMemo<string | undefined>(() => {
    const explicit = assetId?.trim();
    if (objectType === 'pack' && !packId) {
      if (urlExtractedAssetId && explicit && explicit !== urlExtractedAssetId) {
        return urlExtractedAssetId;
      }
      return urlExtractedAssetId || undefined;
    }
    if (explicit && !explicit.startsWith('clip-') && !explicit.startsWith('placeholder')) {
      return explicit;
    }
    return urlExtractedAssetId || explicit || undefined;
  }, [assetId, objectType, packId, urlExtractedAssetId]);

  const effectivePromptPrefill = useMemo(() => {
    const candidate = (prompt ?? '').trim();
    if (candidate) return candidate;
    if (objectType === 'shot' && matchedShot?.prompt?.trim()) return matchedShot.prompt.trim();
    if ((objectType === 'viral_shot' || objectType === 'adapted_scene') && label?.trim()) return label.trim();
    return undefined;
  }, [prompt, objectType, matchedShot?.prompt, label]);

  const actions = useMemo<ContextActionItem[]>(() => {
    const uxContextual = uxMap?.contextual_actions as Record<string, ContextActionItem[]> | undefined;

    const getBaseActions = (base: 'image' | 'video' | 'audio' | 'export'): ContextActionItem[] => {
      const fromUx = uxContextual?.[base];
      const baseList = Array.isArray(fromUx) && fromUx.length > 0 ? [...fromUx] : [...BASE_DEFAULT_ACTIONS[base]];
      if (base === 'image') {
        const hasLayers = baseList.some((a) => a.target === 'drawer:layers' || a.target === 'drawer:image_layers');
        const hasDigitalHuman = baseList.some((a) => a.target === 'drawer:digital_human');
        const extras: ContextActionItem[] = [];
        if (!hasLayers) extras.push(IMAGE_LAYERS_ACTION);
        if (!hasDigitalHuman) extras.push(IMAGE_DIGITAL_HUMAN_ACTION);
        if (extras.length > 0) {
          const insertIdx = Math.min(3, baseList.length);
          baseList.splice(insertIdx, 0, ...extras);
        }
      }
      return baseList;
    };

    if (objectType === 'image' || objectType === 'video' || objectType === 'audio' || objectType === 'export') {
      return getBaseActions(objectType);
    }

    if (objectType === 'pack') {
      const fromUx = uxContextual?.pack;
      return Array.isArray(fromUx) && fromUx.length > 0 ? fromUx : PACK_ACTIONS;
    }

    if (objectType === 'viral_shot') {
      const fromUx = uxContextual?.viral_shot;
      return Array.isArray(fromUx) && fromUx.length > 0 ? fromUx : VIRAL_SHOT_ACTIONS;
    }

    if (objectType === 'adapted_scene') {
      const fromUx = uxContextual?.adapted_scene;
      return Array.isArray(fromUx) && fromUx.length > 0 ? fromUx : ADAPTED_SCENE_ACTIONS;
    }

    const mediaKind = inferMediaKind(objectType, mime, effectivePreviewUrl, label, matchedShot?.status);
    const list = getBaseActions(mediaKind);

    if (objectType === 'shot') {
      const hasCamera = list.some((a) => a.target === 'drawer:camera');
      if (!hasCamera) {
        list.splice(Math.min(3, list.length), 0, {
          id: 'shot-camera-3d',
          label: '3D 导演运镜',
          desc: '调整该镜头的景别、机位与运动轨迹',
          target: 'drawer:camera',
          availability_key: 'always_ready',
          priority: 'secondary',
        });
      }
      return list;
    }

    // objectType === 'clip'
    const extras: ContextActionItem[] = [];
    if (mediaKind !== 'audio' && !list.some((a) => a.target === 'drawer:camera')) {
      extras.push({
        id: 'clip-camera-3d',
        label: '3D 运镜重拍',
        desc: '以 3D 导演机位重新生成当前片段镜头',
        target: 'drawer:camera',
        availability_key: 'always_ready',
        priority: 'more',
      });
    }
    if (!list.some((a) => a.target === 'action:open_standalone_preview')) {
      extras.push({
        id: 'clip-standalone-preview',
        label: '独立全屏审片',
        desc: '在全屏或副屏检视当前时间线片段细节',
        target: 'action:open_standalone_preview',
        availability_key: 'always_ready',
        priority: 'more',
      });
    }
    return [...list, ...extras];
  }, [uxMap, objectType, mime, effectivePreviewUrl, label, matchedShot?.status]);

  const visibleCount = compact ? 3 : 4;
  const primaryActions = actions.slice(0, visibleCount);
  const moreActions = actions.slice(visibleCount);

  const saveToRefPack = async (chosenType: RefPackType) => {
    const meta = REF_PACK_TYPE_OPTIONS.find((opt) => opt.type === chosenType) || REF_PACK_TYPE_OPTIONS[0];
    if (backendOnline && resolvedAssetId) {
      await narralumeApi.createReferencePack({
        project_id: pid,
        name: label ? `${label.slice(0, 14)}·${meta.shortLabel}包` : `快捷${meta.shortLabel}参考包`,
        pack_type: chosenType,
        description: `从情境操作条一键锁定为${meta.shortLabel}参考包，跨镜头保持外观一致`,
        ref_asset_ids: [resolvedAssetId],
      });
      setToast(`已存入${meta.shortLabel}参考包，后续生成镜头时可直接锁定保持一致`, 'success', {
        label: '查看参考包',
        route: '/media?tab=packs',
      });
    } else {
      navigate('/media?tab=packs');
    }
  };

  const handleRun = async (item: ContextActionItem, explicitPackType?: RefPackType) => {
    const t = item.target;
    if (t.startsWith('route:')) {
      navigate(t.slice(6));
      return;
    }
    if (t.startsWith('drawer:')) {
      const sub = t.slice(7);
      const baseCtx: StudioDrawerContext = {
        assetId: resolvedAssetId,
        previewUrl: effectivePreviewUrl,
        shotId,
        ...(resolvedPackIds && resolvedPackIds.length > 0 ? { packIds: resolvedPackIds } : {}),
        ...(effectivePromptPrefill ? { promptPrefill: effectivePromptPrefill } : {}),
        ...(cameraPreset ? { cameraPreset } : {}),
      };
      if (sub === 'layers' || sub === 'image_layers') {
        openStudioDrawer('image', { ...baseCtx, subMode: 'image_layers' });
        return;
      }
      if (sub === 'digital_human') {
        openStudioDrawer('video', { ...baseCtx, subMode: 'digital_human' });
        return;
      }
      if (sub === 'image' || sub === 'image_edit' || sub === 'image_upscale') {
        openStudioDrawer('image', { ...baseCtx, subMode: sub });
        return;
      }
      if (sub === 'video' || sub === 'video_edit' || sub === 'extract_frame' || sub === 'extend') {
        openStudioDrawer('video', { ...baseCtx, subMode: sub });
        return;
      }
      if (sub === 'audio' || sub === 'audio_lipsync' || sub === 'audio_clean') {
        openStudioDrawer('audio', { ...baseCtx, subMode: sub });
        return;
      }
      openStudioDrawer('camera', baseCtx);
      return;
    }

    setBusyId(item.id);
    try {
      if (t === 'action:extend_shot') {
        const effectivePreview = effectivePreviewUrl || '';
        const isClearlyImageUrl = /\.(png|jpe?g|webp|gif|bmp|svg)(\?.*)?$/i.test(effectivePreview);
        const hasValidAssetId = Boolean(
          resolvedAssetId &&
            resolvedAssetId.trim() &&
            !resolvedAssetId.startsWith('clip-') &&
            !resolvedAssetId.startsWith('placeholder'),
        );
        const hasRealVideoAsset =
          hasValidAssetId ||
          (Boolean(effectivePreview) && !isClearlyImageUrl && !effectivePreview.startsWith('/studio-art/'));
        if (!hasRealVideoAsset) {
          setToast('请先生成或上传该镜头的视频，再使用末帧续写延长', 'warning');
          return;
        }
        if (onExtendShot) {
          onExtendShot();
        } else {
          openStudioDrawer('video', {
            assetId: resolvedAssetId,
            previewUrl: effectivePreview || undefined,
            shotId,
            subMode: 'extend',
            ...(effectivePromptPrefill ? { promptPrefill: effectivePromptPrefill } : {}),
          });
        }
        return;
      }
      if (t === 'action:send_to_timeline' || t === 'action:send_to_timeline_audio') {
        const lane = t === 'action:send_to_timeline_audio' ? 'A1' : 'V1';
        appendClipToTrack(pid, lane, {
          asset_id: resolvedAssetId || shotId || `clip-${Date.now()}`,
          shot_id: shotId,
          label: label || (lane === 'A1' ? '音频片段' : '视频/图像片段'),
          duration_frames: 96,
          preview_url: effectivePreviewUrl,
        });
        setToast(
          lane === 'A1' ? '已加入多轨时间线（A1 音轨）' : '已加入多轨时间线',
          'success',
          { label: '前往精剪', route: `/projects/${pid}/manual` },
        );
        return;
      }
      if (t === 'action:add_to_ref_pack' || t.startsWith('action:add_to_ref_pack:')) {
        const suffix = t.includes(':add_to_ref_pack:') ? (t.split(':add_to_ref_pack:')[1] as RefPackType) : undefined;
        const chosenType: RefPackType =
          explicitPackType ||
          (suffix && ['character', 'product', 'scene', 'style'].includes(suffix) ? suffix : undefined) ||
          packType ||
          'character';
        await saveToRefPack(chosenType);
        return;
      }
      if (t === 'action:open_standalone_preview') {
        navigate(`/preview/${resolvedAssetId || pid}`);
        return;
      }
      if (t === 'action:send_to_breakdown') {
        navigate(`/viral?view=breakdown${resolvedAssetId ? `&assetId=${encodeURIComponent(resolvedAssetId)}` : ''}`);
        return;
      }
      if (t === 'action:enhance_video' || t === 'action:interpolate_video') {
        if (!backendOnline) {
          setToast('连接主控端后即可提交 4K 超分 / 60fps 补帧任务');
          return;
        }
        if (!resolvedAssetId) {
          setToast('请先选中已入库的视频素材后再提交画质增强任务');
          return;
        }
        const isInterpolate =
          t === 'action:interpolate_video' ||
          item.id.toLowerCase().includes('interp') ||
          item.id.toLowerCase().includes('fps');
        if (isInterpolate) {
          await narralumeApi.createJob(
            pid,
            'enhance.video',
            {
              mode: 'interpolate',
              target_fps: 60,
              multiplier: 2,
              shot_id: shotId,
              source_asset_id: resolvedAssetId,
            },
            [resolvedAssetId],
          );
          setToast('已提交 60fps 丝滑补帧任务至算力队列');
        } else {
          await narralumeApi.createJob(
            pid,
            'enhance.video',
            {
              mode: 'upscale',
              scale_factor: 2,
              shot_id: shotId,
              source_asset_id: resolvedAssetId,
            },
            [resolvedAssetId],
          );
          setToast('已提交 4K 超分放大任务至主力算力队列');
        }
        return;
      }
      if (t === 'action:auto_asr') {
        if (!backendOnline) {
          setToast('连接主控端后即可使用本机离线语音识别自动生成字幕');
          return;
        }
        if (!resolvedAssetId) {
          setToast('请先选中已入库的视频或音频素材后再执行语音转字幕');
          return;
        }
        await narralumeApi.createJob(
          pid,
          'asr.transcribe',
          {
            shot_id: shotId,
            language: 'zh',
            source_asset_id: resolvedAssetId,
          },
          [resolvedAssetId],
        );
        setToast('已提交本机语音自动转字幕任务（完成后自动回流字幕轨）');
        return;
      }
      if (t === 'action:understand_media') {
        if (!backendOnline) {
          setToast('连接主控端后可使用 AI 读图与画面分析');
          return;
        }
        if (!resolvedAssetId) {
          setToast('请先选中已入库的图像或视频素材，再使用 AI 读图分析');
          return;
        }
        const res = await narralumeApi.directorUnderstandMedia(
          pid,
          resolvedAssetId,
          '请用简洁中文分析这张画面的构图、光线氛围，并给出 2 条可直接提升电影感的修改建议。',
        );
        const txt = String(res.summary || '已完成画面分析');
        setAnalysisNote(txt);
        onUnderstandResult?.(txt);
        setToast('AI 画面分析已完成');
        return;
      }
      if (t === 'action:smart_reframe') {
        if (!backendOnline) {
          setToast('连接主控端后可执行 9:16 竖屏智能构图导出');
          return;
        }
        if (!resolvedAssetId) {
          setToast('请先选中或导出视频素材后执行 9:16 竖屏构图');
          return;
        }
        const res = await narralumeApi.exportSmartReframe(pid, resolvedAssetId, '9:16', true);
        const dlUrl = typeof res.download_url === 'string' ? res.download_url : undefined;
        const dlName = (typeof res.filename === 'string' && res.filename) || `${pid}_9x16.mp4`;
        if (dlUrl) {
          const a = document.createElement('a');
          a.href = dlUrl;
          a.download = dlName;
          document.body.appendChild(a);
          a.click();
          a.remove();
        }
        const isDegraded = res.degraded === true || String(res.status || '').toUpperCase() === 'DEGRADED_PREVIEW';
        setToast(
          isDegraded
            ? `已生成 9:16 竖屏版本（降级预览，请核查成片画质）：${dlName}`
            : String(res.message || `已创建并开始下载 9:16 竖屏智能构图版本：${dlName}`),
          isDegraded ? 'warning' : 'success',
        );
        return;
      }
      if (t === 'action:export_audio_only') {
        if (!backendOnline) {
          setToast('连接主控端后可单独导出 48kHz 纯音频母版');
          return;
        }
        if (!resolvedAssetId) {
          setToast('请先选中成片或视频素材后再导出纯音频母版');
          return;
        }
        const activeProj = projects.find((p) => p.id === pid);
        const loudnessLufs = Number(activeProj?.timeline_data?.audio_config?.loudness_lufs ?? -14);
        const res = await narralumeApi.exportAudioOnly(pid, resolvedAssetId, 'wav', {
          loudness_lufs: Number.isFinite(loudnessLufs) ? loudnessLufs : -14,
          mix_timeline: true,
        });
        const dlUrl = typeof res.download_url === 'string' ? res.download_url : undefined;
        const dlContent = typeof res.download_content === 'string' ? res.download_content : undefined;
        const dlName = (typeof res.filename === 'string' && res.filename) || `${pid}_audio.wav`;
        if (dlUrl) {
          const a = document.createElement('a');
          a.href = dlUrl;
          a.download = dlName;
          document.body.appendChild(a);
          a.click();
          a.remove();
        } else if (dlContent) {
          const blob = new Blob([dlContent], { type: 'audio/wav' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = dlName;
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }
        const isDegraded = res.degraded === true || String(res.status || '').toUpperCase() === 'DEGRADED_PREVIEW';
        setToast(
          isDegraded
            ? `已生成纯音频母版（降级模式，请检查音轨完整性）：${dlName}`
            : String(res.message || `已导出并开始下载纯音频母版：${dlName}`),
          isDegraded ? 'warning' : 'success',
        );
        return;
      }
    } catch (err) {
      setToast(`操作失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusyId(null);
    }
  };

  const moreDropdownItems = useMemo<StudioDropdownMenuItem[]>(() => {
    const out: StudioDropdownMenuItem[] = [];
    for (const item of moreActions) {
      if (item.target === 'action:add_to_ref_pack' && !packType) {
        REF_PACK_TYPE_OPTIONS.forEach((opt, idx) => {
          out.push({
            id: `${item.id}-${opt.type}`,
            label: opt.label,
            desc: opt.desc,
            icon: <UserCheck className="h-3.5 w-3.5" />,
            separatorBefore: idx === 0 && out.length > 0,
            disabled: busyId === item.id,
            onSelect: () => void handleRun(item, opt.type),
          });
        });
        continue;
      }
      const av = liveAvailability[item.availability_key];
      const isReady = av ? av.ready : true;
      out.push({
        id: item.id,
        label: item.label,
        desc: item.desc,
        icon: iconForTarget(item.target),
        disabled: busyId === item.id,
        badge: (
          <span
            className={`shrink-0 rounded-full px-1.5 py-0.5 text-[9.5px] ${
              isReady
                ? 'bg-[var(--success)]/15 text-[var(--success)]'
                : 'bg-[var(--warning)]/15 text-[var(--warning)]'
            }`}
          >
            {isReady ? '可用' : '待条件'}
          </span>
        ),
        onSelect: () => void handleRun(item),
      });
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moreActions, liveAvailability, busyId, packType, resolvedAssetId, effectivePreviewUrl, pid, backendOnline]);

  return (
    <div
      data-testid="contextual-action-bar"
      data-object-type={objectType}
      className={`space-y-1.5 ${className}`}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {primaryActions.map((item) => {
          const av = liveAvailability[item.availability_key];
          const isReady = av ? av.ready : true;
          const buttonClass = `inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium transition-all disabled:opacity-50 ${
            item.priority === 'primary'
              ? 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]'
              : 'border-[var(--border-subtle)] bg-[var(--bg)]/80 text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
          }`;

          if (item.target === 'action:add_to_ref_pack' && !packType) {
            return (
              <StudioDropdownMenu
                key={item.id}
                align="start"
                side="bottom"
                contentClassName="w-[248px]"
                items={REF_PACK_TYPE_OPTIONS.map((opt) => ({
                  id: `${item.id}-${opt.type}`,
                  label: opt.label,
                  desc: opt.desc,
                  icon: <UserCheck className="h-3.5 w-3.5" />,
                  disabled: busyId === item.id,
                  onSelect: () => void handleRun(item, opt.type),
                }))}
                trigger={
                  <button
                    type="button"
                    disabled={busyId === item.id}
                    title={`${item.desc}${av ? ` · ${av.label}` : ''}`}
                    className={buttonClass}
                  >
                    {iconForTarget(item.target)}
                    <span>{busyId === item.id ? '处理中…' : item.label}</span>
                    <ChevronDown className="h-3 w-3 opacity-70" />
                  </button>
                }
              />
            );
          }

          return (
            <button
              key={item.id}
              type="button"
              disabled={busyId === item.id}
              onClick={() => void handleRun(item)}
              title={`${item.desc}${av ? ` · ${av.label}` : ''}`}
              className={buttonClass}
            >
              {iconForTarget(item.target)}
              <span>{busyId === item.id ? '处理中…' : item.label}</span>
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full ${isReady ? 'bg-[var(--success)]' : 'bg-[var(--warning)]'}`}
              />
            </button>
          );
        })}

        {moreDropdownItems.length > 0 && (
          <StudioDropdownMenu
            align="end"
            side="bottom"
            testId="contextual-action-more-menu"
            contentClassName="w-[272px]"
            items={moreDropdownItems}
            trigger={
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-2.5 py-1 text-[11.5px] text-[var(--muted)] transition-colors hover:border-[var(--border)] hover:text-[var(--text)]"
              >
                <span>更多能力</span>
                <ChevronDown className="h-3 w-3" />
              </button>
            }
          />
        )}
      </div>

      {analysisNote && (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-raised)]/80 px-3 py-2 text-[12px] leading-relaxed text-[var(--text)]">
          <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--muted)]">
            <span>AI 画面解读建议</span>
            <button type="button" onClick={() => setAnalysisNote(null)} className="hover:text-[var(--text)]">
              收起
            </button>
          </div>
          <p className="mt-1 whitespace-pre-wrap">{analysisNote}</p>
        </div>
      )}
    </div>
  );
};
