import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ChevronDown,
  Clapperboard,
  Film,
  Globe2,
  Mic,
  Scissors,
  Sparkles,
  TrendingUp,
  UserCheck,
  Wand2,
  Zap,
} from 'lucide-react';

import { formatApiError, narralumeApi } from '@/lib/api';
import { useStudioStore } from '@/store/useStudioStore';

export type ContextObjectType = 'image' | 'video' | 'audio' | 'export';

interface ContextActionItem {
  id: string;
  label: string;
  desc: string;
  target: string;
  availability_key: string;
  priority: 'primary' | 'secondary' | 'more';
}

interface ContextualActionBarProps {
  objectType: ContextObjectType;
  projectId?: string;
  assetId?: string;
  previewUrl?: string;
  shotId?: string;
  label?: string;
  compact?: boolean;
  onExtendShot?: () => void;
  onUnderstandResult?: (summary: string) => void;
  className?: string;
}

const DEFAULT_ACTIONS: Record<ContextObjectType, ContextActionItem[]> = {
  image: [
    { id: 'img-to-video', label: '以此图生视频', desc: '直接作为首帧生成动态镜头', target: 'drawer:video', availability_key: 'video_generation', priority: 'primary' },
    { id: 'img-inpaint', label: '局部改图 / 换装', desc: '涂抹修改服装、物体或背景', target: 'drawer:image_edit', availability_key: 'image_generation', priority: 'primary' },
    { id: 'img-save-ref', label: '存入角色参考包', desc: '跨镜头锁脸与服装一致', target: 'action:add_to_ref_pack', availability_key: 'always_ready', priority: 'primary' },
    { id: 'img-to-timeline', label: '加入多轨时间线', desc: '放入 V1 主轨或 V2 叠加轨', target: 'action:send_to_timeline', availability_key: 'always_ready', priority: 'secondary' },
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
    { id: 'vid-to-timeline', label: '送入专业多轨精剪', desc: '进入时间线调色、转场、混音', target: 'action:send_to_timeline', availability_key: 'always_ready', priority: 'secondary' },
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
    { id: 'exp-monitor', label: '加入全网浏览量监察', desc: '发布后追踪多平台播放增速', target: 'route:/media?tab=monitor', availability_key: 'always_ready', priority: 'primary' },
    { id: 'exp-localize', label: '制作多语言出海变体', desc: '一键展开英/日/西本土化量产', target: 'route:/media?tab=adapt', availability_key: 'always_ready', priority: 'primary' },
    { id: 'exp-preview', label: '独立全屏审片窗', desc: '在副屏或全屏审看成片细节', target: 'action:open_standalone_preview', availability_key: 'always_ready', priority: 'secondary' },
    { id: 'exp-reframe', label: '9:16 智能竖屏版', desc: '自动保留主体安全构图交付竖屏', target: 'action:smart_reframe', availability_key: 'always_ready', priority: 'secondary' },
    { id: 'exp-audio-only', label: '导出纯音频母版', desc: '48kHz 音频独立导出', target: 'action:export_audio_only', availability_key: 'always_ready', priority: 'more' },
  ],
};

function iconForTarget(target: string): React.ReactNode {
  if (target.includes('audio') || target.includes('asr') || target.includes('lip')) return <Mic className="h-3.5 w-3.5" />;
  if (target.includes('video') || target.includes('extend')) return <Film className="h-3.5 w-3.5" />;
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
  shotId,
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

  const [moreOpen, setMoreOpen] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [analysisNote, setAnalysisNote] = useState<string | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreOpen]);

  const pid = projectId || activeProjectId;

  const actions = useMemo(() => {
    const rawMap = (uxMap?.contextual_actions as Record<string, ContextActionItem[]> | undefined)?.[objectType];
    return Array.isArray(rawMap) && rawMap.length > 0 ? rawMap : DEFAULT_ACTIONS[objectType];
  }, [uxMap, objectType]);

  const visibleCount = compact ? 3 : 4;
  const primaryActions = actions.slice(0, visibleCount);
  const moreActions = actions.slice(visibleCount);

  const handleRun = async (item: ContextActionItem) => {
    setMoreOpen(false);
    const t = item.target;
    if (t.startsWith('route:')) {
      navigate(t.slice(6));
      return;
    }
    if (t.startsWith('drawer:')) {
      const sub = t.slice(7);
      if (sub === 'image' || sub === 'image_edit' || sub === 'image_upscale') {
        openStudioDrawer('image', { assetId, previewUrl, shotId, subMode: sub });
        return;
      }
      if (sub === 'video' || sub === 'video_edit' || sub === 'extract_frame') {
        openStudioDrawer('video', { assetId, previewUrl, shotId, subMode: sub });
        return;
      }
      if (sub === 'audio' || sub === 'audio_lipsync' || sub === 'audio_clean') {
        openStudioDrawer('audio', { assetId, previewUrl, shotId, subMode: sub });
        return;
      }
      openStudioDrawer('camera', { assetId, previewUrl, shotId });
      return;
    }

    setBusyId(item.id);
    try {
      if (t === 'action:extend_shot') {
        const proj = projects.find((p) => p.id === pid);
        const matchedShot = shotId ? proj?.shots?.find((s) => s.id === shotId) : undefined;
        const effectivePreview = String(previewUrl || matchedShot?.preview_url || '').trim();
        const isClearlyImageUrl = /\.(png|jpe?g|webp|gif|bmp|svg)(\?.*)?$/i.test(effectivePreview);
        const hasValidAssetId = Boolean(
          assetId &&
            assetId.trim() &&
            !assetId.startsWith('clip-') &&
            !assetId.startsWith('placeholder'),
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
          openStudioDrawer('video', { assetId, previewUrl: effectivePreview || undefined, shotId, subMode: 'extend' });
        }
        return;
      }
      if (t === 'action:send_to_timeline' || t === 'action:send_to_timeline_audio') {
        const lane = t === 'action:send_to_timeline_audio' ? 'A1' : 'V1';
        appendClipToTrack(pid, lane, {
          asset_id: assetId || shotId || `clip-${Date.now()}`,
          label: label || (lane === 'A1' ? '音频片段' : '视频/图像片段'),
          duration_frames: 96,
          preview_url: previewUrl,
        });
        setToast(`已加入时间线 ${lane} 轨道，正在为您切入专业多轨精剪`);
        navigate(`/projects/${pid}/manual`);
        return;
      }
      if (t === 'action:add_to_ref_pack') {
        if (backendOnline && assetId) {
          await narralumeApi.createReferencePack({
            project_id: pid,
            name: label ? `${label.slice(0, 14)}参考包` : '快捷锁定参考包',
            pack_type: 'character',
            description: '从情境操作条一键锁定，跨镜头保持外观一致',
            ref_asset_ids: [assetId],
          });
          setToast('已存入角色参考包，后续生成镜头时可直接锁定保持一致');
        } else {
          navigate('/media?tab=packs');
        }
        return;
      }
      if (t === 'action:open_standalone_preview') {
        navigate(`/preview/${assetId || pid}`);
        return;
      }
      if (t === 'action:send_to_breakdown') {
        navigate(`/media?tab=breakdown${assetId ? `&assetId=${encodeURIComponent(assetId)}` : ''}`);
        return;
      }
      if (t === 'action:enhance_video' || t === 'action:interpolate_video') {
        if (!backendOnline) {
          setToast('连接主控端后即可提交 4K 超分 / 60fps 补帧任务');
          return;
        }
        if (!assetId) {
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
              source_asset_id: assetId,
            },
            [assetId],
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
              source_asset_id: assetId,
            },
            [assetId],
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
        if (!assetId) {
          setToast('请先选中已入库的视频或音频素材后再执行语音转字幕');
          return;
        }
        await narralumeApi.createJob(
          pid,
          'asr.transcribe',
          {
            shot_id: shotId,
            language: 'zh',
            source_asset_id: assetId,
          },
          [assetId],
        );
        setToast('已提交本机语音自动转字幕任务（完成后自动回流字幕轨）');
        return;
      }
      if (t === 'action:understand_media') {
        if (!backendOnline) {
          setToast('连接主控端后可使用 AI 读图与画面分析');
          return;
        }
        if (!assetId) {
          setToast('请先选中已入库的图像或视频素材，再使用 AI 读图分析');
          return;
        }
        const res = await narralumeApi.directorUnderstandMedia(
          pid,
          assetId,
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
        if (!assetId) {
          setToast('请先选中或导出视频素材后执行 9:16 竖屏构图');
          return;
        }
        const res = await narralumeApi.exportSmartReframe(pid, assetId, '9:16', true);
        setToast(String(res.message || '已创建 9:16 竖屏智能构图版本'));
        return;
      }
      if (t === 'action:export_audio_only') {
        if (!backendOnline) {
          setToast('连接主控端后可单独导出 48kHz 纯音频母版');
          return;
        }
        if (!assetId) {
          setToast('请先选中成片或视频素材后再导出纯音频母版');
          return;
        }
        const res = await narralumeApi.exportAudioOnly(pid, assetId, 'wav');
        setToast(String(res.message || '已生成纯音频母版导出任务'));
        return;
      }
    } catch (err) {
      setToast(`操作失败：${formatApiError(err)}`, 'error');
    } finally {
      setBusyId(null);
    }
  };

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
          return (
            <button
              key={item.id}
              type="button"
              disabled={busyId === item.id}
              onClick={() => void handleRun(item)}
              title={`${item.desc}${av ? ` · ${av.label}` : ''}`}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-[11.5px] font-medium transition-all disabled:opacity-50 ${
                item.priority === 'primary'
                  ? 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]'
                  : 'border-[var(--border-subtle)] bg-[var(--bg)]/80 text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]'
              }`}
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

        {moreActions.length > 0 && (
          <div ref={moreRef} className="relative">
            <button
              type="button"
              onClick={() => setMoreOpen((v) => !v)}
              className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg)]/70 px-2.5 py-1 text-[11.5px] text-[var(--muted)] hover:border-[var(--border)] hover:text-[var(--text)]"
            >
              <span>更多能力</span>
              <ChevronDown className="h-3 w-3" />
            </button>
            {moreOpen && (
              <div className="absolute right-0 top-full z-40 mt-1.5 w-[264px] max-w-[calc(100vw-24px)] rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-xl">
                {moreActions.map((item) => {
                  const av = liveAvailability[item.availability_key];
                  const isReady = av ? av.ready : true;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => void handleRun(item)}
                      className="flex w-full items-start gap-2 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--surface-raised)]"
                    >
                      <span className="mt-0.5 text-[var(--text)]">{iconForTarget(item.target)}</span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-1 text-[12px] font-medium text-[var(--text)]">
                          <span>{item.label}</span>
                          <span
                            className={`rounded-full px-1.5 py-0.5 text-[9.5px] ${
                              isReady
                                ? 'bg-[var(--success)]/15 text-[var(--success)]'
                                : 'bg-[var(--warning)]/15 text-[var(--warning)]'
                            }`}
                          >
                            {isReady ? '可用' : '待条件'}
                          </span>
                        </span>
                        <span className="block text-[11px] text-[var(--muted)]">{item.desc}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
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
