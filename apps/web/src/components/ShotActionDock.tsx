import React, { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AudioLines, Box, Camera, Eraser, Layers, Mic, Palette,
  RefreshCw, Scissors, SlidersHorizontal, Sparkles, Wand2,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';

import { narralumeApi } from '@/lib/api';
import type { TouchupTool } from '@/lib/types';
import { useStudioStore } from '@/store/useStudioStore';

export interface ShotActionDockProps {
  projectId: string;
  shotId?: string;
  assetId?: string | null;
  assetName?: string;
  mime?: string | null;
  compact?: boolean;
  onOpenStage?: () => void;
  onOpenSound?: () => void;
  onOpenColorMotion?: () => void;
}

interface DockPill {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  testId?: string;
  accent?: boolean;
  onClick: () => void;
}

/** Contextual per-shot AI refinement dock driven dynamically by GET /api/v1/touchup/options. */
export const ShotActionDock: React.FC<ShotActionDockProps> = ({
  projectId, shotId, assetId, assetName, mime, compact = false,
  onOpenStage, onOpenSound, onOpenColorMotion,
}) => {
  const { t } = useTranslation();
  const { backendOnline, setTouching } = useStudioStore();
  const { data } = useQuery({
    queryKey: ['touchup-options'],
    queryFn: narralumeApi.touchupOptions,
    enabled: backendOnline,
    staleTime: 60_000,
  });

  const groups = data?.groups ?? [];
  const allTools = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  const totalCount = allTools.length;
  const mediaKind = assetId && mime ? mime.split('/')[0] : null;

  const findTool = (candidates: string[], kind?: string): TouchupTool | undefined =>
    candidates.map((id) => allTools.find((tool) => tool.id === id && (!kind || tool.takes.includes(kind)))).find(Boolean);

  const openRefine = (opts?: { focusTool?: string; focusGroup?: string; label?: string }) => {
    const validTool = opts?.focusTool && allTools.some((tool) => tool.id === opts.focusTool && (!mediaKind || tool.takes.includes(mediaKind)))
      ? opts.focusTool
      : undefined;
    const validGroup = opts?.focusGroup && groups.some((g) => g.name === opts.focusGroup) ? opts.focusGroup : undefined;
    setTouching({
      title: assetName || opts?.label || t('dock.allTools', { defaultValue: 'AI 画面与声音精修' }),
      assets: assetId && mime ? [{ id: assetId, mime }] : [],
      projectId,
      shotId,
      focusTool: validTool,
      focusGroup: validTool ? undefined : validGroup,
    });
  };

  const pills = useMemo<DockPill[]>(() => {
    const list: DockPill[] = [];
    if (mediaKind === 'video') {
      const redo = findTool(['redo_part'], 'video');
      const cam = findTool(['new_camera', 'camera'], 'video');
      const erase = findTool(['erase_video', 'say_edit', 'swap_person_video'], 'video');
      const upscale = findTool(['upscale_video', 'smooth'], 'video');
      list.push(
        { id: 'redo', label: t('dock.videoRedoPart', { defaultValue: '只重拍几秒' }), icon: Scissors, onClick: () => openRefine({ focusTool: redo?.id, focusGroup: '换一换', label: redo?.name }) },
        { id: 'camera', label: t('dock.videoCamera', { defaultValue: '换运镜与机位' }), icon: Camera, onClick: () => (cam ? openRefine({ focusTool: cam.id, label: cam.name }) : onOpenStage ? onOpenStage() : openRefine({ focusGroup: '换一换' })) },
        { id: 'erase', label: t('dock.videoErase', { defaultValue: '去杂物/局部改' }), icon: Eraser, onClick: () => openRefine({ focusTool: erase?.id, focusGroup: '去掉不要的', label: erase?.name }) },
        { id: 'upscale', label: t('dock.videoUpscale', { defaultValue: '高清超分补帧' }), icon: Sparkles, onClick: () => openRefine({ focusTool: upscale?.id, focusGroup: '修清楚', label: upscale?.name }) },
      );
    } else if (mediaKind === 'image') {
      const talk = findTool(['talk', 'speech'], 'image');
      const swap = findTool(['clothes', 'swap_person_image', 'light'], 'image');
      const layers = findTool(['layers'], 'image');
      const angles = findTool(['angles'], 'image');
      list.push(
        { id: 'talk', label: t('dock.imageTalk', { defaultValue: '让照片开口说话' }), icon: Mic, onClick: () => openRefine({ focusTool: talk?.id, focusGroup: '接着做', label: talk?.name }) },
        { id: 'swap', label: t('dock.imageSwap', { defaultValue: '换装/换背景/重打光' }), icon: RefreshCw, onClick: () => openRefine({ focusTool: swap?.id, focusGroup: '换一换', label: swap?.name }) },
        { id: 'layers', label: t('dock.imageLayers', { defaultValue: '拆图层精修' }), icon: Layers, onClick: () => openRefine({ focusTool: layers?.id, focusGroup: '接着做', label: layers?.name }) },
        { id: 'angles', label: t('dock.imageAngles', { defaultValue: '多角度三视图' }), icon: Camera, onClick: () => openRefine({ focusTool: angles?.id, focusGroup: '接着做', label: angles?.name }) },
      );
    } else if (mediaKind === 'audio') {
      const voices = findTool(['voices'], 'audio');
      const denoise = findTool(['denoise'], 'audio');
      const loudness = findTool(['loudness'], 'audio');
      list.push(
        { id: 'voices', label: t('dock.audioSeparate', { defaultValue: '人声伴奏分离' }), icon: AudioLines, onClick: () => openRefine({ focusTool: voices?.id, focusGroup: '声音和文字' }) },
        { id: 'denoise', label: t('dock.audioDenoise', { defaultValue: '音频降噪' }), icon: SlidersHorizontal, onClick: () => openRefine({ focusTool: denoise?.id, focusGroup: '声音和文字' }) },
        { id: 'loudness', label: t('dock.audioLoudness', { defaultValue: '响度校准' }), icon: Sparkles, onClick: () => openRefine({ focusTool: loudness?.id, focusGroup: '声音和文字' }) },
      );
    } else if (onOpenStage) {
      list.push({ id: 'stage', label: t('dock.stage3d', { defaultValue: '三维机位预演' }), icon: Box, onClick: onOpenStage });
    }

    if (onOpenSound) {
      list.push({ id: 'sound', label: t('dock.sound', { defaultValue: '配音与声音' }), icon: AudioLines, onClick: onOpenSound });
    }
    if (onOpenColorMotion && (!compact || !mediaKind)) {
      list.push({ id: 'color', label: t('dock.colorMotion', { defaultValue: '调色与花字' }), icon: Palette, onClick: onOpenColorMotion });
    }

    const allLabel = mediaKind
      ? totalCount > 0
        ? t('dock.allToolsCount', { count: totalCount, defaultValue: '全部 {{count}} 项精修' })
        : t('dock.allToolsShort', { defaultValue: '全部精修' })
      : totalCount > 0
        ? t('dock.browseToolsCount', { count: totalCount, defaultValue: '浏览全部 {{count}} 项精修' })
        : t('dock.browseTools', { defaultValue: '浏览全部精修' });

    list.push({ id: 'all', label: allLabel, icon: Wand2, testId: 'shot-dock-all-touchup', accent: true, onClick: () => openRefine() });
    return list;
  }, [mediaKind, allTools, groups, totalCount, assetId, mime, assetName, projectId, shotId, compact, onOpenStage, onOpenSound, onOpenColorMotion, t]);

  const sizeClass = compact ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[12.5px]';

  return (
    <div
      data-testid="shot-action-dock"
      role="toolbar"
      aria-label={t('dock.ariaLabel', { defaultValue: '镜头精修快捷操作' })}
      className="flex flex-wrap items-center gap-1.5"
    >
      {pills.map(({ id, label, icon: Icon, testId, accent, onClick }) => (
        <button
          key={id}
          type="button"
          data-testid={testId}
          title={label}
          onClick={onClick}
          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border font-medium transition-colors ${sizeClass} ${
            accent
              ? 'border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--text)] hover:border-[var(--accent)] hover:bg-[var(--surface-raised)]'
              : 'border-[var(--border)] bg-[var(--surface)] text-[var(--text)] hover:border-[var(--border-strong)] hover:bg-[var(--surface-raised)]'
          }`}
        >
          <Icon className={`h-3.5 w-3.5 shrink-0 ${accent ? 'text-[var(--accent)]' : 'text-[var(--muted)]'}`} aria-hidden="true" />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
};
