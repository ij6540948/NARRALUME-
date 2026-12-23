import React, { useEffect, useState } from 'react';
import * as Dialog from '@radix-ui/react-dialog';
import {
  Camera,
  ChevronDown,
  ChevronRight,
  Film,
  Image as ImageIcon,
  Save,
  Scissors,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';

import { AssetMentionInput } from './AssetMentionInput';
import { BeforeAfterCompare } from './BeforeAfterCompare';
import { StudioPrevisTools, type Camera3DConfig } from './StudioPrevisTools';
import { narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';
import type { ShotItem } from '@/lib/types';

interface MediaCreationDrawerProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  projectId: string;
  activeShot?: ShotItem;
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
  { id: 'remove_object', label: '视频智能去除物体' },
  { id: 'replace_object', label: '视频替换物体 / 服装' },
  { id: 'replace_bg', label: '视频背景替换' },
  { id: 'motion_transfer', label: '人物动作迁移' },
  { id: 'replace_text', label: '视频文字精准替换' },
  { id: 'lighting_weather', label: '光照与天气修改' },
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
  onCameraApplied,
}) => {
  const { backendOnline, setToast } = useStudioStore();
  const [studioTab, setStudioTab] = useState<'image' | 'video' | 'camera'>('image');
  const [imageMode, setImageMode] = useState<'generate' | 'edit'>('generate');
  const [videoMode, setVideoMode] = useState<'generate' | 'edit'>('generate');
  const [prompt, setPrompt] = useState('');
  const [negativePrompt, setNegativePrompt] = useState('');
  const [aspect, setAspect] = useState('16:9');
  const [resolution, setResolution] = useState('hd');
  const [batchCount, setBatchCount] = useState(1);
  const [qualityTier, setQualityTier] = useState<'quality' | 'fast'>('quality');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [seedInput, setSeedInput] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presets, setPresets] = useState<Array<{ id: string; name: string; kind: string; config: Record<string, unknown> }>>([]);
  const [refPacks, setRefPacks] = useState<Array<Record<string, unknown>>>([]);
  const [selectedPackIds, setSelectedPackIds] = useState<string[]>([]);
  const [projectAssets, setProjectAssets] = useState<Array<Record<string, unknown>>>([]);
  const [liveModels, setLiveModels] = useState<Array<Record<string, unknown>>>([]);

  // Image Edit controls
  const [imageOp, setImageOp] = useState('natural_edit');
  const [sourceImageAssetId, setSourceImageAssetId] = useState('');
  const [maskAssetId, setMaskAssetId] = useState<string | null>(null);
  const [cropBox, setCropBox] = useState<{ x: number; y: number; w: number; h: number }>({ x: 80, y: 40, w: 320, h: 180 });
  const [outpaintDir, setOutpaintDir] = useState({ left: 128, right: 128, top: 0, bottom: 0 });
  const [compareAfterUrl, setCompareAfterUrl] = useState<string | null>(null);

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
  const [cameraConfig, setCameraConfig] = useState<Camera3DConfig>({
    shot_size: 'medium',
    movement: 'push_in',
    lens_mm: 35,
    dof: 'medium',
    speed: 1.0,
    structural_engine: 'wan_camera_embedding',
  });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPrompt(activeShot?.prompt || '');
    if (!backendOnline) return;
    Promise.all([
      narralumeApi.listReferencePacks(projectId).catch(() => ({ items: [] })),
      narralumeApi.listAssets(projectId).catch(() => ({ items: [] })),
      narralumeApi.listCreationPresets(projectId).catch(() => ({ items: [] })),
      narralumeApi.listModels().catch(() => ({ items: [] })),
    ]).then(([pks, asts, prs, mods]) => {
      setRefPacks(pks.items || []);
      const aItems = asts.items || [];
      setProjectAssets(aItems);
      const firstImg = aItems.find((a) => String(a.mime || '').startsWith('image/'));
      const firstVid = aItems.find((a) => String(a.mime || '').startsWith('video/'));
      if (firstImg && !sourceImageAssetId) setSourceImageAssetId(String(firstImg.id));
      if (firstVid && !sourceVideoAssetId) setSourceVideoAssetId(String(firstVid.id));
      setPresets(prs.items || []);
      setLiveModels(mods.items || []);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, backendOnline, projectId, activeShot?.id]);

  const imageAssets = projectAssets.filter((a) => String(a.mime || '').startsWith('image/'));
  const videoAssets = projectAssets.filter((a) => String(a.mime || '').startsWith('video/'));

  const handleUploadKonvaMask = async (dataUrl: string, bbox: { x: number; y: number; w: number; h: number }) => {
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
        setToast(`已派发 ${res.queued_count} 组图像生成任务（已绑定 ${res.resolved_refs.length} 项参考素材）`);
      } else {
        if (!sourceImageAssetId) {
          setToast('请先在素材库上传或选择一张待编辑的源图片');
          return;
        }
        const res = await narralumeApi.studioEditImage(projectId, {
          operation: imageOp,
          source_asset_id: sourceImageAssetId,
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
          setToast(`已提交图像编辑任务（${IMAGE_EDIT_OPS.find((o) => o.id === imageOp)?.label}）`);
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
          resolution,
          duration_seconds: durationS,
          batch_count: batchCount,
          seed: seedInput.trim() ? Number(seedInput) : undefined,
          quality_tier: qualityTier,
          first_frame_asset_id: firstFrameId || undefined,
          last_frame_asset_id: lastFrameId || undefined,
          reference_pack_ids: selectedPackIds,
          camera: cameraConfig,
          motion_track_coords: motionTrackPts,
          shot_id: activeShot?.id,
        });
        setToast(`已向 ${res.engine} 派发 ${res.queued_count} 组视频生成任务`);
      } else {
        if (!sourceVideoAssetId) {
          setToast('请先选择待编辑的源视频素材');
          return;
        }
        const res = await narralumeApi.studioEditVideo(projectId, {
          edit_mode: videoEditOp,
          source_video_asset_id: sourceVideoAssetId,
          mask_asset_id: maskAssetId || undefined,
          prompt,
          replacement_text: videoEditOp === 'replace_text' ? replacementText : undefined,
          edit_start_s: editStartS,
          edit_end_s: editEndS,
          bbox: cropBox,
          shot_id: activeShot?.id,
        });
        setToast(`已提交视频局部编辑任务（${String(res.edit_mode)}），未修改区间与原始音轨受保护`);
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
      setToast(`已在 ${extractTimeS.toFixed(2)}s 处精准提取静止帧并入库素材库`);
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
      : activeShot?.preview_url || '/media/coast-closeup.jpg';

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
                叙光图像 · 视频精修与 3D 运镜工坊
              </Dialog.Title>
            </div>
            <div className="flex items-center gap-1 rounded-full bg-[var(--bg)] p-1 text-[12px]">
              {[
                { id: 'image', label: '图像生成与编辑', icon: ImageIcon },
                { id: 'video', label: '视频生成与精修', icon: Film },
                { id: 'camera', label: '3D 导演运镜', icon: Camera },
              ].map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    data-testid={`studio-tab-${t.id}`}
                    onClick={() => setStudioTab(t.id as 'image' | 'video' | 'camera')}
                    className={`flex items-center gap-1.5 rounded-full px-3 py-1 font-medium ${
                      studioTab === t.id ? 'btn-iris text-white' : 'text-[var(--muted)] hover:text-[var(--text)]'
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
                <AssetMentionInput
                  projectId={projectId}
                  value={prompt}
                  onChange={setPrompt}
                  multiline
                  rows={2}
                  backendOnline={backendOnline}
                  placeholder="输入画面描述或编辑指令，输入 @ 可直接引用项目素材或人物/商品/场景/风格参考包..."
                  className="w-full rounded-xl border border-[var(--border)] bg-[var(--bg)] p-3 text-[13px] text-[var(--text)]"
                />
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
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                      <select
                        value={imageOp}
                        onChange={(e) => setImageOp(e.target.value)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px]"
                      >
                        {IMAGE_EDIT_OPS.map((op) => (
                          <option key={op.id} value={op.id}>
                            编辑操作：{op.label}
                          </option>
                        ))}
                      </select>
                      <select
                        value={sourceImageAssetId}
                        onChange={(e) => setSourceImageAssetId(e.target.value)}
                        className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5 text-[12px]"
                      >
                        <option value="">选择待编辑源图片…</option>
                        {imageAssets.map((a) => (
                          <option key={String(a.id)} value={String(a.id)}>
                            {String(a.original_name)}
                          </option>
                        ))}
                      </select>
                    </div>

                    {imageOp === 'outpaint' && (
                      <div className="grid grid-cols-4 gap-2 text-[11.5px]">
                        {(['left', 'right', 'top', 'bottom'] as const).map((side) => (
                          <label key={side} className="flex items-center gap-1.5">
                            <span className="text-[var(--muted)]">{side === 'left' ? '左扩' : side === 'right' ? '右扩' : side === 'top' ? '上扩' : '下扩'}</span>
                            <input
                              type="number"
                              value={outpaintDir[side]}
                              onChange={(e) => setOutpaintDir((prev) => ({ ...prev, [side]: Number(e.target.value) || 0 }))}
                              className="w-16 rounded border border-[var(--border)] bg-[var(--bg)] px-1.5 py-0.5"
                            />
                          </label>
                        ))}
                      </div>
                    )}

                    <StudioPrevisTools
                      activeTool="2d"
                      sourceImageUrl={selectedSourceImgUrl}
                      onExportMaskPng={handleUploadKonvaMask}
                      onCropBoxChange={(box) => {
                        setCropBox(box);
                        setImageOp('crop');
                        setToast(`已锁定裁剪框 ${box.w}×${box.h}，点击下方执行裁剪`);
                      }}
                    />
                    {maskAssetId && (
                      <div className="text-[11px] text-[var(--success)]">已绑定实测遮罩资产（未遮罩区域强制保持原图像素一致）</div>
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
                  </div>
                </div>

                {videoMode === 'generate' ? (
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--muted)]">视频生成引擎（自由切换）</span>
                      <select value={videoEngine} onChange={(e) => setVideoEngine(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5">
                        <option value="auto">自动匹配当前显卡最优引擎</option>
                        <option value="minimax_h3">MiniMax H3（原生音视频同步 + 人物参考）</option>
                        <option value="wan2.2">Wan 2.2 14B（电影镜头 + 3D 运镜）</option>
                        <option value="wangp">WanGP（低显存多模型引擎）</option>
                        {liveModels
                          .filter((m) => String(m.device_pool) === 'video')
                          .map((m) => (
                            <option key={String(m.id)} value={String(m.id)}>
                              模型：{String(m.id)}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--muted)]">首帧参考图（可选）</span>
                      <select value={firstFrameId} onChange={(e) => setFirstFrameId(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5">
                        <option value="">自动文生首帧</option>
                        {imageAssets.map((a) => (
                          <option key={String(a.id)} value={String(a.id)}>
                            {String(a.original_name)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[var(--muted)]">尾帧过渡参考图（可选）</span>
                      <select value={lastFrameId} onChange={(e) => setLastFrameId(e.target.value)} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5">
                        <option value="">不锁定尾帧</option>
                        {imageAssets.map((a) => (
                          <option key={String(a.id)} value={String(a.id)}>
                            {String(a.original_name)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="flex items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1.5">
                      <input type="checkbox" checked={syncAudio} onChange={(e) => setSyncAudio(e.target.checked)} className="accent-[var(--accent)]" />
                      <span>开启音视频同步直出（MiniMax H3）</span>
                    </label>
                    <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1.5">
                      <span className="text-[var(--muted)]">时长（秒）</span>
                      <input type="number" min={2} max={15} value={durationS} onChange={(e) => setDurationS(Number(e.target.value) || 5)} className="w-16 bg-transparent text-right" />
                    </label>
                    <label className="flex items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg)] px-3 py-1.5">
                      <span className="text-[var(--muted)]">批量条数</span>
                      <select value={batchCount} onChange={(e) => setBatchCount(Number(e.target.value))} className="bg-transparent">
                        {[1, 2, 3, 4].map((n) => (
                          <option key={n} value={n}>
                            {n} 条
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                ) : (
                  <div className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg)]/45 p-3.5">
                    <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
                      <select value={videoEditOp} onChange={(e) => setVideoEditOp(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5">
                        {VIDEO_EDIT_OPS.map((op) => (
                          <option key={op.id} value={op.id}>
                            视频编辑：{op.label}
                          </option>
                        ))}
                      </select>
                      <select value={sourceVideoAssetId} onChange={(e) => setSourceVideoAssetId(e.target.value)} className="rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-1.5">
                        <option value="">选择待编辑源视频…</option>
                        {videoAssets.map((a) => (
                          <option key={String(a.id)} value={String(a.id)}>
                            {String(a.original_name)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted)]">起始时间 (秒)</span>
                        <input type="number" step={0.1} min={0} value={editStartS} onChange={(e) => setEditStartS(Number(e.target.value))} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted)]">结束时间 (秒)</span>
                        <input type="number" step={0.1} min={0.2} value={editEndS} onChange={(e) => setEditEndS(Number(e.target.value))} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1" />
                      </label>
                      <label className="space-y-1">
                        <span className="text-[11px] text-[var(--muted)]">任意帧提取时间 (秒)</span>
                        <div className="flex gap-1">
                          <input type="number" step={0.1} min={0} value={extractTimeS} onChange={(e) => setExtractTimeS(Number(e.target.value))} className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2 py-1" />
                          <button type="button" onClick={handleExtractFrame} className="shrink-0 rounded-lg border border-[var(--border)] px-2 py-1 text-[11px] hover:border-[var(--accent)]">
                            <Scissors className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </label>
                      {videoEditOp === 'replace_text' && (
                        <label className="space-y-1">
                          <span className="text-[11px] text-[var(--muted)]">精准替换文字内容</span>
                          <input type="text" value={replacementText} onChange={(e) => setReplacementText(e.target.value)} placeholder="输入准确替换字样..." className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1" />
                        </label>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* TAB 3: 3D DIRECTOR CAMERA & MOTION TRACK PREVIS (A08 & A06-12) */}
            {studioTab === 'camera' && (
              <div className="space-y-3">
                <StudioPrevisTools
                  activeTool="3d"
                  onCameraPresetChange={(_p, cfg) => {
                    if (cfg) {
                      setCameraConfig(cfg);
                      onCameraApplied?.(cfg);
                    }
                  }}
                />
                <StudioPrevisTools
                  activeTool="2d"
                  sourceImageUrl={selectedSourceImgUrl}
                  onMotionTrackChange={(pts) => {
                    setMotionTrackPts(pts);
                    setToast(`已绘制 ${pts.length} 个主体动作轨迹控制点`);
                  }}
                />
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
              所有结果均以不可变资产落库，保留原件与完整参数溯源
            </span>
            <div className="flex items-center gap-2">
              <button type="button" onClick={() => onOpenChange(false)} className="rounded-full border border-[var(--border)] px-4 py-1.5 text-[12.5px] text-[var(--muted)]">
                关闭
              </button>
              {studioTab !== 'camera' && (
                <button
                  type="button"
                  disabled={busy}
                  data-testid="studio-submit-action-btn"
                  onClick={studioTab === 'image' ? handleRunImageAction : handleRunVideoAction}
                  className="btn-iris flex items-center gap-1.5 rounded-full px-5 py-1.5 text-[12.5px] font-medium disabled:opacity-50"
                >
                  <Wand2 className="h-3.5 w-3.5" />
                  <span>{busy ? '提交中…' : studioTab === 'image' ? (imageMode === 'generate' ? '开始生成图像' : '执行图像精修') : videoMode === 'generate' ? '开始生成视频' : '执行视频局部编辑'}</span>
                </button>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
