import React, { useMemo, useState } from 'react';
import * as Popover from '@radix-ui/react-popover';
import { useQuery } from '@tanstack/react-query';
import {
  AudioLines, Box, Camera, ChevronDown, Eraser, Layers, Mic, Palette,
  RefreshCw, Scissors, SlidersHorizontal, Sparkles, Wand2, WandSparkles,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';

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
  variant?: 'popover' | 'inline';
  triggerLabel?: string;
  triggerTestId?: string;
  retouchHref?: string;
  stageHref?: string;
  onOpenStage?: () => void;
  onOpenSound?: () => void;
  onOpenColorMotion?: () => void;
}

interface DockAction {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  testId?: string;
  href?: string;
  onClick?: () => void;
}

const MENU_ROW = 'flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12.5px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)]';

/** Contextual per-shot AI refinement dock driven dynamically by GET /api/v1/touchup/options. */
export const ShotActionDock: React.FC<ShotActionDockProps> = ({
  projectId, shotId, assetId, assetName, mime, compact = false, variant = 'popover',
  triggerLabel, triggerTestId, retouchHref, stageHref, onOpenStage, onOpenSound, onOpenColorMotion,
}) => {
  const { t } = useTranslation();
  const { backendOnline, setTouching } = useStudioStore();
  const [open, setOpen] = useState(false);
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
    setOpen(false);
    const validTool = opts?.focusTool && allTools.some((tool) => tool.id === opts.focusTool && (!mediaKind || tool.takes.includes(mediaKind))) ? opts.focusTool : undefined;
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

  const { refineActions, workspaceActions, allLabel } = useMemo(() => {
    const refine: DockAction[] = [];
    if (mediaKind === 'image') {
      const [talk, swap, layers, angles] = [
        findTool(['talk', 'speech'], 'image'),
        findTool(['clothes', 'swap_person_image', 'light'], 'image'),
        findTool(['layers'], 'image'),
        findTool(['angles'], 'image'),
      ];
      refine.push(
        { id: 'talk', label: t('dock.imageTalk', { defaultValue: '让照片开口说话' }), icon: Mic, onClick: () => openRefine({ focusTool: talk?.id, focusGroup: '接着做', label: talk?.name }) },
        { id: 'swap', label: t('dock.imageSwap', { defaultValue: '换装/换背景/重打光' }), icon: RefreshCw, onClick: () => openRefine({ focusTool: swap?.id, focusGroup: '换一换', label: swap?.name }) },
        { id: 'layers', label: t('dock.imageLayers', { defaultValue: '拆图层精修' }), icon: Layers, onClick: () => openRefine({ focusTool: layers?.id, focusGroup: '接着做', label: layers?.name }) },
        { id: 'angles', label: t('dock.imageAngles', { defaultValue: '多角度三视图' }), icon: Camera, onClick: () => openRefine({ focusTool: angles?.id, focusGroup: '接着做', label: angles?.name }) },
      );
    } else if (mediaKind === 'audio') {
      const [voices, denoise, loudness] = [findTool(['voices'], 'audio'), findTool(['denoise'], 'audio'), findTool(['loudness'], 'audio')];
      refine.push(
        { id: 'voices', label: t('dock.audioSeparate', { defaultValue: '人声伴奏分离' }), icon: AudioLines, onClick: () => openRefine({ focusTool: voices?.id, focusGroup: '声音和文字' }) },
        { id: 'denoise', label: t('dock.audioDenoise', { defaultValue: '音频降噪' }), icon: SlidersHorizontal, onClick: () => openRefine({ focusTool: denoise?.id, focusGroup: '声音和文字' }) },
        { id: 'loudness', label: t('dock.audioLoudness', { defaultValue: '响度校准' }), icon: Sparkles, onClick: () => openRefine({ focusTool: loudness?.id, focusGroup: '声音和文字' }) },
      );
    } else {
      const [redo, cam, erase, upscale] = [
        findTool(['redo_part'], 'video'),
        findTool(['new_camera', 'camera'], 'video'),
        findTool(['erase_video', 'say_edit', 'swap_person_video'], 'video'),
        findTool(['upscale_video', 'smooth'], 'video'),
      ];
      refine.push(
        { id: 'redo', label: t('dock.videoRedoPart', { defaultValue: '只重拍几秒' }), icon: Scissors, onClick: () => openRefine({ focusTool: redo?.id, focusGroup: '换一换', label: redo?.name }) },
        { id: 'camera', label: t('dock.videoCamera', { defaultValue: '换运镜与机位' }), icon: Camera, onClick: () => (cam ? openRefine({ focusTool: cam.id, label: cam.name }) : onOpenStage ? (setOpen(false), onOpenStage()) : openRefine({ focusGroup: '换一换' })) },
        { id: 'erase', label: t('dock.videoErase', { defaultValue: '去杂物/局部改' }), icon: Eraser, onClick: () => openRefine({ focusTool: erase?.id, focusGroup: '去掉不要的', label: erase?.name }) },
        { id: 'upscale', label: t('dock.videoUpscale', { defaultValue: '高清超分补帧' }), icon: Sparkles, onClick: () => openRefine({ focusTool: upscale?.id, focusGroup: '修清楚', label: upscale?.name }) },
      );
    }

    const workspace: DockAction[] = [];
    if (retouchHref) workspace.push({ id: 'retouch', label: t('dock.retouchCanvas', { defaultValue: '到画布上改' }), icon: WandSparkles, testId: 'ai-retouch', href: retouchHref });
    if (stageHref) workspace.push({ id: 'stage', label: t('dock.stage3d', { defaultValue: '三维机位预演' }), icon: Box, testId: 'assisted-open-stage', href: stageHref });
    else if (onOpenStage) workspace.push({ id: 'stage', label: t('dock.stage3d', { defaultValue: '三维机位预演' }), icon: Box, testId: 'assisted-open-stage', onClick: () => { setOpen(false); onOpenStage(); } });
    if (onOpenSound) workspace.push({ id: 'sound', label: t('dock.sound', { defaultValue: '配音与声音' }), icon: AudioLines, onClick: () => { setOpen(false); onOpenSound(); } });
    if (onOpenColorMotion) workspace.push({ id: 'color', label: t('dock.colorMotion', { defaultValue: '调色与花字' }), icon: Palette, onClick: () => { setOpen(false); onOpenColorMotion(); } });

    const allText = totalCount > 0
      ? t('dock.browseToolsCount', { count: totalCount, defaultValue: '浏览全部 {{count}} 项精修' })
      : t('dock.browseTools', { defaultValue: '浏览全部精修' });

    return { refineActions: refine, workspaceActions: workspace, allLabel: allText };
  }, [mediaKind, allTools, groups, totalCount, assetId, mime, assetName, projectId, shotId, retouchHref, stageHref, onOpenStage, onOpenSound, onOpenColorMotion, t]);

  const sizeCls = compact ? 'h-7 px-2.5 text-[12px]' : 'h-8 px-3 text-[12.5px]';

  if (variant === 'inline') {
    const items = [...refineActions, ...workspaceActions];
    return (
      <div data-testid={triggerTestId ?? 'shot-action-dock'} role="toolbar" aria-label={t('dock.ariaLabel', { defaultValue: '镜头精修快捷操作' })} className="flex flex-wrap items-center gap-0.5">
        {items.map(({ id, label, icon: Icon, testId, href, onClick }) =>
          href ? (
            <Link key={id} to={href} data-testid={testId} title={label} className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] ${sizeCls}`}>
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </Link>
          ) : (
            <button key={id} type="button" data-testid={testId} title={label} onClick={onClick} className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg font-medium text-[var(--muted)] transition-colors hover:bg-[var(--surface-hover)] hover:text-[var(--text)] ${sizeCls}`}>
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </button>
          ),
        )}
        <span aria-hidden="true" className="mx-1 h-4 w-px bg-[var(--border-subtle)]" />
        <button type="button" data-testid="shot-dock-all-touchup" title={allLabel} onClick={() => openRefine()} className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-[var(--accent-soft)] font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-raised)] ${sizeCls}`}>
          <Wand2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span>{allLabel}</span>
        </button>
      </div>
    );
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          type="button"
          data-testid={triggerTestId ?? 'shot-action-dock'}
          aria-label={t('dock.ariaLabel', { defaultValue: '镜头精修快捷操作' })}
          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-raised)]/80 font-medium text-[var(--text)] transition-colors hover:border-[var(--border-strong)] hover:bg-[var(--surface-hover)] data-[state=open]:border-[var(--accent)] data-[state=open]:bg-[var(--accent-soft)] ${sizeCls}`}
        >
          <Wand2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span>{triggerLabel ?? t('dock.popoverTrigger', { defaultValue: '精修与扩展' })}</span>
          {totalCount > 0 && <span className="metric-num rounded-md bg-[var(--surface-well)] px-1.5 py-0.5 text-[11px] leading-none text-[var(--muted)]">{totalCount}</span>}
          <ChevronDown className="h-3 w-3 shrink-0 text-[var(--muted)]" aria-hidden="true" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={8} collisionPadding={12} className="z-[85] w-[264px] rounded-2xl border border-[var(--border)] bg-[var(--surface-raised)] p-1.5 text-[var(--text)] shadow-[var(--shadow-elevated)]">
          <div className="px-2.5 pb-1 pt-1.5 text-[11.5px] font-medium text-[var(--muted)]">
            {mediaKind === 'audio' ? t('dock.groupAudio', { defaultValue: '音频精修' }) : mediaKind === 'image' ? t('dock.groupImage', { defaultValue: '画面精修' }) : t('dock.groupShot', { defaultValue: '镜头精修' })}
          </div>
          <div className="space-y-0.5">
            {refineActions.map(({ id, label, icon: Icon, testId, onClick }) => (
              <button key={id} type="button" data-testid={testId} onClick={onClick} className={MENU_ROW}>
                <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                <span className="truncate">{label}</span>
              </button>
            ))}
          </div>
          {workspaceActions.length > 0 && (
            <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5">
              <div className="px-2.5 pb-1 text-[11.5px] font-medium text-[var(--muted)]">{t('dock.groupWorkspace', { defaultValue: '延展工作台' })}</div>
              <div className="space-y-0.5">
                {workspaceActions.map(({ id, label, icon: Icon, testId, href, onClick }) =>
                  href ? (
                    <Link key={id} to={href} data-testid={testId} onClick={() => setOpen(false)} className={MENU_ROW}>
                      <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                      <span className="truncate">{label}</span>
                    </Link>
                  ) : (
                    <button key={id} type="button" data-testid={testId} onClick={onClick} className={MENU_ROW}>
                      <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                      <span className="truncate">{label}</span>
                    </button>
                  ),
                )}
              </div>
            </div>
          )}
          <div className="mt-1.5 border-t border-[var(--border-subtle)] pt-1.5">
            <button type="button" data-testid="shot-dock-all-touchup" onClick={() => openRefine()} className="flex w-full items-center gap-2.5 rounded-xl bg-[var(--accent-soft)] px-2.5 py-2 text-left text-[12.5px] font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-hover)]">
              <Wand2 className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
              <span className="truncate">{allLabel}</span>
            </button>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
};
