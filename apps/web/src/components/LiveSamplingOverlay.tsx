import React from 'react';
import { Eye, EyeOff, Loader2, Radio } from 'lucide-react';

import type { LiveJobPreviewState } from '@/hooks/useLiveJobPreview';

interface LiveSamplingOverlayProps {
  preview: LiveJobPreviewState;
  shotId?: string | null;
  compact?: boolean;
}

/**
 * Honest Cinema Live Sampling Preview Overlay (T10 / A18-06).
 * Renders REAL ComfyUI WebSocket intermediate latent frames when available,
 * shows exact step counter (`第 X/Y 步`), allows toggling off to save LAN bandwidth,
 * and NEVER fabricates fake preview images when the engine emits none.
 */
export const LiveSamplingOverlay: React.FC<LiveSamplingOverlayProps> = ({
  preview,
  shotId,
  compact = false,
}) => {
  const matchesShot = !shotId || !preview.shotId || preview.shotId === shotId;
  if (!preview.activeJobId || !matchesShot) return null;

  const showImg = preview.livePreviewEnabled && preview.hasLivePreview && Boolean(preview.previewUrl);
  const stepText =
    preview.totalSteps > 0
      ? `实时采样 · 第 ${preview.step}/${preview.totalSteps} 步`
      : preview.activeJobState === 'queued'
        ? '渲染排队中 · 等待显卡受理'
        : '实时渲染进行中';

  return (
    <>
      {showImg && preview.previewUrl && (
        <img
          src={preview.previewUrl}
          alt={stepText}
          data-testid="live-sampling-preview-img"
          className="absolute inset-0 z-10 h-full w-full object-cover transition-opacity duration-300"
        />
      )}
      <div
        data-testid="live-sampling-status-bar"
        className={`absolute bottom-12 right-3 z-20 flex items-center gap-1.5 rounded-full border border-white/18 bg-black/78 px-2.5 py-1 text-white shadow-lg backdrop-blur-md ${
          compact ? 'text-[10.5px]' : 'text-[11px]'
        }`}
      >
        {showImg ? (
          <Radio className="h-3 w-3 animate-pulse text-emerald-400" />
        ) : (
          <Loader2 className="h-3 w-3 animate-spin text-amber-300" />
        )}
        <span className="timecode font-medium">{stepText}</span>
        {!showImg && !compact && (
          <span className="hidden text-white/60 sm:inline">· 暂无中间预览帧</span>
        )}
        <button
          type="button"
          data-testid="toggle-live-sampling-preview-btn"
          onClick={(e) => {
            e.stopPropagation();
            preview.setLivePreviewEnabled(!preview.livePreviewEnabled);
          }}
          title={preview.livePreviewEnabled ? '关闭实时采样预览以节省带宽' : '开启实时采样画面预览'}
          className="ml-1 flex items-center gap-0.5 rounded-full border border-white/18 bg-white/10 px-1.5 py-0.5 text-[10px] text-white/85 hover:bg-white/22"
        >
          {preview.livePreviewEnabled ? <Eye className="h-2.5 w-2.5" /> : <EyeOff className="h-2.5 w-2.5" />}
          <span>{preview.livePreviewEnabled ? '实时预览' : '已省流'}</span>
        </button>
      </div>
    </>
  );
};
