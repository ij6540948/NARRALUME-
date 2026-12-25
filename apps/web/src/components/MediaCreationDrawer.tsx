import React, { useEffect, useRef, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Camera,
  ChevronDown,
  ChevronRight,
  Film,
  Image as ImageIcon,
  Mic,
  Play,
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
import { StudioPrevisTools, type Camera3DConfig, type CropBoxPayload } from './StudioPrevisTools';
import { VisualAssetPicker, formatFriendlyAssetName, type VisualPickerAsset } from './VisualAssetPicker';
import { VoiceDictationButton } from './VoiceDictationButton';
import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { ShotItem } from '@/lib/types';

interface MediaCreationDrawerProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  activeShot?: ShotItem;
  initialTab?: 'image' | 'video' | 'audio' | 'camera';
  onCameraApplied?: (cam: Camera3DConfig) => void;
}

const IMAGE_EDIT_OPS: Array<{ id: string; label: string }> = [
  { id: 'natural_edit', label: '自然语言改图' },
  { id: 'inpaint', label: '遮罩局部重绘' },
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
  { id: 'upscale', label: '高清神经放大' },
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

/**
 * Progressive-Disclosure Commercial Media Creation & Edit Studio Modal (A04–A08).
 * Keeps main canvas clean while giving creators 1-click access to:
 * - Image Generation & Edit (multi-ref packs, batch, Konva mask/crop, outpaint, before/after)
 * - Video Generation & Edit (dynamic engine switch incl. MiniMax H3 sync AV, motion track, localized edit, frame extract)
 * - 3D Director Camera Previs (16 camera controls synced directly to shot)
 */
export const MediaCreationDrawer: React.FC<MediaCreationDrawerProps> = ({
  open,
  onOpenChange,
  projectId,
  activeShot,
  initialTab,
  onCameraApplied,
}) => {
  const { backendOnline, setToast, studioDrawerContext, liveAvailability, projects } = useStudioStore();
  const projectAspect = String(projects.find((p) => p.id === projectId)?.settings?.aspect || '16:9');
  const [studioTab, setStudioTab] = useState<'image' | 'video' | 'audio' | 'camera'>(initialTab || 'image');
  const [audioOp, setAudioOp] = useState<'tts' | 'clone' | 'lipsync' | 'music_sfx' | 'asr_clean'>('tts');
  const [audioLang, setAudioLang] = useState('zh-CN');
  const [audioEmotion, setAudioEmotion] = useState('neutral');
  const [cloneVoiceAssetId, setCloneVoiceAssetId] = useState('');
  const [lipAudioAssetId, setLipAudioAssetId] = useState('');
  const [recentOutputs, setRecentOutputs] = useState<Array<{ id: string; kind: 'image' | 'video' | 'audio'; label: string; previewUrl?: string; assetId?: string }>>([]);
  const [cameraSubView, setCameraSubView] = useState<'3d' | 'track'>('3d');
  const [imageMode, setImageMode] = useState<'generate' | 'edit'>('generate');
  const [videoMode, setVideoMode] = useState<'generate' | 'edit' | 'enhance'>('generate');
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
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
  const [liveModels, setLiveModels] = useState<Array<Record<string, unknown>>>([]);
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
  const [videoEditOp, setVideoEditOp] = useState('retake_range');
  const [sourceVideoAssetId, setSourceVideoAssetId] = useState('');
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
  const prevProjectIdRef = useRef(projectId);

  useEffect(() => {
    if (prevProjectIdRef.current === projectId) return;
    prevProjectIdRef.current = projectId;
    setSourceImageAssetId('');
    setSourceVideoAssetId('');
    setFirstFrameId('');
    setLastFrameId('');
    setLipAudioAssetId('');
    setCloneVoiceAssetId('');
    setEditSessionId(null);
    setEditTurnHistory([]);
    setBatchImageIds([]);
    setBatchVideoIds([]);
    setMultiKeyframes([]);
    setSelectedPackIds([]);
    setProjectAssets([]);
  }, [projectId]);

  useEffect(() => {
    if (!open) {
      setCompareAfterUrl(null);
      setMaskAssetId(null);
      setMotionRanking([]);
      return;
    }
    setAspect(projectAspect || '16:9');
    if (initialTab) setStudioTab(initialTab);
    if (studioDrawerContext) {
      const sub = studioDrawerContext.subMode;
      const ctxAid = studioDrawerContext.assetId;
      if (sub === 'image_edit') {
        setStudioTab('image');
        setImageMode('edit');
        setImageOp('wardrobe');
      } else if (sub === 'image_upscale') {
        setStudioTab('image');
        setImageMode('edit');
        setImageOp('upscale');
      } else if (sub === 'video_enhance' || sub === 'enhance_video' || sub === 'video_upscale') {
        setStudioTab('video');
        setVideoMode('enhance');
      } else if (sub === 'video_edit' || sub === 'extract_frame') {
        setStudioTab('video');
        setVideoMode('edit');
      } else if (sub === 'video') {
        setStudioTab('video');
        setVideoMode('generate');
      } else if (sub === 'audio_lipsync') {
        setStudioTab('audio');
        setAudioOp('lipsync');
      } else if (sub === 'audio_clean') {
        setStudioTab('audio');
        setAudioOp('asr_clean');
      } else if (sub === 'audio') {
        setStudioTab('audio');
        if (ctxAid) setAudioOp('lipsync');
      }
      if (ctxAid) {
        const matched = projectAssets.find((a) => String(a.id) === ctxAid);
        const mime = String(matched?.mime || '');
        if (sub?.startsWith('image') || initialTab === 'image') {
          setSourceImageAssetId(ctxAid);
        } else if (sub === 'video_edit' || sub === 'video_enhance' || sub === 'enhance_video' || sub === 'video_upscale' || sub === 'extract_frame' || sub === 'extend') {
          setSourceVideoAssetId(ctxAid);
        } else if (sub === 'audio' || sub === 'audio_lipsync' || sub === 'audio_clean' || initialTab === 'audio') {
          const isVideoForAudio = mime.startsWith('video/') || (!mime && sub === 'audio');
          if (isVideoForAudio) {
            setSourceVideoAssetId(ctxAid);
            setLipAudioAssetId((prev) => (prev === ctxAid ? '' : prev));
          } else {
            setLipAudioAssetId(ctxAid);
          }
        } else if (initialTab === 'video') {
          if (mime.startsWith('video/')) {
            setSourceVideoAssetId(ctxAid);
          } else {
            setVideoMode('generate');
            setFirstFrameId(ctxAid);
          }
        } else {
          setSourceVideoAssetId(ctxAid);
        }
      }
      if (studioDrawerContext.prompt) setPrompt(studioDrawerContext.prompt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTab, studioDrawerContext, projectAspect]);

  useEffect(() => {
    if (!open) return;
    if (!studioDrawerContext?.prompt) {
      setPrompt(activeShot?.prompt || '');
    }
    setEditSessionId(null);
    setEditTurnHistory([]);
    if (!backendOnline) return;
    Promise.all([
      narralumeApi.listReferencePacks(projectId).catch(() => ({ items: [] })),
      narralumeApi.listAssets(projectId).catch(() => ({ items: [] })),
      narralumeApi.listCreationPresets(projectId).catch(() => ({ items: [] })),
      narralumeApi.listModels().catch(() => ({ items: [] })),
      narralumeApi.listCapabilityEngines().catch(() => null),
    ]).then(([pks, asts, prs, mods, caps]) => {
      setRefPacks(pks.items || []);
      const aItems = asts.items || [];
      setProjectAssets(aItems);
      const ctxAid = studioDrawerContext?.assetId;
      const ctxAsset = ctxAid ? aItems.find((a) => String(a.id) === ctxAid) : undefined;
      const ctxMime = String(ctxAsset?.mime || '');
      const isAudioCtx =
        studioDrawerContext?.subMode === 'audio' ||
        studioDrawerContext?.subMode === 'audio_lipsync' ||
        studioDrawerContext?.subMode === 'audio_clean' ||
        initialTab === 'audio';
      if (ctxAid && isAudioCtx && ctxMime) {
        if (ctxMime.startsWith('video/')) {
          setSourceVideoAssetId(ctxAid);
          setLipAudioAssetId((prev) => (prev === ctxAid ? '' : prev));
        } else if (ctxMime.startsWith('audio/')) {
          setLipAudioAssetId(ctxAid);
          setSourceVideoAssetId((prev) => (prev === ctxAid ? '' : prev));
        }
      }
      const firstImg = aItems.find((a) => String(a.mime || '').startsWith('image/'));
      const firstVid = aItems.find((a) => String(a.mime || '').startsWith('video/'));
      if (firstImg) setSourceImageAssetId((prev) => prev || String(firstImg.id));
      if (firstVid && !(ctxAid && isAudioCtx && ctxMime.startsWith('video/'))) {
        setSourceVideoAssetId((prev) => prev || String(firstVid.id));
      }
      setPresets(prs.items || []);
      setLiveModels(mods.items || []);
      setVideoCapEngines(caps?.engines_by_capability?.['video.generate'] || []);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, backendOnline, projectId, activeShot?.id]);

  const imageAssets = projectAssets.filter((a) => String(a.mime || '').startsWith('image/'));
  const videoAssets = projectAssets.filter((a) => String(a.mime || '').startsWith('video/'));
  const audioAssets = projectAssets.filter((a) => String(a.mime || '').startsWith('audio/'));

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
        setToast(`正在本地试听（${audioLang} · ${audioEmotion}）`);
        return;
      } catch {
        // fallback below
      }
    }
    setToast('当前浏览器未开启本地语音朗读，请直接提交生成试听音频文件');
  };

  const handleRunAudioAction = async () => {
    if (!backendOnline) {
      setToast('启动主控端后即可提交配音、口型同步、配乐或语音转字幕任务');
      return;
    }
    setBusy(true);
    try {
      if (audioOp === 'tts' || audioOp === 'clone') {
        const cloneAssetIds = audioOp === 'clone' && cloneVoiceAssetId ? [cloneVoiceAssetId] : [];
        if (audioOp === 'clone' && cloneAssetIds.length === 0) {
          setToast('请先上传或选择一段 5–15 秒授权人物原声参考后再执行声音克隆');
          return;
        }
        const res = await narralumeApi.createJob(
          projectId,
          'audio.tts',
          {
            text: prompt.trim() || activeShot?.title || '欢迎体验叙光电影级多角色配音',
            language: audioLang,
            emotion: audioEmotion,
            voice_clone_ref_asset_id: audioOp === 'clone' ? cloneVoiceAssetId || undefined : undefined,
            source_asset_id: audioOp === 'clone' ? cloneVoiceAssetId || undefined : undefined,
            shot_id: activeShot?.id,
          },
          cloneAssetIds,
        );
        setRecentOutputs((prev) => [{ id: String(res.id || Date.now()), kind: 'audio', label: `${audioOp === 'clone' ? '授权音色克隆配音' : '情绪配音'} (${audioLang})` }, ...prev.slice(0, 5)]);
        setToast(audioOp === 'clone' ? '已提交授权声音克隆配音任务（神经音色由音频辅助卡执行）' : `已提交角色配音任务（${audioLang}）`);
      } else if (audioOp === 'lipsync') {
        const lipAssetIds = [sourceVideoAssetId, lipAudioAssetId].filter((id): id is string => Boolean(id && id.trim()));
        if (lipAssetIds.length === 0) {
          setToast('请先选择人物出镜视频与驱动对白音频后再执行口型同步');
          return;
        }
        const res = await narralumeApi.createJob(
          projectId,
          'audio.lip',
          {
            video_asset_id: sourceVideoAssetId || undefined,
            source_asset_id: sourceVideoAssetId || undefined,
            audio_asset_id: lipAudioAssetId || undefined,
            text: prompt.trim() || undefined,
            shot_id: activeShot?.id,
          },
          lipAssetIds,
        );
        setRecentOutputs((prev) => [{ id: String(res.id || Date.now()), kind: 'video', label: '人物口型同步任务', assetId: sourceVideoAssetId || undefined }, ...prev.slice(0, 5)]);
        setToast(
          lipAssetIds.length < 2
            ? '已提交人物口型同步任务（提示：同时选中人物视频与驱动音频可获得完整对口型效果）'
            : '已提交人物口型同步任务至音频辅助算力队列',
        );
      } else if (audioOp === 'music_sfx') {
        const sfxAssetIds = sourceVideoAssetId ? [sourceVideoAssetId] : [];
        const res = await narralumeApi.createJob(
          projectId,
          sourceVideoAssetId ? 'audio.sfx' : 'audio.music',
          {
            prompt: prompt.trim() || '电影氛围配乐与画面同步环境音效',
            duration_seconds: durationS,
            source_asset_id: sourceVideoAssetId || undefined,
            shot_id: activeShot?.id,
          },
          sfxAssetIds,
        );
        setRecentOutputs((prev) => [{ id: String(res.id || Date.now()), kind: 'audio', label: sourceVideoAssetId ? '画面同步音效' : '原创场景配乐' }, ...prev.slice(0, 5)]);
        setToast(sourceVideoAssetId ? '已提交视频画面同步音效任务' : '已提交原创背景配乐任务');
      } else {
        const targetId = sourceVideoAssetId || lipAudioAssetId;
        if (!targetId) {
          setToast('请先选择一段视频或音频素材后再执行语音转字幕');
          return;
        }
        const res = await narralumeApi.createJob(
          projectId,
          'asr.transcribe',
          {
            language: audioLang.split('-')[0],
            source_asset_id: targetId,
            shot_id: activeShot?.id,
          },
          [targetId],
        );
        setRecentOutputs((prev) => [{ id: String(res.id || Date.now()), kind: 'audio', label: '本机离线语音转字幕' }, ...prev.slice(0, 5)]);
        setToast('已提交本机语音自动转字幕任务（支持精准时间码回流至 T1 字幕轨）');
      }
    } catch (err) {
      setToast(`声音工坊提示：${formatApiError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleQuickEnhanceVideo = async (explicitMode?: 'upscale' | 'interpolate' | 'both') => {
    if (!backendOnline) {
      setToast('启动主控端后即可提交 4K 超分与 60fps 补帧');
      return;
    }
    const targetVideoId = sourceVideoAssetId || String(videoAssets[0]?.id || '');
    if (!targetVideoId) {
      setToast('请先上传或选择一段视频素材后再执行画质增强');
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
            source_asset_id: targetVideoId,
            shot_id: activeShot?.id,
          },
          [targetVideoId],
        );
        setRecentOutputs((prev) => [
          { id: String(res.id || Date.now()), kind: 'video', label: `4K 超清画质放大 (${enhanceScale}×)`, assetId: targetVideoId },
          ...prev.slice(0, 5),
        ]);
        setToast(`已提交 ${enhanceScale}× 超清画质放大任务至主力算力队列`);
      } else if (modeChoice === 'interpolate') {
        const res = await narralumeApi.createJob(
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
        );
        setRecentOutputs((prev) => [
          { id: String(res.id || Date.now()), kind: 'video', label: `${enhanceFps}fps 丝滑运动补帧`, assetId: targetVideoId },
          ...prev.slice(0, 5),
        ]);
        setToast(`已提交 ${enhanceFps}fps 丝滑补帧任务至算力队列`);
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
        setRecentOutputs((prev) => [
          { id: String(interpRes.id || `${Date.now()}-fps`), kind: 'video', label: `${enhanceFps}fps 丝滑运动补帧`, assetId: targetVideoId },
          { id: String(upRes.id || Date.now()), kind: 'video', label: `4K 超清画质放大 (${enhanceScale}×)`, assetId: targetVideoId },
          ...prev.slice(0, 4),
        ]);
        setToast(`已分别提交 ${enhanceScale}× 超清放大与 ${enhanceFps}fps 丝滑补帧两项画质增强任务`);
      }
    } catch (err) {
      setToast(`画质增强提示：${formatApiError(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleUploadKonvaMask = async (dataUrl: string, bbox: CropBoxPayload) => {
    setCropBox(bbox);
    if (!backendOnline) {
      setMaskAssetId(`local-mask-${Date.now()}`);
      setToast('已生成局部编辑遮罩');
      return;
    }
    try {
      const resp = await fetch(dataUrl);
      const blob = await resp.blob();
      const file = new File([blob], `mask_${Date.now()}.png`, { type: 'image/png' });
      const uploaded = await narralumeApi.uploadAssetFile(file, projectId);
      setMaskAssetId(String(uploaded.id));
      setToast('已导出并入库真实 PNG 遮罩资产，未涂抹区域将受保护');
    } catch (err) {
      setToast(`遮罩上传失败：${String(err)}`);
    }
  };

  const handleRunImageAction = async () => {
    if (!backendOnline) {
      setToast('主控端未连接，启动主控服务后即可提交真实图像任务');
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
        setRecentOutputs((prev) => [{ id: `img-${Date.now()}`, kind: 'image', label: `图像生成（${res.queued_count} 组已入队）` }, ...prev.slice(0, 5)]);
        setToast(`已派发 ${res.queued_count} 组图像生成任务（已绑定 ${res.resolved_refs.length} 项参考素材）`);
      } else {
        if (!sourceImageAssetId) {
          setToast('请先在素材库上传或选择一张待编辑的源图片');
          return;
        }
        if (editTurnHistory.length > 0 && imageOp !== 'crop' && batchImageIds.length === 0) {
          const turnRes = await narralumeApi.submitMediaEditTurn(projectId, {
            media_kind: 'image',
            session_id: editSessionId || undefined,
            source_asset_id: sourceImageAssetId,
            operation: imageOp,
            instruction: prompt,
            mask_asset_id: maskAssetId || undefined,
          });
          setEditSessionId(String(turnRes.session.id || ''));
          setEditTurnHistory((prev) => [...prev, { turn: prev.length + 1, instruction: prompt, operation: imageOp }]);
          setToast(`已提交连续对话式改图第 ${editTurnHistory.length + 1} 轮`);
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
            setCompareAfterUrl(String(res.preview_url));
            setToast('已完成非破坏裁剪，原图完好保留，可在下方滑块前后对比');
          } else {
            setEditTurnHistory((prev) => [...prev, { turn: prev.length + 1, instruction: prompt, operation: imageOp }]);
            setToast(`已提交 ${String(res.queued_count ?? 1)} 项图像编辑任务（${IMAGE_EDIT_OPS.find((o) => o.id === imageOp)?.label}）`);
          }
        }
      }
    } catch (err) {
      setToast(`图像任务提示：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleRunVideoAction = async () => {
    if (!backendOnline) {
      setToast('主控端未连接，启动主控服务后即可提交真实视频任务');
      return;
    }
    setBusy(true);
    try {
      if (videoMode === 'generate') {
        const res = await narralumeApi.studioGenerateVideos(projectId, {
          prompt,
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
        setRecentOutputs((prev) => [{ id: `vid-${Date.now()}`, kind: 'video', label: `视频生成（${res.engine} · ${res.queued_count} 组已入队）` }, ...prev.slice(0, 5)]);
        setToast(`已向 ${res.engine} 派发 ${res.queued_count} 组视频生成任务`);
      } else {
        if (!sourceVideoAssetId) {
          setToast('请先选择待编辑的源视频素材');
          return;
        }
        const res = await narralumeApi.studioEditVideo(projectId, {
          edit_mode: videoEditOp,
          source_video_asset_id: sourceVideoAssetId,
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
        setEditTurnHistory((prev) => [...prev, { turn: prev.length + 1, instruction: prompt || videoEditOp, operation: videoEditOp }]);
        setToast(`已提交 ${String(res.queued_count ?? 1)} 项视频局部编辑任务（${String(res.edit_mode)}），未修改区间与原音轨受保护`);
      }
    } catch (err) {
      setToast(`视频任务提示：${String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const handleExtractFrame = async () => {
    if (!backendOnline || !sourceVideoAssetId) {
      setToast('请先选择一个视频素材再提取帧');
      return;
    }
    try {
      const res = await narralumeApi.extractVideoFrame(projectId, sourceVideoAssetId, extractTimeS);
      setCompareAfterUrl(res.preview_url);
      setRecentOutputs((prev) => [{ id: `frm-${Date.now()}`, kind: 'image', label: `视频提取关键帧 (${extractTimeS.toFixed(2)}s)`, previewUrl: res.preview_url, assetId: res.asset_id }, ...prev.slice(0, 5)]);
      setToast(`已在 ${extractTimeS.toFixed(2)}s 处精准提取静止帧并入库，可直接用作下镜首帧或改图`);
    } catch (err) {
      setToast(`提帧提示：${String(err)}`);
    }
  };

  const handleSavePreset = async () => {
    if (!backendOnline || !presetName.trim()) return;
    try {
      const saved = await narralumeApi.saveCreationPreset(projectId, {
        name: presetName.trim(),
        kind: studioTab === 'image' ? 'image' : 'video',
        config: { aspect, resolution, qualityTier, videoEngine, syncAudio, durationS, negativePrompt },
      });
      setPresets((prev) => [saved as unknown as { id: string; name: string; kind: string; config: Record<string, unknown> }, ...prev]);
      setPresetName('');
      setToast(`已保存参数预设「${presetName.trim()}」，后续创作一键复用`);
    } catch (err) {
      setToast(`保存预设失败：${String(err)}`);
    }
  };

  const selectedSourceImgUrl =
    imageAssets.find((a) => String(a.id) === sourceImageAssetId)
      ? `/api/v1/assets/${sourceImageAssetId}/content`
      : activeShot?.preview_url || '';

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-xs" />
        <Dialog.Content
          data-testid="media-creation-studio-modal"
          className="fixed left-1/2 top-1/2 z-50 flex max-h-[88vh] w-[94vw] max-w-[1040px] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-2xl"
        >
          {/* Header */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] px-5 py-3.5">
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
                    onClick={() => setStudioTab(t.id as 'image' | 'video' | 'audio' | 'camera')}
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
            <button type="button" onClick={() => onOpenChange(false)} className="text-[var(--muted)] hover:text-[var(--text)]">
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Scrollable Body */}
          <div className="flex-1 space-y-4 overflow-y-auto p-5 text-[12.5px]">
            {/* Shared ReferencePack binding bar (directly consumes Wave 1 ReferencePacks!) */}
            {studioTab !== 'camera' && (
              <div className="space-y-2">
                <div className="relative">
                  <AssetMentionInput
                    projectId={projectId}
                    value={prompt}
                    onChange={setPrompt}
                    multiline
                    rows={2}
                    backendOnline={backendOnline}
                    placeholder="输入画面描述或编辑指令，点击右下角麦克风可直接口述，输入 @ 引用素材或参考包..."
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
                {refPacks.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[var(--muted)]">绑定参考资产包（多参考/固定人物/商品/场景/风格）：</span>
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

            {/* TAB 1: IMAGE GENERATION & EDITING (A04 & A05) */}
            {studioTab === 'image' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 rounded-full bg-[var(--bg)] p-0.5 text-[12px]">
                    <button
                      type="button"
                      onClick={() => setImageMode('generate')}
                      className={`rounded-full px-3 py-1 ${imageMode === 'generate' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      新建出图（文生图 / 多参考）
                    </button>
                    <button
                      type="button"
                      onClick={() => setImageMode('edit')}
                      className={`rounded-full px-3 py-1 ${imageMode === 'edit' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      图像精修（遮罩 / 换装 / 扩图 / 裁剪）
                    </button>
                  </div>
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
                </div>

                {imageMode === 'edit' && (
                  <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[12px] font-medium text-[var(--text)]">1. 选择编辑方式与待精修原图</span>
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
                        );
                      }}
                    />
                    {maskAssetId && (
                      <div className="text-[11px] text-[var(--success)]">已绑定局部涂抹遮罩（未涂抹区域自动保持原图不变）</div>
                    )}
                    {imageAssets.length > 1 && (
                      <div className="space-y-1.5 pt-1">
                        <div className="text-[11.5px] text-[var(--muted)]">可选：同时多选其他图片批量套用本次编辑（已选 {batchImageIds.length} 张）</div>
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
                    )}
                    {editTurnHistory.length > 0 && (
                      <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)]/60 p-2 text-[11px] text-[var(--muted)]">
                        连续对话精修记录：{editTurnHistory.map((t) => `第${t.turn}轮`).join(' → ')}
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

            {/* TAB 2: VIDEO GENERATION & EDITING (A06 & A07) */}
            {studioTab === 'video' && (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1 rounded-full bg-[var(--bg)] p-0.5 text-[12px]">
                    <button
                      type="button"
                      onClick={() => setVideoMode('generate')}
                      className={`rounded-full px-3 py-1 ${videoMode === 'generate' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      视频生成（首尾帧 / 音画同步 / 轨迹）
                    </button>
                    <button
                      type="button"
                      onClick={() => setVideoMode('edit')}
                      className={`rounded-full px-3 py-1 ${videoMode === 'edit' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      视频局部编辑（去物 / 换字 / 动作迁移 / 提帧）
                    </button>
                    <button
                      type="button"
                      data-testid="video-tab-enhance"
                      onClick={() => setVideoMode('enhance')}
                      className={`rounded-full px-3 py-1 ${videoMode === 'enhance' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'}`}
                    >
                      4K 超分 / 60fps 补帧（直传视频）
                    </button>
                  </div>
                </div>

                {videoMode === 'enhance' ? (
                  <div className="space-y-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-4">
                    <div className="space-y-1">
                      <div className="text-[13px] font-semibold text-[var(--text)]">上传或选择已有视频，一键变高清 / 变流畅</div>
                      <p className="text-[11.5px] leading-relaxed text-[var(--muted)]">
                        视频超分用于把低分辨率、偏糊或压缩噪点明显的视频 AI 放大重绘成高清成片；补帧用于把低帧率视频补成丝滑 48/60fps。直接上传原视频即可，不需要首尾帧图片。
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
                        { id: 'upscale' as const, title: 'AI 4K 高清超分', desc: '提高画面清晰度、修复发糊与压缩噪点（主力 GPU 执行）' },
                        { id: 'interpolate' as const, title: 'AI 60fps 丝滑补帧', desc: '提高运动流畅度、消除低帧率卡顿（主力卡 / AMD 辅助卡）' },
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
                        <span className="text-[11.5px] text-[var(--muted)]">视频生成引擎（自由切换）</span>
                        <select value={videoEngine} onChange={(e) => setVideoEngine(e.target.value)} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
                          <option value="auto">跟随全局默认组合（可在设置中随时切换）</option>
                          {videoCapEngines
                            .filter((eng) => eng.enabled !== false)
                            .map((eng) => (
                              <option key={String(eng.id)} value={String(eng.id)}>
                                {String(eng.name || eng.id)
                                  .replace(/\s*\[[^\]]*受限[^\]]*\]/g, '')
                                  .replace(/\s*\([^)]*ComfyUI[^)]*\)/gi, '')
                                  .trim()}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11.5px] text-[var(--muted)]">清晰度与出片速度</span>
                        <select value={videoResolution} onChange={(e) => setVideoResolution(e.target.value)} className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[12.5px]">
                          <option value="draft">极速草稿 + 后期高清放大（推荐）</option>
                          <option value="480p">标准清晰度预览</option>
                          <option value="direct_hd">直接高清输出（耗时较长）</option>
                        </select>
                      </label>
                    </div>

                    {/* Visual First-Frame & Optional Last-Frame Pickers */}
                    <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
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
                      <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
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

                    {imageAssets.length > 0 && (
                      <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 px-3.5 py-2.5 text-[11.5px]">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[var(--muted)]">
                            多关键帧锚点与构图引导（已选 {multiKeyframes.length} 帧）
                          </span>
                          <div className="flex items-center gap-2">
                            <select
                              value={controlSignalType}
                              onChange={(e) => setControlSignalType(e.target.value as '' | 'canny_edge' | 'depth_proxy' | 'pose_silhouette')}
                              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-[11.5px]"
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
                                  const srcId = firstFrameId || sourceImageAssetId || String(imageAssets[0]?.id || '');
                                  if (!srcId) return;
                                  try {
                                    const cs = await narralumeApi.extractControlSignal(projectId, srcId, controlSignalType);
                                    setControlSignalAssetId(cs.asset_id);
                                    setCompareAfterUrl(cs.preview_url);
                                    setToast('已提取构图参考图并绑定');
                                  } catch (err) {
                                    setToast(`构图提取提示：${String(err)}`);
                                  }
                                }}
                                className="rounded-lg border border-[var(--accent)] px-2.5 py-1 text-[11.5px] text-[var(--accent)]"
                              >
                                提取参考图
                              </button>
                            )}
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
                            emptyHint="可多选 >2 张关键帧供 MiniMax H3 连续锚点生成"
                          />
                        )}
                      </div>
                    )}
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
                      }}
                    />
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
                          <input type="number" step={0.1} min={0} value={extractTimeS} onChange={(e) => setExtractTimeS(Number(e.target.value))} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1" />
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
                          setToast(`已记录第 ${maskKeyframes.length + 1} 处区域跟踪点`);
                        }}
                        className="rounded-lg border border-[var(--border)] px-2.5 py-1 hover:border-[var(--accent)]"
                      >
                        + 添加追踪关键帧 ({maskKeyframes.length})
                      </button>
                      {videoAssets.length > 0 && backendOnline && (
                        <button
                          type="button"
                          onClick={async () => {
                            const ids = Array.from(new Set([sourceVideoAssetId, ...batchVideoIds].filter(Boolean)));
                            if (ids.length === 0) return;
                            const res = await narralumeApi.compareVideosMotion(projectId, ids);
                            setMotionRanking(res.candidates || []);
                            setToast('已完成动作流畅度智能评分');
                          }}
                          className="rounded-lg border border-[var(--border)] px-2.5 py-1 text-[var(--accent)] hover:border-[var(--accent)]"
                        >
                          智能选出最流畅版本
                        </button>
                      )}
                    </div>
                    {videoAssets.length > 1 && (
                      <div className="space-y-1.5 pt-1">
                        <div className="text-[11.5px] text-[var(--muted)]">可选：多选其他视频批量执行本次编辑（已选 {batchVideoIds.length} 条）</div>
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

            {/* TAB 3: 3D DIRECTOR CAMERA & MOTION TRACK PREVIS (A08 & A06-12) */}
            {studioTab === 'camera' && (
              <div className="space-y-3">
                <div className="flex items-center gap-1 rounded-full bg-[var(--bg)] p-0.5 text-[12px] w-fit">
                  <button
                    type="button"
                    onClick={() => setCameraSubView('3d')}
                    className={`rounded-full px-3 py-1 transition ${
                      cameraSubView === '3d' ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]' : 'text-[var(--muted)]'
                    }`}
                  >
                    3D 导演运镜与景别
                  </button>
                  <button
                    type="button"
                    onClick={() => setCameraSubView('track')}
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
                  <StudioPrevisTools
                    activeTool="2d"
                    sourceImageUrl={selectedSourceImgUrl}
                    onMotionTrackChange={(pts) => {
                      setMotionTrackPts(pts);
                      setToast(`已绘制 ${pts.length} 个主体动作轨迹控制点`);
                    }}
                  />
                )}
              </div>
            )}

            {/* TAB 3: AUDIO · VOICE CLONE · LIP-SYNC · MUSIC · FOLEY · ASR (A12-01..20) */}
            {studioTab === 'audio' && (
              <div data-testid="studio-audio-panel" className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/60 px-3.5 py-2.5 text-[11.5px]">
                  <span className="text-[var(--text)]">
                    <strong>本机状态：</strong>
                    {liveAvailability.audio_studio?.label || '本机基础配音与离线语音转字幕就绪'}
                  </span>
                  <span className="text-[var(--muted)]">
                    {liveAvailability.audio_studio?.detail || '神经音色克隆、口型同步与配乐需部署辅助卡权重'}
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
                      onClick={() => setAudioOp(m.id as 'tts' | 'clone' | 'lipsync' | 'music_sfx' | 'asr_clean')}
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
                      emptyHint="上传清晰干声 WAV/MP3 以克隆声线"
                      onUploaded={(created) => {
                        setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                        setCloneVoiceAssetId(created.id);
                      }}
                    />
                  </div>
                )}

                {(audioOp === 'lipsync' || audioOp === 'music_sfx' || audioOp === 'asr_clean') && (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                    <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
                      <div className="text-[12px] font-medium text-[var(--text)]">
                        {audioOp === 'lipsync' ? '1. 选择人物出镜视频' : '选择参考视频（选填）'}
                      </div>
                      <VisualAssetPicker
                        assets={videoAssets as unknown as VisualPickerAsset[]}
                        selectedIds={sourceVideoAssetId ? [sourceVideoAssetId] : []}
                        onChange={(ids) => setSourceVideoAssetId(ids[0] || '')}
                        mode="single"
                        filterMime="video/"
                        compact
                        maxItems={6}
                        projectId={projectId}
                        allowUpload
                        uploadLabel="上传视频"
                        emptyHint="选择项目或本地视频"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setSourceVideoAssetId(created.id);
                        }}
                      />
                    </div>
                    <div className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3">
                      <div className="text-[12px] font-medium text-[var(--text)]">
                        {audioOp === 'lipsync' ? '2. 选择驱动对白音频（留空则按上方文案先合成）' : '选择音频素材（选填）'}
                      </div>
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
                        uploadLabel="上传音频"
                        emptyHint="选择配音或人声素材"
                        onUploaded={(created) => {
                          setProjectAssets((prev) => [created as unknown as Record<string, unknown>, ...prev]);
                          setLipAudioAssetId(created.id);
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Inline Extracted Frame / Result Strip + Post-Generation Contextual Action Rail (Solves Black-Hole UX!) */}
            {(compareAfterUrl || recentOutputs.length > 0) && studioTab !== 'camera' && (
              <div data-testid="studio-recent-outputs-rail" className="space-y-2.5 rounded-xl border border-[var(--border)] bg-[var(--bg)]/65 p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-[12px] font-semibold text-[var(--text)]">
                    本次产出与快捷延伸（可直接进入下一步，无需返回首页）
                  </span>
                  {studioTab === 'video' && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void handleQuickEnhanceVideo('upscale')}
                        disabled={busy}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                      >
                        <Zap className="h-3 w-3" />
                        <span>4K 超清放大</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleQuickEnhanceVideo('interpolate')}
                        disabled={busy}
                        className="inline-flex items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-0.5 text-[11px] font-medium text-[var(--text)] hover:border-[var(--accent)] disabled:opacity-50"
                      >
                        <Zap className="h-3 w-3" />
                        <span>60fps 补帧</span>
                      </button>
                    </div>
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
                {recentOutputs.slice(0, 2).map((out) => (
                  <div key={out.id} className="space-y-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface)] p-2.5">
                    <div className="flex items-center justify-between text-[11.5px]">
                      <span className="font-medium text-[var(--text)]">{out.label}</span>
                      <span className="text-[10.5px] text-[var(--muted)]">已接入工作流</span>
                    </div>
                    <ContextualActionBar
                      objectType={out.kind}
                      projectId={projectId}
                      assetId={out.assetId}
                      previewUrl={out.previewUrl}
                      shotId={activeShot?.id}
                      label={out.label}
                      compact
                    />
                  </div>
                ))}
              </div>
            )}

            {/* Progressive Disclosure Advanced Options & Presets (A04-11..13, A06-21, A21-08) */}
            {studioTab !== 'camera' && (
              <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/40 p-3">
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--muted)] hover:text-[var(--text)]"
                >
                  {showAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
                  <span>更多创作控制与预设管理（随机编号 / 排除元素 / 参数预设保存复用）</span>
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
                            if (cfg.videoEngine) setVideoEngine(String(cfg.videoEngine));
                            if (typeof cfg.syncAudio === 'boolean') setSyncAudio(cfg.syncAudio);
                            setToast(`已一键套用预设「${pr.name}」`);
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
          <div className="flex items-center justify-between border-t border-[var(--border-subtle)] px-5 py-3">
            <span className="text-[11.5px] text-[var(--muted)]">
              结果安全保存至素材库，原件受保护，随时可继续精修或加入时间线
            </span>
            <div className="flex items-center gap-2">
              {studioTab === 'video' && videoMode !== 'enhance' && (
                <div className="hidden items-center gap-1 rounded-full border border-[var(--border)] bg-[var(--bg)] p-0.5 sm:flex">
                  <select
                    aria-label="画质增强模式"
                    value={enhanceMode}
                    onChange={(e) => setEnhanceMode(e.target.value as 'upscale' | 'interpolate' | 'both')}
                    className="rounded-full bg-transparent px-2 py-1 text-[11.5px] text-[var(--muted)] focus:outline-none"
                  >
                    <option value="upscale">4K 超分 (2×)</option>
                    <option value="interpolate">60fps 补帧</option>
                    <option value="both">4K 超分 + 60fps</option>
                  </select>
                  <button
                    type="button"
                    data-testid="studio-enhance-video-btn"
                    disabled={busy}
                    onClick={() => void handleQuickEnhanceVideo()}
                    className="flex items-center gap-1 rounded-full bg-[var(--surface)] px-3 py-1 text-[12px] font-medium text-[var(--text)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] disabled:opacity-50"
                  >
                    <Zap className="h-3.5 w-3.5" />
                    <span>执行增强</span>
                  </button>
                </div>
              )}
              <button type="button" onClick={() => onOpenChange(false)} className="rounded-full border border-[var(--border)] px-4 py-1.5 text-[12.5px] text-[var(--muted)]">
                关闭
              </button>
              {studioTab !== 'camera' ? (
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
                              ? '开始语音转字幕'
                              : audioOp === 'music_sfx'
                                ? '生成配乐 / 音效'
                                : '生成角色配音'
                          : videoMode === 'enhance'
                            ? enhanceMode === 'upscale'
                              ? `开始 ${enhanceScale}× 4K 超分`
                              : enhanceMode === 'interpolate'
                                ? `开始 ${enhanceFps}fps 补帧`
                                : '开始超分 + 补帧'
                            : videoMode === 'generate'
                              ? '开始生成视频'
                              : '执行视频局部编辑'}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  data-testid="studio-apply-camera-btn"
                  onClick={() => {
                    onCameraApplied?.(cameraConfig);
                    setToast(
                      `已锁定 3D 导演机位（${cameraConfig.shot_size} · ${cameraConfig.movement} · ${cameraConfig.lens_mm}mm${motionTrackPts.length ? ` · ${motionTrackPts.length} 个轨迹点` : ''}），可直接切至「视频生成」出片`,
                    );
                    setStudioTab('video');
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
